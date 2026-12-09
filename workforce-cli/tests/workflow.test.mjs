import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import YAML from "yaml";
import { validateFlowSchema } from "workforce-core/model";

const execute = promisify(execFile);
const cli = resolve("dist/index.js");
const outline = { name: "Review", description: "Review the request", steps: [
    { name: "Draft", instruction: "Draft the answer" }, { name: "Review draft", instruction: "Review the draft" },
] };

for (const [provider, binary] of [["openai", "codex"], ["anthropic", "claude"], ["google", "agy"]]) {
    test(`${provider} designs a deployable flow and runs its steps in order`, async t => {
        const dir = await mkdtemp(join(tmpdir(), "workforce-cli-test-"));
        t.after(() => rm(dir, { recursive: true, force: true }));
        const file = join(dir, "flow.yaml");
        const env = { ...process.env, PATH: dir + ":" + process.env.PATH, OPENAI_API_KEY: "unused", ANTHROPIC_API_KEY: "unused", GEMINI_API_KEY: "unused" };
        const run = (...args) => execute(process.execPath, [cli, ...args], { cwd: dir, env });
        await writeFile(join(dir, binary), `#!/usr/bin/env node
            if (process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY || process.env.GEMINI_API_KEY) process.exit(9);
            const args = process.argv.slice(2);
            if (args[0] === "login") { console.error("Logged in using ChatGPT"); process.exit(); }
            if (args[0] === "auth") { console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai" })); process.exit(); }
            if (args.includes("--input-format")) {
                const settings = JSON.parse(args[args.indexOf("--settings") + 1]);
                if (!settings.permissions.deny.includes("command(*)") || !args.includes("--sandbox")) process.exit(8);
            }
            const input = require("fs").readFileSync(0, "utf8");
            const prompt = ${provider === "google" ? "JSON.parse(input).message.content" : "input"};
            let response = prompt.includes("Return only JSON in the form") ? ${JSON.stringify(JSON.stringify(outline))}
                : prompt.startsWith("Draft the answer") ? "first result"
                : prompt.startsWith("Review the draft") && prompt.includes("Previous result: first result") ? "final result" : "";
            console.log(${provider === "google" ? "JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response } })" : "response"});
        `, { mode: 0o700 });
        await run("workflow", "design", "A goal with spaces", "--provider", provider, "--output", file);
        const contents = await readFile(file, "utf8");
        const [flow] = YAML.parse(contents).flows;
        assert.deepEqual(validateFlowSchema(flow), []);
        assert.deepEqual(flow.tasks[0].subtasks.map(t => t.name), ["Draft", "Review draft"]);
        assert.equal(flow.status, "inactive");
        const { stdout } = await run("workflow", "run", file, "--provider", provider, "--input", "Review it");
        assert.equal(stdout.trim(), "final result");
        await assert.rejects(run("workflow", "design", "Another goal", "--provider", provider, "--output", file), /EEXIST/);
        assert.equal(await readFile(file, "utf8"), contents);
        flow.tasks[1].tools = [{ name: "Unavailable" }];
        await writeFile(file, YAML.stringify({flows: [flow]}));
        await assert.rejects(run("workflow", "run", file, "--provider", provider, "--input", "Hello"), /not defined/);
    });
}
