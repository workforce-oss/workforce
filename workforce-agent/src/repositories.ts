import { execFile } from "child_process";
import { realpath } from "fs/promises";
import { promisify } from "util";
import { CodingAgentRepository } from "workforce-core/model";
import { BuildProfile } from "./verified_job.js";

const execute = promisify(execFile);
const MAX_URL_LENGTH = 2048;
const segment = /^[A-Za-z0-9._~-]+$/;
const host = /^[A-Za-z0-9.-]+$/;
// git@host:owner/repo, without a scheme.
const scpLike = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/)(.+)$/;
const schemes = ["https:", "http:", "ssh:", "git:"];

/**
 * A checkout this machine serves, as stored in the registration file.
 */
export interface RepositoryCheckout {
    path: string;
    buildProfiles?: Record<string, BuildProfile>;
}

/**
 * A checkout with the repository its origin names.
 */
export interface IdentifiedCheckout extends RepositoryCheckout {
    repository: string;
}

/**
 * Repositories are known by their origin URL, normalized to host/owner/repo,
 * so a checkout can't claim to be a repository it isn't. Workforce
 * normalizes a coding tool's repository the same way
 * (CodingAgentHelper.normalizeRepository).
 */
export class Repositories {
    static normalize(url: unknown): string | undefined {
        if (typeof url !== "string") {
            return undefined;
        }
        const text = url.trim();
        if (!text || text.length > MAX_URL_LENGTH) {
            return undefined;
        }
        let hostname: string;
        let path: string;
        const scp = scpLike.exec(text);
        if (text.includes("://")) {
            let parsed: URL;
            try {
                parsed = new URL(text);
            } catch {
                return undefined;
            }
            if (!schemes.includes(parsed.protocol) || parsed.search || parsed.hash) {
                return undefined;
            }
            hostname = parsed.hostname;
            path = decodeURIComponent(parsed.pathname);
        } else if (scp) {
            hostname = scp[1];
            path = scp[2];
        } else {
            const slash = text.indexOf("/");
            if (slash < 0) {
                return undefined;
            }
            hostname = text.slice(0, slash);
            path = text.slice(slash + 1);
        }
        const segments = path.replace(/\/+$/, "").replace(/\.git$/, "").split("/").filter((part) => part !== "");
        if (!host.test(hostname) || segments.length < 2 || segments.some((part) => !segment.test(part) || part === "." || part === "..")) {
            return undefined;
        }
        return [hostname.toLowerCase(), ...segments].join("/");
    }

    /**
     * The repository a checkout's origin names. The path must be the root of
     * its checkout.
     */
    static async identify(path: string): Promise<string> {
        const directory = await realpath(path);
        const { stdout: root } = await execute("git", ["-C", directory, "rev-parse", "--show-toplevel"]);
        if (await realpath(root.trim()) !== directory) {
            throw new Error(`${path} is not the root of a Git checkout.`);
        }
        // The configured URL, not get-url's: URL rewrites change how Git reaches a repository, not which one it is.
        const { stdout: origin } = await execute("git", ["-C", directory, "config", "--get", "remote.origin.url"]).catch(() => {
            throw new Error(`${path} has no origin remote.`);
        });
        const repository = this.normalize(origin);
        if (!repository) {
            throw new Error(`${path} has an origin Workforce can't read: use an HTTPS or SSH URL.`);
        }
        return repository;
    }

    /**
     * Identifies each checkout. A checkout that is missing or whose origin
     * can't be read is left out and reported, so one moved checkout doesn't
     * stop the others.
     */
    static async identifyAll(checkouts: RepositoryCheckout[], warn: (message: string) => void): Promise<IdentifiedCheckout[]> {
        const identified: IdentifiedCheckout[] = [];
        for (const checkout of checkouts) {
            try {
                const repository = await this.identify(checkout.path);
                if (identified.some((other) => other.repository === repository)) {
                    warn(`Skipping ${checkout.path}: another checkout of ${repository} is registered.`);
                    continue;
                }
                identified.push({ ...checkout, repository });
            } catch (error) {
                warn(`Skipping ${checkout.path}: ${(error as Error).message}`);
            }
        }
        return identified;
    }

    // What the machine tells Workforce: names and build profile names, never paths.
    static report(checkouts: IdentifiedCheckout[]): CodingAgentRepository[] {
        return checkouts.map((checkout) => ({
            repository: checkout.repository,
            buildProfiles: Object.keys(checkout.buildProfiles ?? {}),
        }));
    }
}
