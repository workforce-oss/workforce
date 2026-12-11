import { WorkforceAPIClient } from "workforce-api-client";
import type { GitCheckRun } from "workforce-core/model";
import { create } from "zustand";

// Which runs to list: a pull request's (by number), a branch's or a commit's, or the repository's newest.
export interface ChecksQuery {
    pullRequest?: number;
    branch?: string;
    commit?: string;
    limit?: number;
}

export type ChecksState = {
    runs: GitCheckRun[];
    // The run being viewed, with its output.
    opened?: GitCheckRun;
    loadRuns: (orgId: string, repositoryId: string, query: ChecksQuery) => Promise<void>;
    openRun: (orgId: string, repositoryId: string, id: string) => Promise<void>;
    closeRun: () => void;
    rerun: (orgId: string, repositoryId: string, id: string, query: ChecksQuery) => Promise<void>;
    cancel: (orgId: string, repositoryId: string, id: string, query: ChecksQuery) => Promise<void>;
};

export const checksStore = create<ChecksState>()((set, get) => ({
    runs: [],
    loadRuns: async (orgId: string, repositoryId: string, query: ChecksQuery) => {
        const runs = await WorkforceAPIClient.GitRepositoryAPI.listCheckRuns(repositoryId, query, { orgId });
        set({ runs });
    },
    openRun: async (orgId: string, repositoryId: string, id: string) => {
        const opened = await WorkforceAPIClient.GitRepositoryAPI.getCheckRun(repositoryId, id, { orgId });
        set({ opened });
    },
    closeRun: () => {
        set({ opened: undefined });
    },
    // The new run is shown in place of the one run again.
    rerun: async (orgId: string, repositoryId: string, id: string, query: ChecksQuery) => {
        const again = await WorkforceAPIClient.GitRepositoryAPI.rerunCheckRun(repositoryId, id, { orgId });
        await get().loadRuns(orgId, repositoryId, query);
        set({ opened: again });
    },
    cancel: async (orgId: string, repositoryId: string, id: string, query: ChecksQuery) => {
        const cancelled = await WorkforceAPIClient.GitRepositoryAPI.cancelCheckRun(repositoryId, id, { orgId });
        await get().loadRuns(orgId, repositoryId, query);
        if (get().opened?.id === id) {
            set({ opened: cancelled });
        }
    },
}));
