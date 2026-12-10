import { randomUUID } from "crypto";
import { link, lstat, mkdir, open, readFile, rename, stat, unlink } from "fs/promises";
import { homedir } from "os";
import { dirname, join, resolve } from "path";
import { Repositories, RepositoryCheckout } from "./repositories.js";
import { BuildProfile } from "./verified_job.js";

const loopbackHosts = ["localhost", "127.0.0.1", "[::1]"];

/**
 * A machine registration, stored in a 0600 JSON file.
 */
export interface Registration {
    server: string;
    // The home directory: terminals, and sessions of tasks that don't work on a repository, start here.
    workspace: string;
    id: string;
    token: string;
    repositories: RepositoryCheckout[];
}

export class RegistrationFile {
    static path(config?: string): string {
        return resolve(config ?? join(homedir(), ".workforce-agent", "config.json"));
    }

    /**
     * Normalizes the API URL. Device tokens travel only over HTTPS, or HTTP
     * to this machine.
     */
    static serverUrl(input: string): string {
        const url = new URL(input);
        const loopback = loopbackHosts.includes(url.hostname);
        const secure = url.protocol === "https:" || (loopback && url.protocol === "http:");
        if (url.username || url.password || url.search || url.hash || !secure) {
            throw new Error("Use an HTTPS API URL or HTTP on localhost.");
        }
        return url.href.replace(/\/$/, "");
    }

    static async read(path: string): Promise<Registration> {
        const registration = JSON.parse(await readFile(path, "utf8")) as Partial<Registration> & { buildProfiles?: Record<string, BuildProfile> };
        const { server, workspace, id, token } = registration;
        if (typeof server !== "string" || typeof workspace !== "string" || typeof id !== "string" || typeof token !== "string" || !token) {
            throw new Error("Invalid registration. Pair again in Excelsior.");
        }
        if (!(await stat(workspace)).isDirectory()) {
            throw new Error("The registered workspace is missing.");
        }
        return {
            server: this.serverUrl(server),
            workspace,
            id,
            token,
            repositories: await this.repositories(registration),
        };
    }

    /*
     * A registration from before machines served several repositories names
     * one workspace, with its build profiles. A Git checkout there becomes
     * the machine's one repository.
     */
    private static async repositories(registration: { workspace?: string, repositories?: unknown, buildProfiles?: Record<string, BuildProfile> }): Promise<RepositoryCheckout[]> {
        if (registration.repositories === undefined) {
            const { workspace } = registration;
            const checkout = workspace ? await Repositories.identify(workspace).then(() => true, () => false) : false;
            return checkout ? [{ path: workspace!, buildProfiles: registration.buildProfiles ?? {} }] : [];
        }
        if (!Array.isArray(registration.repositories)) {
            throw new Error("Invalid registration repositories.");
        }
        return registration.repositories.map((checkout: Partial<RepositoryCheckout>) => {
            if (!checkout || typeof checkout.path !== "string" || (checkout.buildProfiles !== undefined && (typeof checkout.buildProfiles !== "object" || checkout.buildProfiles === null))) {
                throw new Error("Invalid registration repositories.");
            }
            return {
                path: checkout.path,
                buildProfiles: checkout.buildProfiles ?? {},
            };
        });
    }

    /**
     * Changes the registration's repositories. The file is replaced whole, so
     * a running agent never reads a partial credential.
     */
    static async updateRepositories(path: string, change: (repositories: RepositoryCheckout[]) => RepositoryCheckout[]): Promise<Registration> {
        const stored = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
        const current = await this.read(path);
        const { buildProfiles: _legacy, ...rest } = stored;
        const updated = {
            ...rest,
            repositories: change(current.repositories),
        };
        const temporary = `${path}.${randomUUID()}.tmp`;
        const file = await open(temporary, "wx", 0o600);
        try {
            await file.writeFile(`${JSON.stringify(updated)}\n`);
            await file.sync();
        } finally {
            await file.close();
        }
        try {
            await rename(temporary, path);
        } catch (error) {
            await unlink(temporary).catch(() => undefined);
            throw error;
        }
        return this.read(path);
    }

    /**
     * Writes a new registration without replacing an existing one. The token
     * is obtained only after the private file is open, and the complete file
     * is published with a hard link so no reader sees a partial credential.
     */
    static async create(path: string, obtain: () => Promise<Registration>): Promise<Registration> {
        await mkdir(dirname(path), {
            recursive: true,
            mode: 0o700,
        });
        const existing = await lstat(path).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") {
                throw error;
            }
            return undefined;
        });
        if (existing) {
            throw new Error("Registration file already exists. Use --config for another registration.");
        }
        const temporary = `${path}.${randomUUID()}.tmp`;
        const file = await open(temporary, "wx", 0o600);
        try {
            const registration = await obtain();
            await file.writeFile(`${JSON.stringify(registration)}\n`);
            await file.sync();
            // Publish the complete credential without replacing a concurrent registration.
            await link(temporary, path);
            return registration;
        } finally {
            await file.close();
            await unlink(temporary);
        }
    }
}
