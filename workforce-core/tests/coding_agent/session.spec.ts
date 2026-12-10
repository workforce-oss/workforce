import { expect } from "chai";
import { randomUUID } from "crypto";
import { Subscription } from "rxjs";
import { Sequelize } from "sequelize-typescript";
import { CodingAgentBroker } from "../../src/coding_agent/broker.js";
import { CodingAgentDb } from "../../src/coding_agent/db.coding_agent.js";
import { CodingAgentSessionCommand, CodingAgentSessionEventEnvelope } from "../../src/coding_agent/model.js";
import { CodingAgentRelay } from "../../src/coding_agent/relay.js";
import { TaskExecutionDb } from "../../src/objects/task/db.task_execution.js";
import { WorkerSessionDb } from "../../src/objects/worker/db.worker_session.js";
import { WorkerSessionManager } from "../../src/objects/worker/session_manager.js";
import { createBasicFlow, createBasicTask, createBasicWorker, createOrg, createTaskExecution, createUser, newDb } from "../helpers/db.js";

describe("Harness sessions on machines", () => {
    let sequelize: Sequelize;
    let machine: CodingAgentDb;
    let other: CodingAgentDb;
    let session: WorkerSessionDb;
    let commands: CodingAgentSessionCommand[];
    let events: CodingAgentSessionEventEnvelope[];
    const subscriptions: Subscription[] = [];

    before(() => {
        sequelize = newDb();
    });

    beforeEach(async () => {
        await sequelize.sync({ force: true });
        const orgId = randomUUID();
        const userId = randomUUID();
        await createOrg(orgId);
        await createUser(userId, orgId);
        machine = await CodingAgentDb.create({ orgId, userId, name: "Laptop", secretDigest: randomUUID() });
        other = await CodingAgentDb.create({ orgId, userId, name: "Desktop", secretDigest: randomUUID() });
        const flow = await createBasicFlow(orgId);
        const task = await createBasicTask(orgId, flow.id);
        const execution = await createTaskExecution(orgId, task.id);
        const worker = await createBasicWorker(orgId);
        session = await WorkerSessionDb.create({
            orgId,
            workerId: worker.id,
            taskExecutionId: execution.id,
            agentId: machine.id,
            harness: "claude",
            status: "active",
            tokenDigest: "initial",
            functions: "[]",
        });
        commands = [];
        events = [];
        subscriptions.push((await CodingAgentBroker.sessionCommands("in-memory")).subscribe((command) => commands.push(command)));
        subscriptions.push((await CodingAgentBroker.sessionEvents("in-memory")).subscribe((event) => events.push(event)));
    });

    afterEach(() => {
        subscriptions.splice(0).forEach((subscription) => subscription.unsubscribe());
    });

    after(async () => {
        await sequelize.close();
    });

    it("opens the session on its machine with a new token each time", async () => {
        await WorkerSessionManager.start(session);
        const first = commands[0];
        expect(first).to.include({ type: "session-open", agentId: machine.id, sessionId: session.id, harness: "claude" });
        expect(first.type === "session-open" && first.mcpUrl).to.match(/\/worker-sessions\/mcp$/);
        const firstToken = first.type === "session-open" ? first.token : "";
        expect((await WorkerSessionManager.findByToken(firstToken))?.id).to.equal(session.id);

        session.harnessSessionId = "harness-1";
        await session.save();
        await WorkerSessionManager.start(session);
        const second = commands[1];
        expect(second).to.include({ harnessSessionId: "harness-1" });
        expect(await WorkerSessionManager.findByToken(firstToken)).to.equal(null);
        expect((await WorkerSessionManager.findByToken(second.type === "session-open" ? second.token : ""))?.id).to.equal(session.id);
    });

    it("prompts, cancels and closes the session on its machine", async () => {
        const promptId = await WorkerSessionManager.prompt(session, "Ship order 42");
        await WorkerSessionManager.cancel(session);
        await WorkerSessionManager.close(session.taskExecutionId);
        await WorkerSessionManager.close(session.taskExecutionId);
        expect(commands).to.deep.equal([
            { type: "session-prompt", agentId: machine.id, sessionId: session.id, promptId, text: "Ship order 42" },
            { type: "session-cancel", agentId: machine.id, sessionId: session.id },
            { type: "session-close", agentId: machine.id, sessionId: session.id },
        ]);
        expect((await WorkerSessionDb.findByPk(session.id))?.status).to.equal("closed");
    });

    it("publishes a machine's events about its own active sessions", async () => {
        expect(await CodingAgentRelay.handleSessionEvent(machine, { type: "session-opened", sessionId: session.id, harnessSessionId: "harness-1" })).to.equal(true);
        expect((await WorkerSessionDb.findByPk(session.id))?.harnessSessionId).to.equal("harness-1");
        expect(await CodingAgentRelay.handleSessionEvent(machine, { type: "session-text", sessionId: session.id, promptId: "p1", text: "Working on it" })).to.equal(true);
        expect(events).to.deep.equal([
            { type: "session-opened", sessionId: session.id, harnessSessionId: "harness-1", agentId: machine.id },
            { type: "session-text", sessionId: session.id, promptId: "p1", text: "Working on it", agentId: machine.id },
        ]);
    });

    it("drops events for another machine's or a closed session, and rejects malformed ones", async () => {
        expect(await CodingAgentRelay.handleSessionEvent(other, { type: "session-text", sessionId: session.id, text: "Not mine" })).to.equal(true);
        await WorkerSessionManager.close(session.taskExecutionId);
        expect(await CodingAgentRelay.handleSessionEvent(machine, { type: "session-text", sessionId: session.id, text: "Too late" })).to.equal(true);
        expect(events).to.deep.equal([]);

        for (const message of [
            { type: "session-text", sessionId: "not-a-uuid", text: "x" },
            { type: "session-turn-ended", sessionId: session.id, stopReason: "end_turn" },
            { type: "session-unknown", sessionId: session.id },
            { type: "session-opened", sessionId: session.id, harnessSessionId: "" },
        ]) {
            expect(await CodingAgentRelay.handleSessionEvent(machine, message), JSON.stringify(message)).to.equal(false);
        }
    });

    it("reopens a reconnected machine's active sessions that it no longer runs", async () => {
        const held = await WorkerSessionDb.create({
            orgId: session.orgId,
            workerId: session.workerId,
            taskExecutionId: (await createTaskExecution(session.orgId, (await TaskExecutionDb.findByPk(session.taskExecutionId))!.taskId)).id,
            agentId: machine.id,
            harness: "codex",
            status: "active",
            tokenDigest: "held",
            functions: "[]",
        });
        await CodingAgentRelay.resumeSessions(machine, [held.id]);
        expect(commands.map((command) => command.type === "session-open" && command.sessionId)).to.deep.equal([session.id]);
        expect((await WorkerSessionDb.findByPk(held.id))?.tokenDigest).to.equal("held");
    });
});
