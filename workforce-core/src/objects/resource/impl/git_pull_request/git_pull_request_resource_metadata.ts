import { VariablesSchema } from "../../../base/variables_schema.js";
import { VariableSchemaElement } from "../../../base/variables_schema_model.js";
import { ResourceConfig } from "../../model.js";

export class GitPullRequestResourceMetadata {
    static defaultConfig(orgId: string): ResourceConfig {
        return {
            id: crypto.randomUUID(),
            orgId: orgId,
            name: "Git Pull Request",
            description: "Pull requests of a Workforce repository.",
            type: "git-pull-request-resource",
            variables: {},
        };
    }

    static variablesSchema(): VariablesSchema {
        const schema = new Map<string, VariableSchemaElement>();
        const type = "resource";
        const subtype = "git-pull-request-resource";
        schema.set("repository", {
            type: "string",
            required: true,
            description: "The name of a Workforce repository in this organization.",
        });
        return new VariablesSchema(schema, type, subtype);
    }
}
