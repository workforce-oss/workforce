import { WorkforceAPIClient } from "workforce-api-client";
import type { FlowConfig, WorkforceOrgUserRelation } from "workforce-core/model";
import { create } from "zustand";

export const inboxRoles = ["admin", "maintainer"];
export const codingRoles = ["admin", "maintainer", "developer"];

export interface WorkspaceChannel {
    id: string;
    name: string;
    type: string;
    flowId: string;
    flowName: string;
    active: boolean;
    // A management channel belongs to a flow that can build and manage workflows.
    management: boolean;
}

export type WorkspaceState = {
    orgs: WorkforceOrgUserRelation[];
    flows: FlowConfig[];
    channels: WorkspaceChannel[];
    loadOrgs: (userId: string) => Promise<WorkforceOrgUserRelation[]>;
    loadFlows: (orgId: string) => Promise<FlowConfig[]>;
};

const flowChannels = (flows: FlowConfig[]): WorkspaceChannel[] => {
    const channels: WorkspaceChannel[] = [];
    for (const flow of flows) {
        const management = flow.tools?.some((tool) => tool.type === "workflow-management-tool") ?? false;
        for (const channel of flow.channels ?? []) {
            if (!channel.id || !flow.id) {
                continue;
            }
            channels.push({
                id: channel.id,
                name: channel.name,
                type: channel.type,
                flowId: flow.id,
                flowName: flow.name,
                active: flow.status === "active",
                management,
            });
        }
    }
    return channels;
};

export const workspaceStore = create<WorkspaceState>()((set) => ({
    orgs: [],
    flows: [],
    channels: [],
    loadOrgs: async (userId: string) => {
        const user = await WorkforceAPIClient.UserAPI.get(userId);
        const orgs = user.relations ?? [];
        set({ orgs });
        return orgs;
    },
    loadFlows: async (orgId: string) => {
        // The list holds only each flow's own fields; channels and tools come with the full read.
        const summaries = await WorkforceAPIClient.FlowAPI.list({ orgId });
        const flows = await Promise.all(summaries.flatMap((flow) => {
            if (!flow.id) {
                return [];
            }
            return [WorkforceAPIClient.FlowAPI.get(flow.id, { orgId })];
        }));
        set({
            flows,
            channels: flowChannels(flows),
        });
        return flows;
    },
}));
