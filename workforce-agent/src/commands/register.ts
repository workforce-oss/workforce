import { realpath, stat } from "fs/promises";
import { createInterface } from "readline";
import { DeviceAPI } from "../device_api.js";
import { RegistrationFile } from "../registration.js";
import { Repositories, RepositoryCheckout } from "../repositories.js";

export interface RegisterOptions {
    server: string;
    workspace: string;
    config?: string;
}

/**
 * Pairs this machine with a code from Excelsior and stores the device token.
 */
export async function register(options: RegisterOptions): Promise<void> {
    const server = RegistrationFile.serverUrl(options.server);
    const workspace = await realpath(options.workspace);
    if (!(await stat(workspace)).isDirectory()) {
        throw new Error("Choose an existing workspace directory.");
    }
    // A workspace that is a checkout is also the machine's first repository.
    const repositories: RepositoryCheckout[] = await Repositories.identify(workspace).then(() => [{ path: workspace, buildProfiles: {} }], () => []);
    const config = RegistrationFile.path(options.config);
    await RegistrationFile.create(config, async () => {
        const code = await prompt("Pairing code: ");
        const registration = await DeviceAPI.forServer(server, code).register().catch((error: Error) => {
            throw new Error(`Registration failed (${error.message}). Generate a new pairing code in Excelsior.`);
        });
        if (typeof registration?.token !== "string" || typeof registration.id !== "string") {
            throw new Error("Unexpected registration response.");
        }
        return {
            server,
            workspace,
            id: registration.id,
            token: registration.token,
            repositories,
        };
    });
    console.log(`Registered ${workspace}. Add the repositories this machine works on with workforce-agent repo add, then run workforce-agent start with the same configuration.`);
}

async function prompt(question: string): Promise<string> {
    const input = createInterface({
        input: process.stdin,
        output: process.stdout,
    });
    try {
        const answer = await new Promise<string>((resolve) => {
            input.question(question, resolve);
        });
        return answer.trim();
    } finally {
        input.close();
    }
}
