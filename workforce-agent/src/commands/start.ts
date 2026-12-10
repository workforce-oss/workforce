import { dirname, join } from "path";
import { AgentConnection } from "../connection.js";
import { DeviceAPI } from "../device_api.js";
import { ProviderHelper } from "../provider.js";
import { RegistrationFile } from "../registration.js";
import { CodingRunner } from "../runner.js";
import { Sessions } from "../sessions.js";
import { TurnRunner } from "../turn_runner.js";
import { BuildProfile } from "../verified_job.js";

const flowId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const builtInProfiles = ["workforce-development"];

export interface StartOptions {
    config?: string;
    autoFlow?: string;
    provider: string;
    model?: string;
    buildProfile?: string;
}

/**
 * Connects the registered machine: serves interactive terminals, answers
 * the turns of subscription workers that use this machine and, with
 * --auto-flow, runs the workflow's automatic coding runs.
 */
export async function start(options: StartOptions): Promise<void> {
    const config = RegistrationFile.path(options.config);
    const registration = await RegistrationFile.read(config);
    const { server, workspace, token } = registration;
    const profiles: Record<string, BuildProfile> = registration.buildProfiles ?? {};
    const provider = options.provider;
    if (!ProviderHelper.isProvider(provider)) {
        throw new Error("Choose codex or claude for --provider.");
    }
    ProviderHelper.modelArgs(options.model);
    if (options.autoFlow !== undefined && !flowId.test(options.autoFlow)) {
        throw new Error("Choose a workflow UUID for --auto-flow.");
    }
    if (options.buildProfile !== undefined) {
        if (!builtInProfiles.includes(options.buildProfile)) {
            throw new Error("Unknown built-in build profile.");
        }
        profiles["workforce-development"] ??= {
            branch: "v2",
            command: ["npm", "run", "build"],
            env: {
                PUBLIC_URL: "/excelsior",
                WORKFORCE_EXCELSIOR_BUILD_PATH: join(dirname(config), "builds"),
            },
            publish: [process.execPath, "workforce-server/scripts/publish-personal.mjs"],
        };
    }

    let runner: CodingRunner | undefined;
    if (options.autoFlow) {
        runner = new CodingRunner({
            api: DeviceAPI.forServer(server, token),
            server,
            workspace,
            provider,
            flowId: options.autoFlow,
            defaultModel: options.model,
            profiles,
            journal: `${config}.receipt`,
        });
        await runner.resume();
    }

    const subscriptions = ProviderHelper.subscriptions();
    if (subscriptions.length > 0) {
        console.error(`Answering subscription workers with: ${subscriptions.join(", ")}`);
    } else {
        console.error("Install codex, claude or agy to answer subscription workers on this machine.");
    }
    const turns = new TurnRunner({
        api: DeviceAPI.forServer(server, token),
    });

    let connection: AgentConnection | undefined = undefined;
    const sessions = new Sessions(workspace, (peerId, payload) => connection?.send(peerId, payload));
    const stop = () => {
        connection?.close();
        sessions.close();
        runner?.stop().catch((error: Error) => console.error(`start() error=${error.message}`));
        turns.stop().catch((error: Error) => console.error(`start() error=${error.message}`));
    };
    connection = new AgentConnection({
        server,
        token,
        workspace,
        sessions,
        runner,
        turns,
        onRejected: () => {
            process.exitCode = 1;
            stop();
        },
    });
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    connection.connect();
}
