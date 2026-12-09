import pty from "@lydell/node-pty";
import headless from "@xterm/headless";
import serializer from "@xterm/addon-serialize";

import { modelArgs, modelOptions, providerCommand } from "./provider.js";
const validId = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
function size(message) {
    const { cols, rows } = message;
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || cols > 400 || rows < 2 || rows > 160) {
        throw new Error("Invalid terminal dimensions.");
    }
    return { cols, rows };
}

export class Sessions {
    sessions = new Map();
    constructor(workspace, send, spawn = pty.spawn, resolveProvider = providerCommand) {
        this.workspace = workspace;
        this.send = send;
        this.spawn = spawn;
        this.resolveProvider = resolveProvider;
    }

    handle(peer, message) {
        try {
            const { type, id } = message;
            if (type === "models") {
                this.catalog ??= modelOptions();
                this.catalog.then(options => this.send(peer, {type: "models", options}));
                return;
            }
            if (type === "list") {
                const sessions = [...this.sessions.values()].map(({ id, provider, model, started }) => ({ id, provider, model, started }));
                this.send(peer, { type: "sessions", workspace: this.workspace, modelSelection: true, sessions });
                return;
            }
            if (type === "detach") { this.detach(peer); return; }
            if (!validId.test(id)) throw new Error("Invalid session ID.");
            if (type === "start" && !this.sessions.has(id)) this.start(message);
            const session = this.sessions.get(id);
            if (!session) throw new Error("Session has ended.");
            if (type === "start" || type === "attach") {
                const { cols, rows } = size(message);
                this.detach(peer);
                if (session.peer) this.send(session.peer, { type: "detached", id });
                session.peer = peer;
                session.screen.resize(cols, rows);
                session.process.resize(cols, rows);
                this.send(peer, { type: "attached", id, provider: session.provider });
                this.output(session, session.snapshot.serialize({ scrollback: 200 }));
                return;
            }
            if (session.peer !== peer) throw new Error("Attach to the session first.");
            if (type === "input" && typeof message.data === "string" && message.data.length <= 32768) {
                session.process.write(message.data);
            } else if (type === "resize") {
                const { cols, rows } = size(message);
                session.screen.resize(cols, rows);
                session.process.resize(cols, rows);
            } else if (type === "stop") {
                session.process.kill();
            } else throw new Error("Unsupported terminal command.");
        } catch (error) { this.send(peer, { type: "error", message: error.message }); }
    }

    start(message) {
        const { id, provider, prompt } = message;
        const command = this.resolveProvider(provider);
        if (this.sessions.size >= 8) throw new Error("End a session before starting another.");
        if (prompt !== undefined && (typeof prompt !== "string" || prompt.length > 12000 || prompt.includes("\0"))) {
            throw new Error("Invalid coding task.");
        }
        const dimensions = size(message);
        const env = { ...process.env, TERM: "xterm-256color" };
        const args = [...command.args, ...modelArgs(message.model)];
        if (prompt) args.push("--", prompt);
        const proc = this.spawn(command.file, args, { cwd: this.workspace, env, name: env.TERM, ...dimensions });
        const screen = new headless.Terminal({ ...dimensions, allowProposedApi: true, scrollback: 200 });
        const snapshot = new serializer.SerializeAddon();
        screen.loadAddon(snapshot);
        const session = { id, provider, model: message.model, started: new Date().toISOString(), process: proc, screen, snapshot, peer: null };
        this.sessions.set(id, session);
        // Parse once before forwarding so a reconnect snapshot cannot race pending output.
        proc.onData(data => screen.write(data, () => this.output(session, data)));
        screen.onData(data => { if (!session.peer) proc.write(data); });
        proc.onExit(({ exitCode }) => screen.write("", () => {
            if (session.peer) this.send(session.peer, { type: "exit", id, exitCode });
            this.sessions.delete(id);
            screen.dispose();
        }));
    }

    output(session, data) {
        if (!session.peer) return;
        for (let offset = 0; offset < data.length; offset += 16384) {
            this.send(session.peer, { type: "output", id: session.id, data: data.slice(offset, offset + 16384) });
        }
    }
    detach(peer) {
        for (const session of this.sessions.values()) {
            if (peer === undefined || session.peer === peer) session.peer = null;
        }
    }
    close() {
        this.detach();
        for (const session of this.sessions.values()) session.process.kill();
    }
}
