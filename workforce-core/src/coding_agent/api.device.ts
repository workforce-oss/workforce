import bodyParser from "body-parser";
import { Request, Response, Router } from "express";
import { Op } from "sequelize";
import { Logger } from "../logging/logger.js";
import { reviver } from "../util/json.js";
import { isUuid } from "../util/util.js";
import { CodingAgentAuthorizationHelper } from "./authorization_helper.js";
import { CodingAgentDb } from "./db.coding_agent.js";
import { CodingAgentHelper } from "./helper.js";
import { subscriptionProviders } from "../objects/worker/impl/ai/ai_models.js";
import { CodingAgentRegistration, CodingTurnClaimRequest, CodingTurnFinish } from "./model.js";
import { CodingTurnManager } from "./turn_manager.js";

// A turn's reply carries the conversation's next message or function calls.
const MAX_TURN_OUTPUT_LENGTH = 1_000_000;

/**
 * The API a registered machine uses. Machines authenticate with their
 * device token, not a user's JWT.
 * Mounted at /coding-agent
 */
export const CodingAgentDeviceRouter: Router = (() => {
    const router = Router({ mergeParams: true });

    router.post("/register", [
        async (req: Request, res: Response) => {
            res.set("Cache-Control", "no-store");
            const code = CodingAgentHelper.bearerSecret(req.headers.authorization);
            if (!code) {
                res.status(401).send([{ message: "Unauthorized" }]);
                return;
            }
            try {
                const token = CodingAgentHelper.newSecret();
                // The pairing code works once, and only until it expires.
                const agentId = await CodingAgentDb.sequelize!.transaction(async (transaction) => {
                    const agent = await CodingAgentDb.findOne({
                        where: {
                            secretDigest: CodingAgentHelper.digest(code),
                            pairingExpiresAt: {
                                [Op.gt]: new Date(),
                            },
                        },
                        transaction,
                        lock: transaction.LOCK.UPDATE,
                    });
                    if (!agent) {
                        return undefined;
                    }
                    agent.secretDigest = CodingAgentHelper.digest(token);
                    agent.pairingExpiresAt = null;
                    await agent.save({ transaction });
                    return agent.id;
                });
                if (!agentId) {
                    res.status(401).send([{ message: "Pairing code expired or already used" }]);
                    return;
                }
                const registration: CodingAgentRegistration = {
                    id: agentId,
                    token,
                };
                res.status(201).send(registration);
            } catch (e) {
                Logger.getInstance("coding-agent-device-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error registering machine" }]);
            }
        },
    ]);

    router.post("/turns/claim", [
        bodyParser.json({
            reviver: reviver,
            limit: "16kb",
        }),
        CodingAgentAuthorizationHelper.withDeviceToken(),
        async (req: Request, res: Response) => {
            res.set("Cache-Control", "no-store");
            const agent = res.locals.agent as CodingAgentDb;
            const body = (req.body ?? {}) as Partial<CodingTurnClaimRequest>;
            if (!isUuid(body.connectionId) || !Array.isArray(body.providers) ||
                !body.providers.every((provider) => subscriptionProviders.includes(provider))) {
                res.status(400).send([{ message: "Invalid claim" }]);
                return;
            }
            if (agent.connectionId !== body.connectionId) {
                res.status(409).send([{ message: "Connect the machine before claiming turns" }]);
                return;
            }
            try {
                const claim = await CodingTurnManager.claim(agent, {
                    connectionId: body.connectionId,
                    providers: body.providers,
                });
                if (!claim) {
                    res.status(204).send();
                    return;
                }
                res.send(claim);
            } catch (e) {
                Logger.getInstance("coding-agent-device-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error claiming turn" }]);
            }
        },
    ]);

    router.post("/turns/:id/finish", [
        bodyParser.json({
            reviver: reviver,
            limit: "2mb",
        }),
        CodingAgentAuthorizationHelper.withDeviceToken(),
        async (req: Request, res: Response) => {
            const body = (req.body ?? {}) as Partial<CodingTurnFinish>;
            if (!isUuid(req.params.id) || !isUuid(body.connectionId) || typeof body.failed !== "boolean" ||
                typeof body.output !== "string" || body.output.length > MAX_TURN_OUTPUT_LENGTH) {
                res.status(400).send([{ message: "Invalid answer" }]);
                return;
            }
            try {
                // The worker may have withdrawn the turn, or another connection taken it over.
                const answered = await CodingTurnManager.finish(res.locals.agent as CodingAgentDb, req.params.id, {
                    connectionId: body.connectionId,
                    failed: body.failed,
                    output: body.output,
                });
                if (!answered) {
                    res.status(404).send([{ message: "Not Found" }]);
                    return;
                }
                res.status(204).send();
            } catch (e) {
                Logger.getInstance("coding-agent-device-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error answering turn" }]);
            }
        },
    ]);

    return router;
})();
