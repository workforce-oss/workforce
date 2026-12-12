/*
 * A Git repository Workforce hosts for an organization. Its data is a bare
 * repository that only the Git component reads and writes.
 */
export interface GitRepository {
    id: string;
    orgId: string;
    name: string;
    description?: string;
    defaultBranch: string;
    // Where Git clients clone and push it, over HTTP.
    cloneUrl: string;
    createdAt?: number;
}

export interface GitRepositoryRequest {
    name: string;
    description?: string;
    defaultBranch?: string;
}

/*
 * A branch or tag a push changed. before is missing for a new ref, after
 * for a deleted one.
 */
export interface GitRefUpdate {
    ref: string;
    before?: string;
    after?: string;
}

export interface GitPushEvent {
    orgId: string;
    repositoryId: string;
    // Who pushed: a person (or a machine's owner), or a worker through a resource or a merge.
    userId?: string;
    workerId?: string;
    // The resource whose write made the push, so that resource doesn't react to its own change.
    resourceId?: string;
    updates: GitRefUpdate[];
    timestamp: number;
}

export type GitPullRequestStatus = "open" | "merged" | "closed";

/*
 * A request to merge one branch of a repository into another. Numbered
 * per repository, from 1.
 */
export interface GitPullRequest {
    id: string;
    orgId: string;
    repositoryId: string;
    number: number;
    title: string;
    body?: string;
    sourceBranch: string;
    targetBranch: string;
    // The source branch's commit when the pull request was opened or last updated.
    sourceCommit?: string;
    // A person, or the worker whose task opened it.
    authorId?: string;
    authorWorkerId?: string;
    authorName?: string;
    status: GitPullRequestStatus;
    mergeCommit?: string;
    createdAt?: number;
    updatedAt?: number;
}

export interface GitPullRequestRequest {
    title: string;
    body?: string;
    sourceBranch: string;
    targetBranch: string;
}

/*
 * A comment on a pull request. A line comment names a file, a line of the
 * source side and the commit it was made on, so it stays with that version.
 */
export interface GitPullRequestComment {
    id: string;
    pullRequestId: string;
    authorId?: string;
    authorWorkerId?: string;
    authorName?: string;
    body: string;
    path?: string;
    line?: number;
    commit?: string;
    createdAt?: number;
}

export type GitReviewState = "approved" | "changes_requested";

export interface GitPullRequestReview {
    id: string;
    pullRequestId: string;
    authorId?: string;
    authorWorkerId?: string;
    authorName?: string;
    state: GitReviewState;
    body?: string;
    commit?: string;
    createdAt?: number;
}

/*
 * A job the target branch's ci.yaml requires before a pull request merges,
 * and its latest run on the source commit. status is missing until it runs.
 */
export interface GitRequiredCheck {
    job: string;
    status?: GitCheckRunStatus;
    checkRunId?: string;
}

/*
 * Whether the source branch merges into the target, checked when asked: it
 * merges without conflicts and each required check passed on its commit.
 */
export interface GitMergeability {
    mergeable: boolean;
    conflicts?: string[];
    // The source branch is gone or already part of the target, or required checks haven't passed.
    reason?: string;
    requiredChecks?: GitRequiredCheck[];
}

export interface GitPullRequestDetail extends GitPullRequest {
    comments: GitPullRequestComment[];
    reviews: GitPullRequestReview[];
    mergeability?: GitMergeability;
}

export type GitDiffFileStatus = "added" | "modified" | "deleted" | "renamed";

export interface GitDiffFile {
    path: string;
    oldPath?: string;
    status: GitDiffFileStatus;
    additions: number;
    deletions: number;
    binary: boolean;
    // The file's unified diff hunks, without the file header. Missing when the diff is too large to show.
    patch?: string;
}

export interface GitDiff {
    base: string;
    head: string;
    files: GitDiffFile[];
    truncated: boolean;
}

export interface GitBranch {
    name: string;
    commit: string;
}

// check_failed: a required check failed on the pull request's current source commit.
export type GitPullRequestEventType = "opened" | "updated" | "commented" | "reviewed" | "check_failed" | "merged" | "closed" | "reopened";

