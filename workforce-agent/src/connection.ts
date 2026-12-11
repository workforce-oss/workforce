import WebSocket from "ws";
import { Sessions, TerminalMessage } from "./sessions.js";
import { TurnRunner } from "./turn_runner.js";
import { HarnessSessions } from "./harness_sessions.js";
import { WorkspaceCommand, Worktrees } from "./worktrees.js";
import { CheckCommand, Checks } from "./checks.js";
import { CodingAgentCheckEvent, CodingAgentRepository, CodingAgentSessionCommand, CodingAgentSessionEvent, CodingAgentWorkspaceEvent } from "workforce-core/model";

const sessionCommands = ["session-open", "session-prompt", "session-cancel", "session-close"];
const workspaceCommands = ["workspace-open", "workspace-push", "workspace-checkout", "workspace-close"];
const checkCommands = ["check-run", "check-cancel"];
// Session events held while disconnected; the oldest are dropped beyond this.
const MAX_HELD_EVENTS = 2000;

const HANDSHAKE_TIMEOUT_MS = 10_000;
const MAX_PAYLOAD_BYTES = 256 * 1024;
const MAX_BUFFERED_BYTES = 2_000_000;
// The server pings every 10 seconds.
const SILENCE_LIMIT_MS = 45_000;
const WATCHDOG_INTERVAL_MS = 10_000;
const MIN_RECONNECT_DELAY_MS = 1000;
// Short enough to reconnect soon after Workforce takes the previous connection back (25 seconds after a restart).
const MAX_RECONNECT_DELAY_MS = 10_000;
// The server closes with this code when the registration is revoked or invalid.
const CLOSE_REJECTED = 1008;

export interface AgentConnectionOptions {
    server: string;
    token: string;
    workspace: string;
    sessions: Sessions;
    turns?: TurnRunner;
    harnessSessions?: HarnessSessions;
    worktrees?: Worktrees;
    checks?: Checks;
    // The repositories this machine has checkouts of, reported on each connection.
    repositories?: () => CodingAgentRepository[];
    // Called once the server has rejected the registration; the agent stops.
    onRejected: () => void;
    log?: (message: string) => void;
}

interface ServerMessage {
    success?: unknown;
    message?: unknown;
    connectionId?: unknown;
    type?: unknown;
    turnId?: unknown;
    peerId?: unknown;
    payload?: unknown;
}

/**
 * The machine's relay connection, /coding-agent/connect. It is the
 * machine's presence: terminal traffic arrives over it, and so do the
 * notices that a run or a worker's turn is waiting and the commands for
 * workers' harness sessions. Reconnects with backoff until stopped.
 */
export class AgentConnection {
    private readonly log: (message: string) => void;
    private socket?: WebSocket;
    private reconnectTimer?: NodeJS.Timeout;
    private reconnectDelay = MIN_RECONNECT_DELAY_MS;
    private stopping = false;
    private authenticated = false;
    private held: (CodingAgentSessionEvent | CodingAgentWorkspaceEvent | CodingAgentCheckEvent)[] = [];

    constructor(private readonly options: AgentConnectionOptions) {
        this.log = options.log ?? ((message) => console.error(message));
    }

    static socketUrl(server: string): string {
        return `${server.replace(/^http/, "ws")}/coding-agent/connect`;
    }

    /**
     * Sends a terminal payload to one browser, or to all of them with "*".
     */
    send(peerId: string, payload: Record<string, unknown>): void {
        this.write({
            peerId,
            payload,
        });
    }

    /**
     * Reports what a harness session, a task's worktree or a check run did to Workforce. Events are
     * held while the relay is disconnected and sent, in order, when it reconnects: a check run that
     * restarted the server reports its result then.
     */
    sendSessionEvent(event: CodingAgentSessionEvent | CodingAgentWorkspaceEvent | CodingAgentCheckEvent): void {
        if (!this.authenticated || this.socket?.readyState !== WebSocket.OPEN) {
            this.held.push(event);
            if (this.held.length > MAX_HELD_EVENTS) {
                this.held.shift();
            }
            return;
        }
        this.write(event);
    }

    /**
     * Reports the machine's repositories again, after its list changed. A
     * disconnected machine reports them when it reconnects.
     */
    reportRepositories(): void {
        if (this.authenticated) {
            this.writeRepositories();
            this.writeChecksHeld();
        }
    }

    private writeRepositories(): void {
        if (this.options.repositories) {
            this.write({
                type: "repositories",
                repositories: this.options.repositories(),
            });
        }
    }

    // After the repositories, so Workforce gives this machine the runs they allow.
    private writeChecksHeld(): void {
        if (this.options.checks) {
            this.write({
                type: "checks-held",
                checkRunIds: this.options.checks.held(),
            });
        }
    }

