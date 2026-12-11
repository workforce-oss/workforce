import { expect } from "chai";
import { randomUUID } from "crypto";
import { AddressInfo } from "net";
import { setTimeout as delay } from "timers/promises";
import WebSocket, { WebSocketServer } from "ws";
import { AgentConnection } from "../src/connection.js";
import { Sessions } from "../src/sessions.js";
import { TurnRunner } from "../src/turn_runner.js";
import { HarnessSessions } from "../src/harness_sessions.js";
import { Worktrees } from "../src/worktrees.js";
import { Checks } from "../src/checks.js";

async function until(check: () => boolean): Promise<void> {
    for (let i = 0; i < 200; i++) {
        if (check()) {
            return;
        }
        await delay(10);
    }
    throw new Error("Timed out waiting for the connection");
}

class RunnerStub {
    connections: string[] = [];
    wakes = 0;
    disconnects = 0;

    connected(connectionId: string): void {
        this.connections.push(connectionId);
    }

    disconnected(): void {
        this.disconnects++;
    }

    wake(): void {
        this.wakes++;
    }
}

class TurnsStub extends RunnerStub {
    cancelled: string[] = [];

    cancel(turnId: string): void {
        this.cancelled.push(turnId);
    }
}

describe("AgentConnection", () => {
    let server: WebSocketServer;
    let url: string;
    let sockets: WebSocket[];
    let received: unknown[];
    let accept: (ws: WebSocket, token: string) => void;
    let connection: AgentConnection | undefined;

    beforeEach(async () => {
        sockets = [];
        received = [];
        server = new WebSocketServer({ port: 0, path: "/workforce-api/coding-agent/connect" });
        await new Promise((resolve) => server.once("listening", resolve));
        url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/workforce-api`;
        server.on("connection", (ws) => {
            sockets.push(ws);
            ws.once("message", (raw) => {
                const { token } = JSON.parse(raw.toString()) as { token: string };
                ws.on("message", (message) => received.push(JSON.parse(message.toString())));
                accept(ws, token);
            });
        });
    });

    afterEach(async () => {
        connection?.close();
        connection = undefined;
        await new Promise((resolve) => server.close(resolve));
    });

    function connect(runner: RunnerStub, onRejected: () => void = () => undefined, turns?: TurnsStub, harnessSessions?: { handle: (command: unknown) => void; ids: () => string[] }): AgentConnection {
        const sessions = new Sessions("/work", (peerId, payload) => connection?.send(peerId, payload), () => {
            throw new Error("unexpected process");
        });
        connection = new AgentConnection({
            server: url,
            token: "device-token",
            workspace: "/work",
            sessions,
            // A stub with the turn runner's connection hooks.
            turns: (turns ?? runner) as unknown as TurnRunner,
            harnessSessions: harnessSessions as unknown as HarnessSessions | undefined,
            onRejected,
            log: () => undefined,
        });
        connection.connect();
        return connection;
    }

    it("authenticates with the device token, then relays terminal traffic", async () => {
        const connectionId = randomUUID();
        let token = "";
        accept = (ws, value) => {
            token = value;
            ws.send(JSON.stringify({ success: true, message: "Auth successful", connectionId }));
        };
        const runner = new RunnerStub();
        connect(runner);
        await until(() => runner.connections.length === 1);
        expect(token).to.equal("device-token");
        expect(runner.connections).to.deep.equal([connectionId]);

        const peerId = randomUUID();
        sockets[0].send(JSON.stringify({ peerId, payload: { type: "list" } }));
        await until(() => received.length === 1);
        expect(received[0]).to.deep.equal({
            peerId,
            payload: {
                type: "sessions",
                workspace: "/work",
                modelSelection: true,
                sessions: [],
            },
        });

    });

    it("passes turn notices to the turn runner", async () => {
        const connectionId = randomUUID();
        accept = (ws) => {
            ws.send(JSON.stringify({ success: true, message: "Auth successful", connectionId }));
        };
        const runner = new RunnerStub();
        const turns = new TurnsStub();
        connect(runner, () => undefined, turns);
        await until(() => turns.connections.length === 1);
        expect(turns.connections).to.deep.equal([connectionId]);

        sockets[0].send(JSON.stringify({ type: "turn-available" }));
        await until(() => turns.wakes === 1);
        sockets[0].send(JSON.stringify({ type: "turn-cancelled", turnId: "turn" }));
        await until(() => turns.cancelled.length === 1);
        expect(turns.cancelled).to.deep.equal(["turn"]);
        expect(runner.wakes).to.equal(0);

        sockets[0].terminate();
        await until(() => turns.disconnects === 1);
    });

    it("passes session commands to the harness sessions and sends their events", async () => {
        accept = (ws) => {
            ws.send(JSON.stringify({ success: true, message: "Auth successful", connectionId: randomUUID() }));
        };
        const commands: unknown[] = [];
        const runner = new RunnerStub();
        const held = randomUUID();
        const agent = connect(runner, () => undefined, undefined, { handle: (command) => commands.push(command), ids: () => [held] });
        await until(() => runner.connections.length === 1);
        await until(() => received.length === 1);
        expect(received.shift()).to.deep.equal({ type: "sessions-held", sessionIds: [held] });
        const sessionId = randomUUID();
        sockets[0].send(JSON.stringify({ type: "session-prompt", sessionId, promptId: "p1", text: "hello" }));
        await until(() => commands.length === 1);
        expect(commands[0]).to.deep.equal({ type: "session-prompt", sessionId, promptId: "p1", text: "hello" });

        agent.sendSessionEvent({ type: "session-text", sessionId, promptId: "p1", text: "hi" });
        await until(() => received.length === 1);
        expect(received[0]).to.deep.equal({ type: "session-text", sessionId, promptId: "p1", text: "hi" });
    });

    it("holds session events while disconnected and sends them before the sessions it holds", async () => {
        accept = (ws) => {
            ws.send(JSON.stringify({ success: true, message: "Auth successful", connectionId: randomUUID() }));
        };
        const runner = new RunnerStub();
        const held = randomUUID();
        const agent = connect(runner, () => undefined, undefined, { handle: () => undefined, ids: () => [held] });
        await until(() => received.length === 1);
        received.length = 0;

        sockets[0].terminate();
        await until(() => runner.disconnects === 1);
        agent.sendSessionEvent({ type: "session-text", sessionId: held, promptId: "p1", text: "while away" });
        agent.sendSessionEvent({ type: "session-turn-ended", sessionId: held, promptId: "p1", stopReason: "end_turn" });

        await until(() => received.length === 3);
        expect(received).to.deep.equal([
            { type: "session-text", sessionId: held, promptId: "p1", text: "while away" },
            { type: "session-turn-ended", sessionId: held, promptId: "p1", stopReason: "end_turn" },
            { type: "sessions-held", sessionIds: [held] },
        ]);
    });

    it("reports the machine's repositories on connecting and when they change", async () => {
        accept = (ws) => {
            ws.send(JSON.stringify({ success: true, message: "Auth successful", connectionId: randomUUID() }));
        };
        let repositories = [{ repository: "github.com/acme/app", buildProfiles: ["test"] }];
        const sessions = new Sessions("/work", () => undefined, () => {
            throw new Error("unexpected process");
        });
        connection = new AgentConnection({
            server: url,
            token: "device-token",
            workspace: "/work",
            sessions,
            repositories: () => repositories,
            onRejected: () => undefined,
            log: () => undefined,
        });
        connection.reportRepositories();
        connection.connect();
        await until(() => received.length === 1);
        expect(received.shift()).to.deep.equal({ type: "repositories", repositories });

        repositories = [];
        connection.reportRepositories();
        await until(() => received.length === 1);
        expect(received.shift()).to.deep.equal({ type: "repositories", repositories: [] });
    });

    it("reports its worktrees before its sessions, and passes workspace commands on", async () => {
        accept = (ws) => {
            ws.send(JSON.stringify({ success: true, message: "Auth successful", connectionId: randomUUID() }));
        };
        const handled: unknown[] = [];
        const sessions = new Sessions("/work", () => undefined, () => {
            throw new Error("unexpected process");
        });
        connection = new AgentConnection({
            server: url,
            token: "device-token",
            workspace: "/work",
            sessions,
            harnessSessions: { handle: () => undefined, ids: () => ["s1"] } as unknown as HarnessSessions,
            worktrees: { held: () => ["w1"], handle: (command: unknown) => handled.push(command) } as unknown as Worktrees,
            onRejected: () => undefined,
            log: () => undefined,
        });
        connection.sendSessionEvent({ type: "workspace-closed", workspaceId: "w0", requestId: "r0" });
        connection.connect();
        await until(() => received.length === 3);
        expect(received).to.deep.equal([
            { type: "workspace-closed", workspaceId: "w0", requestId: "r0" },
            { type: "workspaces-held", workspaceIds: ["w1"] },
            { type: "sessions-held", sessionIds: ["s1"] },
        ]);
        sockets[0].send(JSON.stringify({ type: "workspace-open", workspaceId: "w2", requestId: "r1", repository: "github.com/acme/app", baseBranch: "main" }));
        await until(() => handled.length === 1);
        expect(handled[0]).to.include({ type: "workspace-open", workspaceId: "w2" });
    });

    it("reports finished check runs before the runs it holds, after its repositories, and passes check commands on", async () => {
        accept = (ws) => {
            ws.send(JSON.stringify({ success: true, message: "Auth successful", connectionId: randomUUID() }));
        };
        const handled: unknown[] = [];
        const sessions = new Sessions("/work", () => undefined, () => {
            throw new Error("unexpected process");
        });
        connection = new AgentConnection({
            server: url,
            token: "device-token",
            workspace: "/work",
            sessions,
            checks: { held: () => ["c2"], handle: (command: unknown) => handled.push(command) } as unknown as Checks,
            repositories: () => [],
            onRejected: () => undefined,
            log: () => undefined,
        });
        // A run that finished while the server was restarting.
        connection.sendSessionEvent({ type: "check-finished", checkRunId: "c1", exitCode: 0, output: "deployed" });
        connection.connect();
        await until(() => received.length === 3);
        expect(received).to.deep.equal([
            { type: "repositories", repositories: [] },
            { type: "check-finished", checkRunId: "c1", exitCode: 0, output: "deployed" },
            { type: "checks-held", checkRunIds: ["c2"] },
        ]);
        received.length = 0;
        // A change to the repositories says again what it holds, since it may take other runs now.
        connection.reportRepositories();
        await until(() => received.length === 2);
        expect(received[1]).to.deep.equal({ type: "checks-held", checkRunIds: ["c2"] });
        sockets[0].send(JSON.stringify({ type: "check-run", checkRunId: "c3", repository: "github.com/acme/app", branch: "main", commit: "a".repeat(40), trigger: "push", profile: "test", timeoutMs: 1000 }));
        sockets[0].send(JSON.stringify({ type: "check-cancel", checkRunId: "c3" }));
        await until(() => handled.length === 2);
        expect(handled[0]).to.include({ type: "check-run", checkRunId: "c3" });
        expect(handled[1]).to.deep.equal({ type: "check-cancel", checkRunId: "c3" });
    });

    it("reconnects after the server refuses a second connection", async () => {
        let attempts = 0;
        accept = (ws) => {
            attempts++;
            if (attempts === 1) {
                ws.send(JSON.stringify({ success: false, message: "Machine already connected" }));
                ws.close(1013, "Machine already connected");
                return;
            }
            ws.send(JSON.stringify({ success: true, message: "Auth successful", connectionId: randomUUID() }));
        };
        const runner = new RunnerStub();
        connect(runner);
        await until(() => runner.connections.length === 1);
        expect(attempts).to.equal(2);
        expect(runner.disconnects).to.equal(1);
    });

    it("stops when the registration is revoked", async () => {
        accept = (ws) => {
            ws.send(JSON.stringify({ success: false, message: "Invalid auth token" }));
            ws.close(1008, "Invalid auth token");
        };
        let rejected = false;
        connect(new RunnerStub(), () => {
            rejected = true;
        });
        await until(() => rejected);
        await delay(1200);
        expect(sockets).to.have.length(1);
    });
});
