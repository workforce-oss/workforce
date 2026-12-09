import { WorkforceAPIClient } from "workforce-api-client";
import type { CodingAgent, CodingAgentPairing, CodingPreferences, CodingRun } from "workforce-core/model";
import { create } from "zustand";

export type CodingState = {
    agents: CodingAgent[];
    agentsLoaded: boolean;
    preferences?: CodingPreferences;
    // Coding runs keyed by channel id.
    runs: Record<string, CodingRun[]>;
    loadAgents: (orgId: string) => Promise<CodingAgent[]>;
    pairAgent: (orgId: string, name: string) => Promise<CodingAgentPairing>;
    revokeAgent: (orgId: string, agentId: string) => Promise<void>;
    loadPreferences: (orgId: string) => Promise<CodingPreferences>;
    savePreferences: (orgId: string, preferences: CodingPreferences) => Promise<CodingPreferences>;
    loadRuns: (orgId: string, channelId: string) => Promise<CodingRun[]>;
};

export const codingStore = create<CodingState>()((set, get) => ({
    agents: [],
    agentsLoaded: false,
    preferences: undefined,
    runs: {},
    loadAgents: async (orgId: string) => {
        const agents = await WorkforceAPIClient.CodingAgentAPI.list({ orgId });
        set({
            agents,
            agentsLoaded: true,
        });
        return agents;
    },
    pairAgent: async (orgId: string, name: string) => {
        const pairing = await WorkforceAPIClient.CodingAgentAPI.pair(name, { orgId });
        await get().loadAgents(orgId);
        return pairing;
    },
    revokeAgent: async (orgId: string, agentId: string) => {
        await WorkforceAPIClient.CodingAgentAPI.delete(agentId, { orgId });
        await get().loadAgents(orgId);
    },
    loadPreferences: async (orgId: string) => {
        const preferences = await WorkforceAPIClient.CodingAgentAPI.getPreferences({ orgId });
        set({ preferences });
        return preferences;
    },
    savePreferences: async (orgId: string, preferences: CodingPreferences) => {
        const saved = await WorkforceAPIClient.CodingAgentAPI.setPreferences(preferences, { orgId });
        set({ preferences: saved });
        return saved;
    },
    loadRuns: async (orgId: string, channelId: string) => {
        const runs = await WorkforceAPIClient.CodingRunAPI.list({
            orgId,
            queryParams: { channelId },
        });
        set({
            runs: {
                ...get().runs,
                [channelId]: runs,
            },
        });
        return runs;
    },
}));
