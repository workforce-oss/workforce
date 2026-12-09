import { readFile, writeFile } from "node:fs/promises";
import { Command, Option } from "commander";
import YAML from "yaml";
import { buildWorkflow, validateFlowSchema } from "workforce-core/model";
import type { FlowConfig, TaskConfig } from "workforce-core/model";
import { providers, subscriptionText } from "workforce-core/subscription";
import type { SubscriptionProvider } from "workforce-core/subscription";

function providerOption() {
    return new Option("--provider <provider>", "Signed-in local provider CLI").choices([...providers]).makeOptionMandatory();
}

function localSteps(flow: FlowConfig) {
    if (!flow || flow.channels?.length !== 1 || flow.channels[0].type !== "native-channel" ||
        flow.resources?.length || flow.tools?.length || flow.trackers?.length || flow.documentation?.length) {
        throw new Error("Local runs support one native chat channel and text tasks. Use the Workforce server for connected resources and tools.");
    }
    const errors = validateFlowSchema(flow);
    if (errors.length) throw new Error(errors.map(e => e.message).join("\n"));
    const [channel] = flow.channels;
    const tasks = flow.tasks ?? [];
    const matches = (value: unknown, object: { name: string; id?: string }) =>
        value === object.name || (!!object.id && value === object.id);
    const roots = tasks.filter(t => t.triggers?.length === 1 && matches(t.triggers[0], channel));
    if (roots.length !== 1) throw new Error("The flow needs one chat-triggered entry task.");
    const [entry] = roots;
    const children = (entry.subtasks ?? []).map(ref => {
        const found = tasks.filter(t => matches(ref.name, t) || (ref.id && ref.id === t.id));
        if (found.length !== 1 || found[0] === entry || ref.async) throw new Error(`Invalid local subtask: ${ref.name}`);
        return found[0];
    });
    if (new Set([entry, ...children]).size !== tasks.length || new Set(children).size !== children.length) {
        throw new Error("Local runs require each step to belong to the entry task exactly once.");
    }
    function step(task: TaskConfig) {
        const parent = task === entry ? channel : entry;
        const inputs = Object.entries(task.inputs ?? {});
        if (task.type !== "simple-task" || task.tools?.length || task.tracker || task.documentation?.length ||
            task.outputs?.some(o => task !== entry || !matches(o, channel)) ||
            (task !== entry && (task.subtasks?.length || task.triggers?.length)) ||
            inputs.length !== 1 || !matches(inputs[0][1], parent)) {
            throw new Error(`Task "${task.name}" needs the Workforce server for its configured inputs, tools or outputs.`);
        }
        return { task, input: inputs[0][0] };
    }
    return { entry: step(entry), children: children.map(step) };
}

function render(task: TaskConfig, input: string, value: string) {
    const variables = task.variables ?? {};
    return [variables.system_message_template, variables.prompt_template]
        .filter((part): part is string => typeof part === "string")
        .map(part => part.split(`{{${input}}}`).join(value)).join("\n\n");
}

export function registerWorkflowCommands(cli: Command) {
    const workflow = cli.command("workflow").description("Design and run personal text workflows");
    workflow.command("design <goal>").addOption(providerOption())
        .requiredOption("-o, --output <file>", "Write a new Workforce YAML file")
        .action(async (goal: string, options: { provider: SubscriptionProvider; output: string }) => {
            const reply = await subscriptionText(options.provider, [
                'Design a repeatable workflow for this goal. Return only JSON in the form',
                '{"name":"...","description":"...","steps":[{"name":"...","instruction":"..."}]}.',
                "Use distinct task names and self-contained text instructions in execution order.", goal,
            ].join("\n"));
            const outline = JSON.parse(reply.replace(/^\x60\x60\x60(?:json)?\s*\n/i, "").replace(/\n\x60\x60\x60$/, ""));
            const flow = buildWorkflow(outline);
            await writeFile(options.output, YAML.stringify({ flows: [flow] }), { flag: "wx" });
            console.log(`Created ${options.output}`);
        });
    workflow.command("run <file>").addOption(providerOption())
        .requiredOption("--input <request>", "Request to give the workflow")
        .action(async (file: string, options: { provider: SubscriptionProvider; input: string }) => {
            const data = YAML.parse(await readFile(file, "utf8"), { merge: true });
            if (!Array.isArray(data?.flows) || data.flows.length !== 1) throw new Error("Select a file containing exactly one flow.");
            const { entry, children } = localSteps(data.flows[0]);
            let result = "";
            const request = render(entry.task, entry.input, options.input);
            if (!children.length) result = await subscriptionText(options.provider, request);
            for (const { task, input } of children) {
                console.error(`Running ${task.name}`);
                const brief = [request, result && `Previous result: ${result}`].filter(Boolean).join("\n\n");
                result = await subscriptionText(options.provider, render(task, input, brief));
            }
            console.log(result);
        });
}
