import { GitBranch, GitCheckRun, GitDiff, GitPullRequest, GitPullRequestComment, GitPullRequestDetail, GitPullRequestRequest, GitPullRequestReview, GitPullRequestStatus, GitRepository, GitReviewState } from "workforce-core/model";
import { RestApiInstanceOptions } from "./base/rest_api.js";
import { OrgSubResourceAPI, OrgSubResourceCallOptions } from "./org_api.subresource.js";

/**
 * The organization's Git repositories: /orgs/:orgId/git-repositories
 * Members read them; admins create, change and delete them. Pull requests
 * are addressed by repository and number; check runs by repository and id.
 */
export class GitRepositoryAPI extends OrgSubResourceAPI<GitRepository, string> {
    static instance: GitRepositoryAPI | undefined;
    static getInstance(options?: RestApiInstanceOptions): GitRepositoryAPI {
        if (!GitRepositoryAPI.instance || options?.accessToken !== GitRepositoryAPI.instance.accessToken) {
            GitRepositoryAPI.instance = new GitRepositoryAPI({
                basePath: options?.basePath ?? "/workforce-api",
                resource: "git-repositories",
                objectType: "git-repository",
                baseUrl: options?.baseUrl,
                accessToken: options?.accessToken,
                unAuthorizedCallBack: options?.unAuthorizedCallBack,
                validate: () => []
            });
        }
        return GitRepositoryAPI.instance;
    }

    public async branches(repositoryId: string, options: OrgSubResourceCallOptions): Promise<GitBranch[]> {
        return this.read<GitBranch[]>(`/${repositoryId}/branches`, options);
    }

    public async listPullRequests(repositoryId: string, status: GitPullRequestStatus | "all", options: OrgSubResourceCallOptions): Promise<GitPullRequest[]> {
        return this.read<GitPullRequest[]>(`/${repositoryId}/pull-requests?status=${status}`, options);
    }

    public async getPullRequest(repositoryId: string, number: number, options: OrgSubResourceCallOptions): Promise<GitPullRequestDetail> {
        return this.read<GitPullRequestDetail>(`/${repositoryId}/pull-requests/${number}`, options);
    }

    public async pullRequestDiff(repositoryId: string, number: number, options: OrgSubResourceCallOptions): Promise<GitDiff> {
        return this.read<GitDiff>(`/${repositoryId}/pull-requests/${number}/diff`, options);
    }

    public async openPullRequest(repositoryId: string, request: GitPullRequestRequest, options: OrgSubResourceCallOptions): Promise<GitPullRequestDetail> {
        return this.send<GitPullRequestDetail>(`/${repositoryId}/pull-requests`, request, options);
    }

    public async commentOnPullRequest(repositoryId: string, number: number, comment: { body: string, path?: string, line?: number }, options: OrgSubResourceCallOptions): Promise<GitPullRequestComment> {
        return this.send<GitPullRequestComment>(`/${repositoryId}/pull-requests/${number}/comments`, comment, options);
    }

    public async reviewPullRequest(repositoryId: string, number: number, review: { state: GitReviewState, body?: string }, options: OrgSubResourceCallOptions): Promise<GitPullRequestReview> {
        return this.send<GitPullRequestReview>(`/${repositoryId}/pull-requests/${number}/reviews`, review, options);
    }

    // merge, close or reopen.
    public async changePullRequest(repositoryId: string, number: number, change: "merge" | "close" | "reopen", options: OrgSubResourceCallOptions): Promise<GitPullRequestDetail> {
        return this.send<GitPullRequestDetail>(`/${repositoryId}/pull-requests/${number}/${change}`, {}, options);
    }

    // The newest check runs, of a commit, a branch or a pull request (by number) when asked.
    public async listCheckRuns(repositoryId: string, query: { commit?: string, branch?: string, pullRequest?: number, limit?: number }, options: OrgSubResourceCallOptions): Promise<GitCheckRun[]> {
        const params = new URLSearchParams();
        if (query.commit) {
            params.set("commit", query.commit);
        }
        if (query.branch) {
            params.set("branch", query.branch);
        }
        if (query.pullRequest) {
            params.set("pullRequest", `${query.pullRequest}`);
        }
        if (query.limit) {
            params.set("limit", `${query.limit}`);
        }
        const search = params.toString();
        return this.read<GitCheckRun[]>(`/${repositoryId}/check-runs${search ? `?${search}` : ""}`, options);
    }

    // One run, with the end of its output.
    public async getCheckRun(repositoryId: string, id: string, options: OrgSubResourceCallOptions): Promise<GitCheckRun> {
        return this.read<GitCheckRun>(`/${repositoryId}/check-runs/${id}`, options);
    }

    // Runs a finished job again, as a new run.
    public async rerunCheckRun(repositoryId: string, id: string, options: OrgSubResourceCallOptions): Promise<GitCheckRun> {
        return this.send<GitCheckRun>(`/${repositoryId}/check-runs/${id}/rerun`, {}, options);
    }

    public async cancelCheckRun(repositoryId: string, id: string, options: OrgSubResourceCallOptions): Promise<GitCheckRun> {
        return this.send<GitCheckRun>(`/${repositoryId}/check-runs/${id}/cancel`, {}, options);
    }

    private async read<T>(subpath: string, options: OrgSubResourceCallOptions): Promise<T> {
        return await this.call<T>({
            method: "GET",
            subpath,
            options: {
                rootResources: this.rootResources(options),
            },
        });
    }

    private async send<T>(subpath: string, body: unknown, options: OrgSubResourceCallOptions): Promise<T> {
        return await this.call<T>({
            method: "POST",
            subpath,
            body,
            options: {
                rootResources: this.rootResources(options),
            },
        });
    }
}
