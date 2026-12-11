import { Request, Response, Router } from "express";
import { AuthorizationHelper } from "../identity/authorization_helper.js";
import { Logger } from "../logging/logger.js";
import { CrudRouter } from "../objects/base/api.js";
import { isUuid } from "../util/util.js";
import { GitAuthorizationHelper } from "./authorization_helper.js";
import { CheckManager, CheckRunError } from "./check_manager.js";
import { GitCheckRunDb } from "./db.git_check_run.js";
import { GitPullRequestDb } from "./db.git_pull_request.js";
import { GitRepositoryDb } from "./db.git_repository.js";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const commitPattern = /^[0-9a-f]{40,64}$/;

const logger = Logger.getInstance("git-check-run-api");

/**
 * A repository's check runs. Pushes and pull requests start them, so they
 * can't be created, changed or deleted here: only read, run again or
 * cancelled. Served by the Git component. Mounted at
 * /orgs/:orgId/git-repositories/:repositoryId/check-runs
 */
export const GitCheckRunRouter: Router = CrudRouter({
    create: [
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.writeRoles),
        (_req: Request, res: Response) => {
            res.status(405).send([{ message: "Push, or open a pull request, to start checks" }]);
        },
    ],
    read: [
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.readRoles),
        handler("reading check run", async (req, res, repository) => {
            const run = await findRun(repository, req.params.id);
            if (!run) {
                res.status(404).send([{ message: "Not Found" }]);
                return;
            }
            res.send(run.toModel({ output: true }));
        }),
    ],
    // The newest runs, of a commit, a branch or a pull request (by number) when asked.
    list: [
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.readRoles),
        handler("listing check runs", async (req, res, repository) => {
            const where: Record<string, unknown> = {
                repositoryId: repository.id,
            };
            const { commit, branch, pullRequest, limit } = req.query;
            if (commit !== undefined) {
                if (typeof commit !== "string" || !commitPattern.test(commit)) {
                    res.status(400).send([{ message: "Name a commit by its full hash" }]);
                    return;
                }
                where.commit = commit;
            }
            if (branch !== undefined) {
                if (typeof branch !== "string" || !branch) {
                    res.status(400).send([{ message: "Name a branch" }]);
                    return;
                }
                where.branch = branch;
            }
            if (pullRequest !== undefined) {
                const found = typeof pullRequest === "string" && /^[1-9][0-9]{0,8}$/.test(pullRequest) ? await GitPullRequestDb.findOne({
                    where: {
                        repositoryId: repository.id,
                        number: parseInt(pullRequest, 10),
                    },
                }) : null;
                if (!found) {
                    res.send([]);
                    return;
                }
                where.pullRequestId = found.id;
            }
            const count = typeof limit === "string" && /^[1-9][0-9]{0,3}$/.test(limit) ? Math.min(parseInt(limit, 10), MAX_LIMIT) : DEFAULT_LIMIT;
            const runs = await GitCheckRunDb.findAll({
                where,
                include: [GitPullRequestDb],
                order: [["createdAt", "DESC"]],
                limit: count,
            });
            res.send(runs.map((run) => run.toModel()));
        }),
    ],
    update: [
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.writeRoles),
        (_req: Request, res: Response) => {
            res.status(405).send([{ message: "Run the check again, or cancel it" }]);
        },
    ],
    delete: [
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.writeRoles),
        (_req: Request, res: Response) => {
            res.status(405).send([{ message: "Check runs are kept with their repository" }]);
        },
    ],
}, [
    (router) => router.post("/:id/rerun", [
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.writeRoles),
        handler("running check again", async (req, res, repository) => {
            const run = await findRun(repository, req.params.id);
            if (!run) {
                res.status(404).send([{ message: "Not Found" }]);
                return;
            }
            const again = await CheckManager.rerun(run);
            res.status(201).send(again.toModel());
        }),
    ]),
    (router) => router.post("/:id/cancel", [
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.writeRoles),
        handler("cancelling check run", async (req, res, repository) => {
            const run = await findRun(repository, req.params.id);
            if (!run) {
                res.status(404).send([{ message: "Not Found" }]);
                return;
            }
            if (run.status !== "queued" && run.status !== "running") {
                res.status(400).send([{ message: `The run has ${run.status === "cancelled" ? "been cancelled" : "finished"}` }]);
                return;
            }
            const cancelled = await CheckManager.cancel(run);
            res.send(cancelled.toModel());
        }),
    ]),
]);

/*
 * Finds the repository in the caller's organization, runs the route, and
 * answers a CheckRunError with 400 and its message.
 */
function handler(doing: string, route: (req: Request, res: Response, repository: GitRepositoryDb) => Promise<void>) {
    return async (req: Request, res: Response) => {
        try {
            const repository = isUuid(req.params.repositoryId) ? await GitRepositoryDb.findOne({
                where: {
                    id: req.params.repositoryId,
                    orgId: req.params.orgId,
                },
            }) : null;
            if (!repository) {
                res.status(404).send([{ message: "Not Found" }]);
                return;
            }
            await route(req, res, repository);
        } catch (e) {
            if (e instanceof CheckRunError) {
                res.status(400).send([{ message: e.message }]);
                return;
            }
            logger.error(`${req.originalUrl} ${(e as Error).message}`, e);
            res.status(500).send([{ message: `Unknown Error ${doing}` }]);
        }
    };
}

async function findRun(repository: GitRepositoryDb, id: string): Promise<GitCheckRunDb | null> {
    if (!isUuid(id)) {
        return null;
    }
    return GitCheckRunDb.findOne({
        where: {
            id,
            repositoryId: repository.id,
        },
        include: [GitPullRequestDb],
    });
}