export interface GitPullRequestEvent {
    type: GitPullRequestEventType;
    orgId: string;
    repositoryId: string;
    pullRequestId: string;
    number: number;
    // Who acted: a person (or a machine's owner), or a worker through a resource.
    userId?: string;
    workerId?: string;
    // The resource whose write caused it, so that resource doesn't react to its own change.
    resourceId?: string;
    commentId?: string;
    reviewId?: string;
    checkRunId?: string;
    /*
     * For activity nobody did, such as a failed check: the person the pull
     * request belongs to, whom a task it triggers is for. Its author, or the
     * owner of the machine of the worker that opened it.
     */
    ownerId?: string;
    timestamp: number;
}

/*
 * A job in a repository's .workforce/ci.yaml. Its script lives in the
 * repository: a machine reads it from the commit it runs, so Workforce never
 * sends a command. pullRequest lists target branches
 * (["*"] for any), push lists branches; a branch may use * as a wildcard.
 * A required job must pass on a pull request's source commit before it
 * merges into a branch whose ci.yaml requires it.
 */
export interface GitCiJob {
    name: string;
    // The script it runs, with sh -e, in a worktree of the commit.
    run: string;
    env?: Record<string, string>;
    // A machine runs it only if it has all of these.
    tags?: string[];
    pullRequest?: string[];
    push?: string[];
    timeoutMinutes: number;
    required?: boolean;
}

export type GitCheckRunTrigger = "push" | "pull_request";

/*
 * queued:    waiting for a machine, or sent to one that hasn't started it
 * running:   a machine is running it
 * passed:    the job's command exited with 0
 * failed:    it exited with another code
 * cancelled: a newer commit replaced it, or someone cancelled it
 * error:     it didn't run to the end: the job was missing at the commit,
 *            the fetch failed, it timed out or the machine was lost
 */
export type GitCheckRunStatus = "queued" | "running" | "passed" | "failed" | "cancelled" | "error";

// One run of one job on one commit.
export interface GitCheckRun {
    id: string;
    orgId: string;
    repositoryId: string;
    job: string;
    // The tags a machine needs to run it. A run that reports a ci.yaml Workforce couldn't use has none.
    tags?: string[];
    trigger: GitCheckRunTrigger;
    // The pushed branch, or the pull request's source branch.
    branch: string;
    commit: string;
    pullRequestId?: string;
    pullRequestNumber?: number;
    // The machine that has it.
    agentId?: string;
    status: GitCheckRunStatus;
    timeoutMinutes: number;
    exitCode?: number;
    // The end of the job's output.
    output?: string;
    // Why it didn't run to the end.
    error?: string;
    queuedAt?: number;
    startedAt?: number;
    finishedAt?: number;
}

export interface GitCheckRunEvent {
    type: "queued" | "started" | "finished";
    orgId: string;
    repositoryId: string;
    checkRunId: string;
    job: string;
    commit: string;
    status: GitCheckRunStatus;
    pullRequestId?: string;
    timestamp: number;
}

/*
 * Who does something in a repository: a person (or a machine's owner), or a
 * worker writing through a resource.
 */
export interface GitActor {
    userId?: string;
    workerId?: string;
    resourceId?: string;
}


/*
 * What another process (the engine's resources) asks the Git component to
 * do with a repository, named as in its organization. The Git component
 * answers with a GitResponse carrying the same request id.
 */
export type GitRequest = { requestId: string; orgId: string; repository: string; actor: GitActor } & (
    | { op: "readFile"; commit: string; path: string }
    | { op: "changedFiles"; before?: string; after: string }
    | { op: "writeFile"; branch?: string; path: string; content: string; message: string }
    | { op: "readPullRequest"; number: number }
    | { op: "openPullRequest"; title: string; body?: string; sourceBranch: string; targetBranch?: string }
    | { op: "commentOnPullRequest"; number: number; body: string }
);

export interface GitResponse {
    requestId: string;
    ok: boolean;
    result?: unknown;
    error?: string;
}
