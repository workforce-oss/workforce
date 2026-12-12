import { VariablesSchema } from "../../../base/variables_schema.js";
import { VariableSchemaElement } from "../../../base/variables_schema_model.js";
import { ToolConfig } from "../../model.js";

export class CodingToolMetadata {
    public static defaultConfig(orgId: string): ToolConfig {
        return {
            id: crypto.randomUUID(),
            name: "Coding Tool",
            description: "Gives each task a worktree of the flow's repository on its worker's machine, and pushes the task's branch.",
            type: "coding-tool",
            orgId: orgId,
            variables: {
                base_branch: "main",
                read_only: false,
            },
        }
    }

    static variablesSchema(): VariablesSchema {
        const schema = new Map<string, VariableSchemaElement>();
        const type = "tool";
        const subtype = "coding-tool";
        schema.set("repository", {
            type: "string",
            description: "The repository tasks work on, by any URL Git accepts for it, for example github.com/acme/app or a Workforce repository's clone URL. The worker's machine needs a checkout of it (workforce-agent repo add).",
            required: true,
        });
        schema.set("base_branch", {
            type: "string",
            description: "The branch each task starts from.",
            default: "main",
        });
        schema.set("build_job", {
            type: "string",
            description: "A job of the repository's .workforce/ci.yaml that must pass in the task's worktree before each push, such as build.",
            required: false,
        });
        schema.set("read_only", {
            type: "boolean",
            description: "Give tasks the worktree without letting them push.",
            default: false,
        });
        return new VariablesSchema(schema, type, subtype);
    }
}
