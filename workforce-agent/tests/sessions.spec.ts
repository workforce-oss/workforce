import { expect } from "chai";
import { randomUUID } from "crypto";
import { setTimeout as delay } from "timers/promises";
import { CodingProvider } from "workforce-core/model";
import { Sessions, SpawnTerminal } from "../src/sessions.js";

interface SentMessage {
    peerId: string;
    type?: unknown;
    data?: unknown;
    exitCode?: unknown;
    message?: unknown;
}

describe("Sessions", () => {
    const providers: CodingProvider[] = ["claude", "codex"];
    for (const provider of providers) {
        it(`launches ${provider} in the workspace and reattaches to the same process`, async () => {
            const events: SentMessage[] = [];
            const writes: string[] = [];
            const starts: { file: string; args: string[]; cwd: string }[] = [];
            let output: (data: string) => void = () => undefined;
            let exited: (event: { exitCode: number }) => void = () => undefined;
            let killed = false;
            const spawn: SpawnTerminal = (file, args, options) => {
                starts.push({ file, args, cwd: options.cwd });
                return {
                    write: (data) => {
                        writes.push(data);
                    },
                    resize: () => undefined,
                    kill: () => {
                        killed = true;
                        exited({ exitCode: 0 });
                    },
                    onData: (listener) => {
                        output = listener;
                    },
                    onExit: (listener) => {
                        exited = listener;
                    },
                };
            };
            const sessions = new Sessions("/work", (peerId, payload) => events.push({ peerId, ...payload }), spawn, (name) => ({
                file: `/bin/${String(name)}`,
                args: [],
            }));
            const id = randomUUID();
            const start = { type: "start", provider, model: "test-model", id, cols: 80, rows: 24, prompt: "--version", cwd: "/unexpected" };
            sessions.handle("first", start);
            sessions.handle("first", start);
            expect(starts).to.deep.equal([{ file: `/bin/${provider}`, args: ["--model", "test-model", "--", "--version"], cwd: "/work" }]);

            sessions.handle("first", { type: "input", id, data: "continue\r" });
            sessions.handle("other", { type: "input", id, data: "invalid" });
            expect(writes).to.deep.equal(["continue\r"]);
            expect(events.some((e) => e.peerId === "other" && e.type === "error")).to.equal(true);

            sessions.detach();
            output("progress while detached");
            await delay(20);
            sessions.handle("second", { ...start, type: "attach" });
            expect(events.some((e) => e.peerId === "second" && e.type === "output" && String(e.data).includes("progress while detached"))).to.equal(true);

            sessions.handle("second", { type: "stop", id });
            await delay(20);
            expect(killed).to.equal(true);
            expect(sessions.sessions.size).to.equal(0);
            expect(events.some((e) => e.peerId === "second" && e.type === "exit" && e.exitCode === 0)).to.equal(true);
        });
    }

    it("detaches a departed browser so another can attach", () => {
        const events: SentMessage[] = [];
        const spawn: SpawnTerminal = () => ({
            write: () => undefined,
            resize: () => undefined,
            kill: () => undefined,
            onData: () => undefined,
            onExit: () => undefined,
        });
        const sessions = new Sessions("/work", (peerId, payload) => events.push({ peerId, ...payload }), spawn, () => ({ file: "codex", args: [] }));
        const id = randomUUID();
        sessions.handle("first", { type: "start", provider: "codex", id, cols: 80, rows: 24 });
        sessions.handle("first", { type: "detach" });
        expect(sessions.sessions.get(id)?.peerId).to.equal(null);
        sessions.handle("first", { type: "input", id, data: "x" });
        expect(events.at(-1)?.message).to.match(/Attach/);
    });

    it("rejects unrecognized programs and invalid terminal dimensions before spawning", () => {
        const events: SentMessage[] = [];
        const spawn: SpawnTerminal = () => {
            throw new Error("unexpected process");
        };
        const sessions = new Sessions("/work", (peerId, payload) => events.push({ peerId, ...payload }), spawn, () => ({ file: "codex", args: [] }));
        sessions.handle("browser", { type: "start", provider: "codex", id: randomUUID(), rows: 100000, cols: 0 });
        expect(events[0].message).to.match(/dimensions/);
        sessions.handle("browser", { type: "start", provider: "codex", id: "not-a-uuid", rows: 24, cols: 80 });
        expect(events[1].message).to.match(/session ID/);
    });

    it("refuses a ninth session", () => {
        const events: SentMessage[] = [];
        const spawn: SpawnTerminal = () => ({
            write: () => undefined,
            resize: () => undefined,
            kill: () => undefined,
            onData: () => undefined,
            onExit: () => undefined,
        });
        const sessions = new Sessions("/work", (peerId, payload) => events.push({ peerId, ...payload }), spawn, () => ({ file: "codex", args: [] }));
        for (let i = 0; i < 9; i++) {
            sessions.handle("browser", { type: "start", provider: "codex", id: randomUUID(), cols: 80, rows: 24 });
        }
        expect(sessions.sessions.size).to.equal(8);
        expect(events.at(-1)?.message).to.match(/End a session/);
    });
});
