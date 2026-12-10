import bodyParser from "body-parser";
import { Request, Response, Router } from "express";
import { Op } from "sequelize";
import { Logger } from "../logging/logger.js";
import { reviver } from "../util/json.js";
import { boundedText, isUuid } from "../util/util.js";
import { CodingAgentAuthorizationHelper } from "./authorization_helper.js";
import { CodingAgentDb } from "./db.coding_agent.js";
import { CodingAgentHelper } from "./helper.js";
import { subscriptionProviders } from "../objects/worker/impl/ai/ai_models.js";
import { CodingAgentRegistration, CodingRunClaimRequest, CodingRunFinish, CodingRunProgress, CodingRunStage, CodingTurnClaimRequest, CodingTurnFinish } from "./model.js";
import { CodingRunManager } from "./run_manager.js";
import { CodingTurnManager } from "./turn_manager.js";

const MAX_OUTPUT_LENGTH = 12000;
const MAX_RESULT_LENGTH = 12000;
// A turn's reply carries the conversation's next message or function calls.
const MAX_TURN_OUTPUT_LENGTH = 1_000_000;
const stages: CodingRunStage[] = ["coding", "building", "committing"];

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

    router.post("/runs/claim", [
        bodyParser.json({
            reviver: reviver,
            limit: "16kb",
        }),
        CodingAgentAuthorizationHelper.withDeviceToken(),
        async (req: Request, res: Response) => {
            res.set("Cache-Control", "no-store");
            const agent = res.locals.agent as CodingAgentDb;
            const body = (req.body ?? {}) as Partial<CodingRunClaimRequest>;
            const workspace = boundedText(body.workspace, 2048);
            if (!isUuid(body.connectionId) || !isUuid(body.attemptId) || !CodingAgentHelper.isProvider(body.provider) || !workspace ||
                (body.flowId !== undefined && !isUuid(body.flowId)) ||
                !Array.isArray(body.buildProfiles) || !body.buildProfiles.every((profile) => typeof profile === "string")) {
                res.status(400).send([{ message: "Invalid claim" }]);
                return;
            }
            // Only the machine's current relay connection may take work.
            if (agent.connectionId !== body.connectionId) {
                res.status(409).send([{ message: "Connect the machine before claiming runs" }]);
                return;
            }
            try {
                const claim = await CodingRunManager.claim(agent, {
                    connectionId: body.connectionId,
                    attemptId: body.attemptId,
                    provider: body.provider,
                    workspace,
                    flowId: body.flowId,
                    defaultModel: body.defaultModel,
                    buildProfiles: body.buildProfiles,
                });
                if (!claim) {
                    res.status(204).send();
                    return;
                }
                res.send(claim);
            } catch (e) {
                Logger.getInstance("coding-agent-device-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error claiming run" }]);
            }
        },
    ]);

    router.post("/runs/:id/progress", [
        bodyParser.json({
            reviver: reviver,
            limit: "64kb",
        }),
        CodingAgentAuthorizationHelper.withDeviceToken(),
        async (req: Request, res: Response) => {
            const body = (req.body ?? {}) as Partial<CodingRunProgress>;
            if (!isUuid(req.params.id) || !isUuid(body.attemptId) || !isSequence(body.sequence) ||
                typeof body.output !== "string" || body.output.length > MAX_OUTPUT_LENGTH ||
                (body.stage !== undefined && !stages.includes(body.stage))) {
                res.status(400).send([{ message: "Invalid progress" }]);
                return;
            }
            try {
                const result = await CodingRunManager.progress(res.locals.agent as CodingAgentDb, req.params.id, {
                    attemptId: body.attemptId,
                    sequence: body.sequence,
                    output: body.output,
                    stage: body.stage,
                });
                if ("status" in result) {
                    res.status(result.status).send([{ message: result.message }]);
                    return;
                }
                res.status(204).send();
            } catch (e) {
                Logger.getInstance("coding-agent-device-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error recording progress" }]);
            }
        },
    ]);

    router.post("/runs/:id/finish", [
        bodyParser.json({
            reviver: reviver,
            limit: "128kb",
        }),
        CodingAgentAuthorizationHelper.withDeviceToken(),
        async (req: Request, res: Response) => {
            const body = (req.body ?? {}) as Partial<CodingRunFinish>;
            const result = boundedText(body.result, MAX_RESULT_LENGTH);
            const output = body.output;
            if (!isUuid(req.params.id) || !isUuid(body.attemptId) || typeof body.failed !== "boolean" || !result ||
                (body.receipt !== undefined && !CodingAgentHelper.isReceipt(body.receipt)) ||
                (output !== undefined && (!isSequence(output.sequence) || typeof output.output !== "string" || output.output.length > MAX_OUTPUT_LENGTH))) {
                res.status(400).send([{ message: "Invalid result" }]);
                return;
            }
            try {
                const finished = await CodingRunManager.finish(res.locals.agent as CodingAgentDb, req.params.id, {
                    attemptId: body.attemptId,
                    failed: body.failed,
                    result,
                    receipt: body.receipt,
                    output,
                });
                if ("status" in finished) {
                    res.status(finished.status).send([{ message: finished.message }]);
                    return;
                }
                res.send(finished.run.toModel());
            } catch (e) {
                Logger.getInstance("coding-agent-device-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error finishing run" }]);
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

function isSequence(value: unknown): value is number {
    return Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= 2147483647;
}
