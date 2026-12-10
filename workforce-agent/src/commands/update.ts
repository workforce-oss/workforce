import { execFile } from "child_process";
import { dirname, join } from "path";
import { promisify } from "util";
import { RegistrationFile } from "../registration.js";
import { AgentService } from "../service.js";

const execute = promisify(execFile);

export interface UpdateOptions {
    config?: string;
}

/**
 * Installs the agent its Workforce server offers, with the npm beside the
 * Node.js running this, then restarts the background service if there is one.
 */
export async function update(options: UpdateOptions): Promise<void> {
    const config = RegistrationFile.path(options.config);
    const { server } = await RegistrationFile.read(config);
    const npm = join(dirname(process.execPath), "npm");
    const packageUrl = `${server}/coding-agent/workforce-agent.tgz`;
    console.log(`Installing ${packageUrl}`);
    await execute(npm, ["install", "--global", packageUrl], { maxBuffer: 16 * 1024 * 1024 });
    const service = new AgentService();
    if (await service.installed(config)) {
        await service.restart(config);
        console.log("Updated and restarted the background agent.");
    } else {
        console.log("Updated. Restart workforce-agent start to use the new version.");
    }
}
