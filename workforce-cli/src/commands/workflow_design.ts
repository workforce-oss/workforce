import { writeFile } from "fs/promises";
import YAML from "yaml";
import { buildWorkflow, WorkflowOutline } from "workforce-core/workflow";
import { SubscriptionCli, SubscriptionProvider } from "workforce-core/subscription";

const designPrompt = [
    "Design a repeatable workflow for this goal. Return only JSON in the form",
    '{"name":"...","description":"...","steps":[{"name":"...","instruction":"..."}]}.',
    "Use distinct task names and self-contained text instructions in execution order.",
];

export async function designWorkflow(goal: string, options: {
    provider: SubscriptionProvider,
    output: string,
}) {
    const reply = await SubscriptionCli.complete(options.provider, [...designPrompt, goal].join("\n"));
    const outline = JSON.parse(stripCodeFence(reply)) as WorkflowOutline;
    const flow = buildWorkflow(outline);
    // "wx" refuses to overwrite an existing file.
    await writeFile(options.output, YAML.stringify({ flows: [flow] }), { flag: "wx" });
    console.log(`Created ${options.output}`);
}

// Providers sometimes wrap the JSON in a markdown code fence.
function stripCodeFence(reply: string): string {
    return reply
        .replace(/^```(?:json)?\s*\n/i, "")
        .replace(/\n```$/, "");
}
