import { client, ClientConnection, methods, ndJsonStream } from "@agentclientprotocol/sdk";
import type { LoadSessionRequest, NewSessionRequest, SessionUpdate } from "@agentclientprotocol/sdk";
import { ChildProcess, spawn } from "child_process";
import { Readable, Writable } from "stream";
import { CodingAgentSessionCommand, CodingAgentSessionEvent, Harness } from "workforce-core/model";
import { HarnessHelper, HarnessLaunch, WorkforceMcp } from "./harness.js";

const PROTOCOL_VERSION = 1;
const MAX_TEXT_CHUNK = 100_000;

type OpenCommand = Extract<CodingAgentSessionCommand, { type: "session-open" }>;

export interface HarnessSessionsOptions {
    // Where sessions start when their task has no worktree on this machine.
    workspace: string;
    // A task's worktree on this machine, by workspace id.
    worktree?: (workspaceId: string) => string | undefined;
    // Reports an event to Workforce. Dropped while the relay is disconnected.
    send: (event: CodingAgentSessionEvent) => void;
    launch?: (harness: Harness, mcp: WorkforceMcp) => HarnessLaunch;
    log?: (message: string) => void;
}

interface Prompt {
    promptId: string;
    text: string;
}

interface HarnessSession {
    sessionId: string;
    // The task's worktree, or the machine's home directory.
    cwd: string;
    child: ChildProcess;
    connection: ClientConnection;
    harnessSessionId?: string;
    // While a session is loading, the harness replays its history; that is not news.
    loading: boolean;
    queue: Prompt[];
    current?: Prompt;
    // Every message this session has taken, so a message Workforce sends again after a reconnect is not answered twice.
    seen: Set<string>;
    ready: Promise<void>;
}

/**
 * Runs workers' sessions in agent harnesses over the Agent Client Protocol.
 *
 * Each session is its own harness process, started in the registered
 * workspace with one MCP server: the task's Workforce endpoint. The harness
 * keeps its own automatic mode; permission requests are approved. Messages
 * that arrive during a turn wait for it to end.
 */
export class HarnessSessions {
    private readonly sessions = new Map<string, HarnessSession>();
    private readonly launch: (harness: Harness, mcp: WorkforceMcp) => HarnessLaunch;
    private readonly log: (message: string) => void;

    constructor(private readonly options: HarnessSessionsOptions) {
        this.launch = options.launch ?? ((harness, mcp) => HarnessHelper.launch(harness, mcp));
        this.log = options.log ?? ((message) => console.error(message));
    }

    handle(command: CodingAgentSessionCommand | Omit<CodingAgentSessionCommand, "agentId">): void {
        switch (command.type) {
            case "session-open":
                this.open(command as OpenCommand);
                return;
            case "session-prompt": {
                const { sessionId, promptId, text } = command as Extract<CodingAgentSessionCommand, { type: "session-prompt" }>;
                this.prompt(sessionId, { promptId, text });
                return;
            }
            case "session-cancel":
                this.cancel(command.sessionId);
                return;
            case "session-close":
                this.close(command.sessionId);
                return;
        }
    }

