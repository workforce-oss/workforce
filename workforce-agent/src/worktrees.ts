import { execFile } from "child_process";
import { readdirSync, statSync } from "fs";
import { mkdir, rm } from "fs/promises";
import { dirname, join } from "path";
import { promisify } from "util";
import { CodingAgentWorkspaceCommand, CodingAgentWorkspaceEvent } from "workforce-core/model";
import { IdentifiedCheckout } from "./repositories.js";
import { VerifiedJob } from "./verified_job.js";

const execute = promisify(execFile);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const UNPUSHED_MESSAGE = "Unpushed work from a Workforce task";

// The relay strips the machine id from what it forwards.
export type WorkspaceCommand = CodingAgentWorkspaceCommand extends infer C ? C extends CodingAgentWorkspaceCommand ? Omit<C, "agentId"> : never : never;

export interface WorktreesOptions {
    // Where task worktrees go, one directory per workspace.
    root: string;
    // The machine's checkouts, read when a command arrives.
    checkouts: () => IdentifiedCheckout[];
    // Reports to Workforce.
    send: (event: CodingAgentWorkspaceEvent) => void;
    log?: (message: string) => void;
}

/**
 * Tasks' worktrees, made in this machine's checkouts when Workforce asks.
 * Each is a detached worktree named by its workspace id, under the agent's
 * data directory, so it survives a restart of the agent. Commands for one
 * worktree run one at a time.
 */
export class Worktrees {
    private readonly queues = new Map<string, Promise<void>>();
    private readonly log: (message: string) => void;

    constructor(private readonly options: WorktreesOptions) {
        this.log = options.log ?? ((message) => console.error(message));
    }

    // The worktree of a workspace, if this machine holds it.
    path(workspaceId: string): string | undefined {
        if (!uuid.test(workspaceId)) {
            return undefined;
        }
        const path = join(this.options.root, workspaceId);
        try {
            return statSync(path).isDirectory() ? path : undefined;
        } catch {
            return undefined;
        }
    }

    // The workspaces this machine holds worktrees for.
    held(): string[] {
        try {
            return readdirSync(this.options.root, { withFileTypes: true }).filter((entry) => entry.isDirectory() && uuid.test(entry.name)).map((entry) => entry.name);
        } catch {
            return [];
        }
    }

    handle(command: WorkspaceCommand): void {
        const previous = this.queues.get(command.workspaceId) ?? Promise.resolve();
        const next = previous.then(() => this.run(command)).then((event) => {
            this.options.send(event);
        }, (error: Error) => {
            this.log(`Workspace ${command.workspaceId}: ${command.type} failed: ${error.message}`);
            this.options.send({ type: "workspace-failed", workspaceId: command.workspaceId, requestId: command.requestId, message: error.message });
        });
        this.queues.set(command.workspaceId, next);
        next.finally(() => {
            if (this.queues.get(command.workspaceId) === next) {
                this.queues.delete(command.workspaceId);
            }
        }).catch(() => undefined);
    }

    private async run(command: WorkspaceCommand): Promise<CodingAgentWorkspaceEvent> {
        if (!uuid.test(command.workspaceId)) {
            throw new Error("Invalid workspace.");
        }
        const reply = { workspaceId: command.workspaceId, requestId: command.requestId };
        switch (command.type) {
            case "workspace-open": {
                const { path, commit } = await this.open(command.workspaceId, command.repository, command.baseBranch);
                return { type: "workspace-opened", ...reply, path, commit };
            }
            case "workspace-push": {
                const pushed = await this.push(command.workspaceId, command);
                return { type: "workspace-pushed", ...reply, ...pushed };
            }
            case "workspace-checkout": {
                const commit = await this.checkout(command.workspaceId, command.branch);
                return { type: "workspace-checked-out", ...reply, branch: command.branch, commit };
            }
            case "workspace-close": {
                const keptBranch = await this.close(command.workspaceId);
                return { type: "workspace-closed", ...reply, ...(keptBranch ? { keptBranch } : {}) };
            }
        }
    }

    private async open(workspaceId: string, repository: string, baseBranch: string): Promise<{ path: string, commit: string }> {
        const path = join(this.options.root, workspaceId);
        if (this.path(workspaceId)) {
            return { path, commit: await git(path, "rev-parse", "HEAD") };
        }
        const checkout = this.options.checkouts().find((candidate) => candidate.repository === repository);
        if (!checkout) {
            throw new Error(`This machine has no checkout of ${repository}. Run workforce-agent repo add with its clone URL or directory there.`);
        }
        await git(checkout.path, "check-ref-format", "--branch", baseBranch);
        await git(checkout.path, "fetch", "--quiet", "origin", `+refs/heads/${baseBranch}:refs/remotes/origin/${baseBranch}`);
        await mkdir(this.options.root, { recursive: true, mode: 0o700 });
        await git(checkout.path, "worktree", "add", "--quiet", "--detach", path, `refs/remotes/origin/${baseBranch}`);
        this.log(`Workspace ${workspaceId}: ${repository} at ${baseBranch} in ${path}`);
        return { path, commit: await git(path, "rev-parse", "HEAD") };
    }

