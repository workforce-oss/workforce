import { Form } from "workforce-core/model";
import { RestApiInstanceOptions } from "./base/rest_api.js";
import { OrgSubResourceAPI, OrgSubResourceCallOptions } from "./org_api.subresource.js";

/**
 * Forms workers request through the collaboration tool: /orgs/:orgId/forms
 */
export class FormAPI extends OrgSubResourceAPI<Form, string> {
    static instance: FormAPI | undefined;
    static getInstance(options?: RestApiInstanceOptions): FormAPI {
        if (!FormAPI.instance || options?.accessToken !== FormAPI.instance.accessToken) {
            FormAPI.instance = new FormAPI({
                basePath: options?.basePath ?? "/workforce-api",
                resource: "forms",
                objectType: "form",
                baseUrl: options?.baseUrl,
                accessToken: options?.accessToken,
                unAuthorizedCallBack: options?.unAuthorizedCallBack,
                validate: () => []
            });
        }
        return FormAPI.instance;
    }

    /**
     * Submits the answers. Keys in privateFields are sealed and never shown to the worker.
     */
    public async submit(id: string, values: Record<string, string>, privateFields: string[], options: OrgSubResourceCallOptions): Promise<Form> {
        return await this.call<Form>({
            method: "POST",
            subpath: `/${id}/submit`,
            body: {
                values,
                privateFields,
            },
            options: {
                rootResources: this.rootResources(options),
            },
        });
    }
}
