import { APICallOptions } from "workforce-api-client";
import { Auth } from "../auth/auth.js";
import { getResourceLabel, initApi, NamedResource, requireFlow, requireOrg, resolveResourceIdentifier, resolveScopeIdentifiers } from "./base.js";
import { ApiClient } from "../../../workforce-core/dist/objects/base/api_client.js";

// The options commander parses from -a, --api, -o, --org and -f, --flow.
type ResourceCommandOptions = APICallOptions & {
    api?: string,
    org?: string,
    flow?: string,
};

// Org and flow may be given by name; the API needs ids. Without --org, the logged-in org is used.
async function resolveCallOptions(options: ResourceCommandOptions): Promise<ResourceCommandOptions> {
    const scope = await resolveScopeIdentifiers({
        baseUrl: options.api,
        orgId: options.org ?? options.orgId ?? Auth.config().orgId,
        flowId: options.flow ?? options.flowId,
    });
    return {
        ...options,
        orgId: scope.orgId,
        flowId: scope.flowId,
    } as ResourceCommandOptions;
}

function printResource(item: NamedResource): void {
    const label = getResourceLabel(item);
    console.log(`${item.id}${label ? ` (${label})` : ""}: ${JSON.stringify(item, null, 2)}`);
}

export async function getResource(type: string, id: string, commandOptions: ResourceCommandOptions) {
    const options = await resolveCallOptions(commandOptions);

    const api = initApi(type, options.api);
    if (!api) {
        return;
    }

    if (type === "flow") {
        options.queryParams = {
            replaceIdsWithNames: "true",
        }
    }

    const resolved = await resolveResourceIdentifier({
        type,
        identifier: id,
        api,
        baseUrl: options.api,
        orgId: options.orgId,
        flowId: options.flowId,
    });

    const response = await api.get(resolved.id, options);
    if (Array.isArray(response)) {
        for (const error of response) {
            console.log(error.message);
        }
    } else {
        console.log("Flow Retrieved");
        console.log(JSON.stringify(response, null, 2));
    }
}

export async function listResources(type: string, commandOptions: ResourceCommandOptions) {
    const options = await resolveCallOptions(commandOptions);
    const orgId = options.orgId;

    const orgValid = requireOrg(type, orgId);
    if (!orgValid) {
        return;
    }

    const flowValid = requireFlow(type, options.flowId);
    if (!flowValid) {
        return;
    }
    
    const api = initApi(type, options.api);
    if (!api) {
        return;
    }

    if (type === "flows") {
        options.queryParams = {
            replaceIdsWithNames: "true",
        }
    }

    if (type === "orgs") {
        const response = await api.list(options);
        for (const item of response) {
            printResource(item);
        }
        return;
    }
    console.log(`Listing ${type} for org ${orgId ?? ""}`);
    const response = await api.list({ orgId: orgId ?? "", flowId: options.flowId ?? "" } as APICallOptions);
    for (const item of response) {
        printResource(item);
    }
}

export async function deleteResource(type: string, id: string, commandOptions: ResourceCommandOptions) {
    const options = await resolveCallOptions(commandOptions);

    const api = initApi(type, options.api);
    if (!api) {
        return;
    }

    const resolved = await resolveResourceIdentifier({
        type,
        identifier: id,
        api,
        baseUrl: options.api,
        orgId: options.orgId,
        flowId: options.flowId,
    });

    const response = await api.delete(resolved.id, options);
    if (Array.isArray(response)) {
        for (const error of response) {
            console.log(error.message);
        }
    } else {
        console.log(`${type} deleted${resolved.label ? `: ${resolved.label}` : ""}`);
    }
}
