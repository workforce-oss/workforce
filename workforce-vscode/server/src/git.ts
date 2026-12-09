import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { Configuration } from "./config";

const execute = promisify(execFile);
type GitCallback = (error: Error | null, stdout: string, stderr: string) => void;

async function repository(repoName: string) {
    const root = await realpath(Configuration.WorkspaceRoot);
    const directory = await realpath(resolve(root, repoName));
    const name = relative(root, directory);
    if (!name || name === ".." || name.startsWith(".." + sep) || isAbsolute(name)) {
        throw new Error("Select a repository in the workspace.");
    }
    const { stdout } = await execute("git", ["rev-parse", "--show-toplevel"], { cwd: directory });
    if (await realpath(stdout.trim()) !== directory) throw new Error("Select the repository root.");
    return directory;
}

export async function commitAndPush({ message, branchName, repoName }: { message: string; branchName: string; repoName: string }): Promise<string> {
    const cwd = await repository(repoName);
    const branch = /\d{13}$/.test(branchName) ? branchName : `${branchName}-${Date.now()}`;
    await execute("git", ["check-ref-format", "--branch", branch], { cwd });
    await execute("git", ["checkout", "-b", branch], { cwd });
    await execute("git", ["add", "."], { cwd });
    await execute("git", ["commit", "-m", message], { cwd });
    await execute("git", ["push", "origin", branch], { cwd });
    return branch;
}

export async function checkoutBranch({ branchName, repoName }: { branchName: string; repoName: string }): Promise<string> {
    const cwd = await repository(repoName);
    await execute("git", ["check-ref-format", "--branch", branchName], { cwd });
    await execute("git", ["fetch", "origin", branchName], { cwd });
    const { stdout } = await execute("git", ["branch", "--list", branchName], { cwd });
    if (stdout.trim()) {
        await execute("git", ["checkout", branchName], { cwd });
        await execute("git", ["merge", "--no-edit", "FETCH_HEAD"], { cwd });
    } else {
        await execute("git", ["checkout", "-b", branchName, "FETCH_HEAD"], { cwd });
    }
    return branchName;
}

export function add(cwd: string, callback: GitCallback): void {
    execFile("git", ["add", "."], { cwd }, callback);
}
export function pull(cwd: string, branch: string, callback: GitCallback): void {
    execFile("git", ["pull", "--no-rebase", "--", "origin", branch], { cwd }, callback);
}
export function commit(cwd: string, message: string, callback: GitCallback): void {
    execFile("git", ["commit", "-m", message], { cwd }, callback);
}
export function checkout(cwd: string, branch: string, callback: GitCallback): void {
    execFile("git", ["checkout", "-b", branch], { cwd }, callback);
}
export function push(cwd: string, branch: string, callback: GitCallback): void {
    execFile("git", ["push", "--", "origin", branch], { cwd }, callback);
}
