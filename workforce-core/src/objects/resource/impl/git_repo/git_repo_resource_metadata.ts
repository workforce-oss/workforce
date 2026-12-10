import { VariablesSchema } from "../../../base/variables_schema.js";
import { VariableSchemaElement } from "../../../base/variables_schema_model.js";
import { ResourceConfig } from "../../model.js";

export class GitRepoResourceMetadata {
    static defaultConfig(orgId: string): ResourceConfig {
        return {
            id: crypto.randomUUID(),
            orgId: orgId,
            name: "Git Repository",
            description: "Files in a Workforce repository.",
            type: "git-repo-resource",
            variables: {
                path_template: "{{filename}}",
            },
        };
    }

    static variablesSchema(): VariablesSchema {
        const schema = new Map<string, VariableSchemaElement>();
        const type = "resource";
        const subtype = "git-repo-resource";
        schema.set("repository", {
            type: "string",
            required: true,
            description: "The name of a Workforce repository in this organization.",
        });
        schema.set("branch", {
            type: "string",
            description: "The branch to watch and write to. Defaults to the repository's default branch.",
        });
        schema.set("path_template", {
            type: "string",
            description: "The files this resource covers: a path, or a pattern where {{filename}} matches one file name, such as docs/{{filename}}.",
            default: "{{filename}}",
        });
        return new VariablesSchema(schema, type, subtype);
    }
}
