import bodyParser from "body-parser";
import { randomBytes } from "crypto";
import { Request, Response, Router } from "express";
import { Logger } from "../logging/logger.js";
import { CrudRouter } from "../objects/base/api.js";
import { reviver } from "../util/json.js";
import { boundedText, isUuid } from "../util/util.js";
import { UserAccessTokenHelper } from "./access_token_helper.js";
import { AuthorizationHelper } from "./authorization_helper.js";
import { UserAccessTokenDb } from "./db.user_access_token.js";
import { UserAccessTokenCreated, UserAccessTokenRequest, workerRoles } from "./model.js";

const MAX_NAME_LENGTH = 80;
const DEFAULT_EXPIRY_DAYS = 90;
const MAX_EXPIRY_DAYS = 365;
const MAX_TOKENS_PER_USER = 50;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The signed-in user's personal access tokens in an organization.
 * Mounted at /orgs/:orgId/access-tokens
 */
export const UserAccessTokenRouter: Router = CrudRouter({
    create: [
        bodyParser.json({
            reviver: reviver,
        }),
        AuthorizationHelper.withOrgRole([...workerRoles]),
        async (req: Request, res: Response) => {
            try {
                const body = req.body as Partial<UserAccessTokenRequest> | undefined;
                const name = boundedText(body?.name, MAX_NAME_LENGTH);
                if (!name) {
                    res.status(400).send([{ message: `Enter a token name of up to ${MAX_NAME_LENGTH} characters` }]);
                    return;
                }
                const days = body?.expiresInDays ?? DEFAULT_EXPIRY_DAYS;
                if (!Number.isInteger(days) || days < 1 || days > MAX_EXPIRY_DAYS) {
                    res.status(400).send([{ message: `Choose an expiry of 1 to ${MAX_EXPIRY_DAYS} days` }]);
                    return;
                }
                const userId = req.auth!.payload.sub!;
                const count = await UserAccessTokenDb.count({
                    where: {
                        orgId: req.params.orgId,
                        userId,
                    },
                });
                if (count >= MAX_TOKENS_PER_USER) {
                    res.status(400).send([{ message: `Revoke a token first: each person can have ${MAX_TOKENS_PER_USER}` }]);
                    return;
                }
                // Shown once; only its digest is kept.
                const token = `${UserAccessTokenHelper.prefix}${randomBytes(32).toString("base64url")}`;
                const db = await UserAccessTokenDb.create({
                    orgId: req.params.orgId,
                    userId,
                    name,
                    tokenDigest: UserAccessTokenHelper.digest(token),
                    expiresAt: new Date(Date.now() + days * DAY_MS),
                });
                const created: UserAccessTokenCreated = {
                    ...db.toModel(),
                    token,
                };
                res.status(201).send(created);
            } catch (e) {
                Logger.getInstance("access-token-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error creating access token" }]);
            }
        },
    ],
    read: [
        AuthorizationHelper.withOrgRole([...workerRoles]),
        async (req: Request, res: Response) => {
            try {
                const db = await findOwnToken(req);
                if (!db) {
                    res.status(404).send([{ message: "Not Found" }]);
                    return;
                }
                res.send(db.toModel());
            } catch (e) {
                Logger.getInstance("access-token-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error reading access token" }]);
            }
        },
    ],
    list: [
        AuthorizationHelper.withOrgRole([...workerRoles]),
        async (req: Request, res: Response) => {
            try {
                const found = await UserAccessTokenDb.findAll({
                    where: {
                        orgId: req.params.orgId,
                        userId: req.auth!.payload.sub!,
                    },
                    order: [["createdAt", "ASC"]],
                });
                res.send(found.map((db) => db.toModel()));
            } catch (e) {
                Logger.getInstance("access-token-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error listing access tokens" }]);
            }
        },
    ],
    update: [
        AuthorizationHelper.withOrgRole([...workerRoles]),
        (_req: Request, res: Response) => {
            res.status(405).send([{ message: "Access tokens can't be changed. Create a new one." }]);
        },
    ],
    delete: [
        AuthorizationHelper.withOrgRole([...workerRoles]),
        async (req: Request, res: Response) => {
            try {
                const db = await findOwnToken(req);
                if (!db) {
                    res.status(404).send([{ message: "Not Found" }]);
                    return;
                }
                await db.destroy();
                res.send({ id: db.id, deleted: true });
            } catch (e) {
                Logger.getInstance("access-token-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error deleting access token" }]);
            }
        },
    ],
});

async function findOwnToken(req: Request): Promise<UserAccessTokenDb | null> {
    if (!isUuid(req.params.id)) {
        return null;
    }
    return UserAccessTokenDb.findOne({
        where: {
            id: req.params.id,
            orgId: req.params.orgId,
            userId: req.auth!.payload.sub!,
        },
    });
}
