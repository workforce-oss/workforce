import bodyParser from "body-parser";
import { Request, Response, Router } from "express";
import { AuthorizationHelper } from "../identity/authorization_helper.js";
import { UserDb } from "../identity/db.user.js";
import { Logger } from "../logging/logger.js";
import { CrudRouter } from "../objects/base/api.js";
import { reviver } from "../util/json.js";
import { isUuid } from "../util/util.js";
import { GitAuthorizationHelper } from "./authorization_helper.js";
import { GitPullRequestDb } from "./db.git_pull_request.js";
import { GitPullRequestCommentDb } from "./db.git_pull_request_comment.js";
import { GitPullRequestReviewDb } from "./db.git_pull_request_review.js";
import { GitRepositoryDb } from "./db.git_repository.js";
import { GitPullRequestDetail, GitPullRequestRequest, GitPullRequestStatus, GitReviewState } from "./model.js";
import { PullRequestError, PullRequestManager } from "./pull_request_manager.js";
import { GitStorage } from "./storage.js";

const MAX_TITLE_LENGTH = 200;
const MAX_BODY_LENGTH = 65_536;
const MAX_PATH_LENGTH = 4096;
const statuses: GitPullRequestStatus[] = ["open", "merged", "closed"];
const reviewStates: GitReviewState[] = ["approved", "changes_requested"];

const logger = Logger.getInstance("git-pull-request-api");

/**
 * A repository's pull requests, addressed by number. Served by the Git
 * component. Mounted at /orgs/:orgId/git-repositories/:repositoryId/pull-requests
 */
export const GitPullRequestRouter: Router = CrudRouter({
    create: [
        bodyParser.json({
            reviver: reviver,
        }),
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.writeRoles),
        handler("creating pull request", async (req, res, repository) => {
            const body = req.body as Partial<GitPullRequestRequest> | undefined;
            const title = typeof body?.title === "string" ? body.title.trim() : "";
            if (!title || title.length > MAX_TITLE_LENGTH) {
                res.status(400).send([{ message: `Give the pull request a title of up to ${MAX_TITLE_LENGTH} characters` }]);
                return;
            }
            if (!GitStorage.isBranchName(body?.sourceBranch) || !GitStorage.isBranchName(body?.targetBranch)) {
                res.status(400).send([{ message: "Choose a source and a target branch" }]);
                return;
            }
            if (body.body !== undefined && (typeof body.body !== "string" || body.body.length > MAX_BODY_LENGTH)) {
                res.status(400).send([{ message: `Describe the pull request in up to ${MAX_BODY_LENGTH} characters` }]);
                return;
            }
            const created = await PullRequestManager.open(repository, {
                title,
                body: body.body,
                sourceBranch: body.sourceBranch,
                targetBranch: body.targetBranch,
            }, req.auth!.payload.sub!);
            res.status(201).send(await detail(created));
        }),
    ],
    read: [
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.readRoles),
        handler("reading pull request", async (req, res, repository) => {
            const pullRequest = await findPullRequest(repository, req.params.id);
            if (!pullRequest) {
                res.status(404).send([{ message: "Not Found" }]);
                return;
            }
            res.send(await detail(pullRequest));
        }),
    ],
    list: [
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.readRoles),
        handler("listing pull requests", async (req, res, repository) => {
            const status = req.query.status;
            const where: Record<string, unknown> = {
                repositoryId: repository.id,
            };
            if (status !== "all") {
                where.status = statuses.includes(status as GitPullRequestStatus) ? status : "open";
            }
            const found = await GitPullRequestDb.findAll({
                where,
                include: [UserDb],
                order: [["number", "DESC"]],
            });
            res.send(found.map((pullRequest) => pullRequest.toModel()));
        }),
    ],
    update: [
        bodyParser.json({
            reviver: reviver,
        }),
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.writeRoles),
        handler("updating pull request", async (req, res, repository) => {
            const pullRequest = await findPullRequest(repository, req.params.id);
            if (!pullRequest) {
                res.status(404).send([{ message: "Not Found" }]);
                return;
            }
            const body = req.body as Partial<GitPullRequestRequest> | undefined;
            if (body?.title !== undefined) {
                const title = typeof body.title === "string" ? body.title.trim() : "";
                if (!title || title.length > MAX_TITLE_LENGTH) {
                    res.status(400).send([{ message: `Give the pull request a title of up to ${MAX_TITLE_LENGTH} characters` }]);
                    return;
                }
                pullRequest.title = title;
            }
            if (body?.body !== undefined) {
                if (typeof body.body !== "string" || body.body.length > MAX_BODY_LENGTH) {
                    res.status(400).send([{ message: `Describe the pull request in up to ${MAX_BODY_LENGTH} characters` }]);
                    return;
                }
                pullRequest.body = body.body;
            }
            await pullRequest.save();
            res.send(await detail(pullRequest));
        }),
    ],
    delete: [
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.writeRoles),
        (_req: Request, res: Response) => {
            res.status(405).send([{ message: "Close the pull request instead" }]);
        },
    ],
}, [
    (router) => router.get("/:id/diff", [
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.readRoles),
        handler("reading pull request diff", async (req, res, repository) => {
            const pullRequest = await findPullRequest(repository, req.params.id);
            if (!pullRequest) {
                res.status(404).send([{ message: "Not Found" }]);
                return;
            }
            // An open pull request shows its branches now; a finished one, the commits it had.
            const source = pullRequest.status === "open"
                ? await GitStorage.resolve(repository, pullRequest.sourceBranch) ?? pullRequest.sourceCommit
                : pullRequest.sourceCommit;
            const target = pullRequest.status === "merged" && pullRequest.mergeCommit
                ? `${pullRequest.mergeCommit}^1`
                : await GitStorage.resolve(repository, pullRequest.targetBranch);
            if (!source || !target) {
                res.status(400).send([{ message: "A branch of this pull request no longer exists" }]);
                return;
            }
            res.send(await GitStorage.diff(repository, target, source));
        }),
    ]),
    (router) => router.post("/:id/comments", [
        bodyParser.json({
            reviver: reviver,
        }),
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.writeRoles),
        handler("commenting on pull request", async (req, res, repository) => {
            const pullRequest = await findPullRequest(repository, req.params.id);
            if (!pullRequest) {
                res.status(404).send([{ message: "Not Found" }]);
                return;
            }
            const body = req.body as { body?: unknown, path?: unknown, line?: unknown } | undefined;
            const text = typeof body?.body === "string" ? body.body.trim() : "";
            if (!text || text.length > MAX_BODY_LENGTH) {
                res.status(400).send([{ message: `Write a comment of up to ${MAX_BODY_LENGTH} characters` }]);
                return;
            }
            const lineComment = body?.path !== undefined || body?.line !== undefined;
            if (lineComment && (typeof body?.path !== "string" || !body.path || body.path.length > MAX_PATH_LENGTH || !Number.isInteger(body.line) || (body.line as number) < 1)) {
                res.status(400).send([{ message: "A line comment needs a file path and a line number" }]);
                return;
            }
            const comment = await PullRequestManager.comment(pullRequest, req.auth!.payload.sub!, {
                body: text,
                path: lineComment ? body?.path as string : undefined,
                line: lineComment ? body?.line as number : undefined,
            });
            await comment.reload({ include: [UserDb] });
            res.status(201).send(comment.toModel());
        }),
    ]),
    (router) => router.post("/:id/reviews", [
        bodyParser.json({
            reviver: reviver,
        }),
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.writeRoles),
        handler("reviewing pull request", async (req, res, repository) => {
            const pullRequest = await findPullRequest(repository, req.params.id);
            if (!pullRequest) {
                res.status(404).send([{ message: "Not Found" }]);
                return;
            }
            const body = req.body as { state?: unknown, body?: unknown } | undefined;
            if (!reviewStates.includes(body?.state as GitReviewState)) {
                res.status(400).send([{ message: "Approve, or request changes" }]);
                return;
            }
            if (body?.body !== undefined && (typeof body.body !== "string" || body.body.length > MAX_BODY_LENGTH)) {
                res.status(400).send([{ message: `Write a review of up to ${MAX_BODY_LENGTH} characters` }]);
                return;
            }
            const text = typeof body?.body === "string" ? body.body.trim() : "";
            const review = await PullRequestManager.review(pullRequest, req.auth!.payload.sub!, {
                state: body!.state as GitReviewState,
                body: text ? text : undefined,
            });
            await review.reload({ include: [UserDb] });
            res.status(201).send(review.toModel());
        }),
    ]),
    (router) => router.post("/:id/merge", [
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.writeRoles),
        action("merging", (pullRequest, userId) => PullRequestManager.merge(pullRequest, userId)),
    ]),
    (router) => router.post("/:id/close", [
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.writeRoles),
        action("closing", (pullRequest, userId) => PullRequestManager.close(pullRequest, userId)),
    ]),
    (router) => router.post("/:id/reopen", [
        AuthorizationHelper.withOrgRole(GitAuthorizationHelper.writeRoles),
        action("reopening", (pullRequest, userId) => PullRequestManager.reopen(pullRequest, userId)),
    ]),
]);

