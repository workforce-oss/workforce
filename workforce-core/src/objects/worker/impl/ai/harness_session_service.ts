import { randomUUID } from "crypto";
import { Subscription } from "rxjs";
import { CodingAgentBroker } from "../../../../coding_agent/broker.js";
import { CodingAgentSessionCommand, CodingAgentSessionEventEnvelope, Harness } from "../../../../coding_agent/model.js";
import { Logger } from "../../../../logging/logger.js";
import { TASK_COMPLETE_FUNCTION_NAME } from "../../../base/model.js";
import { WorkerSessionDb } from "../../db.worker_session.js";
import { ChatMessage, ChatSession, WorkerConfig } from "../../model.js";
import { WorkerSessionManager } from "../../session_manager.js";
import { AIService } from "./ai_service.js";
import { MachineHelper } from "./machine_helper.js";

// Long enough for a machine that is briefly offline.
const OPEN_TIMEOUT_MS = 30 * 60_000;
// A turn can wait on Workforce functions that take up to two hours.
const TURN_TIMEOUT_MS = 3 * 60 * 60_000;

/**
 * Inference through a session in an agent harness (Claude Code, Codex) on the
 * worker's machine, signed in with its owner's subscription.
 *
 * The harness keeps the conversation and calls the task's functions through
 * the session's MCP endpoint, so each turn sends it only the messages it has
 * not seen. A turn in which the harness completed the task returns a
 * cancelled message: the task has already ended.
 */
export class HarnessSessionService implements AIService {
    private logger: Logger = Logger.getInstance("HarnessSessionService");

    constructor(private readonly config: WorkerConfig, private readonly harness: Harness) {
    }

    async inference(args: Parameters<AIService["inference"]>[0]): Promise<ChatMessage> {
        const { chatSession, functions = [], cancel, channelMessageId, username } = args;
        const machine = await MachineHelper.forTask(this.config, chatSession.taskExecutionId);
        const reply: ChatMessage = {
            id: randomUUID(),
            sessionId: chatSession.id,
            channelMessageId: channelMessageId ?? randomUUID(),
            role: "worker",
            timestamp: Date.now(),
            username,
            done: true,
        };
        if (chatSession.messages.some((message) => !!message.image)) {
            throw new Error("This subscription worker accepts text. Use an API worker with vision for image input.");
        }

        const controller = new AbortController();
        const subscription = cancel?.subscribe((cancelled) => {
            if (cancelled) {
                controller.abort();
            }
        });
        try {
            let session = await WorkerSessionDb.findOne({
                where: {
                    taskExecutionId: chatSession.taskExecutionId,
                },
            });
            if (session?.status === "closed" || controller.signal.aborted) {
                return { ...reply, cancelled: true };
            }
            session ??= (await WorkerSessionManager.open({
                orgId: this.config.orgId,
                workerId: this.config.id!,
                taskExecutionId: chatSession.taskExecutionId,
                functions,
                agentId: machine.id,
                harness: this.harness,
            })).session;
            const prompt = this.promptFor(chatSession);
            // Nothing new to say: wait for the next message instead of prompting the harness.
            if (!prompt.trim()) {
                return { ...reply, cancelled: true };
            }
            // A command sent to a machine that is not connected is lost, so don't wait on one.
            if (machine.status() !== "online") {
                throw new Error(`${machine.name} is offline. Start workforce-agent on it to continue.`);
            }
            if (!session.harnessSessionId) {
                await this.open(session, controller.signal);
            }
            const output = await this.turn(session, prompt, controller.signal);
            await session.reload();
            if (session.status === "closed" || controller.signal.aborted || !output.trim()) {
                return { ...reply, cancelled: true };
            }
            return { ...reply, text: output.trim() };
        } catch (error) {
            if (controller.signal.aborted) {
                return { ...reply, cancelled: true };
            }
            this.logger.error(`inference() workerId=${this.config.id} harness=${this.harness} error=${(error as Error).message}`);
            throw error;
        } finally {
            subscription?.unsubscribe();
        }
    }

