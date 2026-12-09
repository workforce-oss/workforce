import { VariablesSchema } from "../../../base/variables_schema.js";
import { VariableSchemaElement } from "../../../base/variables_schema_model.js";
import { ToolConfig } from "../../model.js";

export class WorkforceAgentToolMetadata {
    public static defaultConfig(orgId: string): ToolConfig {
        return {
            id: crypto.randomUUID(),
            name: "Workforce Agent",
            description: "Run coding tasks on the task owner's registered machine.",
            type: "workforce-agent-tool",
            orgId: orgId,
            variables: {
                timeout_minutes: 35,
            },
        }
    }

    static variablesSchema(): VariablesSchema {
        const schema = new Map<string, VariableSchemaElement>();
        const type = "tool";
        const subtype = "workforce-agent-tool";
        schema.set("build_profile", {
            type: "string",
            description: "A build profile the registered machine must support. Automatic runs then build and commit locally and report a verified commit.",
            required: false,
        });
        schema.set("timeout_minutes", {
            type: "number",
            description: "How long an automatic run may take after a machine claims it.",
            required: false,
            default: 35,
        });
        return new VariablesSchema(schema, type, subtype);
    }
}
