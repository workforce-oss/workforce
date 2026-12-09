import { execFileSync } from "child_process";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { delimiter, join } from "path";
import { CodingProvider } from "workforce-core/model";

/**
 * A fake codex or claude on PATH. The first line of the prompt selects the
 * behavior: "blocked", "fail…", "select" (expects --model test-model) or
 * "denied" (claude permission denial); anything else completes with the
 * prompt's first line as the summary. With WORKFORCE_FAKE_CWD set, it fails
 * unless it runs in that directory; with WORKFORCE_FAKE_EDIT set, it writes
 * "task" to the file "change" in its working directory.
 */
export async function installFakeProviders(): Promise<{ dir: string; restore: () => Promise<void> }> {
    const dir = await mkdtemp(join(tmpdir(), "workforce-agent-provider-"));
    const path = process.env.PATH;
    process.env.PATH = `${dir}${delimiter}${path}`;
    const providers: CodingProvider[] = ["codex", "claude"];
    for (const provider of providers) {
        await writeFile(join(dir, provider), `#!/usr/bin/env node
const fs = require("fs");
const input = fs.readFileSync(0, "utf8").split("\\n")[0];
const report = { outcome: input === "blocked" ? "blocked" : "completed", summary: input };
const modelArg = process.argv.indexOf("--model");
if (input === "select" ? modelArg < 0 || process.argv[modelArg + 1] !== "test-model" : modelArg >= 0) process.exit(7);
if (input.startsWith("fail")) process.exit(1);
if (process.env.WORKFORCE_FAKE_CWD && process.cwd() !== fs.realpathSync(process.env.WORKFORCE_FAKE_CWD)) process.exit(3);
if (process.env.WORKFORCE_FAKE_EDIT) fs.writeFileSync("change", "task");
if (process.argv.includes("exec")) {
    if (!process.argv.includes("--json")) process.exit(4);
    console.log(JSON.stringify({ type: "item.started", item: { type: "command_execution", command: "pwd" } }));
    fs.writeFileSync(process.argv[process.argv.indexOf("--output-last-message") + 1], JSON.stringify(report));
} else {
    if (!process.argv.includes("stream-json")) process.exit(4);
    console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "pwd" } }] } }));
    console.log(JSON.stringify({ type: "result", subtype: "success", structured_output: report, permission_denials: input === "denied" ? [{}] : [] }));
}
`, { mode: 0o700 });
    }
    return {
        dir,
        restore: async () => {
            process.env.PATH = path;
            await rm(dir, { recursive: true, force: true });
        },
    };
}

/**
 * A Git checkout on branch v2 with one empty commit.
 */
export async function createCheckout(): Promise<{ workspace: string; git: (...args: string[]) => string; remove: () => Promise<void> }> {
    const workspace = await mkdtemp(join(tmpdir(), "workforce-agent-checkout-"));
    const git = (...args: string[]) => execFileSync("git", ["-C", workspace, ...args], { encoding: "utf8" }).trim();
    git("init", "-q", "-b", "v2");
    git("config", "user.name", "Local test");
    git("config", "user.email", "test@example.invalid");
    git("commit", "-qm", "Baseline", "--allow-empty");
    return {
        workspace,
        git,
        remove: () => rm(workspace, { recursive: true, force: true }),
    };
}
