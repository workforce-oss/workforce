import { execFile, spawn } from "child_process";
import { once } from "events";
import { mkdtemp, realpath, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { createInterface } from "readline";
import { promisify } from "util";
import { BuildReceipt, CodingRunStage } from "workforce-core/model";

const execute = promisify(execFile);
const MAX_CHANGED_FILES = 2000;
const MAX_CHANGED_FILES_BYTES = 44000;
const COMMAND_TIMEOUT_MS = 30 * 60_000;

export interface BuildProfile {
    branch: string;
    command: string[];
    env?: Record<string, string>;
    publish?: string[];
}

export interface VerifiedOutcome {
    result: string;
    receipt: BuildReceipt;
}

export interface VerifiedJobOptions {
    workspace: string;
    profile: BuildProfile;
    id: string;
    signal?: AbortSignal;
    // Runs the provider in the candidate worktree and returns its summary.
    code: (cwd: string) => Promise<string>;
    report: (line: string) => void;
    phase: (stage: CodingRunStage) => void;
    // Records the commit before the branch moves, so a restart can report it.
    prepare: (outcome: VerifiedOutcome) => Promise<void> | void;
}

/**
 * Builds a provider's changes in the registered Git checkout and commits them
 * to the profile's branch only if the exact tree that was built is unchanged.
 */
export class VerifiedJob {
    static async git(cwd: string, ...args: string[]): Promise<string> {
        const { stdout } = await execute("git", ["-C", cwd, ...args], { maxBuffer: 64 * 1024 * 1024 });
        return stdout.trimEnd();
    }

    static async containsCommit(workspace: string, receipt: BuildReceipt): Promise<boolean> {
        try {
            await this.git(workspace, "merge-base", "--is-ancestor", receipt.commit, `refs/heads/${receipt.branch}`);
            return true;
        } catch {
            return false;
        }
    }

    /**
     * Runs a configured command without a shell. Cancelling stops the whole
     * process group, so an npm build also stops its compiler children before
     * the checkout is released.
     */
    static async localCommand(
        argv: unknown,
        workspace: string,
        env: Record<string, string> | undefined,
        signal: AbortSignal | undefined,
        report: (line: string) => void
    ): Promise<void> {
        if (!Array.isArray(argv) || !argv.length || !argv.every((arg) => typeof arg === "string" && arg.length > 0)) {
            throw new Error("Configure a local command as an array of arguments.");
        }
        const command = argv as string[];
        signal?.throwIfAborted();
        const group = process.platform !== "win32";
        const child = spawn(command[0], command.slice(1), {
            cwd: workspace,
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
                throw new Error(`${command.join(" ")} failed (${killedBy ?? code}). See the run console.`);
            }
        } finally {
            clearTimeout(timeout);
            signal?.removeEventListener("abort", stop);
        }
    }

    static async run(options: VerifiedJobOptions): Promise<VerifiedOutcome> {
        const { workspace, profile, id, signal, code, report, phase, prepare } = options;
        const { branch, command, env } = profile;
        if (!branch || !Array.isArray(command) || !command.length) {
            throw new Error("The local build profile needs a branch and command.");
        }
        await this.git(workspace, "check-ref-format", "--branch", branch);
        if (await realpath(await this.git(workspace, "rev-parse", "--show-toplevel")) !== await realpath(workspace)) {
            throw new Error("Register the root of the shared Git checkout.");
        }
        const base = await this.git(workspace, "rev-parse", "HEAD");
        const release = await this.lockCheckout(workspace, base);
        let work: string | undefined;
        let parent: string | undefined;
        let preserve = false;
        try {
            await this.checkBase(workspace, branch, base);
            await this.checkClean(workspace);
            report(`Shared checkout: ${workspace} · ${branch} at ${base}`);
            parent = await mkdtemp(join(tmpdir(), "workforce-candidate-"));
            work = join(parent, "source");
            await this.git(workspace, "worktree", "add", "--detach", work, base);
            // Isolate authorship from edits in the IDE while the provider is running.
            preserve = true;
            const summary = await code(work);
            signal?.throwIfAborted();
            await this.git(work, "add", "-A");
            const tree = await this.git(work, "write-tree");
            if (tree === await this.git(workspace, "rev-parse", `${base}^{tree}`)) {
                preserve = false;
                throw new Error("The provider produced no source changes to build and commit.");
            }
            const changed = await this.git(workspace, "diff", "--no-renames", "--name-only", "-z", base, tree);
            const files = changed.split("\0").filter(Boolean);
            if (files.length > MAX_CHANGED_FILES || Buffer.byteLength(JSON.stringify(files)) > MAX_CHANGED_FILES_BYTES) {
                throw new Error("The change set exceeds the coding run file limit.");
            }
            const patch = join(parent, "candidate.patch");
            await this.git(work, "diff", "--binary", "--full-index", "--no-ext-diff", `--output=${patch}`, base, tree);
            await this.checkBase(workspace, branch, base);
            await this.checkClean(workspace);
            await this.git(workspace, "apply", "--index", "--binary", patch);
            await this.checkCandidate(workspace, branch, base, tree);
            // From here the shared checkout retains failed changes.
            preserve = false;

            phase("building");
            report(`$ ${command.join(" ")}`);
            await this.localCommand(command, workspace, env, signal, report);
            await this.checkCandidate(workspace, branch, base, tree);
            signal?.throwIfAborted();

            phase("committing");
            const message = join(parent, "message");
            const subject = summary.split("\n")[0].slice(0, 100) || "Complete development task";
            await writeFile(message, `${subject}\n\nWorkforce-Task: ${id}\n`);
            const commit = await this.git(workspace, "commit-tree", tree, "-p", base, "-F", message);
            const outcome: VerifiedOutcome = {
                result: summary,
                receipt: {
                    branch,
                    base,
                    commit,
                    files,
                    build: command.join(" "),
                },
            };
            await prepare(outcome);
            await this.checkCandidate(workspace, branch, base, tree);
            signal?.throwIfAborted();
            // Compare-and-swap the branch to the exact tree that passed the build.
            await this.git(workspace, "update-ref", "-m", `Workforce task ${id}`, `refs/heads/${branch}`, commit, base);
            return outcome;
        } catch (error) {
            if (preserve) {
                throw new Error(`${(error as Error).message}\nTask edits retained in ${work}`);
            }
            throw error;
        } finally {
            try {
                if (parent && !preserve) {
                    if (work) {
                        await this.git(workspace, "worktree", "remove", "--force", work).catch(() => undefined);
                    }
                    await rm(parent, { recursive: true, force: true }).catch(() => undefined);
                }
            } finally {
                await release();
            }
        }
    }

    private static async checkBase(workspace: string, branch: string, base: string): Promise<void> {
        if (await this.git(workspace, "symbolic-ref", "--short", "HEAD") !== branch ||
            await this.git(workspace, "rev-parse", "HEAD") !== base) {
            throw new Error("The checkout changed branch or revision. Review the task before retrying.");
        }
    }

    private static async checkClean(workspace: string): Promise<void> {
        const changes = await this.git(workspace, "status", "--porcelain", "--untracked-files=all");
        if (changes) {
            throw new Error(`The shared checkout has uncommitted changes:\n${changes.slice(0, 3000)}`);
        }
    }

    private static async checkCandidate(workspace: string, branch: string, base: string, tree: string): Promise<void> {
        await this.checkBase(workspace, branch, base);
        if (await this.git(workspace, "write-tree") !== tree ||
            await this.git(workspace, "diff", "--name-only") ||
            await this.git(workspace, "ls-files", "--others", "--exclude-standard")) {
            throw new Error("The checkout changed during verification. Inspect the staged candidate and the local edits.");
        }
    }

    /*
     * A prepared Git transaction holds its ref lock until stdin closes, which
     * also happens if the agent exits. Returns the function that releases it.
     */
    private static async lockCheckout(workspace: string, base: string): Promise<() => Promise<void>> {
        const proc = spawn("git", ["-C", workspace, "update-ref", "--stdin"], { stdio: ["pipe", "pipe", "pipe"] });
        const closed = once(proc, "close");
        // The readiness read below can outlive a failed spawn.
        closed.catch(() => undefined);
        proc.stderr.resume();
        proc.stdin.on("error", () => undefined);
        const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
        proc.stdin.write(`start\ncreate refs/workforce/checkout-lock ${base}\nprepare\n`);
        const started = await lines.next();
        const prepared = started.value === "start: ok" ? await lines.next() : undefined;
        if (prepared?.value !== "prepare: ok") {
            proc.stdin.end();
            await closed;
            throw new Error("Another Workforce job holds the checkout lock.");
        }
        return async () => {
            proc.stdin.end();
            await closed;
        };
    }
}
