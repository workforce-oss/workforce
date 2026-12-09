import { Op, Transaction } from "sequelize";
import { Logger } from "../logging/logger.js";
import { ChannelBroker } from "../objects/channel/broker.js";
import { ChannelDb } from "../objects/channel/db.js";
import { TaskExecutionDb } from "../objects/task/db.task_execution.js";
import { boundedText } from "../util/util.js";
import { CodingAgentBroker } from "./broker.js";
import { CodingAgentDb } from "./db.coding_agent.js";
import { CodingPreferenceDb } from "./db.coding_preference.js";
import { CodingRunDb } from "./db.coding_run.js";
import { CodingAgentHelper } from "./helper.js";
import { CodingProvider, CodingRun, CodingRunClaim, CodingRunClaimRequest, CodingRunEvent, CodingRunFinish, CodingRunMode, CodingRunProgress } from "./model.js";

const MAX_TEXT_LENGTH = 12000;
const finishedExecutionStatuses = ["completed", "failed", "cancelled", "error"];

export type CodingRunResult =
    | { run: CodingRunDb }
    | { status: 400 | 404 | 409; message: string };

/**
 * The lifecycle of coding runs. Tools create them, machines claim and finish
 * automatic runs, and humans report the results of manual runs. Every
 * change is published as a CodingRunEvent.
 */
export class CodingRunManager {
    private static logger: Logger = Logger.getInstance("CodingRunManager");

    /**
     * Creates the run for a tool call, or returns the run an earlier
     * delivery of the same call created.
     */
    static async create(args: {
        orgId: string;
        userId: string;
        channelId: string;
        threadId: string;
        taskExecutionId: string;
        sourceKey: string;
        mode: CodingRunMode;
        prompt: string;
        provider?: CodingProvider;
        model?: string;
        buildProfile?: string;
    }): Promise<CodingRunDb> {
        const [run, created] = await CodingRunDb.findOrCreate({
            where: {
                taskExecutionId: args.taskExecutionId,
                sourceKey: args.sourceKey,
            },
            defaults: {
                ...args,
                status: args.mode === "automatic" ? "queued" : "open",
            },
        });
        if (created && run.status === "queued") {
            await CodingAgentBroker.publishRunEvent({
                type: "available",
                orgId: run.orgId,
                userId: run.userId,
                runId: run.id,
            });
        }
        return run;
    }

    /**
     * Gives the machine its owner's oldest queued run that it can perform, or
     * the run it was already performing if it reconnects with the same attempt.
     */
    static async claim(agent: CodingAgentDb, request: CodingRunClaimRequest): Promise<CodingRunClaim | undefined> {
        const events: CodingRunEvent[] = [];
        const claim = await CodingRunDb.sequelize!.transaction(async (transaction) => {
            await agent.update({
                workspace: request.workspace,
                provider: request.provider,
                flowId: request.flowId ?? null,
            }, { transaction });

            const running = await CodingRunDb.findOne({
                where: {
                    agentId: agent.id,
                    status: "running",
                },
                transaction,
                lock: transaction.LOCK.UPDATE,
            });
            if (running?.attemptId === request.attemptId) {
                return this.toClaim(running);
            }
            if (running) {
                await this.fail(running, "The machine restarted before it reported a result. Review the checkout before retrying.", transaction);
                events.push({ type: "updated", runId: running.id, status: "failed" });
            }

            const preferences = await CodingPreferenceDb.findOne({
                where: {
                    orgId: agent.orgId,
                    userId: agent.userId,
                },
                transaction,
            });
            if (preferences?.agentId && preferences.agentId !== agent.id) {
                return undefined;
            }

            const run = await CodingRunDb.findOne({
                where: {
                    orgId: agent.orgId,
                    userId: agent.userId,
                    status: "queued",
                    [Op.or]: [
                        { buildProfile: null },
                        { buildProfile: request.buildProfiles },
                    ],
                },
                include: request.flowId ? [{
                    model: ChannelDb,
                    where: {
                        flowId: request.flowId,
                    },
                    required: true,
                }] : [],
                order: [["createdAt", "ASC"], ["id", "ASC"]],
                transaction,
                lock: transaction.LOCK.UPDATE,
            });
            if (!run) {
                return undefined;
            }

            const execution = await TaskExecutionDb.findOne({
                where: {
                    id: run.taskExecutionId,
                    orgId: agent.orgId,
                },
                transaction,
            });
            if (!execution || finishedExecutionStatuses.includes(execution.status)) {
                await this.fail(run, "The task that requested this run is no longer active.", transaction);
                events.push({ type: "updated", runId: run.id, status: "failed" });
                return undefined;
            }

            const provider = (run.provider as CodingProvider | null) ?? (preferences?.provider as CodingProvider | null) ?? request.provider;
            let model = run.model ?? preferences?.modelFor(provider);
            if (!model && provider === request.provider && CodingAgentHelper.isModel(request.defaultModel)) {
                model = request.defaultModel;
            }
            const [claimed] = await CodingRunDb.update(
                {
                    status: "running",
                    agentId: agent.id,
                    agentName: agent.name,
                    attemptId: request.attemptId,
                    provider,
                    model: model ?? null,
                    workspace: request.workspace,
                    claimedAt: new Date(),
                    output: "",
                    outputSequence: 0,
                },
                {
                    where: {
                        id: run.id,
                        status: "queued",
                    },
                    transaction,
                }
            );
            if (!claimed) {
                return undefined;
            }
            await run.reload({ transaction });
            events.push({ type: "updated", runId: run.id, status: "running" });
            return this.toClaim(run);
        });
        await this.publish(events);
        return claim;
    }

