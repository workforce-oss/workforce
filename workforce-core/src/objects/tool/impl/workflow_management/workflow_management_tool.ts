import { UniqueConstraintError } from "sequelize";
import { OrgUserRelationDb } from "../../../../identity/db.org_user.js";
import { Logger } from "../../../../logging/logger.js";
import { FunctionDocument, FunctionDocuments } from "../../../../util/openapi.js";
import { HumanState } from "../../../base/model.js";
import { VariablesSchema } from "../../../base/variables_schema.js";
import { ChannelDb } from "../../../channel/db.js";
import { CredentialHelper } from "../../../credential/helper.js";
import { CredentialConfig } from "../../../credential/model.js";
import { SecretReferenceHelper } from "../../../credential/secret_reference_helper.js";
import { InboxMessageDb } from "../../../channel/db.inbox_message.js";
import { buildWorkflow, WorkflowOutline } from "../../../flow/builder.js";
import { FlowDb } from "../../../flow/db.js";
import { TaskExecutionUserDb } from "../../../task/db.task_execution_users.js";
import { Tool } from "../../base.js";
import { ToolConfig, ToolRequest, ToolResponse } from "../../model.js";
import { ExcelsiorLinks } from "../collaboration/excelsior_links.js";
import { WorkflowManagementToolMetadata } from "./workflow_management_tool_metadata.js";

const THREAD_HISTORY_LIMIT = 24;
const THREAD_MESSAGE_LENGTH = 1600;
const managerRoles = ["admin", "maintainer"];

/**
 * Lets the organization's admins and maintainers list, inspect, draft,
 * activate and deactivate workflows from a chat conversation. The tool acts
 * with the permissions of the conversation's single authenticated user.
 */
export class WorkflowManagementTool extends Tool<ToolConfig> {
    logger: Logger = Logger.getInstance("WorkflowManagementTool");

    public static defaultConfig(orgId: string): ToolConfig {
        return WorkflowManagementToolMetadata.defaultConfig(orgId);
    }

    async execute(request: ToolRequest): Promise<ToolResponse> {
        try {
            const access = await this.authorize(request);
            if ("error" in access) {
                return this.failure(request, access.error);
            }
            const { channel, userId } = access;
            const args = request.toolCall.arguments;
            switch (request.toolCall.name) {
                case "read_management_thread":
                    return this.respond(request, await this.readThread(request, channel, userId));
                case "list_workflows":
                    return this.respond(request, await this.listWorkflows(), this.workflowState(channel, request));
                case "inspect_workflow": {
                    const flow = await this.findFlow(args.id);
                    if (!flow) {
                        return this.failure(request, "Workflow not found.");
                    }
                    return this.respond(request, await flow.toModel({ replaceIdsWithNames: true }), this.workflowState(channel, request, flow.id));
                }
                case "create_workflow_draft": {
                    const config = buildWorkflow(args as unknown as WorkflowOutline, this.config.orgId);
                    const flow = new FlowDb(config);
                    await flow.loadModel(config);
                    await flow.save();
                    const created = await this.findFlow(flow.id);
                    return this.respond(request, await created!.toModel({ replaceIdsWithNames: true }), this.workflowState(channel, request, flow.id));
                }
                case "set_workflow_status": {
                    if (args.status !== "active" && args.status !== "inactive") {
                        return this.failure(request, "Choose active or inactive.");
                    }
                    if (args.id === this.config.flowId && args.status === "inactive") {
                        return this.failure(request, "This workflow manages the others and must stay active.");
                    }
                    const flow = await this.findFlow(args.id);
                    if (!flow) {
                        return this.failure(request, "Workflow not found.");
                    }
                    if (flow.status !== args.status) {
                        flow.status = args.status;
                        await flow.save();
                    }
                    const result = {
                        id: flow.id,
                        name: flow.name,
                        status: flow.status,
                    };
                    return this.respond(request, result, this.workflowState(channel, request, flow.id));
                }
                case "save_credential":
                    return this.respond(request, await this.saveCredential(args));
                default:
                    return this.failure(request, `Unknown function ${request.toolCall.name}.`);
            }
        } catch (error) {
            if (error instanceof UniqueConstraintError) {
                return this.failure(request, "A workflow with that name already exists.");
            }
            this.logger.error(`execute() toolId=${this.config.id} function=${request.toolCall.name} error=${(error as Error).message}`);
            return this.failure(request, (error as Error).message);
        }
    }

