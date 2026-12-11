import { randomUUID } from "crypto";
import { Subscription } from "rxjs";
import { CodingAgentBroker } from "../../../../coding_agent/broker.js";
import { CodingAgentSessionCommand, CodingAgentSessionEventEnvelope, Harness } from "../../../../coding_agent/model.js";
import { WorkspaceManager } from "../../../../coding_agent/workspace_manager.js";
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
const STREAM_INTERVAL_MS = 250;

/**
 * Inference through a session in an agent harness (Claude Code, Codex) on the
 * worker's machine, signed in with its owner's subscription.
 *
 * The harness keeps the conversation and calls the task's functions through
 * the session's MCP endpoint, so each turn sends it only the messages it has
 * not seen. A turn in which the harness completed the task returns a
 * cancelled message, dropping what the harness wrote before completing it:
 * the task has already ended and its completion message says so.
 */
export class HarnessSessionService implements AIService {
    private logger: Logger = Logger.getInstance("HarnessSessionService");

    constructor(private readonly config: WorkerConfig, private readonly harness: Harness) {
    }

    async inference(args: Parameters<AIService["inference"]>[0]): Promise<ChatMessage> {
        const { chatSession, functions = [], cancel, channelMessageId, username, intermediateMessageCallback } = args;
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
            const workspace = await WorkspaceManager.forSession(chatSession.taskExecutionId, machine.id);
            const prompt = this.promptFor(chatSession, workspace ? { repository: workspace.repository, baseBranch: workspace.baseBranch } : undefined);
            // Nothing new to say: wait for the next message instead of prompting the harness.
            if (!prompt.trim()) {
                return { ...reply, cancelled: true };
            }
            if (!session.harnessSessionId) {
                await this.open(session, controller.signal);
            }
            // The Workforce functions the harness calls show in the channel as the turn runs.
            const stream = new StreamedReply(intermediateMessageCallback ? (delta) => {
                intermediateMessageCallback({
                    id: randomUUID(),
                    sessionId: chatSession.id,
                    channelMessageId: reply.channelMessageId,
                    role: "worker",
                    timestamp: Date.now(),
                    username,
                    text: delta,
                    done: false,
                }).catch((error: Error) => {
                    this.logger.error(`inference() workerId=${this.config.id} error streaming reply error=${error.message}`);
                });
            } : undefined);
            let output: string;
            try {
                output = (await this.turn(session, prompt, controller.signal, stream)).trim();
            } finally {
                stream.flush();
            }
            await session.reload();
            if (controller.signal.aborted) {
                return { ...reply, cancelled: true };
            }
            // A streamed reply needs its final message, even when the harness only called functions or completed the task.
            if ((session.status === "closed" || !output) && !stream.streamed) {
                return { ...reply, cancelled: true };
            }
            return { ...reply, text: output || stream.streamed.trim() };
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
    private promptFor(chatSession: ChatSession, worktree?: { repository: string, baseBranch: string }): string {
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
            `When you finish, call ${TASK_COMPLETE_FUNCTION_NAME} without writing a reply first: its completion message is posted in the channel, so a reply before it repeats the same news.`,
            "Only the text after your last tool call in a turn is posted. Text before a tool call is not shown, so put questions and answers at the end.",
            ...(worktree ? [
                `You're working in this task's own worktree of ${worktree.repository}, checked out from ${worktree.baseBranch}. Commit and push only with the commit_and_push function; don't run git push, and don't switch branches except with check_out_branch.`,
            ] : []),
            ...(instructions.length ? ["", "Instructions:", ...instructions] : []),
            "",
            "Task:",
            ...fresh,
        ].join("\n");
    }

    // Harnesses title calls to an MCP server's tools "<server>: <tool>". Their own tools (shell, edits, reviews) are not shown.
    private isWorkforceCall(title: string): boolean {
        return title.startsWith("workforce: ");
    }

    // The completion message announces the end of the task, so the call itself is not shown.
    private isCompletion(title: string): boolean {
        return title === `workforce: ${TASK_COMPLETE_FUNCTION_NAME}`;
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

    private async turn(session: WorkerSessionDb, text: string, signal: AbortSignal, stream: StreamedReply): Promise<string> {
        const promptId = randomUUID();
        // The reply is the text after the turn's last tool call. Text before a call, Workforce's or the
        // harness's own, narrates the work, so the call drops it. Text written before completing the task
        // is dropped too: the session closes before the turn ends.
        let reply = "";
        let held = "";
        let failure: string | undefined;
        await this.waitFor(session, signal, TURN_TIMEOUT_MS, "did not finish the turn in time.", (event, done) => {
            if (event.type === "session-text" && event.promptId === promptId) {
                held += event.text;
            } else if (event.type === "session-tool" && event.promptId === promptId) {
                held = "";
                if (this.isWorkforceCall(event.title) && !this.isCompletion(event.title) && (event.status === "pending" || event.status === "in_progress")) {
                    stream.add(`_${event.title}…_\n\n`);
                }
            } else if (event.type === "session-failed") {
                failure = event.message;
            } else if (event.type === "session-turn-ended" && event.promptId === promptId) {
                reply = held;
                done(event.stopReason === "error" ? new Error(failure ?? "The harness failed.") : undefined);
            }
        }, async () => {
            await WorkerSessionManager.prompt(session, text, promptId);
        });
        return reply;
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

/*
 * Sends a turn's reply to the channel in parts as it arrives, a few times a
 * second at most, and keeps what it sent: the final message replaces it.
 */
class StreamedReply {
    private pending = "";
    private sent = "";
    private timer?: NodeJS.Timeout;

    constructor(private readonly send?: (delta: string) => void) {
    }

    get streamed(): string {
        return this.sent + this.pending;
    }

    add(delta: string): void {
        if (!this.send) {
            return;
        }
        this.pending += delta;
        this.timer ??= setTimeout(() => this.flush(), STREAM_INTERVAL_MS);
    }

    flush(): void {
        clearTimeout(this.timer);
        this.timer = undefined;
        if (this.send && this.pending) {
            this.send(this.pending);
            this.sent += this.pending;
            this.pending = "";
        }
    }
}
