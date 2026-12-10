import { execFile } from "child_process";
import { mkdir, rm } from "fs/promises";
import { join } from "path";
import { promisify } from "util";
import { Configuration } from "../config/configuration.js";

const execute = promisify(execFile);
const MAX_NAME_LENGTH = 100;
const MAX_BRANCH_LENGTH = 200;
const repositoryName = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const branchName = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

/**
 * The bare repositories behind Workforce repositories. Only the Git
 * component calls this: repository data is on its volume.
 */
export class GitStorage {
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
}
