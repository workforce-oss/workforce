import { expect } from "chai";
import { randomUUID } from "crypto";
import { setupServer } from "msw/node";
import { Sequelize } from "sequelize-typescript";
import { OrgUserRelationDb } from "../../../src/identity/db.org_user.js";
import { ChannelDb } from "../../../src/objects/channel/db.js";
import { InboxMessageDb } from "../../../src/objects/channel/db.inbox_message.js";
import { FlowDb } from "../../../src/objects/flow/db.js";
import { TaskExecutionDb } from "../../../src/objects/task/db.task_execution.js";
import { TaskExecutionUserDb } from "../../../src/objects/task/db.task_execution_users.js";
import { ToolDb } from "../../../src/objects/tool/db.js";
import { WorkflowManagementTool } from "../../../src/objects/tool/impl/workflow_management/workflow_management_tool.js";
import { ToolRequest } from "../../../src/objects/tool/model.js";
import { CredentialHelper } from "../../../src/objects/credential/helper.js";
import { SecretReferenceHelper } from "../../../src/objects/credential/secret_reference_helper.js";
import { createBasicFlow, createBasicTask, createOrg, createUser, newDb } from "../../helpers/db.js";
import { issuerHandlers } from "../../helpers/jwt.js";
import { configureSecretService, secretServiceHandlers } from "../../helpers/secrets.js";

describe("Workflow management tool", () => {
    let sequelize: Sequelize;
    let orgId: string;
    let userId: string;
    let flow: FlowDb;
    let channel: ChannelDb;
    let execution: TaskExecutionDb;
    let tool: WorkflowManagementTool;

    const toolRequest = (name: string, args: Record<string, unknown> = {}): ToolRequest => ({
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
        },
    });

    const server = setupServer(...issuerHandlers, ...secretServiceHandlers());

    before(async () => {
        server.listen({ onUnhandledRequest: "bypass" });
        await configureSecretService();
        sequelize = newDb();
    });

    beforeEach(async () => {
        await sequelize.sync({ force: true });
        orgId = randomUUID();
        userId = randomUUID();
        await createOrg(orgId);
        await createUser(userId, orgId, ["maintainer"]);
        flow = await createBasicFlow(orgId);
        channel = new ChannelDb().loadModel({ orgId, flowId: flow.id, name: "chat", description: "", type: "native-channel", variables: { anonymous_access: false } });
        await channel.save();
        const toolDb = new ToolDb().loadModel({ orgId, flowId: flow.id, name: "management", description: "", type: "workflow-management-tool", channel: channel.id });
        await toolDb.save();
        tool = new WorkflowManagementTool(toolDb.toModel(), () => undefined);
        const task = await createBasicTask(orgId, flow.id);
        execution = await TaskExecutionDb.create({ id: randomUUID(), orgId, taskId: task.id, status: "in-progress", timestamp: Date.now() });
        await TaskExecutionUserDb.create({ taskExecutionId: execution.id, userId });
    });

    after(async () => {
        server.close();
        await sequelize.close();
    });

    it("saves a credential from secret references collected in its workflow", async () => {
        const reference = await SecretReferenceHelper.instance.store({ orgId, flowId: flow.id, label: "Bot token", value: "xoxb-token" });
        const response = await tool.execute(toolRequest("save_credential", {
            name: "team-slack",
            type: "slack-channel",
            variables: {
                app_token: reference,
                bot_token: "xoxb-public",
            },
        }));

        expect(response.success, response.machine_message).to.equal(true);
        expect(response.machine_message).to.not.include("xoxb-token");
        const saved = JSON.parse(response.machine_message!) as { id: string };
        expect(await CredentialHelper.instance.getSecret(saved.id)).to.deep.equal({ app_token: "xoxb-token", bot_token: "xoxb-public" });
    });

    it("acts only for a single user who may manage workflows", async () => {
        expect((await tool.execute(toolRequest("list_workflows"))).success).to.equal(true);

        await OrgUserRelationDb.destroy({ where: { userId } });
        await OrgUserRelationDb.create({ orgId, userId, role: "developer" });
        const response = await tool.execute(toolRequest("list_workflows"));
        expect(response.success).to.equal(false);
        expect(response.machine_message).to.match(/admins and maintainers/);
    });

    it("drafts an inactive workflow and activates it on request", async () => {
        const drafted = await tool.execute(toolRequest("create_workflow_draft", {
            name: "Weekly report",
            description: "Summarize the week's work.",
            steps: [{ name: "Collect updates", instruction: "Gather this week's updates." }],
        }));
        expect(drafted.success).to.equal(true);
        const draft = JSON.parse(drafted.machine_message!) as { id: string; status: string };
        expect(draft.status).to.equal("inactive");
        expect(drafted.human_state?.directUrl).to.include(`workflowId=${draft.id}`);

        const activated = await tool.execute(toolRequest("set_workflow_status", { id: draft.id, status: "active" }));
        expect(JSON.parse(activated.machine_message!)).to.include({ id: draft.id, status: "active" });
    });

    it("keeps its own workflow active", async () => {
        const response = await tool.execute(toolRequest("set_workflow_status", { id: flow.id, status: "inactive" }));
        expect(response.success).to.equal(false);
    });

    it("reads the conversation from the channel inbox", async () => {
        await InboxMessageDb.create({ channelId: channel.id, sourceKey: "incoming/user/1", threadId: "thread", senderId: userId, text: "Make a report flow", status: "received" });
        await InboxMessageDb.create({ channelId: channel.id, sourceKey: "worker/x/1", threadId: "thread", senderId: "worker", text: "Here is a draft", status: "sent", createdAt: new Date(Date.now() + 1000) });
        const response = await tool.execute(toolRequest("read_management_thread"));
        expect(JSON.parse(response.machine_message!)).to.deep.equal([
            { role: "user", text: "Make a report flow" },
            { role: "assistant", text: "Here is a draft" },
        ]);
    });
});
