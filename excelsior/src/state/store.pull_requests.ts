import { WorkforceAPIClient } from "workforce-api-client";
import type { GitBranch, GitDiff, GitPullRequest, GitPullRequestDetail, GitPullRequestRequest, GitPullRequestStatus, GitReviewState } from "workforce-core/model";
import { create } from "zustand";

export type PullRequestFilter = GitPullRequestStatus | "all";

export type PullRequestsState = {
    pullRequests: GitPullRequest[];
    branches: GitBranch[];
    // The pull request being viewed, with its diff.
    current?: GitPullRequestDetail;
    diff?: GitDiff;
    loadPullRequests: (orgId: string, repositoryId: string, filter: PullRequestFilter) => Promise<void>;
    loadBranches: (orgId: string, repositoryId: string) => Promise<GitBranch[]>;
    loadPullRequest: (orgId: string, repositoryId: string, number: number) => Promise<void>;
    openPullRequest: (orgId: string, repositoryId: string, request: GitPullRequestRequest) => Promise<GitPullRequestDetail>;
    comment: (orgId: string, repositoryId: string, number: number, comment: { body: string, path?: string, line?: number }) => Promise<void>;
    review: (orgId: string, repositoryId: string, number: number, review: { state: GitReviewState, body?: string }) => Promise<void>;
    change: (orgId: string, repositoryId: string, number: number, change: "merge" | "close" | "reopen") => Promise<void>;
};

// The API client reports a refused request as "Failed to POST ...: HTTP 400: <reason>"; people need only the reason.
export const reason = (error: unknown): string => {
    const message = (error as Error).message;
    const match = /^Failed to \w+ [^:]+: HTTP \d+: (.+)$/.exec(message);
    return match ? match[1] : message;
};

export const pullRequestsStore = create<PullRequestsState>()((set, get) => ({
    pullRequests: [],
    branches: [],
    loadPullRequests: async (orgId: string, repositoryId: string, filter: PullRequestFilter) => {
        const pullRequests = await WorkforceAPIClient.GitRepositoryAPI.listPullRequests(repositoryId, filter, { orgId });
        set({ pullRequests });
    },
    loadBranches: async (orgId: string, repositoryId: string) => {
        const branches = await WorkforceAPIClient.GitRepositoryAPI.branches(repositoryId, { orgId });
        set({ branches });
        return branches;
    },
    loadPullRequest: async (orgId: string, repositoryId: string, number: number) => {
        const [current, diff] = await Promise.all([
            WorkforceAPIClient.GitRepositoryAPI.getPullRequest(repositoryId, number, { orgId }),
            WorkforceAPIClient.GitRepositoryAPI.pullRequestDiff(repositoryId, number, { orgId }).catch(() => undefined),
        ]);
        set({ current, diff });
    },
    openPullRequest: async (orgId: string, repositoryId: string, request: GitPullRequestRequest) => {
        return WorkforceAPIClient.GitRepositoryAPI.openPullRequest(repositoryId, request, { orgId });
    },
    comment: async (orgId: string, repositoryId: string, number: number, comment: { body: string, path?: string, line?: number }) => {
        const created = await WorkforceAPIClient.GitRepositoryAPI.commentOnPullRequest(repositoryId, number, comment, { orgId });
        const current = get().current;
        if (current?.number === number) {
            set({ current: { ...current, comments: [...current.comments, created] } });
        }
    },
    review: async (orgId: string, repositoryId: string, number: number, review: { state: GitReviewState, body?: string }) => {
        await WorkforceAPIClient.GitRepositoryAPI.reviewPullRequest(repositoryId, number, review, { orgId });
        await get().loadPullRequest(orgId, repositoryId, number);
    },
    change: async (orgId: string, repositoryId: string, number: number, change: "merge" | "close" | "reopen") => {
        await WorkforceAPIClient.GitRepositoryAPI.changePullRequest(repositoryId, number, change, { orgId });
        await get().loadPullRequest(orgId, repositoryId, number);
    },
}));
