import { CodingRunDb } from "../../../../coding_agent/db.coding_run.js";
import { CodingAgentHelper } from "../../../../coding_agent/helper.js";
import { CodingRunManager } from "../../../../coding_agent/run_manager.js";
import { Logger } from "../../../../logging/logger.js";
import { BrokerManager } from "../../../../manager/broker_manager.js";
import { FunctionDocument, FunctionDocuments } from "../../../../util/openapi.js";
import { boundedText, isUuid } from "../../../../util/util.js";
import { ChannelDb } from "../../../channel/db.js";
import { TaskExecutionUserDb } from "../../../task/db.task_execution_users.js";
import { Tool } from "../../base.js";
import { ToolConfig, ToolRequest, ToolResponse } from "../../model.js";
import { ExcelsiorLinks } from "../collaboration/excelsior_links.js";
import { WorkforceAgentToolMetadata } from "./workforce_agent_tool_metadata.js";

const MAX_PROMPT_LENGTH = 12000;
const DEFAULT_TIMEOUT_MINUTES = 35;

/**
 * Runs coding tasks on the task owner's registered machine
 * (run_coding_task), or asks a human to run one and report back
 * (request_coding_task).
 */
export class WorkforceAgentTool extends Tool<ToolConfig> {
    logger: Logger = Logger.getInstance("WorkforceAgentTool");

    public static defaultConfig(orgId: string): ToolConfig {
        return WorkforceAgentToolMetadata.defaultConfig(orgId);
    }

    async execute(request: ToolRequest): Promise<ToolResponse> {
        const channel = await this.findChannel(request);
        if (!channel) {
            return this.failure(request, "Configure a channel in this tool's workflow.");
        }
        try {
            switch (request.toolCall.name) {
                case "run_coding_task":
                    return await this.runCodingTask(request, channel);
                case "request_coding_task":
                    return await this.requestCodingTask(request, channel);
                case "read_coding_task":
                    return await this.readCodingTask(request, channel);
                default:
                    return this.failure(request, `Unknown function ${request.toolCall.name}.`);
            }
        } catch (error) {
            this.logger.error(`execute() toolId=${this.config.id} function=${request.toolCall.name} error=${(error as Error).message}`);
            return this.failure(request, (error as Error).message);
        }
    }

    /*
     * Queues the run for the owner's machine and waits for its outcome.
     */
    private async runCodingTask(request: ToolRequest, channel: ChannelDb): Promise<ToolResponse> {
        const { prompt, provider, model } = request.toolCall.arguments;
        const text = boundedText(prompt, MAX_PROMPT_LENGTH);
        if (!text) {
            return this.failure(request, `Pass a brief of up to ${MAX_PROMPT_LENGTH} characters.`);
        }
        if ((provider !== undefined && !CodingAgentHelper.isProvider(provider)) || (model !== undefined && !CodingAgentHelper.isModel(model))) {
            return this.failure(request, "Choose codex or claude and a valid model ID or alias.");
        }
        // Runs execute on a person's own machine, so they must come from that person's authenticated conversation.
        const users = await this.taskUsers(request);
        if (users.length !== 1 || channel.type !== "native-channel" || channel.toModel().variables?.anonymous_access) {
            return this.failure(request, "Automatic coding requires one task owner in an authenticated native chat.");
        }
        const run = await CodingRunManager.create({
            orgId: this.config.orgId,
            userId: users[0],
            channelId: channel.id,
            threadId: await this.threadId(request, channel),
            taskExecutionId: request.taskExecutionId,
            sourceKey: this.sourceKey(request),
            mode: "automatic",
            prompt: text,
            provider,
            model,
            // An empty build profile in the designer means none.
            // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
            buildProfile: (this.config.variables?.build_profile as string | undefined) || undefined,
        });
        await this.postCard(request, channel, run);
        const timeoutMinutes = Number(this.config.variables?.timeout_minutes) || DEFAULT_TIMEOUT_MINUTES;
        const finished = await BrokerManager.codingAgentBroker.waitForRun(run.id, timeoutMinutes * 60_000);
        return this.runResponse(request, channel, finished);
    }

