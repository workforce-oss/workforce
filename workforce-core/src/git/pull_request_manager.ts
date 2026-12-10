import { Op, UniqueConstraintError } from "sequelize";
import { Subscription } from "rxjs";
import { UserDb } from "../identity/db.user.js";
import { Logger } from "../logging/logger.js";
import { GitBroker } from "./broker.js";
import { GitPullRequestDb } from "./db.git_pull_request.js";
import { GitPullRequestCommentDb } from "./db.git_pull_request_comment.js";
import { GitPullRequestReviewDb } from "./db.git_pull_request_review.js";
import { GitRepositoryDb } from "./db.git_repository.js";
import { GitMergeability, GitPullRequestEventType, GitPullRequestRequest, GitPushEvent, GitReviewState } from "./model.js";
import { GitStorage } from "./storage.js";

const NUMBER_ATTEMPTS = 5;

/**
 * Pull requests' lifecycle. Runs in the Git component, beside the repository
 * data: it opens, merges and closes pull requests, records comments and
 * reviews, follows pushes, and publishes each change on git.pull_request.
 */
export class PullRequestManager {
    private static logger = Logger.getInstance("PullRequestManager");
    private static subscription?: Subscription;

    static async open(repository: GitRepositoryDb, request: GitPullRequestRequest, userId: string): Promise<GitPullRequestDb> {
        if (request.sourceBranch === request.targetBranch) {
            throw new PullRequestError("Choose two different branches");
        }
        const sourceCommit = await GitStorage.resolve(repository, request.sourceBranch);
        const targetCommit = await GitStorage.resolve(repository, request.targetBranch);
        if (!sourceCommit || !targetCommit) {
            throw new PullRequestError(`Branch ${sourceCommit ? request.targetBranch : request.sourceBranch} doesn't exist`);
        }
        if (await GitStorage.isAncestor(repository, sourceCommit, targetCommit)) {
            throw new PullRequestError(`${request.targetBranch} already has every commit on ${request.sourceBranch}`);
        }
        // Numbers are per repository; two pull requests opened at once retry on the unique index.
        for (let attempt = 0; ; attempt++) {
            const last = await GitPullRequestDb.max<number, GitPullRequestDb>("number", {
                where: {
                    repositoryId: repository.id,
                },
            });
            try {
                const pullRequest = await GitPullRequestDb.create({
                    orgId: repository.orgId,
                    repositoryId: repository.id,
                    number: (last ?? 0) + 1,
                    title: request.title,
                    body: request.body ?? null,
                    sourceBranch: request.sourceBranch,
                    targetBranch: request.targetBranch,
                    sourceCommit,
                    authorId: userId,
                    status: "open",
                });
                await this.publish("opened", pullRequest, userId);
                return pullRequest;
            } catch (error) {
                if (!(error instanceof UniqueConstraintError) || attempt >= NUMBER_ATTEMPTS) {
                    throw error;
                }
            }
        }
    }

    static async comment(pullRequest: GitPullRequestDb, userId: string, comment: { body: string, path?: string, line?: number }): Promise<GitPullRequestCommentDb> {
        const repository = await this.repository(pullRequest);
        const created = await GitPullRequestCommentDb.create({
            pullRequestId: pullRequest.id,
            authorId: userId,
            body: comment.body,
            path: comment.path ?? null,
            line: comment.line ?? null,
            // A line comment belongs to the version of the line it was made on.
            commit: comment.path ? (await GitStorage.resolve(repository, pullRequest.sourceBranch)) ?? pullRequest.sourceCommit ?? null : null,
        });
        await this.publish("commented", pullRequest, userId, { commentId: created.id });
        return created;
    }

    static async review(pullRequest: GitPullRequestDb, userId: string, review: { state: GitReviewState, body?: string }): Promise<GitPullRequestReviewDb> {
        if (pullRequest.authorId === userId) {
            throw new PullRequestError("Authors can't review their own pull requests");
        }
        if (pullRequest.status !== "open") {
            throw new PullRequestError(`The pull request is ${pullRequest.status}`);
        }
        const created = await GitPullRequestReviewDb.create({
            pullRequestId: pullRequest.id,
            authorId: userId,
            state: review.state,
            body: review.body ?? null,
            commit: pullRequest.sourceCommit ?? null,
        });
        await this.publish("reviewed", pullRequest, userId, { reviewId: created.id });
        return created;
    }

    static async mergeability(pullRequest: GitPullRequestDb): Promise<GitMergeability> {
        const repository = await this.repository(pullRequest);
        const sourceCommit = await GitStorage.resolve(repository, pullRequest.sourceBranch);
        const targetCommit = await GitStorage.resolve(repository, pullRequest.targetBranch);
        if (!sourceCommit) {
            return { mergeable: false, reason: `The source branch ${pullRequest.sourceBranch} no longer exists` };
        }
        if (!targetCommit) {
            return { mergeable: false, reason: `The target branch ${pullRequest.targetBranch} no longer exists` };
        }
        if (await GitStorage.isAncestor(repository, sourceCommit, targetCommit)) {
            return { mergeable: false, reason: `${pullRequest.targetBranch} already has these changes` };
        }
        const { conflicts } = await GitStorage.mergeTree(repository, targetCommit, sourceCommit);
        return conflicts.length ? { mergeable: false, conflicts } : { mergeable: true };
    }

