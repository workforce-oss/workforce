import { WorkforceAPIClient } from "workforce-api-client";
import type { CodingAgent, CodingAgentPairing } from "workforce-core/model";
import { create } from "zustand";

export type CodingState = {
    agents: CodingAgent[];
    agentsLoaded: boolean;
    loadAgents: (orgId: string) => Promise<CodingAgent[]>;
    pairAgent: (orgId: string, name: string) => Promise<CodingAgentPairing>;
    revokeAgent: (orgId: string, agentId: string) => Promise<void>;
};

export const codingStore = create<CodingState>()((set, get) => ({
    agents: [],
    agentsLoaded: false,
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
}));