    private async requestCodingTask(request: ToolRequest, channel: ChannelDb): Promise<ToolResponse> {
        const text = boundedText(request.toolCall.arguments.prompt, MAX_PROMPT_LENGTH);
        if (!text) {
            return this.failure(request, `Pass a brief of up to ${MAX_PROMPT_LENGTH} characters.`);
        }
        const users = await this.taskUsers(request);
        if (users.length === 0) {
            return this.failure(request, "A coding request needs a person in the conversation to perform it.");
        }
        const run = await CodingRunManager.create({
            orgId: this.config.orgId,
            userId: users[0],
            channelId: channel.id,
            threadId: await this.threadId(request, channel),
            taskExecutionId: request.taskExecutionId,
            sourceKey: this.sourceKey(request),
            mode: "manual",
            prompt: text,
        });
        await this.postCard(request, channel, run);
        return this.runResponse(request, channel, run);
    }

    private async readCodingTask(request: ToolRequest, channel: ChannelDb): Promise<ToolResponse> {
        const id = request.toolCall.arguments.id;
        // A worker may only read the runs requested in its own task.
        const run = isUuid(id) ? await CodingRunDb.findOne({
            where: {
                id,
                channelId: channel.id,
                taskExecutionId: request.taskExecutionId,
            },
        }) : null;
        if (!run) {
            return this.failure(request, "Coding task not found in this task.");
        }
        return this.runResponse(request, channel, run);
    }

    private async postCard(request: ToolRequest, channel: ChannelDb, run: CodingRunDb): Promise<void> {
        await BrokerManager.channelBroker.postInboxCard({
            channelId: channel.id,
            taskExecutionId: request.taskExecutionId,
            requestId: request.requestId,
            senderId: request.workerId,
            threadId: run.threadId,
            card: {
                type: "coding-run",
                runId: run.id,
            },
        });
    }

    private runResponse(request: ToolRequest, channel: ChannelDb, run: CodingRunDb): ToolResponse {
        const model = run.toModel();
        return {
            toolId: this.config.id!,
            requestId: request.requestId,
            taskExecutionId: request.taskExecutionId,
            timestamp: Date.now(),
            success: model.status !== "failed",
            machine_message: JSON.stringify(model),
            machine_state: {
                run: model,
            },
            human_state: ExcelsiorLinks.codingRun({
                orgId: this.config.orgId,
                flowId: channel.flowId,
                channelId: channel.id,
                runId: run.id,
            }),
        };
    }

    /*
     * A worker may repeat a tool call after a restart. The provider's call id
     * makes the repeat wait for the run the first call started.
     */
    private sourceKey(request: ToolRequest): string {
        return request.toolCall.call_id ? `call/${request.toolCall.call_id}` : `request/${request.requestId}`;
    }

    private async taskUsers(request: ToolRequest): Promise<string[]> {
        const users = await TaskExecutionUserDb.findAll({
            where: {
                taskExecutionId: request.taskExecutionId,
            },
        });
        return users.map((user) => user.userId);
    }

    private async threadId(request: ToolRequest, channel: ChannelDb): Promise<string> {
        return request.channelThreadId ?? (await BrokerManager.channelBroker.getThreadId(channel.id, request.taskExecutionId)) ?? "";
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
        const buildProfile = this.config.variables?.build_profile;
        const verified = buildProfile
            ? " The machine builds and commits the change locally with the configured build profile. A successful result includes the verified branch and full commit SHA to report."
            : "";
        const functions: FunctionDocument[] = [
            {
                name: "run_coding_task",
                description: `Run a coding task on the task owner's registered machine and wait for its final result. Pass the complete brief and acceptance criteria.${verified}`,
                parameters: {
                    type: "object",
                    required: ["prompt"],
                    properties: {
                        prompt: {
                            type: "string",
                        },
                        provider: {
                            type: "string",
                            description: "codex or claude, to override the owner's default provider when they ask for one.",
                        },
                        model: {
                            type: "string",
                            description: "An exact model ID or alias for this task. Omit to use the owner's default.",
                        },
                    },
                },
            },
            {
                name: "request_coding_task",
                description: "Ask a person to run a coding task on their own machine and report the result in Excelsior.",
                parameters: {
                    type: "object",
                    required: ["prompt"],
                    properties: {
                        prompt: {
                            type: "string",
                        },
                    },
                },
            },
            {
                name: "read_coding_task",
                description: "Read the status and result of a coding task requested in this task.",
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