    /*
     * The conversation must belong to one authenticated user who may manage
     * the organization's workflows.
     */
    private async authorize(request: ToolRequest): Promise<{ channel: ChannelDb; userId: string } | { error: string }> {
        const channel = await ChannelDb.findOne({
            where: {
                id: request.channelId ?? this.config.channel ?? "",
                flowId: this.config.flowId!,
                orgId: this.config.orgId,
                type: "native-channel",
            },
        });
        if (!channel || channel.toModel().variables?.anonymous_access) {
            return { error: "Workflow management requires an authenticated native chat channel in this workflow." };
        }
        const users = await TaskExecutionUserDb.findAll({
            where: {
                taskExecutionId: request.taskExecutionId,
            },
        });
        if (users.length !== 1) {
            return { error: "Workflow management requires a conversation with a single user." };
        }
        const userId = users[0].userId;
        const managers = await OrgUserRelationDb.count({
            where: {
                orgId: this.config.orgId,
                userId,
                role: managerRoles,
            },
        });
        if (!managers) {
            return { error: "Only the organization's admins and maintainers can manage workflows." };
        }
        return { channel, userId };
    }

    private async readThread(request: ToolRequest, channel: ChannelDb, userId: string): Promise<{ role: string; text: string }[]> {
        const threadId = request.channelThreadId;
        if (!threadId) {
            return [];
        }
        const messages = await InboxMessageDb.findAll({
            where: {
                channelId: channel.id,
                threadId,
            },
            order: [["createdAt", "DESC"], ["id", "DESC"]],
            limit: THREAD_HISTORY_LIMIT,
        });
        return messages
            .reverse()
            .filter((message) => message.text)
            .map((message) => ({
                role: message.senderId === userId ? "user" : "assistant",
                text: message.text.slice(0, THREAD_MESSAGE_LENGTH),
            }));
    }