    /**
     * Merges the source branch into the target with a merge commit by the
     * user who merges, and publishes the target branch's change as a push.
     */
    static async merge(pullRequest: GitPullRequestDb, userId: string): Promise<GitPullRequestDb> {
        if (pullRequest.status !== "open") {
            throw new PullRequestError(`The pull request is ${pullRequest.status}`);
        }
        const repository = await this.repository(pullRequest);
        const user = await UserDb.findByPk(userId);
        const merged = await GitStorage.exclusive(repository.id, async () => {
            const mergeability = await this.mergeability(pullRequest);
            if (!mergeability.mergeable) {
                const conflicts = mergeability.conflicts?.length ? `: conflicts in ${mergeability.conflicts.join(", ")}` : "";
                throw new PullRequestError(`${mergeability.reason ?? "The branches conflict"}${conflicts}`);
            }
            const sourceCommit = (await GitStorage.resolve(repository, pullRequest.sourceBranch))!;
            const targetCommit = (await GitStorage.resolve(repository, pullRequest.targetBranch))!;
            const { tree } = await GitStorage.mergeTree(repository, targetCommit, sourceCommit);
            const commit = await GitStorage.commitMerge(repository, {
                target: pullRequest.targetBranch,
                targetCommit,
                sourceCommit,
                tree: tree!,
                message: `Merge pull request #${pullRequest.number} from ${pullRequest.sourceBranch}\n\n${pullRequest.title}`,
                author: {
                    name: user?.username ?? "Workforce",
                    email: user?.email ?? "workforce@localhost",
                },
            });
            // Recorded before the push is published, so the push doesn't look like a merge by hand.
            pullRequest.status = "merged";
            pullRequest.mergeCommit = commit;
            pullRequest.sourceCommit = sourceCommit;
            await pullRequest.save();
            return { commit, targetCommit };
        });
        const pushes = await GitBroker.pushes();
        pushes.next({
            orgId: repository.orgId,
            repositoryId: repository.id,
            userId,
            updates: [{ ref: `refs/heads/${pullRequest.targetBranch}`, before: merged.targetCommit, after: merged.commit }],
            timestamp: Date.now(),
        });
        await this.publish("merged", pullRequest, userId);
        return pullRequest;
    }

    static async close(pullRequest: GitPullRequestDb, userId: string): Promise<GitPullRequestDb> {
        if (pullRequest.status !== "open") {
            throw new PullRequestError(`The pull request is ${pullRequest.status}`);
        }
        pullRequest.status = "closed";
        await pullRequest.save();
        await this.publish("closed", pullRequest, userId);
        return pullRequest;
    }

    static async reopen(pullRequest: GitPullRequestDb, userId: string): Promise<GitPullRequestDb> {
        if (pullRequest.status !== "closed") {
            throw new PullRequestError(pullRequest.status === "merged" ? "A merged pull request can't be reopened" : "The pull request is open");
        }
        pullRequest.status = "open";
        await pullRequest.save();
        await this.publish("reopened", pullRequest, userId);
        return pullRequest;
    }

    /**
     * Follows pushes: a push to an open pull request's source branch updates
     * it, and one that brings the source's commits into the target, as a
     * merge by hand does, merges it.
     */
    static async handlePush(event: GitPushEvent): Promise<void> {
        const branches = event.updates.filter((update) => update.ref.startsWith("refs/heads/")).map((update) => update.ref.slice("refs/heads/".length));
        if (!branches.length) {
            return;
        }
        const open = await GitPullRequestDb.findAll({
            where: {
                repositoryId: event.repositoryId,
                status: "open",
                [Op.or]: [
                    { sourceBranch: branches },
                    { targetBranch: branches },
                ],
            },
        });
        for (const pullRequest of open) {
            const repository = await this.repository(pullRequest);
            const sourceCommit = await GitStorage.resolve(repository, pullRequest.sourceBranch);
            const targetCommit = await GitStorage.resolve(repository, pullRequest.targetBranch);
            if (sourceCommit && targetCommit && await GitStorage.isAncestor(repository, sourceCommit, targetCommit)) {
                pullRequest.status = "merged";
                pullRequest.mergeCommit = targetCommit;
                pullRequest.sourceCommit = sourceCommit;
                await pullRequest.save();
                await this.publish("merged", pullRequest, event.userId);
            } else if (sourceCommit && sourceCommit !== pullRequest.sourceCommit) {
                pullRequest.sourceCommit = sourceCommit;
                await pullRequest.save();
                await this.publish("updated", pullRequest, event.userId);
            }
        }
    }

    static async listen(): Promise<void> {
        if (this.subscription) {
            return;
        }
        const pushes = await GitBroker.pushes();
        this.subscription = pushes.subscribe((event) => {
            this.handlePush(event).catch((err: Error) => {
                this.logger.error(`listen() repositoryId=${event.repositoryId} error=${err.message}`);
            });
        });
    }

    static stop(): void {
        this.subscription?.unsubscribe();
        this.subscription = undefined;
    }

    private static async repository(pullRequest: GitPullRequestDb): Promise<GitRepositoryDb> {
        const repository = await GitRepositoryDb.findByPk(pullRequest.repositoryId);
        if (!repository) {
            throw new Error(`PullRequestManager.repository() pullRequestId=${pullRequest.id} repository not found`);
        }
        return repository;
    }

    private static async publish(type: GitPullRequestEventType, pullRequest: GitPullRequestDb, userId: string, extra: { commentId?: string, reviewId?: string } = {}): Promise<void> {
        const events = await GitBroker.pullRequests();
        events.next({
            type,
            orgId: pullRequest.orgId,
            repositoryId: pullRequest.repositoryId,
            pullRequestId: pullRequest.id,
            number: pullRequest.number,
            userId,
            ...extra,
            timestamp: Date.now(),
        });
    }
}

// A request that can't be done as asked; the API answers 400 with its message.
export class PullRequestError extends Error {
}