    /*
     * The first turn carries the instructions and the task; later turns carry
     * the messages that arrived since the worker last replied.
     */
    private promptFor(chatSession: ChatSession): string {
        const messages = chatSession.messages;
        const lastReply = messages.map((message) => message.role).lastIndexOf("worker");
        const fresh = messages.slice(lastReply + 1).filter((message) => message.role === "user" && message.text).map((message) => message.text!);
        if (lastReply >= 0) {
            return fresh.join("\n\n");
        }
        const instructions = messages.filter((message) => message.role === "system" && message.text).map((message) => message.text!);
        return [
            "You are doing a task in Workforce. Workforce's functions are the tools of the MCP server named \"workforce\".",
            `When the task is done, call its ${TASK_COMPLETE_FUNCTION_NAME} tool with the required arguments. Your replies are posted in the task's channel, where the task's owner can answer.`,
            ...(instructions.length ? ["", "Instructions:", ...instructions] : []),
            "",
            "Task:",
            ...fresh,
        ].join("\n");
    }

    private async open(session: WorkerSessionDb, signal: AbortSignal): Promise<void> {
        await this.waitFor(session, signal, OPEN_TIMEOUT_MS, "did not open the session in time. Check that workforce-agent is running there.", (event, done) => {
            if (event.type === "session-opened") {
                done();
            } else if (event.type === "session-failed") {
                done(new Error(event.message));
            }
        }, () => WorkerSessionManager.start(session));
    }

    private async turn(session: WorkerSessionDb, text: string, signal: AbortSignal): Promise<string> {
        const promptId = randomUUID();
        const chunks: string[] = [];
        let failure: string | undefined;
        await this.waitFor(session, signal, TURN_TIMEOUT_MS, "did not finish the turn in time.", (event, done) => {
            if (event.type === "session-text" && event.promptId === promptId) {
                chunks.push(event.text);
            } else if (event.type === "session-failed") {
                failure = event.message;
            } else if (event.type === "session-turn-ended" && event.promptId === promptId) {
                done(event.stopReason === "error" ? new Error(failure ?? "The harness failed.") : undefined);
            }
        }, async () => {
            await WorkerSessionManager.prompt(session, text, promptId);
        });
        return chunks.join("");
    }

    /*
     * Sends a command to the machine and waits for its session's events to
     * call done. Aborting cancels the harness's turn. Closing the session, as
     * completing the task does, ends the wait: the machine stops the harness
     * without finishing the turn.
     */
    private async waitFor(
        session: WorkerSessionDb,
        signal: AbortSignal,
        timeoutMs: number,
        timeoutMessage: string,
        handle: (event: CodingAgentSessionEventEnvelope, done: (error?: Error) => void) => void,
        send: () => Promise<void>
    ): Promise<void> {
        const events = await CodingAgentBroker.sessionEvents();
        const commands = await CodingAgentBroker.sessionCommands();
        const subscriptions: Subscription[] = [];
        try {
            await new Promise<void>((resolve, reject) => {
                const done = (error?: Error) => {
                    clearTimeout(timer);
                    signal.removeEventListener("abort", abort);
                    if (error) {
                        reject(error);
                    } else {
                        resolve();
                    }
                };
                const abort = () => {
                    WorkerSessionManager.cancel(session).catch((err: Error) => {
                        this.logger.error(`waitFor() sessionId=${session.id} error cancelling error=${err.message}`);
                    });
                    done(new Error(`HarnessSessionService sessionId=${session.id} cancelled`));
                };
                const timer = setTimeout(() => done(new Error(`The worker's machine ${timeoutMessage}`)), timeoutMs);
                signal.addEventListener("abort", abort, { once: true });
                subscriptions.push(events.subscribe((event: CodingAgentSessionEventEnvelope) => {
                    if (event.sessionId === session.id && event.agentId === session.agentId) {
                        handle(event, done);
                    }
                }));
                subscriptions.push(commands.subscribe((command: CodingAgentSessionCommand) => {
                    if (command.type === "session-close" && command.sessionId === session.id) {
                        done();
                    }
                }));
                send().catch((error: Error) => done(error));
            });
        } finally {
            subscriptions.forEach((subscription) => subscription.unsubscribe());
        }
    }
}
