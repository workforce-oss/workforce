import { randomUUID } from "node:crypto";
import { OrgUserRelationDb } from "../../../../identity/db.org_user.js";
import { TaskExecutionUserDb } from "../../../task/db.task_execution_users.js";
import type { ChatMessage, WorkerConfig } from "../../model.js";
import type { AIService } from "./ai_service.js";
import { subscriptionText, type SubscriptionProvider } from "./subscription_cli.js";

export class SubscriptionService implements AIService {
    constructor(private readonly config: WorkerConfig, private readonly provider: SubscriptionProvider) {}

    private async verifyOwner(taskExecutionId: string) {
        const owner = process.env.WORKFORCE_PERSONAL_USER_ID;
        if (!owner || !this.config.id || this.config.id !== process.env.WORKFORCE_PERSONAL_WORKER_ID) {
            throw new Error("Enable this worker on your personal engine using WORKFORCE_PERSONAL_WORKER_ID and WORKFORCE_PERSONAL_USER_ID.");
        }
        const [members, participants] = await Promise.all([
            OrgUserRelationDb.findAll({ where: { orgId: this.config.orgId }, attributes: ["userId"] }),
            TaskExecutionUserDb.findAll({ where: { taskExecutionId }, attributes: ["userId"] }),
        ]);
        if (!members.length || !members.every(row => row.userId === owner) ||
            participants.length !== 1 || participants[0].userId !== owner) {
            throw new Error("Subscription inference requires the account owner's personal organization and task.");
        }
    }

    async inference({ chatSession, functions = [], cancel, channelMessageId, username }: Parameters<AIService["inference"]>[0]): Promise<ChatMessage> {
        await this.verifyOwner(chatSession.taskExecutionId);
        const controller = new AbortController();
        const subscription = cancel?.subscribe(value => { if (value) controller.abort(); });
        const reply: ChatMessage = {
            id: randomUUID(), sessionId: chatSession.id, channelMessageId: channelMessageId ?? randomUUID(),
            role: "worker", timestamp: Date.now(), username, done: true,
        };
        try {
            if (controller.signal.aborted) return { ...reply, cancelled: true };
            if (chatSession.messages.some(m => m.image || m.toolCalls?.some(t => t.image))) {
                throw new Error("This subscription worker accepts text. Use a vision API worker for image input.");
            }
            const prompt = [
                "Respond as the worker in this Workforce conversation. Follow the system messages.",
                'Return only a JSON object with either {"text":"your reply"} or {"toolCalls":[{"name":"function name","arguments":{}}]}.',
                "To complete a task, return a call to the supplied completion function with its required arguments.",
                "Only request functions from the list. Workforce executes each request and supplies the result.",
                JSON.stringify({ functions, messages: chatSession.messages.map(({ role, text, toolCalls }) => ({ role, text, toolCalls })) }),
            ].join("\n");
            const output = await subscriptionText(this.provider, prompt, controller.signal);
            const data = JSON.parse(output.replace(/^`{3}(?:json)?\s*\n/i, "").replace(/\n`{3}$/, ""));
            if (Array.isArray(data?.toolCalls) && data.toolCalls.length > 0) {
                reply.toolCalls = data.toolCalls.map((call: { name: string; arguments: Record<string, unknown> }) => {
                    if (!functions.some(f => f.name === call?.name) || !call.arguments ||
                        typeof call.arguments !== "object" || Array.isArray(call.arguments)) {
                        throw new Error("Subscription worker returned an invalid function call.");
                    }
                    return { name: call.name, arguments: call.arguments, call_id: randomUUID() };
                });
            } else if (typeof data?.text === "string" && data.text.trim()) {
                reply.text = data.text;
            } else {
                throw new Error("Subscription worker returned an empty or malformed reply.");
            }
            return reply;
        } catch (error) {
            if (controller.signal.aborted) return { ...reply, cancelled: true };
            throw error;
        } finally {
            subscription?.unsubscribe();
        }
    }
}
