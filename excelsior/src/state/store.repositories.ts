import { WorkforceAPIClient } from "workforce-api-client";
import type { GitRepository, GitRepositoryRequest, UserAccessToken, UserAccessTokenCreated, UserAccessTokenRequest } from "workforce-core/model";
import { create } from "zustand";

export type RepositoriesState = {
    repositories: GitRepository[];
    // The signed-in user's personal access tokens, for Git clients.
    tokens: UserAccessToken[];
    loaded: boolean;
    loadRepositories: (orgId: string) => Promise<GitRepository[]>;
    createRepository: (orgId: string, request: GitRepositoryRequest) => Promise<GitRepository>;
    updateRepository: (orgId: string, id: string, request: GitRepositoryRequest) => Promise<GitRepository>;
    deleteRepository: (orgId: string, id: string) => Promise<void>;
    createToken: (orgId: string, request: UserAccessTokenRequest) => Promise<UserAccessTokenCreated>;
    revokeToken: (orgId: string, id: string) => Promise<void>;
};

const resultOrThrow = <T>(result: T | string[]): T => {
    if (Array.isArray(result)) {
        throw new Error(result.join("\n"));
    }
    return result;
};

export const repositoriesStore = create<RepositoriesState>()((set, get) => ({
    repositories: [],
    tokens: [],
    loaded: false,
    loadRepositories: async (orgId: string) => {
        const [repositories, tokens] = await Promise.all([
            WorkforceAPIClient.GitRepositoryAPI.list({ orgId }),
            WorkforceAPIClient.AccessTokenAPI.list({ orgId }),
        ]);
        set({
            repositories,
            tokens,
            loaded: true,
        });
        return repositories;
    },
    createRepository: async (orgId: string, request: GitRepositoryRequest) => {
        const created = resultOrThrow(await WorkforceAPIClient.GitRepositoryAPI.create(request as GitRepository, { orgId }));
        await get().loadRepositories(orgId);
        return created;
    },
    updateRepository: async (orgId: string, id: string, request: GitRepositoryRequest) => {
        const updated = resultOrThrow(await WorkforceAPIClient.GitRepositoryAPI.update(request as GitRepository, id, { orgId }));
        await get().loadRepositories(orgId);
        return updated;
    },
    deleteRepository: async (orgId: string, id: string) => {
        await WorkforceAPIClient.GitRepositoryAPI.delete(id, { orgId });
        await get().loadRepositories(orgId);
    },
    createToken: async (orgId: string, request: UserAccessTokenRequest) => {
        const created = await WorkforceAPIClient.AccessTokenAPI.createToken(request, { orgId });
        // The token itself is shown once, by the caller, and not kept.
        const { token: _shownOnce, ...stored } = created;
        set({ tokens: [...get().tokens, stored] });
        return created;
    },
    revokeToken: async (orgId: string, id: string) => {
        await WorkforceAPIClient.AccessTokenAPI.delete(id, { orgId });
        set({ tokens: get().tokens.filter((token) => token.id !== id) });
    },
}));