    static async progress(agent: CodingAgentDb, runId: string, progress: CodingRunProgress): Promise<CodingRunResult> {
        return CodingRunDb.sequelize!.transaction(async (transaction): Promise<CodingRunResult> => {
            const run = await this.findAttempt(agent, runId, progress.attemptId, transaction);
            if (!run) {
                return { status: 404, message: "Not Found" };
            }
            // Progress can arrive out of order. Keep the newest output only.
            if (run.status === "running" && progress.sequence > run.outputSequence) {
                run.output = progress.output;
                run.outputSequence = progress.sequence;
                if (run.buildProfile && progress.stage) {
                    run.stage = progress.stage;
                }
                await run.save({ transaction });
            }
            return { run };
        });
    }

    static async finish(agent: CodingAgentDb, runId: string, finish: CodingRunFinish): Promise<CodingRunResult> {
        const result = await CodingRunDb.sequelize!.transaction(async (transaction): Promise<CodingRunResult> => {
            const run = await this.findAttempt(agent, runId, finish.attemptId, transaction);
            if (!run) {
                return { status: 404, message: "Not Found" };
            }
            const status = finish.failed ? "failed" : "completed";
            if (run.isFinished()) {
                // A machine may retry a report it is not sure was received.
                const sameCommit = (run.toModel().receipt?.commit ?? null) === (finish.receipt?.commit ?? null);
                if (run.status === status && run.result === finish.result && sameCommit) {
                    return { run };
                }
                return { status: 409, message: "This run has already finished" };
            }
            if (run.buildProfile && !finish.failed && !finish.receipt) {
                return { status: 400, message: "A verified build and commit receipt is required" };
            }
            if (finish.output && finish.output.sequence > run.outputSequence) {
                run.output = finish.output.output;
                run.outputSequence = finish.output.sequence;
            }
            run.status = status;
            run.result = finish.result;
            run.setReceipt(finish.receipt);
            await run.save({ transaction });
            return { run };
        });
        if ("run" in result) {
            await this.publish([{ type: "updated", runId: result.run.id, status: result.run.status as CodingRun["status"] }]);
        }
        return result;
    }

    /**
     * A human reports the result of a manual run, and the task that asked for
     * it continues.
     */
    static async completeManual(args: { orgId: string; runId: string; userId: string; result: unknown }): Promise<CodingRunResult> {
        const text = boundedText(args.result, MAX_TEXT_LENGTH);
        if (!text) {
            return { status: 400, message: `Enter a result of up to ${MAX_TEXT_LENGTH} characters` };
        }
        let completed = false;
        const result = await CodingRunDb.sequelize!.transaction(async (transaction): Promise<CodingRunResult> => {
            const run = await CodingRunDb.findOne({
                where: {
                    id: args.runId,
                    orgId: args.orgId,
                },
                transaction,
                lock: transaction.LOCK.UPDATE,
            });
            if (!run) {
                return { status: 404, message: "Not Found" };
            }
            if (run.mode !== "manual") {
                return { status: 409, message: "The registered machine reports this run's result" };
            }
            if (run.isFinished()) {
                if (run.result === text) {
                    return { run };
                }
                return { status: 409, message: "This run has already finished" };
            }
            run.status = "completed";
            run.result = text;
            await run.save({ transaction });
            completed = true;
            return { run };
        });
        if (completed && "run" in result) {
            const run = result.run;
            await ChannelBroker.publishInboxEvent({
                type: "notify",
                channelId: run.channelId,
                taskExecutionId: run.taskExecutionId,
                threadId: run.threadId,
                senderId: args.userId,
                messageId: run.id,
                text: JSON.stringify({
                    codingRunId: run.id,
                    status: run.status,
                    result: run.result,
                }),
            });
            await this.publish([{ type: "updated", runId: run.id, status: "completed" }]);
        }
        return result;
    }

    private static async findAttempt(agent: CodingAgentDb, runId: string, attemptId: string, transaction: Transaction): Promise<CodingRunDb | null> {
        return CodingRunDb.findOne({
            where: {
                id: runId,
                agentId: agent.id,
                attemptId,
            },
            transaction,
            lock: transaction.LOCK.UPDATE,
        });
    }

    private static async fail(run: CodingRunDb, result: string, transaction: Transaction): Promise<void> {
        run.status = "failed";
        run.result = result;
        await run.save({ transaction });
    }

    private static toClaim(run: CodingRunDb): CodingRunClaim {
        const claim: CodingRunClaim = {
            id: run.id,
            attemptId: run.attemptId!,
            prompt: run.prompt,
            provider: run.provider as CodingProvider,
        };
        if (run.model) {
            claim.model = run.model;
        }
        if (run.buildProfile) {
            claim.buildProfile = run.buildProfile;
        }
        return claim;
    }

    private static async publish(events: CodingRunEvent[]): Promise<void> {
        for (const event of events) {
            await CodingAgentBroker.publishRunEvent(event).catch((error: Error) => {
                this.logger.error(`publish() runId=${event.runId} error=${error.message}`);
            });
        }
    }
}
