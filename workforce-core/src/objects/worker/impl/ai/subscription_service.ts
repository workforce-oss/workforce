import { randomUUID } from "crypto";
import { Configuration } from "../../../../config/configuration.js";
import { OrgUserRelationDb } from "../../../../identity/db.org_user.js";
import { Logger } from "../../../../logging/logger.js";
import { FunctionDocument } from "../../../../util/openapi.js";
import { TaskExecutionUserDb } from "../../../task/db.task_execution_users.js";
import { ChatMessage, ChatSession, WorkerConfig } from "../../model.js";
import { AIService } from "./ai_service.js";
import { SubscriptionCli, SubscriptionProvider } from "./subscription_cli.js";

interface SubscriptionToolCall {
    name: string;
    arguments: Record<string, unknown>;
}

interface SubscriptionReply {
    text?: string;
    toolCalls?: SubscriptionToolCall[];
}

/**
 * Inference through the AI subscription the engine's owner is signed in to
 * with a provider's CLI (Codex, Claude Code or Antigravity) on this machine.
 *
 * The login belongs to one person, so this only serves that person's own
 * organization and tasks, as configured by WORKFORCE_PERSONAL_USER_ID.
 */
export class SubscriptionService implements AIService {
    private logger: Logger = Logger.getInstance("SubscriptionService");

    constructor(private readonly config: WorkerConfig, private readonly provider: SubscriptionProvider) {
    }

    async inference(args: Parameters<AIService["inference"]>[0]): Promise<ChatMessage> {
        const { chatSession, functions = [], cancel, channelMessageId, username } = args;
        await this.verifyOwner(chatSession.taskExecutionId);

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
            const output = await SubscriptionCli.complete(this.provider, this.prompt(chatSession, functions), controller.signal);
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

    private async verifyOwner(taskExecutionId: string): Promise<void> {
        const owner = Configuration.PersonalUserId;
        if (!owner) {
            throw new Error("Set WORKFORCE_PERSONAL_USER_ID to the engine owner's user id to use subscription workers.");
        }
        const [members, participants] = await Promise.all([
            OrgUserRelationDb.findAll({
                where: {
                    orgId: this.config.orgId,
                },
                attributes: ["userId"],
            }),
            TaskExecutionUserDb.findAll({
                where: {
                    taskExecutionId,
                },
                attributes: ["userId"],
            }),
        ]);
        const ownOrganization = members.length > 0 && members.every((member) => member.userId === owner);
        const ownTask = participants.length === 1 && participants[0].userId === owner;
        if (!ownOrganization || !ownTask) {
            throw new Error("Subscription inference requires the account owner's personal organization and task.");
        }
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
