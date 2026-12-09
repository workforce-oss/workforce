import { CodingAgent, CodingAgentPairing, CodingPreferences } from "workforce-core/model";
import { RestApiInstanceOptions } from "./base/rest_api.js";
import { OrgSubResourceAPI, OrgSubResourceCallOptions } from "./org_api.subresource.js";

/**
 * The signed-in user's registered machines: /orgs/:orgId/coding-agents
 * Delete revokes a machine.
 */
export class CodingAgentAPI extends OrgSubResourceAPI<CodingAgent, string> {
    static instance: CodingAgentAPI | undefined;
    static getInstance(options?: RestApiInstanceOptions): CodingAgentAPI {
        if (!CodingAgentAPI.instance || options?.accessToken !== CodingAgentAPI.instance.accessToken) {
            CodingAgentAPI.instance = new CodingAgentAPI({
                basePath: options?.basePath ?? "/workforce-api",
                resource: "coding-agents",
                objectType: "coding-agent",
                baseUrl: options?.baseUrl,
                accessToken: options?.accessToken,
                unAuthorizedCallBack: options?.unAuthorizedCallBack,
                validate: () => []
            });
        }
        return CodingAgentAPI.instance;
    }

    /**
     * Starts pairing a machine. The code is shown once and expires after ten minutes.
     */
    public async pair(name: string, options: OrgSubResourceCallOptions): Promise<CodingAgentPairing> {
        return await this.call<CodingAgentPairing>({
            method: "POST",
            subpath: "",
            body: {
                name,
            },
            options: {
                rootResources: this.rootResources(options),
            },
        });
    }

    public async getPreferences(options: OrgSubResourceCallOptions): Promise<CodingPreferences> {
        return await this.call<CodingPreferences>({
            method: "GET",
            subpath: "/preferences",
            options: {
                rootResources: this.rootResources(options),
            },
        });
    }

    public async setPreferences(preferences: CodingPreferences, options: OrgSubResourceCallOptions): Promise<CodingPreferences> {
        return await this.call<CodingPreferences>({
            method: "PUT",
            subpath: "/preferences",
            body: preferences,
            options: {
                rootResources: this.rootResources(options),
            },
        });
    }
}