    // Opens the session, or reopens it with a new token, resuming the harness's own session when it can.
    open(command: Omit<OpenCommand, "agentId">): void {
        const previous = this.sessions.get(command.sessionId);
        const harnessSessionId = command.harnessSessionId ?? previous?.harnessSessionId;
        const queue = previous ? [...(previous.current ? [previous.current] : []), ...previous.queue] : [];
        if (previous) {
            this.stopProcess(previous);
        }
        let launch: HarnessLaunch;
        try {
            launch = this.launch(command.harness, {
                url: command.mcpUrl,
                token: command.token,
            });
        } catch (error) {
            this.fail(command.sessionId, (error as Error).message);
            return;
        }
        const cwd = (command.workspaceId ? this.options.worktree?.(command.workspaceId) : undefined) ?? this.options.workspace;
        const child = spawn(launch.file, launch.args, {
            cwd,
            env: launch.env,
            stdio: ["pipe", "pipe", "pipe"],
        });
        child.stderr?.on("data", () => undefined);
        const session: HarnessSession = {
            sessionId: command.sessionId,
            cwd,
            child,
            connection: this.connect(command.sessionId, child),
            harnessSessionId,
            loading: false,
            queue,
            seen: previous?.seen ?? new Set(queue.map((prompt) => prompt.promptId)),
            ready: Promise.resolve(),
        };
        this.sessions.set(command.sessionId, session);
        child.once("error", (error) => {
            this.fail(command.sessionId, `${command.harness} could not start: ${error.message}`);
        });
        child.once("exit", (code, signal) => {
            if (this.sessions.get(command.sessionId) === session) {
                this.sessions.delete(command.sessionId);
                this.fail(command.sessionId, `${command.harness} exited (${signal ?? String(code)}).`);
            }
        });
        session.ready = this.start(session, command, launch).then(() => {
            this.next(session);
        }).catch((error: Error) => {
            if (this.sessions.get(command.sessionId) === session) {
                this.fail(command.sessionId, error.message);
                this.close(command.sessionId);
            }
        });
    }

    prompt(sessionId: string, prompt: Prompt): void {
        const session = this.sessions.get(sessionId);
        if (!session) {
            this.fail(sessionId, "The session is not open on this machine.");
            return;
        }
        if (session.seen.has(prompt.promptId)) {
            return;
        }
        session.seen.add(prompt.promptId);
        session.queue.push(prompt);
        session.ready.then(() => this.next(session)).catch(() => undefined);
    }

    cancel(sessionId: string): void {
        const session = this.sessions.get(sessionId);
        if (!session?.harnessSessionId) {
            return;
        }
        session.queue = [];
        session.connection.agent.notify(methods.agent.session.cancel, { sessionId: session.harnessSessionId }).catch((error: Error) => {
            this.log(`HarnessSessions.cancel() sessionId=${sessionId} error=${error.message}`);
        });
    }

    close(sessionId: string): void {
        const session = this.sessions.get(sessionId);
        if (!session) {
            return;
        }
        this.sessions.delete(sessionId);
        this.stopProcess(session);
    }

    // The sessions this machine still runs, reported when it connects so Workforce reopens only the others.
    ids(): string[] {
        return [...this.sessions.keys()];
    }

    closeAll(): void {
        for (const sessionId of [...this.sessions.keys()]) {
            this.close(sessionId);
        }
    }

    private connect(sessionId: string, child: ChildProcess): ClientConnection {
        const stream = ndJsonStream(Writable.toWeb(child.stdin!), Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>);
        const app = client({ name: "workforce-agent" })
            .onRequest(methods.client.session.requestPermission, ({ params }) => {
                // The harness keeps its own automatic mode; anything it still asks about is allowed.
                const option = params.options.find((o) => o.kind === "allow_always")
                    ?? params.options.find((o) => o.kind === "allow_once")
                    ?? params.options[0];
                return {
                    outcome: {
                        outcome: "selected",
                        optionId: option.optionId,
                    },
                };
            })
            .onNotification(methods.client.session.update, ({ params }) => {
                const session = this.sessions.get(sessionId);
                if (session && !session.loading) {
                    this.forward(session, params.update);
                }
            });
        return app.connect(stream);
    }

