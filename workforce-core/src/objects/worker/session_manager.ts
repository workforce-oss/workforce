import { randomUUID } from "crypto";
import { CodingAgentHelper } from "../../coding_agent/helper.js";
import { jsonStringify } from "../../util/json.js";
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
     * Opens the session for a work request. The token is returned once; only
     * its digest is stored.
     */
    static async open(args: { worker: Worker; workRequest: WorkRequestData; agentId?: string }): Promise<{ session: WorkerSessionDb; token: string }> {
        const { worker, workRequest, agentId } = args;
        if (!workRequest.request) {
            throw new Error(`WorkerSessionManager.open() taskExecutionId=${workRequest.taskExecutionId} has no request`);
        }
        const functions = await worker.taskFunctions(workRequest.request, workRequest.toolSchemas ?? {});
        const token = CodingAgentHelper.newSecret();
        const session = await WorkerSessionDb.create({
            orgId: worker.config.orgId,
            workerId: worker.config.id!,
            taskExecutionId: workRequest.taskExecutionId,
            agentId: agentId ?? null,
            status: "active",
            tokenDigest: CodingAgentHelper.digest(token),
            functions: jsonStringify(functions),
        });
        return { session, token };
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

    static async close(taskExecutionId: string): Promise<void> {
        await WorkerSessionDb.update(
            {
                status: "closed",
            },
            {
                where: {
                    taskExecutionId,
                },
            }
        );
    }
}
