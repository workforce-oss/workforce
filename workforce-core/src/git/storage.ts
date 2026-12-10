import { execFile, spawn } from "child_process";
import { mkdir, mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { promisify } from "util";
import { Configuration } from "../config/configuration.js";
import { GitBranch, GitDiff, GitDiffFile, GitDiffFileStatus } from "./model.js";

const execute = promisify(execFile);
const MAX_NAME_LENGTH = 100;
const MAX_BRANCH_LENGTH = 200;
const repositoryName = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const branchName = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
// Files larger than this aren't read into a resource.
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_CHANGED_FILES = 1000;
// Larger diffs list their files without patches.
const MAX_PATCH_BYTES = 2 * 1024 * 1024;
const MAX_DIFF_FILES = 3000;

interface Repository {
    orgId: string;
    id: string;
}

export interface GitIdentity {
    name: string;
    email: string;
}

/**
 * The bare repositories behind Workforce repositories. Only the Git
 * component calls this: repository data is on its volume.
 */
export class GitStorage {
    // One change to a repository's branches at a time: a push or a merge.
    private static locks = new Map<string, Promise<void>>();

    static async exclusive<T>(repositoryId: string, change: () => Promise<T>): Promise<T> {
        const previous = this.locks.get(repositoryId) ?? Promise.resolve();
        let release = () => undefined as void;
        const current = new Promise<void>((resolve) => {
            release = resolve;
        });
        const queued = previous.then(() => current);
        this.locks.set(repositoryId, queued);
        await previous;
        try {
            return await change();
        } finally {
            release();
            if (this.locks.get(repositoryId) === queued) {
                this.locks.delete(repositoryId);
            }
        }
    }

    static isRepositoryName(name: unknown): name is string {
        return typeof name === "string" &&
            name.length <= MAX_NAME_LENGTH &&
            repositoryName.test(name) &&
            !name.endsWith(".git") &&
            !name.includes("..");
    }

    // A conservative subset of what git check-ref-format --branch accepts.
    static isBranchName(name: unknown): name is string {
        return typeof name === "string" &&
            name.length <= MAX_BRANCH_LENGTH &&
            branchName.test(name) &&
            !name.includes("..") &&
            !name.includes("//") &&
            !name.includes("/.") &&
            !name.endsWith("/") &&
            !name.endsWith(".") &&
            !name.endsWith(".lock");
    }

    static directory(orgId: string): string {
        return join(Configuration.GitRepositoriesPath, orgId);
    }

    static path(repository: { orgId: string, id: string }): string {
        return join(this.directory(repository.orgId), `${repository.id}.git`);
    }

    static async git(path: string, ...args: string[]): Promise<string> {
        const { stdout } = await execute("git", ["-C", path, ...args], { maxBuffer: 64 * 1024 * 1024 });
        return stdout.trimEnd();
    }

    static async create(repository: { orgId: string, id: string, defaultBranch: string }): Promise<void> {
        const path = this.path(repository);
        await mkdir(this.directory(repository.orgId), { recursive: true });
        await execute("git", ["init", "--bare", "--quiet", path]);
        await this.setDefaultBranch(repository, repository.defaultBranch);
        // Pushes are authenticated by Workforce before they reach http-backend.
        await this.git(path, "config", "http.receivepack", "true");
    }

    static async setDefaultBranch(repository: { orgId: string, id: string }, branch: string): Promise<void> {
        await this.git(this.path(repository), "symbolic-ref", "HEAD", `refs/heads/${branch}`);
    }

    static async remove(repository: { orgId: string, id: string }): Promise<void> {
        await rm(this.path(repository), { recursive: true, force: true });
    }

    // Every branch and tag, with the object it points to.
    static async refs(repository: { orgId: string, id: string }): Promise<Map<string, string>> {
        const output = await this.git(this.path(repository), "for-each-ref", "--format=%(objectname) %(refname)");
        const refs = new Map<string, string>();
        for (const line of output.split("\n")) {
            const space = line.indexOf(" ");
            if (space > 0) {
                refs.set(line.slice(space + 1), line.slice(0, space));
            }
        }
        return refs;
    }

    static async branches(repository: Repository): Promise<GitBranch[]> {
        const output = await this.git(this.path(repository), "for-each-ref", "--sort=refname", "--format=%(objectname) %(refname:strip=2)", "refs/heads");
        return output.split("\n").filter(Boolean).map((line) => {
            const space = line.indexOf(" ");
            return {
                name: line.slice(space + 1),
                commit: line.slice(0, space),
            };
        });
    }

    // The commit a branch points to, or undefined when it doesn't exist.
    static async resolve(repository: Repository, branch: string): Promise<string | undefined> {
        try {
            return await this.git(this.path(repository), "rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`);
        } catch {
            return undefined;
        }
    }

    static async isAncestor(repository: Repository, ancestor: string, descendant: string): Promise<boolean> {
        try {
            await this.git(this.path(repository), "merge-base", "--is-ancestor", ancestor, descendant);
            return true;
        } catch {
            return false;
        }
    }

    /**
     * The changes the head commit makes since it left the base: the diff
     * from their merge base, as a pull request shows it.
     */
    static async diff(repository: Repository, baseCommit: string, headCommit: string): Promise<GitDiff> {
        const path = this.path(repository);
        const base = await this.git(path, "merge-base", baseCommit, headCommit);
        const nameStatus = await this.git(path, "diff", "--name-status", "-z", "--find-renames", base, headCommit);
        const numstat = await this.git(path, "diff", "--numstat", "-z", "--find-renames", base, headCommit);
        const files = this.parseFiles(nameStatus, numstat);
        const truncated = files.length > MAX_DIFF_FILES;
        const shown = files.slice(0, MAX_DIFF_FILES);
        const { stdout: patch } = await execute("git", ["-C", path, "diff", "--no-color", "--no-ext-diff", "--find-renames", base, headCommit], { maxBuffer: 256 * 1024 * 1024 });
        if (Buffer.byteLength(patch) <= MAX_PATCH_BYTES) {
            const chunks = patch.split(/^diff --git /m).slice(1);
            chunks.forEach((chunk, index) => {
                const file = shown[index];
                const hunks = chunk.indexOf("\n@@");
                if (file && !file.binary && hunks >= 0) {
                    file.patch = chunk.slice(hunks + 1).replace(/\n$/, "");
                }
            });
        }
        return {
            base,
            head: headCommit,
            files: shown,
            truncated: truncated || Buffer.byteLength(patch) > MAX_PATCH_BYTES,
        };
    }

    private static parseFiles(nameStatus: string, numstat: string): GitDiffFile[] {
        const files: GitDiffFile[] = [];
        const names = nameStatus.split("\0");
        for (let i = 0; i < names.length - 1;) {
            const code = names[i];
            if (code.startsWith("R") || code.startsWith("C")) {
                files.push({ path: names[i + 2], oldPath: names[i + 1], status: "renamed", additions: 0, deletions: 0, binary: false });
                i += 3;
            } else {
                const statuses: Record<string, GitDiffFileStatus> = { A: "added", D: "deleted" };
                files.push({ path: names[i + 1], status: statuses[code] ?? "modified", additions: 0, deletions: 0, binary: false });
                i += 2;
            }
        }
        // "added<TAB>deleted<TAB>path\0", or for a rename "added<TAB>deleted<TAB>\0old\0new\0".
        const counts = numstat.split("\0");
        let file = 0;
        for (let i = 0; i < counts.length - 1 && file < files.length; file++) {
            const [added, deleted, path] = counts[i].split("\t");
            files[file].binary = added === "-";
            files[file].additions = parseInt(added, 10) || 0;
            files[file].deletions = parseInt(deleted, 10) || 0;
            i += path === "" ? 3 : 1;
        }
        return files;
    }

    /**
     * Merges source into target without a working tree. Returns the merged
     * tree, or the conflicting files.
     */
    static async mergeTree(repository: Repository, targetCommit: string, sourceCommit: string): Promise<{ tree?: string, conflicts: string[] }> {
        try {
            const output = await this.git(this.path(repository), "merge-tree", "--write-tree", "--name-only", "--no-messages", targetCommit, sourceCommit);
            return { tree: output.split("\n")[0], conflicts: [] };
        } catch (error) {
            const { code, stdout } = error as { code?: number, stdout?: string };
            if (code === 1 && stdout) {
                const lines = stdout.trimEnd().split("\n");
                return { conflicts: [...new Set(lines.slice(1).filter(Boolean))] };
            }
            throw error;
        }
    }

    /**
     * Records a merge commit of source into target and moves the target
     * branch to it, only if the target hasn't moved since targetCommit.
     * Call inside exclusive().
     */
    static async commitMerge(repository: Repository, args: { target: string, targetCommit: string, sourceCommit: string, tree: string, message: string, author: GitIdentity }): Promise<string> {
        const path = this.path(repository);
        const { stdout } = await execute("git", ["-C", path, "commit-tree", args.tree, "-p", args.targetCommit, "-p", args.sourceCommit, "-m", args.message], {
            env: {
                PATH: process.env.PATH ?? "/usr/bin:/bin",
                GIT_AUTHOR_NAME: args.author.name,
                GIT_AUTHOR_EMAIL: args.author.email,
                GIT_COMMITTER_NAME: args.author.name,
                GIT_COMMITTER_EMAIL: args.author.email,
            },
        });
        const commit = stdout.trim();
        await this.git(path, "update-ref", "-m", "merge pull request", `refs/heads/${args.target}`, commit, args.targetCommit);
        return commit;
    }

    // A repository path a file can be written to: relative, without "." or ".." parts, never in .git.
    static isFilePath(path: unknown): path is string {
        return typeof path === "string" &&
            path.length > 0 &&
            path.length <= 4096 &&
            !path.startsWith("/") &&
            !path.includes("\0") &&
            path.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
    }

    // A file's content at a commit, or undefined when the commit has no such file.
    static async readFile(repository: Repository, commit: string, path: string): Promise<string | undefined> {
        const repo = this.path(repository);
        const object = `${commit}:${path}`;
        const type = await this.git(repo, "cat-file", "-t", object).catch(() => undefined);
        if (type !== "blob") {
            return undefined;
        }
        const size = parseInt(await this.git(repo, "cat-file", "-s", object), 10);
        if (size > MAX_FILE_BYTES) {
            throw new Error(`${path} is larger than ${MAX_FILE_BYTES} bytes`);
        }
        const { stdout } = await execute("git", ["-C", repo, "cat-file", "blob", object], { maxBuffer: MAX_FILE_BYTES * 2 });
        return stdout;
    }

    /**
     * The files a branch update changed. A new branch's changes are those it
     * has that the default branch doesn't.
     */
    static async changedFiles(repository: Repository, before: string | undefined, after: string, defaultBranch: string): Promise<string[]> {
        const repo = this.path(repository);
        let base = before;
        if (!base) {
            base = await this.resolve(repository, defaultBranch);
            if (!base || base === after) {
                return [];
            }
            base = await this.git(repo, "merge-base", base, after).catch(() => undefined);
            if (!base) {
                return [];
            }
        }
        const output = await this.git(repo, "diff", "--name-only", "-z", "--no-renames", base, after);
        return output.split("\0").filter(Boolean).slice(0, MAX_CHANGED_FILES);
    }

    /**
     * Commits one file to a branch, creating the branch from the default
     * branch if it doesn't exist. Returns the branch's commits before and
     * after; they're equal when the file already had that content. Call
     * inside exclusive().
     */
    static async commitFile(repository: Repository & { defaultBranch: string }, args: { branch: string, path: string, content: string, message: string, author: GitIdentity }): Promise<{ before?: string, after: string }> {
        const repo = this.path(repository);
        const parent = await this.resolve(repository, args.branch) ?? await this.resolve(repository, repository.defaultBranch);
        const before = await this.resolve(repository, args.branch);
        const scratch = await mkdtemp(join(tmpdir(), "workforce-git-index-"));
        const env = {
            PATH: process.env.PATH ?? "/usr/bin:/bin",
            GIT_INDEX_FILE: join(scratch, "index"),
            GIT_AUTHOR_NAME: args.author.name,
            GIT_AUTHOR_EMAIL: args.author.email,
            GIT_COMMITTER_NAME: args.author.name,
            GIT_COMMITTER_EMAIL: args.author.email,
        };
        try {
            if (parent) {
                await run(repo, ["read-tree", parent], env);
            }
            const blob = await run(repo, ["hash-object", "-w", "--stdin"], env, args.content);
            await run(repo, ["update-index", "--add", "--cacheinfo", `100644,${blob},${args.path}`], env);
            const tree = await run(repo, ["write-tree"], env);
            if (parent && before && tree === await this.git(repo, "rev-parse", `${parent}^{tree}`)) {
                return { before, after: before };
            }
            const commit = await run(repo, ["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", args.message], env);
            // Moves the branch only if nobody else moved it meanwhile; a new branch must still not exist.
            await this.git(repo, "update-ref", `refs/heads/${args.branch}`, commit, before ?? "0".repeat(40));
            return { before, after: commit };
        } finally {
            await rm(scratch, { recursive: true, force: true });
        }
    }
}

// Runs git in a repository with an environment and optional input, returning its trimmed output.
function run(repo: string, args: string[], env: Record<string, string>, input?: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const child = spawn("git", ["-C", repo, ...args], { env });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk: Buffer) => {
            stdout += chunk.toString();
        });
        child.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString();
        });
        child.on("error", reject);
        child.on("close", (code) => {
            if (code === 0) {
                resolve(stdout.trim());
            } else {
                reject(new Error(`git ${args[0]} failed: ${stderr.trim()}`));
            }
        });
        child.stdin.end(input ?? "");
    });
}