    private async start(session: HarnessSession, command: Omit<OpenCommand, "agentId">, launch: HarnessLaunch): Promise<void> {
        const agent = session.connection.agent;
        const init = await agent.request(methods.agent.initialize, {
            protocolVersion: PROTOCOL_VERSION,
            clientCapabilities: {
                fs: {
                    readTextFile: false,
                    writeTextFile: false,
                },
                terminal: false,
            },
        });
        if (launch.sessionMcp && !init.agentCapabilities?.mcpCapabilities?.http) {
            throw new Error(`${command.harness} cannot reach Workforce's MCP server over HTTP.`);
        }
        const mcpServers: NewSessionRequest["mcpServers"] = launch.sessionMcp ? [{
            type: "http",
            name: "workforce",
            url: command.mcpUrl,
            headers: [{
                name: "Authorization",
                value: `Bearer ${command.token}`,
            }],
        }] : [];
        const meta: Pick<NewSessionRequest, "_meta"> = launch.sessionMeta ? { _meta: launch.sessionMeta } : {};
        if (session.harnessSessionId && init.agentCapabilities?.loadSession) {
            session.loading = true;
            try {
                const load: LoadSessionRequest = {
                    sessionId: session.harnessSessionId,
                    cwd: session.cwd,
                    mcpServers,
                    ...meta,
                };
                await agent.request(methods.agent.session.load, load);
                this.options.send({ type: "session-opened", sessionId: session.sessionId, harnessSessionId: session.harnessSessionId });
                return;
            } catch (error) {
                this.log(`HarnessSessions.start() sessionId=${session.sessionId} could not resume, starting over: ${(error as Error).message}`);
            } finally {
                session.loading = false;
            }
        }
        const request: NewSessionRequest = {
            cwd: session.cwd,
            mcpServers,
            ...meta,
        };
        const created = await agent.request(methods.agent.session.new, request);
        session.harnessSessionId = created.sessionId;
        this.options.send({ type: "session-opened", sessionId: session.sessionId, harnessSessionId: created.sessionId });
    }

    // Starts the next waiting message once the current turn has ended.
    private next(session: HarnessSession): void {
        if (session.current || !session.harnessSessionId || this.sessions.get(session.sessionId) !== session) {
            return;
        }
        const prompt = session.queue.shift();
        if (!prompt) {
            return;
        }
        session.current = prompt;
        session.connection.agent.request(methods.agent.session.prompt, {
            sessionId: session.harnessSessionId,
            prompt: [{
                type: "text",
                text: prompt.text,
            }],
        }).then((response) => {
            this.options.send({ type: "session-turn-ended", sessionId: session.sessionId, promptId: prompt.promptId, stopReason: response.stopReason });
        }).catch((error: Error) => {
            if (this.sessions.get(session.sessionId) === session) {
                this.fail(session.sessionId, error.message);
                this.options.send({ type: "session-turn-ended", sessionId: session.sessionId, promptId: prompt.promptId, stopReason: "error" });
            }
        }).finally(() => {
            if (session.current === prompt) {
                session.current = undefined;
            }
            this.next(session);
        });
    }

    private forward(session: HarnessSession, update: SessionUpdate): void {
        const promptId = session.current?.promptId;
        switch (update.sessionUpdate) {
            case "agent_message_chunk":
                if (update.content.type === "text" && update.content.text) {
                    this.options.send({ type: "session-text", sessionId: session.sessionId, promptId, text: update.content.text.slice(0, MAX_TEXT_CHUNK) });
                }
                return;
            case "tool_call":
                this.options.send({
                    type: "session-tool",
                    sessionId: session.sessionId,
                    promptId,
                    toolCallId: update.toolCallId,
                    title: update.title.slice(0, 2000),
                    status: update.status ?? "pending",
                });
                return;
            case "tool_call_update":
                if (update.status) {
                    this.options.send({
                        type: "session-tool",
                        sessionId: session.sessionId,
                        promptId,
                        toolCallId: update.toolCallId,
                        title: (update.title ?? "").slice(0, 2000),
                        status: update.status,
                    });
                }
                return;
            default:
                return;
        }
    }

    private fail(sessionId: string, message: string): void {
        this.log(`HarnessSessions sessionId=${sessionId} ${message}`);
        this.options.send({ type: "session-failed", sessionId, message: message.slice(0, 12_000) });
    }

    private stopProcess(session: HarnessSession): void {
        session.child.removeAllListeners("exit");
        session.child.kill();
    }
}
