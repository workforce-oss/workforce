import { Logger } from "../../../../logging/logger.js";
import { BrokerManager } from "../../../../manager/broker_manager.js";
import { FunctionDocument, FunctionDocuments } from "../../../../util/openapi.js";
import { jsonStringify } from "../../../../util/json.js";
import { isUuid } from "../../../../util/util.js";
import { HumanState, ToolState } from "../../../base/model.js";
import { ChannelDb } from "../../../channel/db.js";
import { Tool } from "../../base.js";
import { FormDb } from "../../db.form.js";
import { Form, ToolConfig, ToolRequest, ToolResponse } from "../../model.js";
import { CollaborationForms } from "./collaboration_forms.js";
import { CollaborationToolMetadata } from "./collaboration_tool_metadata.js";
import { ExcelsiorLinks } from "./excelsior_links.js";

/**
 * Lets a worker share its workflow in the conversation and ask a human to
 * fill in a form in Excelsior. Secret fields never reach the worker.
 */
export class CollaborationTool extends Tool<ToolConfig> {
    logger: Logger = Logger.getInstance("CollaborationTool");

    public static defaultConfig(orgId: string): ToolConfig {
        return CollaborationToolMetadata.defaultConfig(orgId);
    }

    async execute(request: ToolRequest): Promise<ToolResponse> {
        const channel = await this.findChannel(request);
        if (!channel) {
            return this.failure(request, "Configure a channel in this tool's workflow.");
        }
        try {
            switch (request.toolCall.name) {
                case "show_workflow":
                    return await this.showWorkflow(request, channel);
                case "request_form":
                    return await this.requestForm(request, channel);
                case "read_form":
                    return await this.readForm(request, channel);
                default:
                    return this.failure(request, `Unknown function ${request.toolCall.name}.`);
            }
        } catch (error) {
            this.logger.error(`execute() toolId=${this.config.id} function=${request.toolCall.name} error=${(error as Error).message}`);
            return this.failure(request, (error as Error).message);
        }
    }

    private async showWorkflow(request: ToolRequest, channel: ChannelDb): Promise<ToolResponse> {
        const card = await BrokerManager.channelBroker.postInboxCard({
            channelId: channel.id,
            taskExecutionId: request.taskExecutionId,
            requestId: request.requestId,
            senderId: request.workerId,
            threadId: request.channelThreadId,
            card: {
                type: "workflow",
                flowId: channel.flowId,
            },
        });
        return {
            ...this.success(request),
            machine_message: JSON.stringify({ shared: true, workflowId: channel.flowId }),
            human_state: ExcelsiorLinks.workflow({
                orgId: this.config.orgId,
                flowId: channel.flowId,
                channelId: channel.id,
                workflowId: channel.flowId,
                threadId: card.threadId || undefined,
            }),
        };
    }

    private async requestForm(request: ToolRequest, channel: ChannelDb): Promise<ToolResponse> {
        const definition = CollaborationForms.parseDefinition(request.toolCall.arguments.title, request.toolCall.arguments.fields);
        const threadId = request.channelThreadId ?? (await BrokerManager.channelBroker.getThreadId(channel.id, request.taskExecutionId)) ?? "";
        const db = await FormDb.create({
            orgId: this.config.orgId,
            flowId: this.config.flowId!,
            toolId: this.config.id!,
            taskExecutionId: request.taskExecutionId,
            channelId: channel.id,
            threadId,
            title: definition.title,
            fields: jsonStringify(definition.fields),
            status: "open",
        });
        await BrokerManager.channelBroker.postInboxCard({
            channelId: channel.id,
            taskExecutionId: request.taskExecutionId,
            requestId: request.requestId,
            senderId: request.workerId,
            threadId,
            card: {
                type: "form",
                formId: db.id,
            },
        });
        const form = db.toModel();
        const humanState = this.formState(form);
        // Native and custom chat show the form inline. Elsewhere the person needs a link to Excelsior.
        const inline = channel.type === "native-channel" || channel.type === "custom-channel";
        const instructions = inline
            ? "The form is shown in the conversation. The person's answers arrive as their next message."
            : `Share this link so the person can fill in the form: ${humanState.directUrl}. Their answers arrive as a message in this conversation.`;
        return {
            ...this.success(request),
            machine_message: JSON.stringify({
                formId: form.id,
                status: form.status,
                instructions: `${instructions} Private answers arrive as {{secret:<id>}} references: pass them to tools as they are, and never ask for the value.`,
            }),
            machine_state: {
                form,
            },
            human_state: humanState,
        };
    }

