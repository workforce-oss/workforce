import bodyParser from "body-parser";
import { Request, Response, Router } from "express";
import { AuthorizationHelper } from "../identity/authorization_helper.js";
import { Logger } from "../logging/logger.js";
import { CrudRouter } from "../objects/base/api.js";
import { reviver } from "../util/json.js";
import { boundedText, isUuid } from "../util/util.js";
import { CodingAgentDb } from "./db.coding_agent.js";
import { CodingAgentRepositoryDb } from "./db.coding_agent_repository.js";
import { CodingAgentHelper } from "./helper.js";
import { CodingAgentPairing } from "./model.js";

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
});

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
