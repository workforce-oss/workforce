import { execFileSync } from "child_process";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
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
 * Jobs for .workforce/ci.yaml that tests run: pass prints the run's details,
 * fail stops at its first failing command, loud prints a lot and slow waits.
 */
export const testCiYaml = `jobs:
  pass:
    on: [pull_request]
    env:
      GREETING: hi
    run: |
      node -e "console.log(process.env.WORKFORCE_COMMIT, process.env.WORKFORCE_BRANCH, process.env.WORKFORCE_EVENT, process.env.GREETING, require('path').basename(process.cwd()))"
  fail:
    on: [pull_request]
    run: |
      echo 'tests failed'
      sh -c 'exit 3'
      echo 'not reached'
  loud:
    on: [pull_request]
    run: |
      node -e "for (let i = 0; i < 20000; i++) console.log('line ' + i)"
  slow:
    on: [pull_request]
    run: |
      node -e "setTimeout(() => undefined, 30000)"
`;

/**
 * Commits a .workforce/ci.yaml to a checkout's current branch.
 */
export async function commitCi(checkout: { workspace: string; git: (...args: string[]) => string }, text = testCiYaml): Promise<void> {
    await mkdir(join(checkout.workspace, ".workforce"), { recursive: true });
    await writeFile(join(checkout.workspace, ".workforce", "ci.yaml"), text);
    checkout.git("add", ".workforce/ci.yaml");
    checkout.git("commit", "-qm", "Add ci.yaml");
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
