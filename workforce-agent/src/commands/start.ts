import { FSWatcher, watch } from "fs";
import { basename, dirname, join } from "path";
import { AgentConnection } from "../connection.js";
import { DeviceAPI } from "../device_api.js";
import { RegistrationFile } from "../registration.js";
import { IdentifiedCheckout, Repositories } from "../repositories.js";
import { Sessions } from "../sessions.js";
import { TurnRunner } from "../turn_runner.js";
import { HarnessHelper } from "../harness.js";
import { HarnessSessions } from "../harness_sessions.js";
import { Worktrees } from "../worktrees.js";
import { Checks } from "../checks.js";

export interface StartOptions {
    config?: string;
}

/**
 * Connects the registered machine: serves interactive terminals, answers
 * the turns of subscription workers that use this machine, runs workers'
 * sessions in agent harnesses, keeps tasks' worktrees and runs
 * repositories' check runs.
 */
export async function start(options: StartOptions): Promise<void> {
    const config = RegistrationFile.path(options.config);
    const registration = await RegistrationFile.read(config);
    const { server, workspace, token } = registration;
    let repositories = await Repositories.identifyAll(registration.repositories, (message) => console.error(message));
    printRepositories(repositories);
    for (const line of HarnessHelper.subscriptionStatus()) {
        console.error(line);
    }
    const turns = new TurnRunner({
        api: DeviceAPI.forServer(server, token),
    });


    let connection: AgentConnection | undefined = undefined;
    const worktrees = new Worktrees({
        root: join(dirname(config), "worktrees"),
        checkouts: () => repositories,
        send: (event) => connection?.sendSessionEvent(event),
    });
    const checks = new Checks({
        root: join(dirname(config), "checks"),
        checkouts: () => repositories,
        send: (event) => connection?.sendSessionEvent(event),
    });
    await checks.cleanup();
    const harnessSessions = new HarnessSessions({
        workspace,
        worktree: (workspaceId) => worktrees.path(workspaceId),
        send: (event) => connection?.sendSessionEvent(event),
    });
    const sessions = new Sessions(workspace, (peerId, payload) => connection?.send(peerId, payload));
    let watcher: FSWatcher | undefined;
    let rereading: NodeJS.Timeout | undefined;
    const stop = () => {
        watcher?.close();
        clearTimeout(rereading);
        connection?.close();
        sessions.close();
        turns.stop().catch((error: Error) => console.error(`start() error=${error.message}`));
        harnessSessions.closeAll();
    };
    connection = new AgentConnection({
        server,
        token,
        workspace,
        sessions,
        turns,
        harnessSessions,
        worktrees,
        checks,
        repositories: () => Repositories.report(repositories),
        onRejected: () => {
            process.exitCode = 1;
            stop();
        },
    });
    // repo add and repo remove rewrite the registration file; report the new list without a restart.
    watcher = watch(dirname(config), (_event, file) => {
        if (file !== basename(config)) {
            return;
        }
        clearTimeout(rereading);
        rereading = setTimeout(() => {
            RegistrationFile.read(config)
                .then((updated) => Repositories.identifyAll(updated.repositories, (message) => console.error(message)))
                .then((identified) => {
                    if (JSON.stringify(identified) === JSON.stringify(repositories)) {
                        return;
                    }
                    repositories = identified;
                    printRepositories(repositories);
                    connection?.reportRepositories();
                })
                .catch((error: Error) => console.error(`Could not read the registration: ${error.message}`));
        }, 250);
    });
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    connection.connect();
}

function printRepositories(repositories: IdentifiedCheckout[]): void {
    if (!repositories.length) {
        console.error("Repositories: none. Add one with workforce-agent repo add <directory or URL>.");
        return;
    }
    console.error(`Repositories: ${repositories.map((checkout) => checkout.repository).join(", ")}`);
}
