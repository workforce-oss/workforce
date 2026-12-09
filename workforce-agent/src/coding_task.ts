import { spawn } from "child_process";
import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { createInterface } from "readline";
import { CodingProvider } from "workforce-core/model";
import { ActivityFormatter } from "./activity.js";
import { ProviderHelper } from "./provider.js";

const MAX_SUMMARY_LENGTH = 12000;
const TASK_TIMEOUT_MS = 30 * 60_000;
const outcomes = ["completed", "blocked", "failed"];
const resultSchema = JSON.stringify({
    type: "object",
    additionalProperties: false,
    required: ["outcome", "summary"],
    properties: {
        outcome: {
            type: "string",
            enum: outcomes,
        },
        summary: {
            type: "string",
        },
    },
});

interface TaskOutcome {
    outcome?: unknown;
    summary?: unknown;
}

interface ClaudeResult {
    type: "result";
    subtype?: string;
    is_error?: boolean;
    permission_denials?: unknown[];
    structured_output?: TaskOutcome;
}

export interface CodingTaskOptions {
    provider: CodingProvider;
    workspace: string;
    prompt: string;
    model?: string;
    signal?: AbortSignal;
    report?: (line: string | undefined) => void;
}

/**
 * Runs one unattended provider turn in a workspace and returns the
 * provider's summary. Anything but a completed outcome is an error.
 */
export class CodingTask {
    static async run(options: CodingTaskOptions): Promise<string> {
        const { provider, workspace, prompt, model, signal } = options;
        const report = options.report ?? (() => undefined);
        const command = ProviderHelper.command(provider);
        const selection = ProviderHelper.modelArgs(model);
        const dir = await mkdtemp(join(tmpdir(), "workforce-coding-"));
        const answer = join(dir, "answer");
        try {
            const schemaPath = join(dir, "schema.json");
            let args: string[];
            if (provider === "codex") {
                await writeFile(schemaPath, resultSchema);
                args = ["exec", ...selection, "--json", "--ephemeral", "--sandbox", "workspace-write", "--skip-git-repo-check",
                    "--output-schema", schemaPath, "--output-last-message", answer, "-"];
            } else {
                args = ["-p", ...selection, "--verbose", "--output-format", "stream-json", "--json-schema", resultSchema];
            }

            let reply: ClaudeResult | undefined;
            await new Promise<void>((resolve, reject) => {
                const child = spawn(command.file, [...command.args, ...args], {
                    cwd: workspace,
                    signal,
                    timeout: TASK_TIMEOUT_MS,
                    killSignal: "SIGKILL",
                    stdio: ["pipe", "pipe", "pipe"],
                });
                child.stderr.resume();
                createInterface({ input: child.stdout }).on("line", (line) => {
                    let event: { type?: string };
                    try {
                        event = JSON.parse(line) as { type?: string };
                    } catch {
                        return;
                    }
                    if (provider === "claude" && event.type === "result") {
                        reply = event as ClaudeResult;
                    }
                    report(ActivityFormatter.format(provider, event));
                });
                child.once("error", reject);
                child.once("close", (code, killedBy) => {
                    if (code === 0) {
                        resolve();
                    } else {
                        reject(new Error(`${provider} exited with ${killedBy ?? code}.`));
                    }
                });
                child.stdin.on("error", (error: NodeJS.ErrnoException) => {
                    if (error.code !== "EPIPE") {
                        reject(error);
                    }
                });
                child.stdin.end(`${prompt}\n\nReport completed only when the requested work is finished. If blocked, explain the missing input or permission in the summary.`);
            });

            let result: TaskOutcome | undefined;
            if (provider === "codex") {
                result = JSON.parse(await readFile(answer, "utf8")) as TaskOutcome;
            } else {
                if (!reply || reply.is_error || reply.subtype !== "success" || reply.permission_denials?.length) {
                    throw new Error("Claude Code failed or needed permission to finish.");
                }
                result = reply.structured_output;
            }
            if (!outcomes.includes(result?.outcome as string) || typeof result?.summary !== "string" || !result.summary.trim()) {
                throw new Error("The provider returned no valid task outcome.");
            }
            const summary = result.summary.trim().slice(0, MAX_SUMMARY_LENGTH);
            if (result.outcome !== "completed") {
                throw new Error(summary);
            }
            return summary;
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    }
}
