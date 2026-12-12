import { randomUUID } from "crypto";
import { Subscription } from "rxjs";
import { GitBroker } from "../../../../git/broker.js";
import { GitRepositoryDb } from "../../../../git/db.git_repository.js";
import { GitCheckRun, GitDiff, GitPullRequestDetail, GitPullRequestEvent, GitPullRequestEventType } from "../../../../git/model.js";
import { Logger } from "../../../../logging/logger.js";
import { FunctionParameters } from "../../../../util/openapi.js";
import { snakeify } from "../../../../util/snake.js";
import { VariablesSchema } from "../../../base/variables_schema.js";
import { Resource } from "../../base.js";
import { ResourceConfig, ResourceObject, ResourceVersion, WriteRequest } from "../../model.js";
import { gitActorFor } from "../git_repo/git_actor.js";
import { GitPullRequestResourceMetadata } from "./git_pull_request_resource_metadata.js";

// The pull request activity that is news for a task: something to review, answer or fix.
const newsTypes: GitPullRequestEventType[] = ["opened", "reopened", "updated", "commented", "reviewed", "check_failed"];
// With activity: feedback, only what asks the pull request's author for a change.
const feedbackTypes: GitPullRequestEventType[] = ["commented", "reviewed", "check_failed"];
// What a version says happened.
const happenings: Partial<Record<GitPullRequestEventType, string>> = {
    opened: "It was opened.",
    reopened: "It was reopened.",
    updated: "New commits were pushed to it.",
    commented: "Someone commented on it.",
    reviewed: "Someone reviewed it.",
    check_failed: "A required check failed on its latest commit.",
};
// A pull request shown to a worker is cut to this length.
const MAX_CONTENT_LENGTH = 60_000;
// And the end of each failed check's output it shows to this.
const MAX_CHECK_OUTPUT_LENGTH = 8_000;
// A build may go on past its first failure, so error lines before that end are shown too.
const MAX_ERROR_LINES = 40;
const MAX_ERROR_LINE_LENGTH = 300;

type PullRequestRead = GitPullRequestDetail & { diff?: GitDiff, failedChecks?: GitCheckRun[] };

/**
 * Pull requests of a Workforce repository. Opening, updating, commenting on
 * or reviewing one is a new version of it, unless this resource did it;
 * writing opens a pull request, or comments on one, as the task's worker.
 */
export class GitPullRequestResource extends Resource {
    logger = Logger.getInstance("GitPullRequestResource");
    private subscription?: Subscription;

    constructor(config: ResourceConfig, onFailure: (objectId: string, error: string) => void) {
        super(config, onFailure);
        GitBroker.pullRequests().then((events) => {
            this.subscription = events.subscribe((event) => {
                this.handleEvent(event).catch((err: Error) => {
                    this.logger.error(`handleEvent() resourceId=${config.id} error=${err.message}`);
                });
            });
        }).catch((err: Error) => {
            this.logger.error(`constructor() resourceId=${config.id} error=${err.message}`);
            onFailure(config.id!, "error listening for pull requests");
        });
    }

    static defaultConfig(orgId: string): ResourceConfig {
        return GitPullRequestResourceMetadata.defaultConfig(orgId);
    }

    static variablesSchema(): VariablesSchema {
        return GitPullRequestResourceMetadata.variablesSchema();
    }

    private get repositoryName(): string {
        return this.config.variables?.repository as string;
    }

    private get newsTypes(): GitPullRequestEventType[] {
        return this.config.variables?.activity === "feedback" ? feedbackTypes : newsTypes;
    }

    async handleEvent(event: GitPullRequestEvent): Promise<void> {
        if (event.orgId !== this.config.orgId || event.resourceId === this.config.id || !this.newsTypes.includes(event.type)) {
            return;
        }
        const repository = await GitRepositoryDb.findOne({
            where: {
                orgId: this.config.orgId,
                name: this.repositoryName,
            },
        });
        if (repository?.id !== event.repositoryId) {
            return;
        }
        // The person who acted, or whom a failed check's pull request belongs to, takes part in the task it triggers.
        const user = event.userId ?? event.ownerId;
        this.versions.next({
            resourceId: this.config.id!,
            eventId: randomUUID(),
            versionId: randomUUID(),
            timestamp: event.timestamp,
            objectNames: [`${event.number}`],
            metadata: {
                pullRequestId: event.number,
                event: event.type,
                timestamp: event.timestamp,
                ...(user ? { users: [user] } : {}),
            },
        });
    }

    async fetchObject(resourceVersion: ResourceVersion): Promise<ResourceObject> {
        const number = Number(resourceVersion.metadata?.pullRequestId ?? resourceVersion.objectNames?.[0]);
        const pullRequest = await GitBroker.call<PullRequestRead>({
            op: "readPullRequest",
            orgId: this.config.orgId,
            repository: this.repositoryName,
            actor: { resourceId: this.config.id },
            number,
        });
        return {
            name: `${number}`,
            content: this.describe(pullRequest, resourceVersion.metadata?.event as GitPullRequestEventType | undefined),
            metadata: resourceVersion.metadata,
        };
    }

