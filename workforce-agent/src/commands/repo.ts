import { execFile } from "child_process";
import { mkdir, realpath } from "fs/promises";
import { dirname, join } from "path";
import { promisify } from "util";
import { GitCredentials } from "../git_credentials.js";
import { RegistrationFile } from "../registration.js";
import { Repositories } from "../repositories.js";

const execute = promisify(execFile);

export interface RepoOptions {
    config?: string;
}

/**
 * Adds a checkout this machine serves: an existing one, or a clone of a URL
 * into the agent's data directory, made with the owner's Git credentials.
 */
export async function addRepository(target: string, options: RepoOptions): Promise<void> {
    const config = RegistrationFile.path(options.config);
    const registration = await RegistrationFile.read(config);
    const registered = await Repositories.identifyAll(registration.repositories, () => undefined);
    const refuseDuplicate = (repository: string, path?: string) => {
        if (registered.some((checkout) => checkout.repository === repository) || registration.repositories.some((checkout) => checkout.path === path)) {
            throw new Error(`${repository} is already registered.`);
        }
    };
    let path: string;
    const url = looksLikeUrl(target) ? Repositories.normalize(target) : undefined;
    if (url) {
        refuseDuplicate(url);
        path = join(dirname(config), "repositories", ...url.split("/"));
        await mkdir(dirname(path), {
            recursive: true,
            mode: 0o700,
        });
        console.log(`Cloning ${target} into ${path}`);
        // A Workforce repository is cloned with the machine's own credentials.
        const credentials = GitCredentials.isWorkforceUrl(target, registration.server) ? GitCredentials.options(registration.server, config) : [];
        await execute("git", [...credentials, "clone", "--", target, path], { maxBuffer: 16 * 1024 * 1024 });
        path = await realpath(path);
    } else {
        path = await realpath(target);
    }
    const repository = await Repositories.identify(path);
    refuseDuplicate(repository, path);
    const { stdout: origin } = await execute("git", ["-C", path, "config", "--get", "remote.origin.url"]);
    if (GitCredentials.isWorkforceUrl(origin.trim(), registration.server)) {
        await GitCredentials.configure(path, registration.server, config);
    }
    await RegistrationFile.updateRepositories(config, (repositories) => [...repositories, { path, buildProfiles: {} }]);
    console.log(`Added ${repository} (${path}).`);
}

export async function listRepositories(options: RepoOptions): Promise<void> {
    const registration = await RegistrationFile.read(RegistrationFile.path(options.config));
    if (!registration.repositories.length) {
        console.log("No repositories. Add one with workforce-agent repo add <directory or URL>.");
        return;
    }
    const identified = await Repositories.identifyAll(registration.repositories, (message) => console.log(message));
    for (const checkout of identified) {
        const profiles = Object.keys(checkout.buildProfiles ?? {});
        console.log(`${checkout.repository}  ${checkout.path}${profiles.length ? `  build profiles: ${profiles.join(", ")}` : ""}`);
    }
}

/**
 * Stops serving a checkout, named by its directory or its repository. The
 * checkout itself is left on disk.
 */
export async function removeRepository(target: string, options: RepoOptions): Promise<void> {
    const config = RegistrationFile.path(options.config);
    const registration = await RegistrationFile.read(config);
    const path = await realpath(target).catch(() => undefined);
    const repository = Repositories.normalize(target);
    const identified = await Repositories.identifyAll(registration.repositories, () => undefined);
    const match = registration.repositories.find((checkout) => checkout.path === path || checkout.path === target) ??
        identified.find((checkout) => checkout.repository === repository);
    if (!match) {
        throw new Error(`${target} is not a registered repository.`);
    }
    await RegistrationFile.updateRepositories(config, (repositories) => repositories.filter((checkout) => checkout.path !== match.path));
    console.log(`Removed ${match.path}.`);
}

function looksLikeUrl(target: string): boolean {
    return target.includes("://") || /^[^@/\s]+@[^:/\s]+:/.test(target);
}
