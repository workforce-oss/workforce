#!/usr/bin/env node
import { Command } from "commander";
import { credential } from "./commands/credential.js";
import { register } from "./commands/register.js";
import { addRepository, listRepositories, removeRepository } from "./commands/repo.js";
import { installService, restartService, serviceLogs, serviceStatus, uninstallService } from "./commands/service.js";
import { start } from "./commands/start.js";
import { update } from "./commands/update.js";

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
.requiredOption("-w, --workspace <directory>", "Home directory where terminals and sessions start; a Git checkout here is also added as a repository")
.option("-c, --config <file>", configOption)
.action(register);

const repo = cli
.command("repo")
.description("Choose the Git checkouts this machine works on; Workforce matches them to flows by their origin");

repo
.command("add <directory-or-url>")
.description("Add an existing checkout, or clone a repository URL into the agent's data directory")
.option("-c, --config <file>", configOption)
.action(addRepository);

repo
.command("list")
.description("List this machine's repositories")
.option("-c, --config <file>", configOption)
.action(listRepositories);

repo
.command("remove <directory-or-repository>")
.description("Stop working on a checkout; it stays on disk")
.option("-c, --config <file>", configOption)
.action(removeRepository);

cli
.command("credential <action>")
.description("Git credential helper for Workforce repositories; repo add sets it up")
.option("-c, --config <file>", configOption)
.action(credential);

cli
.command("start")
.description("Connect the registered machine, serve terminal sessions and answer subscription workers")
.option("-c, --config <file>", configOption)
.option("--auto-flow <workflow-uuid>", "Also run this workflow's automatic coding runs")
.option("--provider <provider>", "Provider for automatic runs: codex or claude", "codex")
.option("--model <model-id>", "Default model for automatic runs")
.option("--build-profile <profile>", "Add a built-in build profile: workforce-development")
.action(start);

const service = cli
.command("service")
.description("Run the agent in the background: a launchd agent on macOS, a systemd user service on Linux");

service
.command("install")
.description("Start the agent now, at every login, and again if it stops")
.option("-c, --config <file>", configOption)
.action(installService);

service
.command("uninstall")
.description("Stop the background agent and remove its service")
.option("-c, --config <file>", configOption)
.action(uninstallService);

service
.command("restart")
.description("Restart the background agent, for example after an update")
.option("-c, --config <file>", configOption)
.action(restartService);

service
.command("status")
.description("Show whether the background agent is running")
.option("-c, --config <file>", configOption)
.action(serviceStatus);

service
.command("logs")
.description("Show the background agent's recent log")
.option("-c, --config <file>", configOption)
.option("-n, --lines <count>", "Lines to show", "50")
.action(serviceLogs);

cli
.command("update")
.description("Install the agent this machine's Workforce server offers, and restart the background agent")
.option("-c, --config <file>", configOption)
.action(update);

cli.parseAsync().catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
});
