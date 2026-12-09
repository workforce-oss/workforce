import { v4 as uuid } from "uuid";
import { snakeify } from "../../util/snake.js";
import type { TaskConfig } from "../task/model.js";
import type { FlowConfig } from "./model.js";

export interface WorkflowOutline {
    name: string;
    description: string;
    steps: { name: string; instruction: string }[];
}

function requiredText(value: unknown, label: string, maxLength: number): string {
    if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength) {
        throw new Error(`${label} must contain 1 to ${maxLength} characters.`);
    }
    return value.trim();
}

/** Generate ordinary named references so the result can be imported into any organization. */
export function buildWorkflow(outline: WorkflowOutline, orgId = ""): FlowConfig {
    const name = requiredText(outline?.name, "Workflow name", 255);
    const description = requiredText(outline.description, "Workflow goal", 2048);
    if (!Array.isArray(outline.steps) || outline.steps.length === 0) {
        throw new Error("Add at least one step.");
    }
    const channel = "Workflow chat";
    const coordinator = "Coordinate workflow";
    const used = new Set([channel, coordinator, "complete_task", "provide_summary"].map(snakeify));
    const steps = outline.steps.map((step, index): TaskConfig => {
        const name = requiredText(step?.name, `Step ${index + 1} name`, 255);
        const key = snakeify(name);
        if (!key || key.length > 64 || used.has(key)) {
            throw new Error(`Choose a distinct step name that produces a valid tool name (up to 64 characters): ${name}`);
        }
        used.add(key);
        const instruction = requiredText(step.instruction, `Instructions for ${name}`, 2048);
        return {
            name, orgId, description: instruction, type: "simple-task",
            inputs: { brief: coordinator },
            variables: { purpose: instruction, prompt_template: "{{brief}}", system_message_template: instruction },
        };
    });
    const names = steps.map(step => step.name);
    return {
        name, orgId, description, status: "inactive",
        channels: [{
            name: channel, orgId, description: "Workflow requests and results", type: "native-channel",
            variables: { channel_name: `workflow-${uuid()}`, anonymous_access: false },
        }],
        tasks: [{
            name: coordinator, orgId, description, type: "simple-task",
            inputs: { message: channel }, triggers: [channel], outputs: [channel],
            subtasks: names.map(name => ({ name })),
            variables: {
                prompt_template: "{{message}}",
                system_message_template: `${description}\nCall these subtasks in order: ${names.join(", ")}. Pass the request and preceding result to each step. Return the final result to the requester.`,
            },
        }, ...steps],
    };
}
