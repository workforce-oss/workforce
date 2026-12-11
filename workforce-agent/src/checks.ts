import { execFile } from "child_process";
import { readdirSync } from "fs";
import { mkdir, rm } from "fs/promises";
import { join } from "path";
import { promisify } from "util";
import { CodingAgentCheckCommand, CodingAgentCheckEvent } from "workforce-core/model";
import { Build, BuildError } from "./build.js";
import { IdentifiedCheckout } from "./repositories.js";

const execute = promisify(execFile);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const commitPattern = /^[0-9a-f]{40,64}$/;
// The end of a run's output that's reported, as Workforce keeps it.
const MAX_OUTPUT_BYTES = 64 * 1024;

// The relay strips the machine id from what it forwards.
export type CheckCommand = CodingAgentCheckCommand extends infer C ? C extends CodingAgentCheckCommand ? Omit<C, "agentId"> : never : never;
type CheckRun = Extract<CheckCommand, { type: "check-run" }>;
type CheckResult = { exitCode?: number, error?: string };

export interface ChecksOptions {
    // Where check worktrees go, one directory per run.
    root: string;
    // The machine's checkouts, read when a run starts.
    checkouts: () => IdentifiedCheckout[];
    // Reports to Workforce.
    send: (event: CodingAgentCheckEvent) => void;
    log?: (message: string) => void;
}

/**
 * Repositories' check runs. Each runs one of a checkout's build profiles on
 * a commit, in a detached worktree of its own that's removed afterwards.
 * Runs go one at a time, in the order they arrive.
 */
export class Checks {
    private readonly log: (message: string) => void;
    // Runs taken and not yet reported, with what stops each.
    private readonly taken = new Map<string, AbortController>();
    private queue = Promise.resolve();

    constructor(private readonly options: ChecksOptions) {
        this.log = options.log ?? ((message) => console.error(message));
    }

    // The runs this machine has taken and not finished.
    held(): string[] {
        return [...this.taken.keys()];
    }

    handle(command: CheckCommand): void {
        if (!uuid.test(command.checkRunId)) {
            return;
        }
        if (command.type === "check-cancel") {
            this.taken.get(command.checkRunId)?.abort();
            return;
        }
        if (this.taken.has(command.checkRunId)) {
            return;
        }
        const controller = new AbortController();
        this.taken.set(command.checkRunId, controller);
        this.queue = this.queue.then(() => this.run(command, controller)).catch((error: Error) => {
            this.log(`Check ${command.checkRunId}: ${error.message}`);
        });
    }

    /**
     * Removes worktrees left by runs a previous agent didn't finish. Workforce
     * learns those runs were lost when this agent connects.
     */
    async cleanup(): Promise<void> {
        let leftovers: string[];
        try {
            leftovers = readdirSync(this.options.root, { withFileTypes: true }).filter((entry) => entry.isDirectory() && uuid.test(entry.name)).map((entry) => entry.name);
        } catch {
            return;
        }
        if (!leftovers.length) {
            return;
        }
        await Promise.all(leftovers.map((name) => rm(join(this.options.root, name), { recursive: true, force: true })));
        for (const checkout of this.options.checkouts()) {
            await git(checkout.path, "worktree", "prune").catch(() => undefined);
        }
    }

    private async run(command: CheckRun, controller: AbortController): Promise<void> {
        if (controller.signal.aborted) {
            // Cancelled before it started: Workforce already ended it.
            this.taken.delete(command.checkRunId);
            return;
        }
        this.options.send({ type: "check-started", checkRunId: command.checkRunId });
        const output = new OutputTail(MAX_OUTPUT_BYTES);
        const path = join(this.options.root, command.checkRunId);
        let result: CheckResult;
        try {
            result = await this.build(command, path, controller.signal, output);
        } catch (error) {
            result = { error: (error as Error).message };
        } finally {
            await this.remove(path);
            this.taken.delete(command.checkRunId);
        }
        this.log(`Check ${command.checkRunId}: ${result.error ?? `exited with ${result.exitCode}`}`);
        this.options.send({ type: "check-finished", checkRunId: command.checkRunId, output: output.text(), ...result });
    }

    private async build(command: CheckRun, path: string, signal: AbortSignal, output: OutputTail): Promise<CheckResult> {
        const checkout = this.options.checkouts().find((candidate) => candidate.repository === command.repository);
        if (!checkout) {
            return { error: `This machine has no checkout of ${command.repository}.` };
        }
        const profile = checkout.buildProfiles?.[command.profile];
        if (!profile) {
            return { error: `This machine's checkout of ${command.repository} has no build profile named ${command.profile}.` };
        }
        if (!commitPattern.test(command.commit)) {
            return { error: "Invalid commit." };
        }
        await git(checkout.path, "check-ref-format", "--branch", command.branch);
        // The branch may have moved on or gone; the commit is what's checked.
        await git(checkout.path, "fetch", "--quiet", "origin", `+refs/heads/${command.branch}:refs/remotes/origin/${command.branch}`).catch(() => undefined);
        if (!(await git(checkout.path, "cat-file", "-e", `${command.commit}^{commit}`).then(() => true, () => false))) {
            return { error: `Couldn't fetch ${command.commit} from origin's ${command.branch}.` };
        }
        await mkdir(this.options.root, { recursive: true, mode: 0o700 });
        await git(checkout.path, "worktree", "add", "--quiet", "--detach", path, command.commit);
        this.log(`Check ${command.checkRunId}: ${profile.command.join(" ")} on ${command.repository} at ${command.commit.slice(0, 12)}`);
        try {
            await Build.run(profile.command, path, {
                ...profile.env,
                WORKFORCE_CHECK_RUN: command.checkRunId,
                WORKFORCE_COMMIT: command.commit,
                WORKFORCE_BRANCH: command.branch,
                WORKFORCE_EVENT: command.trigger,
            }, signal, (line) => output.add(line), command.timeoutMs);
            return { exitCode: 0 };
        } catch (error) {
            if (signal.aborted) {
                return { error: "Cancelled." };
            }
            if (error instanceof BuildError && error.exitCode !== undefined) {
                return { exitCode: error.exitCode };
            }
            return { error: (error as Error).message };
        }
    }

    private async remove(path: string): Promise<void> {
        const common = await git(path, "rev-parse", "--path-format=absolute", "--git-common-dir").catch(() => undefined);
        await rm(path, { recursive: true, force: true });
        if (common) {
            await git(common, "worktree", "prune").catch(() => undefined);
        }
    }
}

// Keeps the last lines of a command's output, up to a number of bytes.
class OutputTail {
    private lines: string[] = [];
    private bytes = 0;

    constructor(private readonly limit: number) {
    }

    add(line: string): void {
        const size = Buffer.byteLength(line) + 1;
        if (size > this.limit) {
            line = Buffer.from(line).subarray(-(this.limit - 1)).toString();
        }
        this.lines.push(line);
        this.bytes += Buffer.byteLength(line) + 1;
        while (this.bytes > this.limit && this.lines.length > 1) {
            this.bytes -= Buffer.byteLength(this.lines.shift()!) + 1;
        }
    }

    text(): string {
        return this.lines.join("\n");
    }
}

async function git(cwd: string, ...args: string[]): Promise<string> {
    const { stdout } = await execute("git", ["-C", cwd, ...args], { maxBuffer: 64 * 1024 * 1024 });
    return stdout.trim();
}