    // The pull request as a worker reads it: what it is, its checks, the conversation, then the changes.
    private describe(pullRequest: PullRequestRead, event?: GitPullRequestEventType): string {
        const happened = event ? happenings[event] : undefined;
        const lines = [
            `Pull request #${pullRequest.number} in ${this.repositoryName}: ${pullRequest.title}`,
            ...(happened ? [`What happened: ${happened}`] : []),
            `Status: ${pullRequest.status}`,
            `Author: ${pullRequest.authorName ?? "unknown"}`,
            `Merges ${pullRequest.sourceBranch} into ${pullRequest.targetBranch}`,
        ];
        if (pullRequest.mergeability) {
            lines.push(pullRequest.mergeability.mergeable
                ? "It merges cleanly."
                : `It can't merge yet: ${pullRequest.mergeability.reason ?? `conflicts in ${(pullRequest.mergeability.conflicts ?? []).join(", ")}`}.`);
        }
        const requiredChecks = pullRequest.mergeability?.requiredChecks ?? [];
        if (requiredChecks.length) {
            lines.push(`Required checks: ${requiredChecks.map((check) => `${check.job} ${check.status ?? "not run"}`).join(", ")}`);
        }
        for (const run of pullRequest.failedChecks ?? []) {
            lines.push("", `Check ${run.job} ${run.status} on ${run.commit.slice(0, 10)}${run.exitCode !== undefined ? ` with exit code ${run.exitCode}` : ""}${run.error ? `: ${run.error}` : ""}`);
            if (run.output) {
                const output = run.output.length > MAX_CHECK_OUTPUT_LENGTH ? run.output.slice(-MAX_CHECK_OUTPUT_LENGTH) : run.output;
                const errors = run.output.slice(0, run.output.length - output.length)
                    .split("\n")
                    .filter((line) => /\berror\b/i.test(line))
                    .slice(0, MAX_ERROR_LINES)
                    .map((line) => line.slice(0, MAX_ERROR_LINE_LENGTH));
                if (errors.length) {
                    lines.push("Lines that mention errors, from earlier in its output:", ...errors);
                }
                lines.push("The end of its output:", output);
            }
        }
        lines.push("", "Description:", pullRequest.body ?? "(none)");
        if (pullRequest.reviews.length) {
            lines.push("", "Reviews:");
            for (const review of pullRequest.reviews) {
                lines.push(`- ${review.authorName ?? "someone"} ${review.state === "approved" ? "approved" : "requested changes"}${review.body ? `: ${review.body}` : ""}`);
            }
        }
        if (pullRequest.comments.length) {
            lines.push("", "Comments:");
            for (const comment of pullRequest.comments) {
                const where = comment.path ? ` on ${comment.path}${comment.line ? `:${comment.line}` : ""}` : "";
                lines.push(`- ${comment.authorName ?? "someone"}${where}: ${comment.body}`);
            }
        }
        if (pullRequest.diff) {
            lines.push("", `Changes (${pullRequest.diff.files.length} files):`);
            for (const file of pullRequest.diff.files) {
                lines.push("", `${file.status} ${file.oldPath ? `${file.oldPath} -> ` : ""}${file.path} (+${file.additions} -${file.deletions})`);
                if (file.patch) {
                    lines.push(file.patch);
                }
            }
        }
        const content = lines.join("\n");
        return content.length > MAX_CONTENT_LENGTH ? `${content.slice(0, MAX_CONTENT_LENGTH)}\n\n(The rest of the changes are cut.)` : content;
    }

    async write(writeRequest: WriteRequest): Promise<void> {
        const data = writeRequest.data as Record<string, unknown>;
        const actor = await gitActorFor(this.config.id!, writeRequest.taskExecutionId);
        const content = data.content as string;
        const base = {
            orgId: this.config.orgId,
            repository: this.repositoryName,
            actor,
        };
        if (data.pullRequestId) {
            await GitBroker.call({
                ...base,
                op: "commentOnPullRequest",
                number: Number(data.pullRequestId),
                body: content,
            });
            return;
        }
        await GitBroker.call({
            ...base,
            op: "openPullRequest",
            title: data.title as string,
            body: content,
            sourceBranch: data.sourceBranch as string,
            ...(data.targetBranch ? { targetBranch: data.targetBranch as string } : {}),
        });
    }

    public schema(): Promise<Record<string, FunctionParameters>> {
        const objectKey = snakeify(this.config.name);
        return Promise.resolve({
            [`${objectKey}s`]: {
                type: "array",
                items: {
                    type: "object",
                    description: `Open a pull request in ${this.repositoryName}, or comment on one. With a pullRequestId, comment on that pull request; without one, open a pull request.`,
                    properties: {
                        sourceBranch: {
                            type: "string",
                            description: "The branch to merge. Required to open a pull request.",
                        },
                        targetBranch: {
                            type: "string",
                            description: "The branch to merge into. Defaults to the repository's default branch.",
                        },
                        title: {
                            type: "string",
                            description: "The pull request's title. Required to open a pull request.",
                        },
                        content: {
                            type: "string",
                            description: "The pull request's description when opening one, or the comment.",
                        },
                        pullRequestId: {
                            type: "string",
                            description: "The number of the pull request to comment on.",
                        },
                    },
                    required: ["content"],
                },
            },
        });
    }

    async refresh(): Promise<void> {
        // Pull request activity arrives as events.
    }

    async latestVersion(): Promise<ResourceVersion> {
        const latest = await super.latestVersion();
        return latest?.objectNames?.length ? latest : {} as ResourceVersion;
    }

    public destroy(): Promise<void> {
        this.subscription?.unsubscribe();
        return Promise.resolve();
    }
}
