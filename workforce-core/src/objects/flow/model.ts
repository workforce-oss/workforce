import { ChannelConfig } from "../channel/model.js";
import { DocumentationConfig } from "../documentation/model.js";
import { ResourceConfig } from "../resource/model.js";
import { TaskConfig } from "../task/model.js";
import { ToolConfig } from "../tool/model.js";
import { TrackerConfig } from "../tracker/model.js";

export interface FlowConfig {
    id?: string;
    name: string;
    description: string;
    orgId: string;
    status: "active" | "inactive";

    channels?: ChannelConfig[];
    documentation?: DocumentationConfig[];
    resources?: ResourceConfig[];
    tasks?: TaskConfig[];
    tools?: ToolConfig[];
    trackers?: TrackerConfig[];
}

export const flowObjectTypes = ["channel", "documentation", "resource", "task", "tool", "tracker"];
/*
 * What deleting a flow removes: its objects, and everything they recorded.
 * Running tasks are cancelled first.
 */
export interface FlowDeletionPreview {
    flowId: string;
    name: string;
    objects: {
        tasks: number;
        channels: number;
        tools: number;
        resources: number;
        trackers: number;
        documentation: number;
    };
    history: {
        taskExecutions: number;
        runningTaskExecutions: number;
        channelMessages: number;
        toolRequests: number;
        resourceVersions: number;
        ticketRequests: number;
    };
}