    /*
     * Saves a named credential, for example from secret references a person
     * entered in a form in this conversation. The values never reach the worker.
     */
    private async saveCredential(args: Record<string, unknown>): Promise<{ id: string; name: string; type: string }> {
        const { name, type, description, variables } = args;
        if (typeof name !== "string" || !name.trim() || typeof type !== "string" ||
            !variables || typeof variables !== "object" || Array.isArray(variables)) {
            throw new Error("Pass a credential name, the type of object it is for, and its variables.");
        }
        const { value } = await SecretReferenceHelper.instance.resolve(variables as Record<string, unknown>, {
            orgId: this.config.orgId,
            flowId: this.config.flowId,
        });
        const config: CredentialConfig = {
            orgId: this.config.orgId,
            name: name.trim(),
            description: typeof description === "string" ? description : "",
            type: type as CredentialConfig["type"],
            variables: value,
        };
        const errors = VariablesSchema.validateBaseObject(config, "credential");
        if (errors.length > 0) {
            // Validation messages are colored for terminals.
            // eslint-disable-next-line no-control-regex
            throw new Error(errors.map((error) => error.message.replace(/\x1b\[[0-9;]*m/g, "")).join(" "));
        }
        const db = await CredentialHelper.instance.saveCredential(config);
        return {
            id: db.id,
            name: db.name,
            type: db.type,
        };
    }

    private async listWorkflows(): Promise<{ id: string; name: string; status?: string | null }[]> {
        const flows = await FlowDb.findAll({
            where: {
                orgId: this.config.orgId,
            },
            order: [["name", "ASC"]],
        });
        return flows.map((flow) => ({
            id: flow.id,
            name: flow.name,
            status: flow.status,
        }));
    }

    private async findFlow(id: unknown): Promise<FlowDb | null> {
        if (typeof id !== "string" || !id) {
            return null;
        }
        return FlowDb.findOne({
            where: {
                id,
                orgId: this.config.orgId,
            },
            include: {
                all: true,
            },
        });
    }

    private workflowState(channel: ChannelDb, request: ToolRequest, workflowId?: string): HumanState {
        return ExcelsiorLinks.workflow({
            orgId: this.config.orgId,
            flowId: channel.flowId,
            channelId: channel.id,
            workflowId: workflowId ?? "",
            threadId: request.channelThreadId,
        });
    }

    private respond(request: ToolRequest, result: unknown, humanState?: HumanState): ToolResponse {
        return {
            toolId: this.config.id!,
            requestId: request.requestId,
            taskExecutionId: request.taskExecutionId,
            timestamp: Date.now(),
            success: true,
            machine_message: JSON.stringify(result),
            human_state: humanState,
        };
    }

    private failure(request: ToolRequest, message: string): ToolResponse {
        return {
            toolId: this.config.id!,
            requestId: request.requestId,
            taskExecutionId: request.taskExecutionId,
            timestamp: Date.now(),
            success: false,
            machine_message: message,
        };
    }

    public schema(): Promise<FunctionDocuments> {
        const id = {
            type: "string",
        };
        const functions: FunctionDocument[] = [
            {
                name: "read_management_thread",
                description: "Read this conversation's recent requests and replies. Use this for follow-ups that refer to earlier messages or designs.",
                parameters: {
                    type: "object",
                    properties: {},
                },
            },
            {
                name: "list_workflows",
                description: "List this organization's workflows and whether each is active or inactive.",
                parameters: {
                    type: "object",
                    properties: {},
                },
            },
            {
                name: "inspect_workflow",
                description: "Inspect a workflow's tasks, channels, tools and connections by ID.",
                parameters: {
                    type: "object",
                    required: ["id"],
                    properties: {
                        id,
                    },
                },
            },
            {
                name: "create_workflow_draft",
                description: "Create a new inactive workflow with an authenticated chat channel and ordered steps.",
                parameters: {
                    type: "object",
                    required: ["name", "description", "steps"],
                    properties: {
                        name: {
                            type: "string",
                        },
                        description: {
                            type: "string",
                        },
                        steps: {
                            type: "array",
                            items: {
                                type: "object",
                                required: ["name", "instruction"],
                                properties: {
                                    name: {
                                        type: "string",
                                    },
                                    instruction: {
                                        type: "string",
                                    },
                                },
                            },
                        },
                    },
                },
            },
            {
                name: "save_credential",
                description: "Save a named credential that workflow objects can use, for example with secret references a person entered in a form. Pass {{secret:<id>}} references as they are; the values are resolved here and never shown to you. Saving with an existing name replaces that credential's variables.",
                parameters: {
                    type: "object",
                    required: ["name", "type", "variables"],
                    properties: {
                        name: {
                            type: "string",
                        },
                        type: {
                            type: "string",
                            description: "The type of object the credential is for, for example slack-channel or openapi-tool.",
                        },
                        description: {
                            type: "string",
                        },
                        variables: {
                            type: "object",
                            description: "The credential's variables, as the object type defines them.",
                        },
                    },
                },
            },
            {
                name: "set_workflow_status",
                description: "Activate or deactivate a workflow the user asks to start or stop. Use active or inactive.",
                parameters: {
                    type: "object",
                    required: ["id", "status"],
                    properties: {
                        id,
                        status: {
                            type: "string",
                        },
                    },
                },
            },
        ];
        return Promise.resolve({ functions });
    }

    initSession(): Promise<void> {
        return Promise.resolve();
    }

    getTaskOutput(): Promise<string | undefined> {
        return Promise.resolve(undefined);
    }

    workCompleteCallback(): Promise<void> {
        return Promise.resolve();
    }

    public destroy(): Promise<void> {
        return Promise.resolve();
    }

    public validateObject(): Promise<boolean> {
        return Promise.resolve(true);
    }
}
