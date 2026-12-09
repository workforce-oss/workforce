import pty from "@lydell/node-pty";
import serializer, { SerializeAddon } from "@xterm/addon-serialize";
import headless, { Terminal } from "@xterm/headless";
import { CodingProvider } from "workforce-core/model";
import { ModelOptions, ProviderCommand, ProviderHelper } from "./provider.js";

const MAX_SESSIONS = 8;
const MAX_PROMPT_LENGTH = 12000;
const MAX_INPUT_LENGTH = 32768;
const OUTPUT_CHUNK_LENGTH = 16384;
const SCROLLBACK_LINES = 200;
const sessionId = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

/**
 * The part of a node-pty process the sessions use.
 */
export interface TerminalProcess {
    write(data: string): void;
    resize(cols: number, rows: number): void;
    kill(): void;
    onData(listener: (data: string) => void): unknown;
    onExit(listener: (event: { exitCode: number }) => void): unknown;
}

export type SpawnTerminal = (
    file: string,
    args: string[],
    options: { cwd: string; env: Record<string, string | undefined>; name: string; cols: number; rows: number }
) => TerminalProcess;

// A payload from Excelsior's terminal; validated field by field.
export interface TerminalMessage {
    type?: unknown;
    id?: unknown;
    provider?: unknown;
    model?: unknown;
    prompt?: unknown;
    data?: unknown;
    cols?: unknown;
    rows?: unknown;
}

export interface TerminalSession {
    id: string;
    provider: CodingProvider;
    model?: string;
    started: string;
    process: TerminalProcess;
    screen: Terminal;
    snapshot: SerializeAddon;
    peerId: string | null;
}

/**
 * Interactive provider terminals on this machine. Each session belongs to at
 * most one browser at a time and keeps running while no browser is attached.
 */
export class Sessions {
    readonly sessions = new Map<string, TerminalSession>();
    private catalog?: Promise<ModelOptions>;

    constructor(
        private readonly workspace: string,
        private readonly send: (peerId: string, payload: Record<string, unknown>) => void,
        private readonly spawn: SpawnTerminal = pty.spawn as SpawnTerminal,
        private readonly resolveProvider: (provider: unknown) => ProviderCommand = (provider) => ProviderHelper.command(provider)
    ) {}

    handle(peerId: string, message: TerminalMessage): void {
        try {
            this.dispatch(peerId, message);
        } catch (error) {
            this.send(peerId, {
                type: "error",
                message: (error as Error).message,
            });
        }
    }

    /**
     * Detaches every session from one browser, or from all browsers.
     */
    detach(peerId?: string): void {
        for (const session of this.sessions.values()) {
            if (peerId === undefined || session.peerId === peerId) {
                session.peerId = null;
            }
        }
    }

    close(): void {
        this.detach();
        for (const session of this.sessions.values()) {
            session.process.kill();
        }
    }

    private dispatch(peerId: string, message: TerminalMessage): void {
        const { type, id } = message;
        if (type === "models") {
            this.catalog ??= ProviderHelper.modelOptions();
            this.catalog.then((options) => {
                this.send(peerId, {
                    type: "models",
                    options,
                });
            }).catch(() => undefined);
            return;
        }
        if (type === "list") {
            const sessions = [...this.sessions.values()].map((session) => ({
                id: session.id,
                provider: session.provider,
                model: session.model,
                started: session.started,
            }));
            this.send(peerId, {
                type: "sessions",
                workspace: this.workspace,
                modelSelection: true,
                sessions,
            });
            return;
        }
        if (type === "detach") {
            this.detach(peerId);
            return;
        }
        if (typeof id !== "string" || !sessionId.test(id)) {
            throw new Error("Invalid session ID.");
        }
        if (type === "start" && !this.sessions.has(id)) {
            this.start(id, message);
        }
        const session = this.sessions.get(id);
        if (!session) {
            throw new Error("Session has ended.");
        }
        if (type === "start" || type === "attach") {
            const { cols, rows } = this.size(message);
            this.detach(peerId);
            if (session.peerId) {
                this.send(session.peerId, {
                    type: "detached",
                    id,
                });
            }
            session.peerId = peerId;
            session.screen.resize(cols, rows);
            session.process.resize(cols, rows);
            this.send(peerId, {
                type: "attached",
                id,
                provider: session.provider,
            });
            this.output(session, session.snapshot.serialize({ scrollback: SCROLLBACK_LINES }));
            return;
        }
        if (session.peerId !== peerId) {
            throw new Error("Attach to the session first.");
        }
        if (type === "input" && typeof message.data === "string" && message.data.length <= MAX_INPUT_LENGTH) {
            session.process.write(message.data);
        } else if (type === "resize") {
            const { cols, rows } = this.size(message);
            session.screen.resize(cols, rows);
            session.process.resize(cols, rows);
        } else if (type === "stop") {
            session.process.kill();
        } else {
            throw new Error("Unsupported terminal command.");
        }
    }

    private start(id: string, message: TerminalMessage): void {
        const { provider, prompt, model } = message;
        const command = this.resolveProvider(provider);
        if (this.sessions.size >= MAX_SESSIONS) {
            throw new Error("End a session before starting another.");
        }
        if (prompt !== undefined && (typeof prompt !== "string" || prompt.length > MAX_PROMPT_LENGTH || prompt.includes("\0"))) {
            throw new Error("Invalid coding task.");
        }
        const dimensions = this.size(message);
        const env = {
            ...process.env,
            TERM: "xterm-256color",
        };
        const args = [...command.args, ...ProviderHelper.modelArgs(model)];
        if (prompt) {
            args.push("--", prompt);
        }
        const proc = this.spawn(command.file, args, {
            cwd: this.workspace,
            env,
            name: env.TERM,
            ...dimensions,
        });
        const screen = new headless.Terminal({
            ...dimensions,
            allowProposedApi: true,
            scrollback: SCROLLBACK_LINES,
        });
        const snapshot = new serializer.SerializeAddon();
        screen.loadAddon(snapshot);
        const session: TerminalSession = {
            id,
            provider: provider as CodingProvider,
            model: model as string | undefined,
            started: new Date().toISOString(),
            process: proc,
            screen,
            snapshot,
            peerId: null,
        };
        this.sessions.set(id, session);
        // Parse once before forwarding so a reconnect snapshot cannot race pending output.
        proc.onData((data) => {
            screen.write(data, () => this.output(session, data));
        });
        // Answer terminal queries while no browser is attached to answer them.
        screen.onData((data) => {
            if (!session.peerId) {
                proc.write(data);
            }
        });
        proc.onExit(({ exitCode }) => {
            screen.write("", () => {
                if (session.peerId) {
                    this.send(session.peerId, {
                        type: "exit",
                        id,
                        exitCode,
                    });
                }
                this.sessions.delete(id);
                screen.dispose();
            });
        });
    }

    private output(session: TerminalSession, data: string): void {
        if (!session.peerId) {
            return;
        }
        for (let offset = 0; offset < data.length; offset += OUTPUT_CHUNK_LENGTH) {
            this.send(session.peerId, {
                type: "output",
                id: session.id,
                data: data.slice(offset, offset + OUTPUT_CHUNK_LENGTH),
            });
        }
    }

    private size(message: TerminalMessage): { cols: number; rows: number } {
        const { cols, rows } = message;
        if (!Number.isInteger(cols) || !Number.isInteger(rows) ||
            (cols as number) < 2 || (cols as number) > 400 || (rows as number) < 2 || (rows as number) > 160) {
            throw new Error("Invalid terminal dimensions.");
        }
        return {
            cols: cols as number,
            rows: rows as number,
        };
    }
}
