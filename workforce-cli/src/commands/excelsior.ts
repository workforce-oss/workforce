import { OrgSubResourceCallOptions } from "workforce-api-client/dist/api/org_api.subresource.js";
import { Auth } from "../auth/auth.js";
import { getResourceLabel, initApi, resolveResourceIdentifier, resolveScopeIdentifiers } from "./base.js";
import { FlowAPI } from "workforce-api-client/dist/api/flow_api.js";
import { ChannelAPI } from "workforce-api-client/dist/api/channel_api.js";

export async function excelsiorLinks(options: {
    flow?: string,
    api?: string,
    orgId?: string
}) {

    const authConfig = Auth.config();
    let orgId = options.orgId || authConfig.orgId;
    const resolvedScope = await resolveScopeIdentifiers({
        baseUrl: options.api,
        orgId,
    });
    orgId = resolvedScope.orgId;

    const excelsiorHost = "http://localhost:8084/excelsior";

    if (!orgId) {
        console.error("Org ID is required. Please provide an org ID or set a default org.");
        return;
    }

    const api = initApi("channels", options.api) as ChannelAPI;
    if (!api) {
        return;
    }

    const flowData = [];

    if (!options.flow) {
        const flowApi = initApi("flows", options.api) as FlowAPI;
        if (!flowApi) {
            return;
        }
        const response = await flowApi.list({ orgId });
        for (const item of response) {
            flowData.push({
                id: (item as any).id,
                name: (item as any).name
        });
        }
    } else {
        const flowApi = initApi("flows", options.api) as FlowAPI;
        if (!flowApi) {
            return;
        }
        const resolvedFlow = await resolveResourceIdentifier({
            type: "flows",
            identifier: options.flow,
            api: flowApi,
            baseUrl: options.api,
            orgId,
        });
        flowData.push({
            id: resolvedFlow.id,
            name: resolvedFlow.label ?? options.flow
        });
    }

    if (flowData.length === 0) {
        console.error("No flows found.");
        return;
    }

    for (const flow of flowData) {
        const response = await api.list({ orgId, flowId: flow.id });

        for (const item of response) {
            const channelLabel = getResourceLabel(item);
            console.log(`${flow.name}${channelLabel ? ` / ${channelLabel}` : ""}: ${excelsiorHost}?orgId=${orgId}&channelId=${item.id}`);
        }
    }

    return;
}
