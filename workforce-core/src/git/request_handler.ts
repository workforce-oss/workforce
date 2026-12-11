import { Subscription } from "rxjs";
import { UserDb } from "../identity/db.user.js";
import { Logger } from "../logging/logger.js";
import { WorkerDb } from "../objects/worker/db.js";
import { GitBroker } from "./broker.js";
import { GitCheckRunDb } from "./db.git_check_run.js";
import { GitPullRequestDb } from "./db.git_pull_request.js";
import { GitRepositoryDb } from "./db.git_repository.js";
import { GitRequest } from "./model.js";
import { PullRequestError, PullRequestManager } from "./pull_request_manager.js";
import { GitStorage } from "./storage.js";

const MAX_CONTENT_BYTES = 1024 * 1024;
const MAX_TEXT_LENGTH = 65_536;

/**
 * Answers other processes' requests to read and write repositories. Runs in
 * the Git component, beside the repository data.
 */
export class GitRequestHandler {
    private static logger = Logger.getInstance("GitRequestHandler");
    private static subscription?: Subscription;

    static async serve(): Promise<void> {
        if (this.subscription) {
            return;
        }
        const requests = await GitBroker.requests();
        const responses = await GitBroker.responses();
        this.subscription = requests.subscribe((request) => {
            this.handle(request).then((result) => {
                responses.next({ requestId: request.requestId, ok: true, result });
            }, (error: Error) => {
                if (!(error instanceof PullRequestError)) {
                    this.logger.error(`serve() op=${request.op} repository=${request.repository} error=${error.message}`);
                }
                responses.next({ requestId: request.requestId, ok: false, error: error.message });
            });
        });
    }

    static stop(): void {
        this.subscription?.unsubscribe();
        this.subscription = undefined;
    }

    static async handle(request: GitRequest): Promise<unknown> {
        const repository = await GitRepositoryDb.findOne({
            where: {
                orgId: request.orgId,
                name: request.repository,
            },
        });
        if (!repository) {
            throw new PullRequestError(`There's no repository named ${request.repository}`);
        }
        switch (request.op) {
            case "readFile":
                return GitStorage.readFile(repository, request.commit, request.path);
            case "changedFiles":
                return GitStorage.changedFiles(repository, request.before, request.after, repository.defaultBranch);
            case "writeFile":
                return this.writeFile(repository, request);
            case "readPullRequest": {
                const pullRequest = await this.pullRequest(repository, request.number);
                const detail = await PullRequestManager.detail(pullRequest);
                const source = detail.status === "open" ? await GitStorage.resolve(repository, pullRequest.sourceBranch) ?? pullRequest.sourceCommit : pullRequest.sourceCommit;
                const target = detail.status === "merged" && pullRequest.mergeCommit ? `${pullRequest.mergeCommit}^1` : await GitStorage.resolve(repository, pullRequest.targetBranch);
                const diff = source && target ? await GitStorage.diff(repository, target, source) : undefined;
                // The worker reads why a required check failed, to fix it.
                const failed = (detail.mergeability?.requiredChecks ?? []).filter((check) => check.status === "failed" || check.status === "error");
                const checks = failed.length ? await GitCheckRunDb.findAll({
                    where: {
                        id: failed.map((check) => check.checkRunId!),
                    },
                }) : [];
                return { ...detail, diff, failedChecks: checks.map((run) => run.toModel({ output: true })) };
            }
            case "openPullRequest": {
                this.checkText(request.title, "title");
                if (request.body !== undefined) {
                    this.checkText(request.body, "description");
                }
                const branches = [request.sourceBranch, request.targetBranch ?? repository.defaultBranch];
                if (!branches.every((branch) => GitStorage.isBranchName(branch))) {
                    throw new PullRequestError("Choose a source and a target branch");
                }
                const opened = await PullRequestManager.open(repository, {
                    title: request.title.trim(),
                    body: request.body,
                    sourceBranch: branches[0],
                    targetBranch: branches[1],
                }, request.actor);
                return (await opened.reload({ include: [UserDb, WorkerDb] })).toModel();
            }
            case "commentOnPullRequest": {
                this.checkText(request.body, "comment");
                const pullRequest = await this.pullRequest(repository, request.number);
                const comment = await PullRequestManager.comment(pullRequest, request.actor, { body: request.body.trim() });
                return comment.toModel();
            }
        }
    }

    private static async writeFile(repository: GitRepositoryDb, request: Extract<GitRequest, { op: "writeFile" }>): Promise<{ branch: string, commit: string, changed: boolean }> {
        const branch = request.branch ?? repository.defaultBranch;
        if (!GitStorage.isBranchName(branch) || !GitStorage.isFilePath(request.path)) {
            throw new PullRequestError("Write to a valid branch and relative file path");
        }
        if (typeof request.content !== "string" || Buffer.byteLength(request.content) > MAX_CONTENT_BYTES) {
            throw new PullRequestError(`Write up to ${MAX_CONTENT_BYTES} bytes`);
        }
        const message = typeof request.message === "string" && request.message.trim() ? request.message.trim() : `Update ${request.path}`;
        const author = await PullRequestManager.identity(request.actor);
        const { before, after } = await GitStorage.exclusive(repository.id, () => GitStorage.commitFile(repository, {
            branch,
            path: request.path,
            content: request.content,
            message,
            author,
        }));
        if (before !== after) {
            const pushes = await GitBroker.pushes();
            pushes.next({
                orgId: repository.orgId,
                repositoryId: repository.id,
                ...(request.actor.userId ? { userId: request.actor.userId } : {}),
                ...(request.actor.workerId ? { workerId: request.actor.workerId } : {}),
                ...(request.actor.resourceId ? { resourceId: request.actor.resourceId } : {}),
                updates: [{ ref: `refs/heads/${branch}`, before, after }],
                timestamp: Date.now(),
            });
        }
        return { branch, commit: after, changed: before !== after };
    }

    private static async pullRequest(repository: GitRepositoryDb, number: number): Promise<GitPullRequestDb> {
        const pullRequest = Number.isInteger(number) && number > 0 ? await GitPullRequestDb.findOne({
            where: {
                repositoryId: repository.id,
                number,
            },
        }) : null;
        if (!pullRequest) {
            throw new PullRequestError(`${repository.name} has no pull request #${number}`);
        }
        return pullRequest;
    }

    private static checkText(text: unknown, what: string): void {
        if (typeof text !== "string" || !text.trim() || text.length > MAX_TEXT_LENGTH) {
            throw new PullRequestError(`Write a ${what} of up to ${MAX_TEXT_LENGTH} characters`);
        }
    }
}
