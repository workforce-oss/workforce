import bodyParser from "body-parser";
import { Request, Response, Router } from "express";
import { AuthorizationHelper } from "../identity/authorization_helper.js";
import { Logger } from "../logging/logger.js";
import { CrudRouter } from "../objects/base/api.js";
import { reviver } from "../util/json.js";
import { isUuid } from "../util/util.js";
import { GitAuthorizationHelper } from "./authorization_helper.js";
import { GitRepositoryDb } from "./db.git_repository.js";
import { GitRepositoryRequest } from "./model.js";
import { GitStorage } from "./storage.js";

const MAX_DESCRIPTION_LENGTH = 2000;
const DEFAULT_BRANCH = "main";

/**
 * An organization's Git repositories. Served by the Git component, which
 * holds their data. Mounted at /orgs/:orgId/git-repositories
 */
export const GitRepositoryRouter: Router = CrudRouter({
    create: [
        bodyParser.json({
            reviver: reviver,
        }),
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.adminRoles),
        async (req: Request, res: Response) => {
            try {
                const body = req.body as Partial<GitRepositoryRequest> | undefined;
                const invalid = validate(body, true);
                if (invalid) {
                    res.status(400).send([{ message: invalid }]);
                    return;
                }
                const request = body as GitRepositoryRequest;
                if (await nameTaken(req.params.orgId, request.name)) {
                    res.status(400).send([{ message: `A repository named ${request.name} already exists` }]);
                    return;
                }
                const db = new GitRepositoryDb({
                    orgId: req.params.orgId,
                    name: request.name,
                    defaultBranch: DEFAULT_BRANCH,
                });
                db.loadModel(request);
                await db.save();
                try {
                    await GitStorage.create(db);
                } catch (e) {
                    await db.destroy();
                    throw e;
                }
                res.status(201).send(db.toModel());
            } catch (e) {
                Logger.getInstance("git-repository-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error creating repository" }]);
            }
        },
    ],
    read: [
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.readRoles),
        async (req: Request, res: Response) => {
            try {
                const db = await findRepository(req);
                if (!db) {
                    res.status(404).send([{ message: "Not Found" }]);
                    return;
                }
                res.send(db.toModel());
            } catch (e) {
                Logger.getInstance("git-repository-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error reading repository" }]);
            }
        },
    ],
    list: [
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.readRoles),
        async (req: Request, res: Response) => {
            try {
                const found = await GitRepositoryDb.findAll({
                    where: {
                        orgId: req.params.orgId,
                    },
                    order: [["name", "ASC"]],
                });
                res.send(found.map((db) => db.toModel()));
            } catch (e) {
                Logger.getInstance("git-repository-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error listing repositories" }]);
            }
        },
    ],
    update: [
        bodyParser.json({
            reviver: reviver,
        }),
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.adminRoles),
        async (req: Request, res: Response) => {
            try {
                const db = await findRepository(req);
                if (!db) {
                    res.status(404).send([{ message: "Not Found" }]);
                    return;
                }
                const body = req.body as Partial<GitRepositoryRequest> | undefined;
                const invalid = validate(body, false);
                if (invalid) {
                    res.status(400).send([{ message: invalid }]);
                    return;
                }
                const request: GitRepositoryRequest = {
                    name: body?.name ?? db.name,
                    description: body?.description ?? db.description ?? undefined,
                    defaultBranch: body?.defaultBranch ?? db.defaultBranch,
                };
                if (request.name !== db.name && await nameTaken(req.params.orgId, request.name)) {
                    res.status(400).send([{ message: `A repository named ${request.name} already exists` }]);
                    return;
                }
                if (request.defaultBranch !== db.defaultBranch) {
                    await GitStorage.setDefaultBranch(db, request.defaultBranch!);
                }
                db.loadModel(request);
                await db.save();
                res.send(db.toModel());
            } catch (e) {
                Logger.getInstance("git-repository-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error updating repository" }]);
            }
        },
    ],
    delete: [
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.adminRoles),
        async (req: Request, res: Response) => {
            try {
                const db = await findRepository(req);
                if (!db) {
                    res.status(404).send([{ message: "Not Found" }]);
                    return;
                }
                await db.destroy();
                await GitStorage.remove(db);
                res.send({ id: db.id, deleted: true });
            } catch (e) {
                Logger.getInstance("git-repository-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error deleting repository" }]);
            }
        },
    ],
}, [
    (router) => router.get("/:id/branches", [
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.readRoles),
        async (req: Request, res: Response) => {
            try {
                const db = await findRepository(req);
                if (!db) {
                    res.status(404).send([{ message: "Not Found" }]);
                    return;
                }
                res.send(await GitStorage.branches(db));
            } catch (e) {
                Logger.getInstance("git-repository-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error listing branches" }]);
            }
        },
    ]),
]);

function validate(body: Partial<GitRepositoryRequest> | undefined, creating: boolean): string | undefined {
    if (!body || typeof body !== "object") {
        return "Send a repository";
    }
    if ((creating || body.name !== undefined) && !GitStorage.isRepositoryName(body.name)) {
        return "Name the repository with letters, digits, '.', '_' and '-', starting with a letter or digit, without .git";
    }
    if (body.description !== undefined && (typeof body.description !== "string" || body.description.length > MAX_DESCRIPTION_LENGTH)) {
        return `Describe the repository in up to ${MAX_DESCRIPTION_LENGTH} characters`;
    }
    if (body.defaultBranch !== undefined && !GitStorage.isBranchName(body.defaultBranch)) {
        return "Choose a valid default branch name";
    }
    return undefined;
}

async function nameTaken(orgId: string, name: string): Promise<boolean> {
    const count = await GitRepositoryDb.count({
        where: {
            orgId,
            name,
        },
    });
    return count > 0;
}

async function findRepository(req: Request): Promise<GitRepositoryDb | null> {
    if (!isUuid(req.params.id)) {
        return null;
    }
    return GitRepositoryDb.findOne({
        where: {
            id: req.params.id,
            orgId: req.params.orgId,
        },
    });
}
