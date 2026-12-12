import { Tag } from "workforce-core/model";
import { RestApiInstanceOptions } from "./base/rest_api.js";
import { OrgSubResourceAPI } from "./org_api.subresource.js";

export class TagAPI extends OrgSubResourceAPI<Tag, string> {
    static instance: TagAPI | undefined;
    static getInstance(options?: RestApiInstanceOptions): TagAPI {
        if (!TagAPI.instance || options.accessToken !== TagAPI.instance.accessToken) {
            TagAPI.instance = new TagAPI({
                basePath: options.basePath ?? "/workforce-api",
                resource: "tags",
                objectType: "tag",
                baseUrl: options?.baseUrl,
                accessToken: options?.accessToken,
                unAuthorizedCallBack: options?.unAuthorizedCallBack,
                validate: () => []
            });
        }
        return TagAPI.instance;
    }
}