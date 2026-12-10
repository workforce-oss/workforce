import bodyParser from "body-parser";
import { Request, Response, Router } from "express";
import { AuthorizationHelper } from "../identity/authorization_helper.js";
import { Logger } from "../logging/logger.js";
import { CrudRouter } from "../objects/base/api.js";
import { reviver } from "../util/json.js";
import { boundedText, isUuid } from "../util/util.js";
import { CodingAgentDb } from "./db.coding_agent.js";
import { CodingAgentRepositoryDb } from "./db.coding_agent_repository.js";
import { CodingPreferenceDb } from "./db.coding_preference.js";
import { CodingAgentHelper } from "./helper.js";
import { CodingAgentPairing, CodingPreferences } from "./model.js";

const MAX_NAME_LENGTH = 80;

/**
 * The signed-in user's registered machines and their defaults.
 * Mounted at /orgs/:orgId/coding-agents
 */
export const CodingAgentRouter: Router = CrudRouter({
    create: [
        bodyParser.json({
            reviver: reviver,
        }),
        AuthorizationHelper.withOrgRole(CodingAgentHelper.roles),
        async (req: Request, res: Response) => {
            try {
                const name = boundedText((req.body as { name?: unknown } | undefined)?.name, MAX_NAME_LENGTH);
                if (!name) {
                    res.status(400).send([{ message: `Enter a machine name of up to ${MAX_NAME_LENGTH} characters` }]);
                    return;
                }
                // The code is shown once. The machine exchanges it for its own token.
                const code = CodingAgentHelper.newSecret();
                const db = await CodingAgentDb.create({
                    orgId: req.params.orgId,
                    userId: req.auth!.payload.sub!,
                    name,
                    secretDigest: CodingAgentHelper.digest(code),
                    pairingExpiresAt: new Date(Date.now() + CodingAgentHelper.pairingWindowMs),
                });
                const pairing: CodingAgentPairing = {
                    id: db.id,
                    code,
                };
                res.status(201).send(pairing);
            } catch (e) {
                Logger.getInstance("coding-agent-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error creating coding agent" }]);
            }
        },
    ],
    read: [
        AuthorizationHelper.withOrgRole(CodingAgentHelper.roles),
        async (req: Request, res: Response) => {
            try {
                const db = await findOwnAgent(req);
                if (!db) {
                    res.status(404).send([{ message: "Not Found" }]);
                    return;
                }
                res.send(db.toModel());
            } catch (e) {
                Logger.getInstance("coding-agent-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error reading coding agent" }]);
            }
        },
    ],
    list: [
        AuthorizationHelper.withOrgRole(CodingAgentHelper.roles),
        async (req: Request, res: Response) => {
            try {
                const found = await CodingAgentDb.findAll({
                    where: {
                        orgId: req.params.orgId,
                        userId: req.auth!.payload.sub!,
                    },
                    include: [CodingAgentRepositoryDb],
                    order: [["createdAt", "ASC"]],
                });
                res.send(found.map((db) => db.toModel()));
            } catch (e) {
                Logger.getInstance("coding-agent-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error listing coding agents" }]);
            }
        },
    ],
    update: [
        bodyParser.json({
            reviver: reviver,
        }),
        AuthorizationHelper.withOrgRole(CodingAgentHelper.roles),
        async (req: Request, res: Response) => {
            try {
                const db = await findOwnAgent(req);
                if (!db) {
                    res.status(404).send([{ message: "Not Found" }]);
                    return;
                }
                const name = boundedText((req.body as { name?: unknown } | undefined)?.name, MAX_NAME_LENGTH);
                if (!name) {
                    res.status(400).send([{ message: `Enter a machine name of up to ${MAX_NAME_LENGTH} characters` }]);
                    return;
                }
                db.name = name;
                await db.save();
                res.send(db.toModel());
            } catch (e) {
                Logger.getInstance("coding-agent-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error updating coding agent" }]);
            }
        },
    ],
    delete: [
        AuthorizationHelper.withOrgRole(CodingAgentHelper.roles),
        async (req: Request, res: Response) => {
            try {
                const db = await findOwnAgent(req);
                if (!db) {
                    res.status(404).send([{ message: "Not Found" }]);
                    return;
                }
                // Revokes the machine. Its relay connection closes at the next heartbeat.
                await db.destroy();
                res.send({ id: req.params.id, deleted: true });
            } catch (e) {
                Logger.getInstance("coding-agent-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error deleting coding agent" }]);
            }
        },
    ],
}, [
    (router: Router) => {
        router.get("/preferences", [
            AuthorizationHelper.withOrgRole(CodingAgentHelper.roles),
            async (req: Request, res: Response) => {
                try {
                    const db = await CodingPreferenceDb.findOne({
                        where: {
                            orgId: req.params.orgId,
                            userId: req.auth!.payload.sub!,
                        },
                    });
                    const preferences: CodingPreferences = db?.toModel() ?? { models: {} };
                    res.send(preferences);
                } catch (e) {
                    Logger.getInstance("coding-agent-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                    res.status(500).send([{ message: "Unknown Error reading coding preferences" }]);
                }
            },
        ]);
        router.put("/preferences", [
            bodyParser.json({
                reviver: reviver,
            }),
            AuthorizationHelper.withOrgRole(CodingAgentHelper.roles),
            async (req: Request, res: Response) => {
                try {
                    const orgId = req.params.orgId;
                    const userId = req.auth!.payload.sub!;
                    const body = (req.body ?? {}) as Partial<CodingPreferences>;
                    if (body.provider !== undefined && !CodingAgentHelper.isProvider(body.provider)) {
                        res.status(400).send([{ message: "Choose codex or claude" }]);
                        return;
                    }
                    const models = body.models ?? {};
                    if (typeof models !== "object" || Array.isArray(models) ||
                        !Object.entries(models).every(([provider, model]) => CodingAgentHelper.isProvider(provider) && (model === undefined || CodingAgentHelper.isModel(model)))) {
                        res.status(400).send([{ message: "Enter a model ID or alias for each provider" }]);
                        return;
                    }
                    if (body.agentId !== undefined) {
                        const agent = isUuid(body.agentId) ? await CodingAgentDb.findOne({
                            where: {
                                id: body.agentId,
                                orgId,
                                userId,
                                pairingExpiresAt: null,
                            },
                        }) : null;
                        if (!agent) {
                            res.status(404).send([{ message: "Machine not found" }]);
                            return;
                        }
                    }
                    const preferences: CodingPreferences = {
                        agentId: body.agentId,
                        provider: body.provider,
                        models,
                    };
                    const [db] = await CodingPreferenceDb.findOrCreate({
                        where: {
                            orgId,
                            userId,
                        },
                        defaults: {
                            orgId,
                            userId,
                        },
                    });
                    db.loadModel(preferences);
                    await db.save();
                    res.send(db.toModel());
                } catch (e) {
                    Logger.getInstance("coding-agent-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                    res.status(500).send([{ message: "Unknown Error updating coding preferences" }]);
                }
            },
        ]);
    },
]);

async function findOwnAgent(req: Request): Promise<CodingAgentDb | null> {
    if (!isUuid(req.params.id)) {
        return null;
    }
    return CodingAgentDb.findOne({
        where: {
            id: req.params.id,
            orgId: req.params.orgId,
            userId: req.auth!.payload.sub!,
        },
        include: [CodingAgentRepositoryDb],
    });
}
