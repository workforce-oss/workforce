import { validCodingModel } from "../coding-agent/settings.js";
import { setTimeout as delay } from "node:timers/promises";
import { TaskExecutionUserDb } from "../objects/task/db.task_execution_users.js";
import { BrokerManager } from "../manager/broker_manager.js";
import { Logger } from "../logging/logger.js";
import { Tool } from "../objects/tool/base.js";
import { ChannelDb } from "../objects/channel/db.js";
import type { ToolConfig, ToolRequest, ToolResponse } from "../objects/tool/model.js";
import type { FunctionDocuments } from "../util/openapi.js";
import type { ToolState } from "../objects/base/model.js";
import { InboxEntryDb } from "./db.js";
import { formState, shortText, workflowView } from "./state.js";

export class CollaborationTool extends Tool<ToolConfig> {
    logger = Logger.getInstance("CollaborationTool");
    async initSession() {}
    async destroy() {}
    async workCompleteCallback() {}
    async getTaskOutput() { return undefined; }
    validateObject() { return true; }

    async schema(): Promise<FunctionDocuments> {
        if (this.config.type === "workforce-agent-tool") return { functions: [
            { name: "run_coding_task", description: "Run a coding task on the owner’s registered workflow agent and wait for its final result. Pass the complete brief and acceptance criteria." +
                (this.config.variables?.build_profile ? " The registered runner uses the configured build profile to build and commit locally. A successful result includes the verified branch and full commit SHA for the coordinator to report." : ""),
                parameters: { type: "object", properties: { prompt: { type: "string" },
                    provider: {type: "string", description: "Use codex or claude to override the configured provider when requested."},
                    model: {type: "string", description: "Exact model ID or alias for this development task. Omit to use the owner’s default."}
                }, required: ["prompt"] } },
            { name: "request_coding_task", description: "Ask a human to run a coding task on their registered machine in Excelsior.",
                parameters: { type: "object", properties: { prompt: { type: "string" } }, required: ["prompt"] } },
            { name: "read_coding_task", description: "Read the result shared by the human for this coding task.",
                parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } }
        ] };
        return { functions: [
            { name: "show_workflow", description: "Share the current workflow in the conversation.", parameters: { type: "object", properties: {} } },
            { name: "request_form", description: "Ask the human to complete an Excelsior form. Use secret fields for credentials. Never request private values in chat.",
                parameters: { type: "object", required: ["title", "fields"], properties: { title: { type: "string" },
                    fields: { type: "array", items: { type: "object", required: ["key", "label", "type"], properties: {
                        key: { type: "string" }, label: { type: "string" }, type: { type: "string", description: "text, number, select or secret" },
                        required: { type: "boolean" }, options: { type: "array", items: { type: "string" } }
                    } } } } } },
            { name: "read_form", description: "Read the status and public answers of a form created in this task.",
                parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } }
        ] };
    }

    async execute(request: ToolRequest): Promise<ToolResponse> {
        const base = { toolId: this.config.id!, requestId: request.requestId, taskExecutionId: request.taskExecutionId, timestamp: Date.now() };
        const channelId = request.channelId ?? this.config.channel;
        const channel = channelId && await ChannelDb.findOne({ where: { id: channelId, flowId: this.config.flowId, orgId: this.config.orgId } });
        if (!channel) return { ...base, success: false, machine_message: "Configure a channel in the tool's workflow." };
        if (!await this.hasFunction(request.toolCall.name)) return { ...base, success: false, machine_message: "Unknown tool function." };
        const args = request.toolCall.arguments;
        const prefix = "task/" + request.taskExecutionId + "/";
        const sourceKey = prefix + (request.toolCall.name === "run_coding_task" && request.toolCall.call_id ? "run/" + request.toolCall.call_id : request.requestId);
        try {
            let row: InboxEntryDb | null;
            if (request.toolCall.name === "run_coding_task") {
                const {provider, model} = args;
                if ((provider !== undefined && provider !== "codex" && provider !== "claude") ||
                    (model !== undefined && !validCodingModel(model))) {
                    return {...base, success: false, machine_message: "Choose codex or claude and a valid model ID or alias."};
                }
                const users = await TaskExecutionUserDb.findAll({ where: { taskExecutionId: request.taskExecutionId } });
                if (users.length !== 1 || channel.type !== "native-channel" || channel.toModel().variables?.anonymous_access) {
                    return { ...base, success: false, machine_message: "Automatic coding requires one task owner in authenticated native chat." };
                }
                const threadId = request.channelThreadId || await BrokerManager.channelBroker.getThreadId(channel.id, request.taskExecutionId);
                [row] = await InboxEntryDb.findOrCreate({ where: { channelId, sourceKey }, defaults: {
                    channelId, sourceKey, sender: request.workerId, threadId: threadId || "", status: "waiting-for-agent",
                    state: { kind: "coding", automatic: true, provider, model, buildProfile: this.config.variables?.build_profile as string || undefined, ownerId: users[0].userId, taskExecutionId: request.taskExecutionId,
                        prompt: shortText(args.prompt, 12000) } } });
                while (row.status === "waiting-for-agent" || row.status === "running") {
                    if (row.status === "running" && row.state?.kind === "coding" && Date.now() - new Date(row.updatedAt).getTime() > (row.state.buildProfile ? 95 : 35) * 60000) {
                        await InboxEntryDb.update({ status: "failed", state: { ...row.state, result: "The machine did not report an outcome in time. Review the checkout before retrying." } },
                            { where: { id: row.id, status: row.status } });
                    } else await delay(1000);
                    await row.reload();
                }
            } else if (request.toolCall.name === "read_form" || request.toolCall.name === "read_coding_task") {
                row = await InboxEntryDb.findOne({ where: { channelId, id: args.id } });
                if (!row?.sourceKey?.startsWith(prefix) || row.state?.kind !== (request.toolCall.name === "read_form" ? "form" : "coding")) throw new Error();
            } else {
                const kind = request.toolCall.name;
                const state = kind === "request_coding_task" ? { kind: "coding", prompt: shortText(args.prompt, 12000) } : kind === "request_form" ? formState(args.title, args.fields) :
                    { kind: "workflow", workflow: await workflowView(this.config.orgId, channel.flowId) };
                const threadId = request.channelThreadId || await BrokerManager.channelBroker?.getThreadId(channel.id, request.taskExecutionId);
                [row] = await InboxEntryDb.findOrCreate({ where: { channelId, sourceKey }, defaults: { channelId, sourceKey,
                    sender: request.workerId, threadId: threadId || "", state, status: kind === "show_workflow" ? "shared" : "open" } });
            }
            return { ...base, success: row.status !== "failed", machine_state: { card: row.publicItem() },
                human_state: { name: row.state?.kind === "coding" ? "Coding task" : row.state?.kind === "form" ? "Data entry" : "Workflow", type: "workforce-card",
                    directUrl: "/excelsior/?" + (row.state?.kind === "coding" ? "" : "view=inbox&") + "orgId=" + this.config.orgId + "&channelId=" + channelId + "&card=" + row.id },
                machine_message: JSON.stringify(row.publicItem()) };
        } catch { return { ...base, success: false, machine_message: "Could not open this collaboration card. Check its schema and task." }; }
    }

    async getState(args: Parameters<Tool<ToolConfig>["getState"]>[0]): Promise<ToolState<Record<string, unknown>> | undefined> {
        const state = args.currentState;
        const card = state?.machineState?.card as { id?: string; channelId?: string } | undefined;
        if (!state || !card?.id || !card.channelId) return state;
        const row = await InboxEntryDb.findOne({ where: { id: card.id, channelId: card.channelId } });
        if (!row?.sourceKey?.startsWith("task/" + args.taskExecutionId + "/")) return undefined;
        return { ...state, machineState: { card: row.publicItem() }, timestamp: Date.now() };
    }
}
