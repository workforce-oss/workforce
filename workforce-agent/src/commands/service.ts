import { readFile } from "fs/promises";
import { RegistrationFile } from "../registration.js";
import { AgentService } from "../service.js";

export interface ServiceOptions {
    config?: string;
    lines?: string;
}

export async function installService(options: ServiceOptions): Promise<void> {
    const config = RegistrationFile.path(options.config);
    const service = await new AgentService().install(config);
    console.log(`Installed ${service.name}: the agent now runs in the background, starts at login and restarts if it stops.`);
    console.log(`Logs: ${service.log}`);
    console.log("Stop any workforce-agent start still running in a terminal; only one connection per machine is used.");
}

export async function uninstallService(options: ServiceOptions): Promise<void> {
    const service = await new AgentService().uninstall(RegistrationFile.path(options.config));
    console.log(`Removed ${service.name}. Run workforce-agent start to connect from a terminal.`);
}

export async function restartService(options: ServiceOptions): Promise<void> {
    const service = await new AgentService().restart(RegistrationFile.path(options.config));
    console.log(`Restarted ${service.name}.`);
}

export async function serviceStatus(options: ServiceOptions): Promise<void> {
    const config = RegistrationFile.path(options.config);
    const agentService = new AgentService();
    const status = await agentService.status(config);
    console.log(`${agentService.definition(config).name}: ${status}`);
}

export async function serviceLogs(options: ServiceOptions): Promise<void> {
    const service = new AgentService().definition(RegistrationFile.path(options.config));
    const count = Math.max(1, parseInt(options.lines ?? "50", 10) || 50);
    const text = await readFile(service.log, "utf8").catch(() => "");
    const lines = text.trimEnd().split("\n");
    console.log(lines.slice(-count).join("\n") || `No log yet at ${service.log}.`);
}
