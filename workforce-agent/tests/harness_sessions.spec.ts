import { expect } from "chai";
import { randomUUID } from "crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { setTimeout as delay } from "timers/promises";
import { fileURLToPath } from "url";
import { CodingAgentSessionEvent } from "workforce-core/model";
import { HarnessSessions } from "../src/harness_sessions.js";

const fakeHarness = fileURLToPath(new URL("./helpers/fake_harness.mjs", import.meta.url));

async function until(check: () => boolean): Promise<void> {
    for (let i = 0; i < 300; i++) {
        if (check()) {
            return;
        }
        await delay(10);
    }
    throw new Error("Timed out waiting for the harness session");
}

describe("HarnessSessions", () => {
    let dir: string;
    let log: string;
    let events: CodingAgentSessionEvent[];
    let sessions: HarnessSessions;

    const create = (env: Record<string, string> = {}, launch?: () => never) => new HarnessSessions({
        workspace: dir,
        send: (event) => events.push(event),
        launch: launch ?? (() => ({
            file: process.execPath,
            args: [fakeHarness],
            env: { ...process.env, FAKE_LOG: log, ...env },
            sessionMeta: { claudeCode: { options: { settingSources: [] } } },
            sessionMcp: true,
        })),
        log: () => undefined,
    });

    const calls = async () => (await readFile(log, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
    const open = (sessionId: string, extra: { token?: string; harnessSessionId?: string } = {}) => sessions.open({
        type: "session-open",
        sessionId,
        harness: "claude",
        mcpUrl: "http://workforce.test/workforce-api/worker-sessions/mcp",
        token: extra.token ?? "first-token",
        ...(extra.harnessSessionId ? { harnessSessionId: extra.harnessSessionId } : {}),
    });
    const opened = (sessionId: string) => events.filter((e) => e.type === "session-opened" && e.sessionId === sessionId);

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), "workforce-harness-"));
        log = join(dir, "harness.jsonl");
        await writeFile(log, "");
        events = [];
        sessions = create();
    });

    afterEach(async () => {
        sessions.closeAll();
        await rm(dir, { recursive: true, force: true });
    });

    it("opens a session with only the task's MCP server and relays a turn", async () => {
        const sessionId = randomUUID();
        open(sessionId);
        await until(() => opened(sessionId).length === 1);
        const [created] = await calls();
        expect(created).to.deep.equal({
            method: "session/new",
            cwd: dir,
            mcpServers: [{ type: "http", name: "workforce", url: "http://workforce.test/workforce-api/worker-sessions/mcp", headers: [{ name: "Authorization", value: "Bearer first-token" }] }],
            meta: { claudeCode: { options: { settingSources: [] } } },
        });

        sessions.prompt(sessionId, { promptId: "p1", text: "Ship order 42" });
        await until(() => events.some((e) => e.type === "session-turn-ended"));
        expect(events.slice(1)).to.deep.equal([
            { type: "session-tool", sessionId, promptId: "p1", toolCallId: "t1", title: "workforce: lookup_order", status: "in_progress" },
            { type: "session-tool", sessionId, promptId: "p1", toolCallId: "t1", title: "", status: "completed" },
            { type: "session-text", sessionId, promptId: "p1", text: "echo: Ship order 42" },
            { type: "session-turn-ended", sessionId, promptId: "p1", stopReason: "end_turn" },
        ]);
    });

    it("works in the task's worktree when the machine holds one", async () => {
        const worktree = join(dir, "worktree");
        await mkdir(worktree);
        sessions.closeAll();
        sessions = new HarnessSessions({
            workspace: dir,
            worktree: (workspaceId) => workspaceId === "w1" ? worktree : undefined,
            send: (event) => events.push(event),
            launch: () => ({ file: process.execPath, args: [fakeHarness], env: { ...process.env, FAKE_LOG: log }, sessionMcp: true }),
            log: () => undefined,
        });
        const inWorktree = randomUUID();
        sessions.open({ type: "session-open", sessionId: inWorktree, harness: "codex", mcpUrl: "http://workforce.test/mcp", token: "t", workspaceId: "w1" });
        const unknown = randomUUID();
        sessions.open({ type: "session-open", sessionId: unknown, harness: "codex", mcpUrl: "http://workforce.test/mcp", token: "t", workspaceId: "w2" });
        await until(() => opened(inWorktree).length === 1 && opened(unknown).length === 1);
        const directories = (await calls()).filter((c) => c.method === "session/new").map((c) => c.cwd);
        expect(directories).to.have.members([worktree, dir]);
    });

    it("holds messages that arrive during a turn until it ends", async () => {
        const sessionId = randomUUID();
        open(sessionId);
        sessions.prompt(sessionId, { promptId: "p1", text: "first" });
        sessions.prompt(sessionId, { promptId: "p2", text: "second" });
        await until(() => events.filter((e) => e.type === "session-turn-ended").length === 2);
        const ends = events.filter((e) => e.type === "session-turn-ended").map((e) => e.type === "session-turn-ended" && e.promptId);
        expect(ends).to.deep.equal(["p1", "p2"]);
        const prompts = (await calls()).filter((c) => c.method === "session/prompt").map((c) => c.text);
        expect(prompts).to.deep.equal(["first", "second"]);
    });

    it("answers a message Workforce sends again only once", async () => {
        const sessionId = randomUUID();
        open(sessionId);
        sessions.prompt(sessionId, { promptId: "p1", text: "first" });
        sessions.prompt(sessionId, { promptId: "p1", text: "first" });
        await until(() => events.some((e) => e.type === "session-turn-ended"));
        await delay(100);
        sessions.prompt(sessionId, { promptId: "p1", text: "first" });
        await delay(100);
        expect((await calls()).filter((c) => c.method === "session/prompt")).to.have.length(1);
        expect(events.filter((e) => e.type === "session-turn-ended")).to.have.length(1);
    });

    it("cancels the running turn", async () => {
        const sessionId = randomUUID();
        open(sessionId);
        sessions.prompt(sessionId, { promptId: "p1", text: "slow" });
        await until(() => events.length >= 1);
        await delay(100);
        sessions.cancel(sessionId);
        await until(() => events.some((e) => e.type === "session-turn-ended"));
        expect(events.find((e) => e.type === "session-turn-ended")).to.include({ promptId: "p1", stopReason: "cancelled" });
    });

    it("approves the harness's permission requests", async () => {
        const sessionId = randomUUID();
        open(sessionId);
        sessions.prompt(sessionId, { promptId: "p1", text: "ask" });
        await until(() => events.some((e) => e.type === "session-turn-ended"));
        expect((await calls()).find((c) => c.method === "permission")).to.deep.equal({ method: "permission", outcome: { outcome: "selected", optionId: "yes" } });
    });

    it("reopens with a new token by loading the harness's session, without relaying its history", async () => {
        const sessionId = randomUUID();
        open(sessionId);
        await until(() => opened(sessionId).length === 1);
        const first = opened(sessionId)[0];
        const harnessSessionId = first.type === "session-opened" ? first.harnessSessionId : "";

        open(sessionId, { token: "second-token" });
        await until(() => opened(sessionId).length === 2);
        const load = (await calls()).find((c) => c.method === "session/load");
        expect(load).to.include({ sessionId: harnessSessionId });
        expect(load?.mcpServers).to.deep.equal([{ type: "http", name: "workforce", url: "http://workforce.test/workforce-api/worker-sessions/mcp", headers: [{ name: "Authorization", value: "Bearer second-token" }] }]);
        expect(events.some((e) => e.type === "session-text")).to.equal(false);
        expect(opened(sessionId)[1]).to.include({ harnessSessionId });
    });

    it("reports a harness that cannot reach Workforce over HTTP, or is not installed", async () => {
        sessions = create({ FAKE_NO_HTTP: "1" });
        const sessionId = randomUUID();
        open(sessionId);
        await until(() => events.some((e) => e.type === "session-failed"));
        expect(events[0]).to.deep.include({ type: "session-failed", sessionId, message: "claude cannot reach Workforce's MCP server over HTTP." });

        events = [];
        sessions = create({}, () => {
            throw new Error("Install claude-agent-acp on this machine and add it to PATH.");
        });
        open(sessionId);
        expect(events).to.deep.equal([{ type: "session-failed", sessionId, message: "Install claude-agent-acp on this machine and add it to PATH." }]);
    });

    it("reports a message for a session that is not open here", () => {
        const sessionId = randomUUID();
        sessions.prompt(sessionId, { promptId: "p1", text: "hello" });
        expect(events).to.deep.equal([{ type: "session-failed", sessionId, message: "The session is not open on this machine." }]);
    });
});
