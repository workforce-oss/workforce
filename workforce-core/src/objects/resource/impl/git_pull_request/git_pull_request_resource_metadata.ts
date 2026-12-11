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
            variables: {
                activity: "all",
            },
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
        schema.set("activity", {
            type: "string",
            required: false,
            default: "all",
            options: ["all", "feedback"],
            description: "The activity that is a new version: all of it, or only feedback on a pull request (comments, reviews and failed required checks).",
        });
        return new VariablesSchema(schema, type, subtype);
    }
}
