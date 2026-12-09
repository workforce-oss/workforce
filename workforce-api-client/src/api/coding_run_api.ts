import { CodingRun, CodingRunOutput } from "workforce-core/model";
import { RestApiInstanceOptions } from "./base/rest_api.js";
import { OrgSubResourceAPI, OrgSubResourceCallOptions } from "./org_api.subresource.js";

/**
 * Coding runs requested by workers: /orgs/:orgId/coding-runs
 * List accepts channelId and taskExecutionId query parameters.
 */
export class CodingRunAPI extends OrgSubResourceAPI<CodingRun, string> {
    static instance: CodingRunAPI | undefined;
    static getInstance(options?: RestApiInstanceOptions): CodingRunAPI {
        if (!CodingRunAPI.instance || options?.accessToken !== CodingRunAPI.instance.accessToken) {
            CodingRunAPI.instance = new CodingRunAPI({
                basePath: options?.basePath ?? "/workforce-api",
                resource: "coding-runs",
                objectType: "coding-run",
                baseUrl: options?.baseUrl,
                accessToken: options?.accessToken,
                unAuthorizedCallBack: options?.unAuthorizedCallBack,
                validate: () => []
            });
        }
        return CodingRunAPI.instance;
    }

    /**
     * The machine's console output. Only the run's owner can read it.
     */
    public async output(id: string, options: OrgSubResourceCallOptions): Promise<CodingRunOutput> {
        return await this.call<CodingRunOutput>({
            method: "GET",
            subpath: `/${id}/output`,
            options: {
                rootResources: this.rootResources(options),
            },
        });
    }

    /**
     * Reports the result of a manual run.
     */
    public async complete(id: string, result: string, options: OrgSubResourceCallOptions): Promise<CodingRun> {
        return await this.call<CodingRun>({
            method: "POST",
            subpath: `/${id}/result`,
            body: {
                result,
            },
            options: {
                rootResources: this.rootResources(options),
            },
        });
    }
}
