import { FlowConfig, FlowDeletionPreview, VariableSchemaValidationError, validateFlowSchema } from "workforce-core/model";
import { RestApiInstanceOptions } from "./base/rest_api.js";
import { OrgSubResourceAPI, OrgSubResourceCallOptions } from "./org_api.subresource.js";

export class FlowAPI extends OrgSubResourceAPI<FlowConfig, VariableSchemaValidationError> {
    static instance: FlowAPI | undefined;
    static getInstance(options?: RestApiInstanceOptions): FlowAPI {
        if (!FlowAPI.instance || options.accessToken !== FlowAPI.instance.accessToken) {
            FlowAPI.instance = new FlowAPI({
                basePath: options.basePath ?? "/workforce-api", 
                resource: "flows",
                objectType: "flow",
                baseUrl: options?.baseUrl,
                accessToken: options?.accessToken,
                unAuthorizedCallBack: options?.unAuthorizedCallBack,
                validate: validateFlowSchema
            });
        }
        return FlowAPI.instance;
    }

    /**
     * What deleting a flow would remove: its objects and their history.
     */
    public async deletionPreview(id: string, options: OrgSubResourceCallOptions): Promise<FlowDeletionPreview> {
        return await this.call<FlowDeletionPreview>({
            method: "GET",
            subpath: `/${id}/deletion`,
            options: {
                rootResources: this.rootResources(options),
            },
        });
    }
}