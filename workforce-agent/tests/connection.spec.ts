import { expect } from "chai";
import { randomUUID } from "crypto";
import { AddressInfo } from "net";
import { setTimeout as delay } from "timers/promises";
import WebSocket, { WebSocketServer } from "ws";
import { AgentConnection } from "../src/connection.js";
import { CodingRunner } from "../src/runner.js";
import { Sessions } from "../src/sessions.js";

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

    function connect(runner: RunnerStub, onRejected: () => void = () => undefined): AgentConnection {
        const sessions = new Sessions("/work", (peerId, payload) => connection?.send(peerId, payload), () => {
            throw new Error("unexpected process");
        });
        connection = new AgentConnection({
            server: url,
            token: "device-token",
            workspace: "/work",
            sessions,
            runner: runner as unknown as CodingRunner,
            onRejected,
            log: () => undefined,
        });
        connection.connect();
        return connection;
    }

    it("authenticates with the device token, then relays terminal traffic and run notices", async () => {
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

        sockets[0].send(JSON.stringify({ type: "run-available" }));
        await until(() => runner.wakes === 1);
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
