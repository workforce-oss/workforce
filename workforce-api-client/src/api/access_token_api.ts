import { UserAccessToken, UserAccessTokenCreated, UserAccessTokenRequest } from "workforce-core/model";
import { RestApiInstanceOptions } from "./base/rest_api.js";
import { OrgSubResourceAPI, OrgSubResourceCallOptions } from "./org_api.subresource.js";

/**
 * The signed-in user's personal access tokens: /orgs/:orgId/access-tokens
 * Delete revokes a token.
 */
export class AccessTokenAPI extends OrgSubResourceAPI<UserAccessToken, string> {
    static instance: AccessTokenAPI | undefined;
    static getInstance(options?: RestApiInstanceOptions): AccessTokenAPI {
        if (!AccessTokenAPI.instance || options?.accessToken !== AccessTokenAPI.instance.accessToken) {
            AccessTokenAPI.instance = new AccessTokenAPI({
                basePath: options?.basePath ?? "/workforce-api",
                resource: "access-tokens",
                objectType: "access-token",
                baseUrl: options?.baseUrl,
                accessToken: options?.accessToken,
                unAuthorizedCallBack: options?.unAuthorizedCallBack,
                validate: () => []
            });
        }
        return AccessTokenAPI.instance;
    }

    /**
     * Creates a token. Its value is in this response only.
     */
    public async createToken(request: UserAccessTokenRequest, options: OrgSubResourceCallOptions): Promise<UserAccessTokenCreated> {
        return await this.call<UserAccessTokenCreated>({
            method: "POST",
            subpath: "",
            body: request,
            options: {
                rootResources: this.rootResources(options),
            },
        });
    }
}
