import { randomUUID } from "crypto";
import { CodingAgentBroker } from "../../coding_agent/broker.js";
import { CodingAgentHelper } from "../../coding_agent/helper.js";
import { CodingAgentSessionCommand, Harness } from "../../coding_agent/model.js";
import { Configuration } from "../../config/configuration.js";
import { jsonStringify } from "../../util/json.js";
import { FunctionDocument } from "../../util/openapi.js";
import { TASK_COMPLETE_FUNCTION_NAME } from "../base/model.js";
import { Worker } from "./base.js";
import { WorkerBroker } from "./broker.js";
import { WorkerSessionDb } from "./db.worker_session.js";
import { WorkRequestData, WorkerSessionResult } from "./model.js";

// Subtasks and coding runs can take this long; the harness holds its MCP request open meanwhile.
const DEFAULT_CALL_TIMEOUT_MS = 2 * 60 * 60_000;

/**
 * The sessions in which harnesses do workers' tasks. A session fixes the
 * task's function list and holds the digest of the token the harness uses
 * on the task's MCP endpoint.
 */
export class WorkerSessionManager {
    /**
     * Opens the session for a task with its fixed function list. The token is
     * returned once; only its digest is stored.
     */
    static async open(args: {
        orgId: string;
        workerId: string;
        taskExecutionId: string;
        functions: FunctionDocument[];
        agentId?: string;
        harness?: Harness;
    }): Promise<{ session: WorkerSessionDb; token: string }> {
        const token = CodingAgentHelper.newSecret();
        const session = await WorkerSessionDb.create({
            orgId: args.orgId,
            workerId: args.workerId,
            taskExecutionId: args.taskExecutionId,
            agentId: args.agentId ?? null,
            harness: args.harness ?? null,
            status: "active",
            tokenDigest: CodingAgentHelper.digest(token),
            functions: jsonStringify(args.functions),
        });
        return { session, token };
    }

    // The functions a worker gets for a work request, for opening its session.
    static async functionsFor(worker: Worker, workRequest: WorkRequestData): Promise<FunctionDocument[]> {
        if (!workRequest.request) {
            throw new Error(`WorkerSessionManager.functionsFor() taskExecutionId=${workRequest.taskExecutionId} has no request`);
        }
        return worker.taskFunctions(workRequest.request, workRequest.toolSchemas ?? {});
    }

    static async findByToken(token: string): Promise<WorkerSessionDb | null> {
        return WorkerSessionDb.findOne({
            where: {
                tokenDigest: CodingAgentHelper.digest(token),
                status: "active",
            },
        });
    }

    /**
     * Runs one of the session's functions on the engine that runs its worker
     * and resolves with the result. Completing the task closes the session.
     */
    static async call(session: WorkerSessionDb, name: string, args: Record<string, unknown>, timeoutMs = DEFAULT_CALL_TIMEOUT_MS): Promise<WorkerSessionResult> {
        const callId = randomUUID();
        if (!session.toModel().functions.some((f) => f.name === name)) {
            return {
                callId,
                success: false,
                text: `"${name}" is not one of this task's functions.`,
            };
        }
        const results = await WorkerBroker.sessionResults();
        const result = await new Promise<WorkerSessionResult>((resolve) => {
            const timer = setTimeout(() => {
                subscription.unsubscribe();
                resolve({
                    callId,
                    success: false,
                    text: `"${name}" did not finish in time.`,
                });
            }, timeoutMs);
            const subscription = results.subscribe((result: WorkerSessionResult) => {
                if (result.callId !== callId) {
                    return;
                }
                clearTimeout(timer);
                subscription.unsubscribe();
                resolve(result);
            });
            WorkerBroker.sessionCalls().then((calls) => {
                calls.next({
                    callId,
                    sessionId: session.id,
                    workerId: session.workerId,
                    taskExecutionId: session.taskExecutionId,
                    name,
                    arguments: args,
                });
            }).catch((error: Error) => {
                clearTimeout(timer);
                subscription.unsubscribe();
                resolve({
                    callId,
                    success: false,
                    text: `Error calling "${name}": ${error.message}`,
                });
            });
        });
        if (result.success && name === TASK_COMPLETE_FUNCTION_NAME) {
            await this.close(session.taskExecutionId);
        }
        return result;
    }

    /**
     * Asks the session's machine to open (or reopen) the harness session. The
     * machine gets a new token each time; the previous one stops working.
     */
    static async start(session: WorkerSessionDb): Promise<void> {
        if (!session.agentId || !session.harness) {
            throw new Error(`WorkerSessionManager.start() sessionId=${session.id} has no machine or harness`);
        }
        const token = CodingAgentHelper.newSecret();
        session.tokenDigest = CodingAgentHelper.digest(token);
        await session.save();
        await this.send({
            type: "session-open",
            agentId: session.agentId,
            sessionId: session.id,
            harness: session.harness as Harness,
            mcpUrl: `${Configuration.BaseUrl}/worker-sessions/mcp`,
            token,
            ...(session.harnessSessionId ? { harnessSessionId: session.harnessSessionId } : {}),
        });
    }

    // Sends a message to the harness. Returns the prompt's id, which the turn's events carry.
    static async prompt(session: WorkerSessionDb, text: string, promptId: string = randomUUID()): Promise<string> {
        await this.send({
            type: "session-prompt",
            agentId: session.agentId!,
            sessionId: session.id,
            promptId,
            text,
        });
        return promptId;
    }

    static async cancel(session: WorkerSessionDb): Promise<void> {
        await this.send({
            type: "session-cancel",
            agentId: session.agentId!,
            sessionId: session.id,
        });
    }

    // Ends the session: its token stops working and its machine closes the harness session.
    static async close(taskExecutionId: string): Promise<void> {
        const session = await WorkerSessionDb.findOne({
            where: {
                taskExecutionId,
            },
        });
        if (!session || session.status === "closed") {
            return;
        }
        session.status = "closed";
        await session.save();
        if (session.agentId) {
            await this.send({
                type: "session-close",
                agentId: session.agentId,
                sessionId: session.id,
            });
        }
    }

    private static async send(command: CodingAgentSessionCommand): Promise<void> {
        const commands = await CodingAgentBroker.sessionCommands();
        commands.next(command);
    }
}
