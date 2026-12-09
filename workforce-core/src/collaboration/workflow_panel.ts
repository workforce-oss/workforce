import type { HumanState } from "../objects/base/model.js";

export function workflowPanel(orgId: string, channelId: string, workflowId?: string, threadId?: string): HumanState {
    const query = new URLSearchParams({orgId, channelId, tool: "workflows"});
    if (workflowId) query.set("workflowId", workflowId);
    if (threadId) query.set("threadId", threadId);
    return {name: "Inspect workflow", type: "workforce-workflow", directUrl: "/excelsior/?" + query};
}
