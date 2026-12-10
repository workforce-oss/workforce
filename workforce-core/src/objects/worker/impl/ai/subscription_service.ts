import { randomUUID } from "crypto";
import { CodingAgentAuthorizationHelper } from "../../../../coding_agent/authorization_helper.js";
import { CodingAgentDb } from "../../../../coding_agent/db.coding_agent.js";
import { Logger } from "../../../../logging/logger.js";
import { BrokerManager } from "../../../../manager/broker_manager.js";
import { FunctionDocument } from "../../../../util/openapi.js";
import { isUuid } from "../../../../util/util.js";
import { TaskExecutionUserDb } from "../../../task/db.task_execution_users.js";
import { ChatMessage, ChatSession, WorkerConfig } from "../../model.js";
import { SubscriptionProvider } from "./ai_models.js";
import { AIService } from "./ai_service.js";

// Long enough for a machine that is briefly offline, or busy with other turns.
const TURN_TIMEOUT_MS = 30 * 60_000;

interface SubscriptionToolCall {
    name: string;
    arguments: Record<string, unknown>;
}

interface SubscriptionReply {
    text?: string;
    toolCalls?: SubscriptionToolCall[];
}

/**
 * Inference through an AI subscription: each turn runs in the provider's CLI
 * (Codex, Claude Code or Antigravity) on the worker's registered machine,
 * signed in as the machine's owner.
 *
 * The login belongs to one person, so this only serves that person's own tasks.
 */
export class SubscriptionService implements AIService {
    private logger: Logger = Logger.getInstance("SubscriptionService");

    constructor(private readonly config: WorkerConfig, private readonly provider: SubscriptionProvider) {
    }

    async inference(args: Parameters<AIService["inference"]>[0]): Promise<ChatMessage> {
        const { chatSession, functions = [], cancel, channelMessageId, username } = args;
        const machine = await this.findMachine(chatSession.taskExecutionId);

        const controller = new AbortController();
        const subscription = cancel?.subscribe((cancelled) => {
            if (cancelled) {
                controller.abort();
            }
        });
        const reply: ChatMessage = {
            id: randomUUID(),
            sessionId: chatSession.id,
            channelMessageId: channelMessageId ?? randomUUID(),
            role: "worker",
            timestamp: Date.now(),
            username,
            done: true,
        };
        try {
            if (controller.signal.aborted) {
                return { ...reply, cancelled: true };
            }
            const hasImage = chatSession.messages.some((message) => !!message.image || !!message.toolCalls?.some((toolCall) => !!toolCall.image));
            if (hasImage) {
                throw new Error("This subscription worker accepts text. Use an API worker with vision for image input.");
            }
            const output = await BrokerManager.codingAgentBroker.requestTurn({
                orgId: this.config.orgId,
                agentId: machine.id,
                taskExecutionId: chatSession.taskExecutionId,
                provider: this.provider,
                prompt: this.prompt(chatSession, functions),
                timeoutMs: TURN_TIMEOUT_MS,
                signal: controller.signal,
            });
            Object.assign(reply, this.parseReply(output, functions));
            return reply;
        } catch (error) {
            if (controller.signal.aborted) {
                return { ...reply, cancelled: true };
            }
            this.logger.error(`inference() workerId=${this.config.id} provider=${this.provider} error=${(error as Error).message}`);
            throw error;
        } finally {
            subscription?.unsubscribe();
        }
    }

    /*
     * The worker's machine, as long as its owner still may use it and the
     * task is the owner's alone.
     */
    private async findMachine(taskExecutionId: string): Promise<CodingAgentDb> {
        const machineId = this.config.variables?.machine;
        const machine = isUuid(machineId) ? await CodingAgentDb.findOne({
            where: {
                id: machineId,
                orgId: this.config.orgId,
                pairingExpiresAt: null,
            },
        }) : null;
        if (!machine || !(await CodingAgentAuthorizationHelper.ownerMayUse(machine))) {
            throw new Error("Choose a registered machine to run this subscription worker.");
        }
        const participants = await TaskExecutionUserDb.findAll({
            where: {
                taskExecutionId,
            },
            attributes: ["userId"],
        });
        if (participants.length !== 1 || participants[0].userId !== machine.userId) {
            throw new Error("A subscription worker only works on tasks for the owner of its machine.");
        }
        return machine;
    }

    /*
     * The CLIs have no function calling, so the reply format is part of the prompt.
     */
    private prompt(chatSession: ChatSession, functions: FunctionDocument[]): string {
        const conversation = {
            functions,
            messages: chatSession.messages.map(({ role, text, toolCalls }) => ({ role, text, toolCalls })),
        };
        return [
            "Respond as the worker in this Workforce conversation. Follow the system messages.",
            'Return only a JSON object with either {"text":"your reply"} or {"toolCalls":[{"name":"function name","arguments":{}}]}.',
            "To complete a task, return a call to the supplied completion function with its required arguments.",
            "Only request functions from the list. Workforce executes each request and supplies the result.",
            JSON.stringify(conversation),
        ].join("\n");
    }

    private parseReply(output: string, functions: FunctionDocument[]): Pick<ChatMessage, "text" | "toolCalls"> {
        // Models sometimes wrap the object in a Markdown code fence.
        const json = output.replace(/^`{3}(?:json)?\s*\n/i, "").replace(/\n`{3}$/, "");
        const data = JSON.parse(json) as SubscriptionReply;
        if (Array.isArray(data?.toolCalls) && data.toolCalls.length > 0) {
            return {
                toolCalls: data.toolCalls.map((call) => {
                    const known = functions.some((f) => f.name === call?.name);
                    if (!known || !call.arguments || typeof call.arguments !== "object" || Array.isArray(call.arguments)) {
                        throw new Error("Subscription worker returned an invalid function call.");
                    }
                    return {
                        name: call.name,
                        arguments: call.arguments,
                        call_id: randomUUID(),
                    };
                }),
            };
        }
        if (typeof data?.text === "string" && data.text.trim()) {
            return {
                text: data.text,
            };
        }
        throw new Error("Subscription worker returned an empty or malformed reply.");
    }
}
