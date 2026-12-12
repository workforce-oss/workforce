import { WorkforceAPIClient } from "workforce-api-client";
import type { CodingAgent, CodingAgentPairing } from "workforce-core/model";
import { create } from "zustand";

export type CodingState = {
    agents: CodingAgent[];
    agentsLoaded: boolean;
    loadAgents: (orgId: string) => Promise<CodingAgent[]>;
    pairAgent: (orgId: string, name: string) => Promise<CodingAgentPairing>;
    revokeAgent: (orgId: string, agentId: string) => Promise<void>;
    tagAgent: (orgId: string, agentId: string, tags: string[]) => Promise<CodingAgent>;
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
    tagAgent: async (orgId: string, agentId: string, tags: string[]) => {
        const tagged = await WorkforceAPIClient.CodingAgentAPI.setTags(agentId, tags, { orgId });
        set({
            agents: get().agents.map((agent) => agent.id === tagged.id ? { ...agent, tags: tagged.tags } : agent),
        });
        return tagged;
    },
}));
