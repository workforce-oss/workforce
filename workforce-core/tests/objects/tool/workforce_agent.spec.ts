import { expect } from "chai";
import { randomUUID } from "crypto";
import { Subscription } from "rxjs";
import { Sequelize } from "sequelize-typescript";
import { CodingAgentBroker } from "../../../src/coding_agent/broker.js";
import { CodingAgentDb } from "../../../src/coding_agent/db.coding_agent.js";
import { CodingRunDb } from "../../../src/coding_agent/db.coding_run.js";
import { CodingRun, CodingRunEvent } from "../../../src/coding_agent/model.js";
import { CodingRunManager } from "../../../src/coding_agent/run_manager.js";
import { UserDb } from "../../../src/identity/db.user.js";
import { BrokerManager } from "../../../src/manager/broker_manager.js";
import { SubjectFactory } from "../../../src/manager/impl/subject_factory.js";
import { ChannelDb } from "../../../src/objects/channel/db.js";
import { InboxEvent } from "../../../src/objects/channel/model.js";
import { TaskExecutionDb } from "../../../src/objects/task/db.task_execution.js";
import { TaskExecutionUserDb } from "../../../src/objects/task/db.task_execution_users.js";
import { ToolDb } from "../../../src/objects/tool/db.js";
import { WorkforceAgentTool } from "../../../src/objects/tool/impl/workforce_agent/workforce_agent_tool.js";
import { ToolRequest } from "../../../src/objects/tool/model.js";
import { createBasicFlow, createBasicTask, createOrg, createUser, newDb } from "../../helpers/db.js";

