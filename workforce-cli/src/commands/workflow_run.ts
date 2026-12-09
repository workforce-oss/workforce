import { readFile } from "fs/promises";
import YAML from "yaml";
import { ChannelConfig, FlowConfig, TaskConfig, validateFlowSchema } from "workforce-core/model";
import { SubscriptionCli, SubscriptionProvider } from "workforce-core/subscription";

interface LocalStep {
    task: TaskConfig;
    input: string;
}

/**
 * Runs a simple text workflow on this machine: the chat-triggered entry task's
 * subtasks run in order through the signed-in provider CLI, each receiving the
 * request and the previous step's result.
 */
export async function runWorkflow(file: string, options: {
    provider: SubscriptionProvider,
    input: string,
}) {
    const data = YAML.parse(await readFile(file, "utf8"), { merge: true });
    if (!Array.isArray(data?.flows) || data.flows.length !== 1) {
        throw new Error("Select a file containing exactly one flow.");
    }
    const { entry, children } = localSteps(data.flows[0]);

    const request = render(entry.task, entry.input, options.input);
    let result = "";
    if (children.length === 0) {
        result = await SubscriptionCli.complete(options.provider, request);
    }
    for (const { task, input } of children) {
        console.error(`Running ${task.name}`);
        const parts = [request];
        if (result) {
            parts.push(`Previous result: ${result}`);
        }
        result = await SubscriptionCli.complete(options.provider, render(task, input, parts.join("\n\n")));
    }
    console.log(result);
}

function matches(value: unknown, object: { name: string, id?: string }): boolean {
    return value === object.name || (!!object.id && value === object.id);
}

function localSteps(flow: FlowConfig): { entry: LocalStep, children: LocalStep[] } {
    const connected = flow?.resources?.length || flow?.tools?.length || flow?.trackers?.length || flow?.documentation?.length;
    if (!flow || flow.channels?.length !== 1 || flow.channels[0].type !== "native-channel" || connected) {
        throw new Error("Local runs support one native chat channel and text tasks. Use the Workforce server for connected resources and tools.");
    }
    const errors = validateFlowSchema(flow);
    if (errors.length > 0) {
        throw new Error(errors.map((error) => error.message).join("\n"));
    }

    const [channel] = flow.channels;
    const tasks = flow.tasks ?? [];
    const roots = tasks.filter((task) => task.triggers?.length === 1 && matches(task.triggers[0], channel));
    if (roots.length !== 1) {
        throw new Error("The flow needs one chat-triggered entry task.");
    }
    const [entry] = roots;

    const children = (entry.subtasks ?? []).map((ref) => {
        const found = tasks.filter((task) => matches(ref.name, task) || (ref.id && ref.id === task.id));
        if (found.length !== 1 || found[0] === entry || ref.async) {
            throw new Error(`Invalid local subtask: ${ref.name}`);
        }
        return found[0];
    });
    if (new Set([entry, ...children]).size !== tasks.length || new Set(children).size !== children.length) {
        throw new Error("Local runs require each step to belong to the entry task exactly once.");
    }

    return {
        entry: localStep(entry, entry, channel),
        children: children.map((task) => localStep(task, entry, channel)),
    };
}

// A local step is a simple text task with exactly one input: the channel for the entry task, the entry task for the others.
function localStep(task: TaskConfig, entry: TaskConfig, channel: ChannelConfig): LocalStep {
    const isEntry = task === entry;
    const parent = isEntry ? channel : entry;
    const inputs = Object.entries(task.inputs ?? {});
    const connected = task.type !== "simple-task" || task.tools?.length || task.tracker || task.documentation?.length;
    const foreignOutput = task.outputs?.some((output) => !isEntry || !matches(output, channel));
    const nested = !isEntry && (task.subtasks?.length || task.triggers?.length);
    const singleInput = inputs.length === 1 && matches(inputs[0][1], parent);
    if (connected || foreignOutput || nested || !singleInput) {
        throw new Error(`Task "${task.name}" needs the Workforce server for its configured inputs, tools or outputs.`);
    }
    return {
        task,
        input: inputs[0][0],
    };
}

function render(task: TaskConfig, input: string, value: string): string {
    const variables = task.variables ?? {};
    return [variables.system_message_template, variables.prompt_template]
        .filter((part): part is string => typeof part === "string")
        .map((part) => part.split(`{{${input}}}`).join(value))
        .join("\n\n");
}