    /*
     * Runs the build profile, commits everything and pushes to the branch.
     * A new branch that already exists on origin gets a timestamp suffix.
     */
    private async push(workspaceId: string, command: Extract<WorkspaceCommand, { type: "workspace-push" }>): Promise<{ branch: string, commit: string, build?: string }> {
        const path = await this.require(workspaceId);
        await git(path, "check-ref-format", "--branch", command.branch);
        let build: string | undefined;
        if (command.buildProfile) {
            const checkout = await this.checkoutOf(path);
            const profile = checkout?.buildProfiles?.[command.buildProfile];
            if (!profile) {
                throw new Error(`This machine's checkout has no build profile named ${command.buildProfile}.`);
            }
            build = profile.command.join(" ");
            const output: string[] = [];
            try {
                await VerifiedJob.localCommand(profile.command, path, profile.env, undefined, (line) => {
                    output.push(line);
                    if (output.length > 40) {
                        output.shift();
                    }
                });
            } catch (error) {
                throw new Error(`The build failed (${build}): ${(error as Error).message}\n${output.join("\n")}`);
            }
        }
        await git(path, "add", "--all");
        if (await git(path, "status", "--porcelain")) {
            await git(path, "commit", "--quiet", "-m", command.message).catch((error: Error) => {
                throw new Error(`Couldn't commit: ${error.message}. Set user.name and user.email in Git on this machine.`);
            });
        }
        if (await git(path, "rev-list", "--count", "HEAD", "--not", "--remotes=origin") === "0") {
            throw new Error("There's nothing to push: the worktree has no changes or commits that origin lacks.");
        }
        let branch = command.branch;
        if (!command.existing && await git(path, "ls-remote", "--heads", "origin", `refs/heads/${branch}`)) {
            branch = `${branch}-${Date.now()}`;
        }
        await git(path, "push", "--quiet", "origin", `HEAD:refs/heads/${branch}`);
        // Records the branch locally too, so later pushes and the unpushed check see it.
        await git(path, "update-ref", `refs/remotes/origin/${branch}`, "HEAD");
        this.log(`Workspace ${workspaceId}: pushed ${branch}`);
        return { branch, commit: await git(path, "rev-parse", "HEAD"), ...(build ? { build } : {}) };
    }

    private async checkout(workspaceId: string, branch: string): Promise<string> {
        const path = await this.require(workspaceId);
        await git(path, "check-ref-format", "--branch", branch);
        if (await git(path, "status", "--porcelain")) {
            throw new Error("The worktree has uncommitted changes. Push or discard them before checking out another branch.");
        }
        await git(path, "fetch", "--quiet", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`).catch(() => {
            throw new Error(`origin has no branch ${branch}.`);
        });
        await git(path, "checkout", "--quiet", "--detach", `refs/remotes/origin/${branch}`);
        return git(path, "rev-parse", "HEAD");
    }

    /*
     * Removes the worktree. Work that never reached origin is first committed
     * and kept on a local branch, workforce/<workspace>, in the checkout.
     */
    private async close(workspaceId: string): Promise<string | undefined> {
        const path = this.path(workspaceId);
        if (!path) {
            return undefined;
        }
        let keptBranch: string | undefined;
        try {
            await git(path, "add", "--all");
            if (await git(path, "status", "--porcelain")) {
                await git(path, "-c", "user.name=Workforce", "-c", "user.email=workforce@localhost", "commit", "--quiet", "-m", UNPUSHED_MESSAGE);
            }
            if (await git(path, "rev-list", "--count", "HEAD", "--not", "--remotes=origin") !== "0") {
                keptBranch = `workforce/${workspaceId}`;
                await git(path, "branch", "--force", keptBranch, "HEAD");
            }
            const common = await git(path, "rev-parse", "--path-format=absolute", "--git-common-dir");
            const checkout = common.endsWith("/.git") ? dirname(common) : common;
            await git(checkout, "worktree", "remove", "--force", path).catch(async () => {
                await rm(path, { recursive: true, force: true });
                await git(checkout, "worktree", "prune");
            });
        } catch (error) {
            // A directory that isn't a working worktree any more is just removed.
            if (keptBranch) {
                throw error;
            }
            await rm(path, { recursive: true, force: true });
        }
        this.log(`Workspace ${workspaceId}: removed${keptBranch ? `, unpushed work kept on ${keptBranch}` : ""}`);
        return keptBranch;
    }

    private async require(workspaceId: string): Promise<string> {
        const path = this.path(workspaceId);
        if (!path) {
            throw new Error("This machine doesn't have the task's worktree.");
        }
        return path;
    }

    // The registered checkout a worktree was made from.
    private async checkoutOf(path: string): Promise<IdentifiedCheckout | undefined> {
        const common = await git(path, "rev-parse", "--path-format=absolute", "--git-common-dir");
        for (const checkout of this.options.checkouts()) {
            const own = await git(checkout.path, "rev-parse", "--path-format=absolute", "--git-common-dir").catch(() => "");
            if (own === common) {
                return checkout;
            }
        }
        return undefined;
    }
}

async function git(cwd: string, ...args: string[]): Promise<string> {
    const { stdout } = await execute("git", ["-C", cwd, ...args], { maxBuffer: 64 * 1024 * 1024 });
    return stdout.trim();
}
