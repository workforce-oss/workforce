import { spawn } from "child_process";
import { once } from "events";
import { readFile } from "fs/promises";
import { join } from "path";
import { createInterface } from "readline";
import { GitCiConfig } from "workforce-core/ci";
import { GitCiJob } from "workforce-core/model";

const COMMAND_TIMEOUT_MS = 30 * 60_000;

/**
 * A command that didn't succeed. exitCode is set when it exited on its own;
 * timedOut when it ran past its time.
 */
export class BuildError extends Error {
    constructor(message: string, readonly exitCode?: number, readonly timedOut = false) {
        super(message);
    }
}

export class Build {
    /**
     * A job of the worktree's .workforce/ci.yaml, as the worktree has it, so
     * the script always comes from the commit being built, never from
     * Workforce.
     */
    static async job(worktree: string, name: string): Promise<GitCiJob> {
        const text = await readFile(join(worktree, GitCiConfig.path), "utf8").catch(() => undefined);
        if (text === undefined) {
            throw new Error(`The worktree has no ${GitCiConfig.path}.`);
        }
        const job = GitCiConfig.parse(text).find((candidate) => candidate.name === name);
        if (!job) {
            throw new Error(`The worktree's ${GitCiConfig.path} has no job ${name}.`);
        }
        return job;
    }

    // Runs a job's script with sh -e, so it stops at the first command that fails.
    static script(job: GitCiJob): string[] {
        return ["sh", "-e", "-c", job.run];
    }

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
        report: (line: string) => void,
        timeoutMs = COMMAND_TIMEOUT_MS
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
        let timedOut = false;
        const timeout = setTimeout(() => {
            timedOut = true;
            stop();
        }, timeoutMs);
        try {
            createInterface({ input: child.stdout }).on("line", report);
            createInterface({ input: child.stderr }).on("line", report);
            const [code, killedBy] = await closed;
            if (timedOut) {
                throw new BuildError(`${command.join(" ")} ran longer than ${Math.round(timeoutMs / 60_000)} minutes`, undefined, true);
            }
            if (code !== 0) {
                throw new BuildError(`${command.join(" ")} failed (${killedBy ?? code})`, code ?? undefined);
            }
        } finally {
            clearTimeout(timeout);
            signal?.removeEventListener("abort", stop);
        }
    }
}