    private write(message: object): void {
        const socket = this.socket;
        if (socket?.readyState !== WebSocket.OPEN) {
            return;
        }
        // A relay that cannot keep up gets a fresh connection rather than unbounded memory.
        if (socket.bufferedAmount > MAX_BUFFERED_BYTES) {
            socket.terminate();
            return;
        }
        socket.send(JSON.stringify(message));
    }

    connect(): void {
        const { server, token, workspace, sessions, turns } = this.options;
        const harnessSessions = this.options.harnessSessions;
        const socket = new WebSocket(AgentConnection.socketUrl(server), {
            handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
            maxPayload: MAX_PAYLOAD_BYTES,
        });
        this.socket = socket;
        this.authenticated = false;
        let lastContact = Date.now();
        const watchdog = setInterval(() => {
            if (Date.now() - lastContact > SILENCE_LIMIT_MS) {
                socket.terminate();
            }
        }, WATCHDOG_INTERVAL_MS);

        socket.on("ping", () => {
            lastContact = Date.now();
        });
        socket.on("open", () => {
            socket.send(JSON.stringify({ token }));
        });
        socket.on("message", (raw: WebSocket.RawData) => {
            lastContact = Date.now();
            let message: ServerMessage;
            try {
                message = JSON.parse(raw.toString()) as ServerMessage;
            } catch {
                socket.close(1002, "Invalid relay message");
                return;
            }
            if (!this.authenticated) {
                if (message.success === true && typeof message.connectionId === "string") {
                    this.authenticated = true;
                    this.reconnectDelay = MIN_RECONNECT_DELAY_MS;
                    this.log(`Connected · ${workspace}`);
                    turns?.connected(message.connectionId);
                    this.writeRepositories();
                    // Events first, so Workforce knows what was answered before it resends anything,
                    // and which check runs finished before it hears which are still running.
                    const held = this.held;
                    this.held = [];
                    held.forEach((event) => this.write(event));
                    this.writeChecksHeld();
                    if (this.options.worktrees) {
                        // Before the sessions: a session opens in its task's worktree.
                        this.write({
                            type: "workspaces-held",
                            workspaceIds: this.options.worktrees.held(),
                        });
                    }
                    if (harnessSessions) {
                        this.write({
                            type: "sessions-held",
                            sessionIds: harnessSessions.ids(),
                        });
                    }
                } else {
                    // The server closes the socket after a failed handshake.
                    this.log(`Workforce refused the connection: ${String(message.message)}`);
                }
                return;
            }
            if (message.type === "turn-available") {
                turns?.wake();
                return;
            }
            if (message.type === "turn-cancelled" && typeof message.turnId === "string") {
                turns?.cancel(message.turnId);
                return;
            }
            if (typeof message.type === "string" && workspaceCommands.includes(message.type) && typeof (message as { workspaceId?: unknown }).workspaceId === "string") {
                this.options.worktrees?.handle(message as unknown as WorkspaceCommand);
                return;
            }
            if (typeof message.type === "string" && checkCommands.includes(message.type) && typeof (message as { checkRunId?: unknown }).checkRunId === "string") {
                this.options.checks?.handle(message as unknown as CheckCommand);
                return;
            }
            if (typeof message.type === "string" && sessionCommands.includes(message.type) && typeof (message as { sessionId?: unknown }).sessionId === "string") {
                harnessSessions?.handle(message as unknown as CodingAgentSessionCommand);
                return;
            }
            if (typeof message.peerId === "string" && message.payload && typeof message.payload === "object") {
                sessions.handle(message.peerId, message.payload as TerminalMessage);
                return;
            }
            socket.close(1002, "Invalid relay message");
        });
        socket.on("error", (error) => {
            this.log(`Connection failed: ${error.message}`);
        });
        socket.on("close", (code) => {
            clearInterval(watchdog);
            this.authenticated = false;
            turns?.disconnected();
            sessions.detach();
            if (this.stopping) {
                return;
            }
            if (code === CLOSE_REJECTED) {
                this.log("Workforce rejected this registration. Pair again in Excelsior.");
                this.options.onRejected();
                return;
            }
            // Includes 1013: the server still sees the previous connection, or this one was too slow.
            this.log(`Disconnected (${code}). Reconnecting in ${this.reconnectDelay / 1000}s.`);
            this.reconnectTimer = setTimeout(() => this.connect(), this.reconnectDelay);
            this.reconnectDelay = Math.min(MAX_RECONNECT_DELAY_MS, this.reconnectDelay * 2);
        });
    }

    close(): void {
        this.stopping = true;
        clearTimeout(this.reconnectTimer);
        this.socket?.terminate();
    }
}
