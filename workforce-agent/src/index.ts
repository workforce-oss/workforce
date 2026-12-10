#!/usr/bin/env node
import { Command } from "commander";
import { register } from "./commands/register.js";
import { start } from "./commands/start.js";

const configOption = "Registration file (default ~/.workforce-agent/config.json). Use one per registered machine and directory";

const cli = new Command();

cli
.name("workforce-agent")
.version("0.1.0")
.description("Run Claude Code and Codex on this machine for Excelsior. Get a pairing code from Coding sessions in Excelsior.");

cli
.command("register")
.description("Pair this machine with Workforce; paste the pairing code when prompted")
.requiredOption("-s, --server <url>", "Workforce API URL, for example https://workforce.example/workforce-api")
.requiredOption("-w, --workspace <directory>", "Directory where coding sessions and runs start")
.option("-c, --config <file>", configOption)
.action(register);

cli
.command("start")
.description("Connect the registered machine, serve terminal sessions and answer subscription workers")
.option("-c, --config <file>", configOption)
.option("--auto-flow <workflow-uuid>", "Also run this workflow's automatic coding runs")
.option("--provider <provider>", "Provider for automatic runs: codex or claude", "codex")
.option("--model <model-id>", "Default model for automatic runs")
.option("--build-profile <profile>", "Add a built-in build profile: workforce-development")
.action(start);

cli.parseAsync().catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
});
