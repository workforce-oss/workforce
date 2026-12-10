import { GitRepository } from "workforce-core/model";
import { RestApiInstanceOptions } from "./base/rest_api.js";
import { OrgSubResourceAPI } from "./org_api.subresource.js";

/**
 * The organization's Git repositories: /orgs/:orgId/git-repositories
 * Members read them; admins create, change and delete them.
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
}