const until = async (condition: () => Promise<boolean>): Promise<void> => {
    for (let i = 0; i < 50; i++) {
        if (await condition()) {
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("condition not met");
};

describe("Workforce agent tool", () => {
    let sequelize: Sequelize;
    let orgId: string;
    let userId: string;
    let channel: ChannelDb;
    let execution: TaskExecutionDb;
    let tool: WorkforceAgentTool;
    let runEvents: CodingRunEvent[];
    let inboxEvents: InboxEvent[];
    const subscriptions: Subscription[] = [];

    const toolRequest = (name: string, args: Record<string, unknown>): ToolRequest => ({
        toolId: tool.config.id!,
        requestId: randomUUID(),
        taskExecutionId: execution.id,
        workerId: "worker",
        timestamp: Date.now(),
        channelId: channel.id,
        channelThreadId: "thread",
        toolCall: {
            name,
            arguments: args,
            call_id: randomUUID(),
        },
    });

    const createTool = async (variables: Record<string, unknown> = {}): Promise<WorkforceAgentTool> => {
        const toolDb = new ToolDb().loadModel({
            orgId,
            flowId: channel.flowId,
            name: `agent-${randomUUID()}`,
            description: "",
            type: "workforce-agent-tool",
            channel: channel.id,
            variables,
        });
        await toolDb.save();
        return new WorkforceAgentTool(toolDb.toModel(), () => undefined);
    };

    const registeredAgent = () => CodingAgentDb.create({
        orgId,
        userId,
        name: "Laptop",
        secretDigest: randomUUID(),
        connectionId: randomUUID(),
        lastSeenAt: new Date(),
    });

    before(async () => {
        sequelize = newDb();
        await BrokerManager.reset({ mode: "in-memory" });
        subscriptions.push((await CodingAgentBroker.runEvents("in-memory")).subscribe((event) => runEvents.push(event)));
        const inbox = await SubjectFactory.createSubject<InboxEvent>({ channel: SubjectFactory.CHANNEL_INBOX, mode: "in-memory" });
        subscriptions.push(inbox.subscribe((event) => inboxEvents.push(event)));
    });

    beforeEach(async () => {
        runEvents = [];
        inboxEvents = [];
        await sequelize.sync({ force: true });
        orgId = randomUUID();
        userId = randomUUID();
        await createOrg(orgId);
        await createUser(userId, orgId);
        const flow = await createBasicFlow(orgId);
        channel = new ChannelDb().loadModel({ orgId, flowId: flow.id, name: "chat", description: "", type: "native-channel", variables: { anonymous_access: false } });
        await channel.save();
        const task = await createBasicTask(orgId, flow.id);
        execution = await TaskExecutionDb.create({ id: randomUUID(), orgId, taskId: task.id, status: "in-progress", timestamp: Date.now() });
        await TaskExecutionUserDb.create({ taskExecutionId: execution.id, userId });
        tool = await createTool();
    });

    after(async () => {
        subscriptions.forEach((subscription) => subscription.unsubscribe());
        await sequelize.close();
    });

    it("waits for the owner's machine to finish the run", async () => {
        const pending = tool.execute(toolRequest("run_coding_task", { prompt: "Fix the build", provider: "claude" }));
        await until(async () => (await CodingRunDb.count()) === 1);
        expect(runEvents[0]).to.include({ type: "available", orgId, userId });

        const agent = await registeredAgent();
        const attemptId = randomUUID();
        const claim = await CodingRunManager.claim(agent, {
            connectionId: agent.connectionId!,
            attemptId,
            provider: "codex",
            workspace: "/work",
            buildProfiles: [],
        });
        expect(claim?.provider).to.equal("claude");
        await CodingRunManager.finish(agent, claim!.id, { attemptId, failed: false, result: "Fixed" });

        const response = await pending;
        expect(response.success).to.equal(true);
        const run = JSON.parse(response.machine_message!) as CodingRun;
        expect(run.result).to.equal("Fixed");
        expect(response.human_state?.type).to.equal("workforce-coding-run");
    });

    it("fails a claimed run that does not finish in time", async () => {
        tool = await createTool({ timeout_minutes: 0.001 });
        const pending = tool.execute(toolRequest("run_coding_task", { prompt: "Slow work" }));
        await until(async () => (await CodingRunDb.count()) === 1);
        const agent = await registeredAgent();
        await CodingRunManager.claim(agent, {
            connectionId: agent.connectionId!,
            attemptId: randomUUID(),
            provider: "codex",
            workspace: "/work",
            buildProfiles: [],
        });

        const response = await pending;
        expect(response.success).to.equal(false);
        expect((JSON.parse(response.machine_message!) as CodingRun).result).to.match(/did not report/);
    });

    it("runs automatically only for one owner in authenticated chat", async () => {
        const teammate = randomUUID();
        await UserDb.create({ id: teammate, username: "teammate", email: "teammate@example.com", firstName: "t", lastName: "m" });
        await TaskExecutionUserDb.create({ taskExecutionId: execution.id, userId: teammate });
        const response = await tool.execute(toolRequest("run_coding_task", { prompt: "Fix the build" }));
        expect(response.success).to.equal(false);
        expect(await CodingRunDb.count()).to.equal(0);
    });

    it("rejects an invalid provider or model", async () => {
        const provider = await tool.execute(toolRequest("run_coding_task", { prompt: "x", provider: "other" }));
        const model = await tool.execute(toolRequest("run_coding_task", { prompt: "x", model: "--flag" }));
        expect(provider.success).to.equal(false);
        expect(model.success).to.equal(false);
    });

    it("asks a person to run a manual task and lets the worker read the result", async () => {
        const requested = await tool.execute(toolRequest("request_coding_task", { prompt: "Rotate the keys" }));
        const run = JSON.parse(requested.machine_message!) as CodingRun;
        expect(run.status).to.equal("open");

        await CodingRunManager.completeManual({ orgId, runId: run.id, userId, result: "Rotated" });
        expect(inboxEvents).to.have.length(1);
        expect(inboxEvents[0]).to.include({ type: "notify", taskExecutionId: execution.id, threadId: "thread" });

        const read = await tool.execute(toolRequest("read_coding_task", { id: run.id }));
        expect((JSON.parse(read.machine_message!) as CodingRun).result).to.equal("Rotated");
    });
});
