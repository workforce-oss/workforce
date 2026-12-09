import { Op, UniqueConstraintError } from "sequelize";
import { CollaborationTool } from "./tool.js";
import { InboxEntryDb } from "./db.js";
import { channelThreads } from "./threads.js";
import { ChannelMessageDb } from "../objects/channel/db.message.js";
import { workflowPanel } from "./workflow_panel.js";
import { workflowView } from "./state.js";
import { buildWorkflow, type WorkflowOutline } from "../objects/flow/builder.js";
import { FlowDb } from "../objects/flow/db.js";
import { TaskExecutionUserDb } from "../objects/task/db.task_execution_users.js";
import { TaskExecutionDb } from "../objects/task/db.task_execution.js";
import { TaskDb } from "../objects/task/db.js";
import { OrgUserRelationDb } from "../identity/db.org_user.js";
import { ChannelDb } from "../objects/channel/db.js";
import type { ToolRequest, ToolResponse } from "../objects/tool/model.js";
import type { FunctionDocuments } from "../util/openapi.js";

export class WorkflowManagementTool extends CollaborationTool {
    async schema(): Promise<FunctionDocuments> {
        const string = { type: "string" };
        return { functions: [
            { name: "read_management_thread", description: "Read this conversation's recent requests and replies. Use this for follow-ups referring to earlier messages or designs.", parameters: {type: "object", properties: {}} },
            { name: "list_workflows", description: "List this organization's workflows and their active or inactive status.", parameters: {type: "object", properties: {}} },
            { name: "inspect_workflow", description: "Inspect a workflow's tasks, channels and connections by ID.", parameters: {type: "object", properties: {id: string}, required: ["id"]} },
            { name: "create_workflow_draft", description: "Create a new inactive workflow with an authenticated chat channel and ordered steps.",
                parameters: {type: "object", required: ["name", "description", "steps"], properties: { name: string, description: string,
                    steps: {type: "array", items: {type: "object", properties: {name: string, instruction: string}, required: ["name", "instruction"]}} }} },
            { name: "set_workflow_status", description: "Activate or deactivate a workflow the owner asks to start or stop. Use active or inactive.",
                parameters: {type: "object", properties: {id: string, status: string}, required: ["id", "status"]} },
        ] };
    }

    async execute(request: ToolRequest): Promise<ToolResponse> {
        const response = { toolId: this.config.id!, requestId: request.requestId, taskExecutionId: request.taskExecutionId, timestamp: Date.now() };
        const { orgId, flowId } = this.config;
        const owner = process.env.WORKFORCE_PERSONAL_USER_ID;
        try {
            if (!owner || flowId !== process.env.WORKFORCE_MANAGEMENT_FLOW_ID || !flowId) throw Error("This tool requires the built-in management workflow.");
            const members = await TaskExecutionUserDb.findAll({ where: {taskExecutionId: request.taskExecutionId} });
            const channel = await ChannelDb.findOne({where: {id: request.channelId ?? this.config.channel, flowId, orgId, type: "native-channel"}});
            const execution = await TaskExecutionDb.findOne({where: {id: request.taskExecutionId, orgId}, include: [{model: TaskDb, where: {flowId}}]});
            if (!execution || !channel || channel.toModel().variables?.anonymous_access || members.length !== 1 || members[0].userId !== owner ||
                !await OrgUserRelationDb.count({where: { orgId, userId: owner, role: ["admin","maintainer"] }})) throw Error("Workflow management requires the authenticated workspace owner.");
            const args = request.toolCall.arguments;
            const targetId = typeof args.id === "string" ? args.id : "";
            let result;
            let selectedId: string | undefined;
            switch (request.toolCall.name) {
                case "read_management_thread": {
                    const thread = (await channelThreads(channel, owner)).find(t => t.executionIds.includes(execution.id));
                    if (!thread) { result = []; break; }
                    const [requests, replies] = await Promise.all([
                        InboxEntryDb.findAll({where: {channelId: channel.id, threadId: thread.id, sender: owner, status: ["sent", "received"]}, order: [["createdAt", "DESC"]], limit: 24}),
                        ChannelMessageDb.findAll({where: {channelId: channel.id, taskExecutionId: {[Op.in]: thread.executionIds}}, order: [["createdAt", "DESC"]], limit: 80}),
                    ]);
                    const messages = requests.map(row => ({time: Number(row.createdAt), role: "user", text: row.text}));
                    const answers = new Map<string, {time: number; role: string; text: string}>();
                    for (const row of replies.reverse()) {
                        const m = row.toModel().request;
                        if (!m?.message || m.senderId === owner || m.channelMessageData?.inboxReceipt) continue;
                        const key = row.taskExecutionId + "/" + m.messageId;
                        const answer = answers.get(key) ?? {time: Number(row.createdAt), role: "assistant", text: ""};
                        answer.text = m.final ? m.message : answer.text + m.message;
                        answers.set(key, answer);
                    }
                    messages.push(...answers.values());
                    result = messages.sort((a,b) => a.time - b.time).slice(-24).map(({role,text}) => ({role, text:text.slice(0,1600)}));
                    break;
                }
                case "list_workflows":
                    result = await FlowDb.findAll({where: {orgId}, attributes: ["id","name","status"], order: [["name","ASC"]], raw: true});
                    break;
                case "inspect_workflow":
                    result = await workflowView(orgId, targetId);
                    selectedId = targetId;
                    break;
                case "create_workflow_draft": {
                    const config = buildWorkflow(args as unknown as WorkflowOutline, orgId);
                    const draft = new FlowDb(config);
                    await draft.loadModel(config);
                    await draft.save();
                    result = await workflowView(orgId, draft.id);
                    selectedId = draft.id;
                    break;
                }
                case "set_workflow_status": {
                    if (args.status !== "active" && args.status !== "inactive") throw Error("Choose active or inactive.");
                    if (args.id === flowId && args.status === "inactive") throw Error("The initial management channel must stay active.");
                    const target = await FlowDb.findOne({where: {id: targetId, orgId}});
                    if (!target) throw Error("Workflow unavailable.");
                    if (target.status !== args.status) { target.status = args.status; await target.save(); }
                    selectedId = target.id;
                    result = {id: target.id, name: target.name, status: target.status};
                    break;
                }
                default: throw Error("Unknown workflow operation.");
            }
            return {...response, success: true, machine_message: JSON.stringify(result),
                human_state: request.toolCall.name === "read_management_thread" ? undefined :
                    workflowPanel(orgId, channel.id, selectedId, request.channelThreadId)};
        } catch (e) {
            return {...response, success: false, machine_message: e instanceof UniqueConstraintError ? "A workflow with that name already exists." : (e as Error).message};
        }
    }
}
