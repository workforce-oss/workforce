import { spawn } from "child_process";
import { once } from "events";
import { createInterface } from "readline";

const COMMAND_TIMEOUT_MS = 30 * 60_000;

/**
 * A command a checkout runs before a task's changes are pushed, such as
 * ["npm", "run", "build"], with extra environment variables. Older
 * registrations may also carry fields that are no longer used.
 */
export interface BuildProfile {
    command: string[];
    env?: Record<string, string>;
}

export class Build {
    /**
     * Runs a configured command without a shell. Cancelling or timing out
     * stops the whole process group, so an npm build also stops its compiler
     * children.
     */
    static async run(
        argv: unknown,
        cwd: string,
        env: Record<string, string> | undefined,
        signal: AbortSignal | undefined,
        report: (line: string) => void
    ): Promise<void> {
        if (!Array.isArray(argv) || !argv.length || !argv.every((arg) => typeof arg === "string" && arg.length > 0)) {
            throw new Error("Configure a build command as an array of arguments.");
        }
        const command = argv as string[];
        signal?.throwIfAborted();
        const group = process.platform !== "win32";
        const child = spawn(command[0], command.slice(1), {
            cwd,
            env: {
                ...process.env,
                ...env,
            },
            detached: group,
            stdio: ["ignore", "pipe", "pipe"],
        });
        const closed = once(child, "close") as Promise<[number | null, NodeJS.Signals | null]>;
        const stop = () => {
            if (!child.pid) {
                return;
            }
            try {
                if (group) {
                    process.kill(-child.pid, "SIGKILL");
                } else {
                    child.kill("SIGKILL");
                }
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
                    throw error;
                }
            }
        };
        signal?.addEventListener("abort", stop, { once: true });
        const timeout = setTimeout(stop, COMMAND_TIMEOUT_MS);
        try {
            createInterface({ input: child.stdout }).on("line", report);
            createInterface({ input: child.stderr }).on("line", report);
            const [code, killedBy] = await closed;
            if (code !== 0) {
                throw new Error(`${command.join(" ")} failed (${killedBy ?? code})`);
            }
        } finally {
            clearTimeout(timeout);
            signal?.removeEventListener("abort", stop);
        }
    }
}
