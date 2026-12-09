import { RestApi, WorkforceAPI, WorkforceAPIClient } from "workforce-api-client";
import { Auth } from "../auth/auth.js";

export const resourceTypes = ["orgs", "flows", "workers", "credentials", "users", "org-users", "document-repositories", "channels", "channel-sessions", "channel-messages", "tasks", "task-executions", "resources", "resource-versions", "resource-writes", "documentation", "document-relations"];

export function initApi(type: string, baseUrl?: string): (WorkforceAPI | RestApi<any, any>) | undefined {
    const authConfig = Auth.config();
    if (!authConfig?.auth?.accessToken) {
        console.error("Please login first.");
        return undefined;
    }

    const accessToken = authConfig.auth.accessToken;

    const apiUrl = baseUrl || authConfig.apiUrl;
    if (!apiUrl) {
        console.error("Please provide an API URL.");
        return 
    }

    const basePath = apiUrl.split("/").slice(3).join("/");

    console.log(`API URL: ${apiUrl}`);
    console.log(`Base Path: ${basePath}`);

    WorkforceAPIClient.init({
        accessToken,
        baseUrl: apiUrl,
        basePath
    });

    return selectApi(type);
}

export function requireOrg(type: string, orgId?: string): boolean {
    switch (type) {
        case "orgs":
            return true;
        case "flows":
        case "workers":
        case "credentials":
        case "users":
        case "org-users":
        case "document-repositories":
        case "channels":
        case "channel-sessions":
        case "channel-messages":
        case "tasks":
        case "task-executions":
        case "resources":
        case "resource-versions":
        case "resource-writes":
        case "documentation":
            if (!orgId) {
                console.error("Org ID is required. Please provide an org ID or set a default org.");
                return false;
            }
            break;
        default:
            console.error("Invalid type. Please provide a valid type.");
            return false;
    }

    return true;
}

export function requireFlow(type: string, flowId?: string): boolean {
    switch (type) {
        case "channels":
        case "tasks":
        case "resources":
        case "documentation":
            if (!flowId) {
                console.error("Flow ID is required. Please provide a flow ID.");
                return false;
            }
            break;
        default:
            return true;
    }

    return true;
}

export function selectApi(type: string): (WorkforceAPI | RestApi<any, any>) | undefined {
    switch (type) {
        case "org":
        case "orgs":
            return WorkforceAPIClient.OrgAPI;
        case "flow":
        case "flows":
            return WorkforceAPIClient.FlowAPI;
        case "worker":
        case "workers":
            return WorkforceAPIClient.WorkerAPI;
        case "credential":
        case "credentials":
            return WorkforceAPIClient.CredentialAPI;
        case "user":
        case "users":
            return WorkforceAPIClient.UserAPI;
        case "org-user":
        case "org-users":
            return WorkforceAPIClient.OrgUserAPI;
        case "document-repository":
        case "document-repositories":
            return WorkforceAPIClient.DocumentRepositoryAPI;
        case "channel":
        case "channels":
            return WorkforceAPIClient.ChannelAPI;
        case "channel-session":
        case "channel-sessions":
            return WorkforceAPIClient.ChannelAPI.ChannelSessions;
        case "channel-message":
        case "channel-messages":
            return WorkforceAPIClient.ChannelAPI.ChannelMessages;
        case "task":
        case "tasks":
            return WorkforceAPIClient.TaskAPI;
        case "task-execution":
        case "task-executions":
            return WorkforceAPIClient.TaskExecutionAPI;
        case "resource":
        case "resources":
            return WorkforceAPIClient.ResourceAPI;
        case "resource-version":
        case "resource-versions":
            return WorkforceAPIClient.ResourceAPI.ResourceVersions;
        case "resource-write":
        case "resource-writes":
            return WorkforceAPIClient.ResourceAPI.ResourceWrites;
        case "documentation":
            return WorkforceAPIClient.DocumentationAPI;
        default:
            console.error("Invalid type. Please provide a valid type.");
            return undefined;
    }
}

export function getResourceLabel(item: any): string | undefined {
    return item?.name
        ?? item?.username
        ?? item?.slug
        ?? item?.displayName
        ?? item?.title;
}

export async function resolveResourceIdentifier(args: {
    type: string;
    identifier: string;
    api?: WorkforceAPI | RestApi<any, any>;
    baseUrl?: string;
    orgId?: string;
    flowId?: string;
}): Promise<{ id: string; label?: string }> {
    const { type, identifier, baseUrl, orgId, flowId } = args;
    const normalizedIdentifier = identifier.trim();
    if (looksLikeId(normalizedIdentifier)) {
        return { id: normalizedIdentifier };
    }

    const api = args.api ?? initApi(type, baseUrl);
    if (!api) {
        throw new Error(`Unable to initialize API for type "${type}"`);
    }
    const listOptions: Record<string, string> = {};
    if (orgId) {
        listOptions.orgId = orgId;
    }
    if (flowId) {
        listOptions.flowId = flowId;
    }

    const items = await api.list(listOptions as any);
    const byId = items.find((item: any) => (item as any)?.id === normalizedIdentifier);
    if (byId) {
        return {
            id: (byId as any).id,
            label: getResourceLabel(byId),
        };
    }

    const matches = items.filter((item: any) => {
        const label = getResourceLabel(item);
        return typeof label === "string" && label.toLowerCase() === normalizedIdentifier.toLowerCase();
    });

    if (matches.length === 1) {
        return {
            id: (matches[0] as any).id,
            label: getResourceLabel(matches[0]),
        };
    }

    if (matches.length > 1) {
        const options = matches.map((item: any) => `${getResourceLabel(item)} (${(item as any).id})`).join(", ");
        throw new Error(`Multiple ${type} matched "${identifier}": ${options}`);
    }

    throw new Error(`No ${type} found matching "${identifier}"`);
}

export async function resolveScopeIdentifiers(args: {
    baseUrl?: string;
    orgId?: string;
    flowId?: string;
}): Promise<{ orgId?: string; flowId?: string }> {
    let { orgId, flowId, baseUrl } = args;

    if (orgId) {
        const resolvedOrg = await resolveResourceIdentifier({
            type: "orgs",
            identifier: orgId,
            baseUrl,
        });
        orgId = resolvedOrg.id;
    }

    if (flowId) {
        if (!orgId) {
            throw new Error("Org id or name is required to resolve a flow by name.");
        }
        const resolvedFlow = await resolveResourceIdentifier({
            type: "flows",
            identifier: flowId,
            baseUrl,
            orgId,
        });
        flowId = resolvedFlow.id;
    }

    return { orgId, flowId };
}

function looksLikeId(identifier: string): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(identifier);
}
