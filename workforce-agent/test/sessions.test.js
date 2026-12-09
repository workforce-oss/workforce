import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Sessions } from "../src/sessions.js";
import { providerCommand } from "../src/provider.js";

test("both providers launch in the configured workspace and reattach to the same process", async () => {
    for (const provider of ["claude", "codex"]) {
        const events = [], writes = [], starts = [];
        let output, exited, killed = false;
        const manager = new Sessions("/work", (peer, msg) => events.push({ peer, ...msg }), (file, args, opts) => {
            starts.push({ file, args, cwd: opts.cwd });
            return { write: data => writes.push(data), resize() {}, kill() { killed = true; exited({ exitCode: 0 }); },
                onData(fn) { output = fn; }, onExit(fn) { exited = fn; } };
        }, name => ({ file: "/bin/" + name, args: [] }));
        const id = randomUUID();
        const start = { type: "start", provider, model: "test-model", id, cols: 80, rows: 24, prompt: "--version", cwd: "/unexpected" };
        manager.handle("first", start);
        manager.handle("first", start);
        assert.deepEqual(starts, [{ file: "/bin/" + provider, args: ["--model", "test-model", "--", "--version"], cwd: "/work" }]);
        manager.handle("first", { type: "input", id, data: "continue\r" });
        manager.handle("other", { type: "input", id, data: "invalid" });
        assert.deepEqual(writes, ["continue\r"]);
        manager.detach();
        output("progress while detached");
        await delay(20);
        manager.handle("second", { ...start, type: "attach" });
        assert(events.some(e => e.peer === "second" && e.type === "output" && e.data.includes("progress while detached")));
        manager.handle("second", { type: "stop", id });
        await delay(20);
        assert(killed);
        assert.equal(manager.sessions.size, 0);
        assert(events.some(e => e.peer === "second" && e.type === "exit" && e.exitCode === 0));
    }
});

test("rejects unrecognized programs and invalid terminal dimensions before spawning", () => {
    assert.throws(() => providerCommand("bash"), /Choose/);
    const events = [];
    const manager = new Sessions("/work", (_, msg) => events.push(msg), () => assert.fail("unexpected process"), () => ({ file: "codex", args: [] }));
    manager.handle("browser", { type: "start", provider: "codex", id: randomUUID(), rows: 100000, cols: 0 });
    assert.match(events[0].message, /dimensions/);
});