/*
 * Finds the repository in the caller's organization, runs the route, and
 * answers a PullRequestError with 400 and its message.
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
            if (e instanceof PullRequestError) {
                res.status(400).send([{ message: e.message }]);
                return;
            }
            logger.error(`${req.originalUrl} ${(e as Error).message}`, e);
            res.status(500).send([{ message: `Unknown Error ${doing}` }]);
        }
    };
}

function action(doing: string, change: (pullRequest: GitPullRequestDb, userId: string) => Promise<GitPullRequestDb>) {
    return handler(`${doing} pull request`, async (req, res, repository) => {
        const pullRequest = await findPullRequest(repository, req.params.id);
        if (!pullRequest) {
            res.status(404).send([{ message: "Not Found" }]);
            return;
        }
        res.send(await detail(await change(pullRequest, req.auth!.payload.sub!)));
    });
}

async function findPullRequest(repository: GitRepositoryDb, number: string): Promise<GitPullRequestDb | null> {
    if (!/^[1-9][0-9]{0,8}$/.test(number)) {
        return null;
    }
    return GitPullRequestDb.findOne({
        where: {
            repositoryId: repository.id,
            number: parseInt(number, 10),
        },
        include: [UserDb],
    });
}

async function detail(pullRequest: GitPullRequestDb): Promise<GitPullRequestDetail> {
    await pullRequest.reload({ include: [UserDb] });
    const comments = await GitPullRequestCommentDb.findAll({
        where: {
            pullRequestId: pullRequest.id,
        },
        include: [UserDb],
        order: [["createdAt", "ASC"]],
    });
    const reviews = await GitPullRequestReviewDb.findAll({
        where: {
            pullRequestId: pullRequest.id,
        },
        include: [UserDb],
        order: [["createdAt", "ASC"]],
    });
    const model: GitPullRequestDetail = {
        ...pullRequest.toModel(),
        comments: comments.map((comment) => comment.toModel()),
        reviews: reviews.map((review) => review.toModel()),
    };
    if (pullRequest.status === "open") {
        model.mergeability = await PullRequestManager.mergeability(pullRequest);
    }
    return model;
}
