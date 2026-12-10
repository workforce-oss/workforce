import { Op } from "sequelize";
import { SubscriptionProvider } from "../objects/worker/impl/ai/ai_models.js";
import { CodingAgentBroker } from "./broker.js";
import { CodingAgentDb } from "./db.coding_agent.js";
import { CodingTurnDb } from "./db.coding_turn.js";
import { CodingTurnClaim, CodingTurnClaimRequest, CodingTurnFinish } from "./model.js";

/**
 * The lifecycle of turns that subscription workers send to their machines.
 * Workers queue and withdraw turns; machines claim them and answer. A turn
 * is deleted once it is answered or withdrawn.
 */
export class CodingTurnManager {
    static async create(args: {
        orgId: string;
        agentId: string;
        taskExecutionId: string;
        provider: SubscriptionProvider;
        prompt: string;
    }): Promise<CodingTurnDb> {
        const turn = await CodingTurnDb.create({
            ...args,
            status: "queued",
        });
        await CodingAgentBroker.publishTurnEvent({
            type: "available",
            agentId: turn.agentId,
            turnId: turn.id,
        });
        return turn;
    }

    /**
     * Gives the machine its oldest queued turn that it has a CLI for. Turns an
     * earlier connection claimed but never answered are queued again first.
     */
    static async claim(agent: CodingAgentDb, request: CodingTurnClaimRequest): Promise<CodingTurnClaim | undefined> {
        return CodingTurnDb.sequelize!.transaction(async (transaction) => {
            await CodingTurnDb.update(
                {
                    status: "queued",
                    connectionId: null,
                    claimedAt: null,
                },
                {
                    where: {
                        agentId: agent.id,
                        status: "running",
                        connectionId: {
                            [Op.ne]: request.connectionId,
                        },
                    },
                    transaction,
                }
            );
            const turn = await CodingTurnDb.findOne({
                where: {
                    agentId: agent.id,
                    status: "queued",
                    provider: request.providers,
                },
                order: [["createdAt", "ASC"], ["id", "ASC"]],
                transaction,
                lock: transaction.LOCK.UPDATE,
            });
            if (!turn) {
                return undefined;
            }
            turn.status = "running";
            turn.connectionId = request.connectionId;
            turn.claimedAt = new Date();
            await turn.save({ transaction });
            return turn.toClaim();
        });
    }

    /**
     * Records the machine's answer. Only the connection that claimed the turn
     * may answer it, and only once.
     */
    static async finish(agent: CodingAgentDb, turnId: string, finish: CodingTurnFinish): Promise<boolean> {
        const answered = await CodingTurnDb.destroy({
            where: {
                id: turnId,
                agentId: agent.id,
                status: "running",
                connectionId: finish.connectionId,
            },
        });
        if (!answered) {
            return false;
        }
        await CodingAgentBroker.publishTurnEvent({
            type: "finished",
            turnId,
            failed: finish.failed,
            output: finish.output,
        });
        return true;
    }

    // Withdraws a turn the worker no longer waits for, and tells the machine to stop it.
    static async cancel(turn: CodingTurnDb): Promise<void> {
        const withdrawn = await CodingTurnDb.destroy({
            where: {
                id: turn.id,
            },
        });
        if (withdrawn) {
            await CodingAgentBroker.publishTurnEvent({
                type: "cancelled",
                agentId: turn.agentId,
                turnId: turn.id,
            });
        }
    }
}