    private async readForm(request: ToolRequest, channel: ChannelDb): Promise<ToolResponse> {
        const id = request.toolCall.arguments.id;
        // A worker may only read the forms requested in its own task.
        const db = isUuid(id) ? await FormDb.findOne({
            where: {
                id,
                channelId: channel.id,
                taskExecutionId: request.taskExecutionId,
            },
        }) : null;
        if (!db) {
            return this.failure(request, "Form not found in this task.");
        }
        return this.formResponse(request, db.toModel());
    }

    private formResponse(request: ToolRequest, form: Form): ToolResponse {
        return {
            ...this.success(request),
            machine_message: JSON.stringify({
                formId: form.id,
                title: form.title,
                status: form.status,
                answers: form.answers,
                secretFields: form.secretFields,
            }),
            machine_state: {
                form,
            },
            human_state: this.formState(form),
        };
    }

    private formState(form: Form): HumanState {
        return ExcelsiorLinks.form({
            orgId: this.config.orgId,
            flowId: form.flowId,
            channelId: form.channelId,
            form: {
                id: form.id,
                title: form.title,
                fields: form.fields,
                status: form.status,
                answers: form.answers,
                secretFields: form.secretFields,
            },
        });
    }

    public async getState(args: { currentState?: ToolState<Record<string, unknown>>; taskExecutionId?: string }): Promise<ToolState<Record<string, unknown>> | undefined> {
        const state = args.currentState;
        const form = state?.machineState?.form as Form | undefined;
        if (!state || !form?.id) {
            return state;
        }
        const db = await FormDb.findOne({
            where: {
                id: form.id,
                taskExecutionId: args.taskExecutionId ?? form.taskExecutionId,
            },
        });
        if (!db) {
            return undefined;
        }
        return {
            ...state,
            machineState: {
                form: db.toModel(),
            },
            timestamp: Date.now(),
        };
    }

    private async findChannel(request: ToolRequest): Promise<ChannelDb | null> {
        const channelId = request.channelId ?? this.config.channel;
        if (!channelId) {
            return null;
        }
        return ChannelDb.findOne({
            where: {
                id: channelId,
                flowId: this.config.flowId!,
                orgId: this.config.orgId,
            },
        });
    }

    private success(request: ToolRequest): ToolResponse {
        return {
            toolId: this.config.id!,
            requestId: request.requestId,
            taskExecutionId: request.taskExecutionId,
            timestamp: Date.now(),
            success: true,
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
        const functions: FunctionDocument[] = [
            {
                name: "show_workflow",
                description: "Share the current workflow in the conversation.",
                parameters: {
                    type: "object",
                    properties: {},
                },
            },
            {
                name: "request_form",
                description: "Show the person a form in the conversation to collect structured input. Use secret fields for passwords, keys and tokens, and never ask for them in chat. The answers arrive as the person's next message; secret and private answers arrive as {{secret:<id>}} references that tools resolve when you pass them as arguments.",
                parameters: {
                    type: "object",
                    required: ["title", "fields"],
                    properties: {
                        title: {
                            type: "string",
                        },
                        fields: {
                            type: "array",
                            items: {
                                type: "object",
                                required: ["key", "label", "type"],
                                properties: {
                                    key: {
                                        type: "string",
                                    },
                                    label: {
                                        type: "string",
                                    },
                                    type: {
                                        type: "string",
                                        description: "text, number, select or secret",
                                    },
                                    required: {
                                        type: "boolean",
                                    },
                                    options: {
                                        type: "array",
                                        items: {
                                            type: "string",
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
            },
            {
                name: "read_form",
                description: "Read the status and answers of a form requested in this task. Private answers are {{secret:<id>}} references.",
                parameters: {
                    type: "object",
                    required: ["id"],
                    properties: {
                        id: {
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
