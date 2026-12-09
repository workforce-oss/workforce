import { randomUUID } from "crypto";
import { link, lstat, mkdir, open, readFile, stat, unlink } from "fs/promises";
import { homedir } from "os";
import { dirname, join, resolve } from "path";
import { BuildProfile } from "./verified_job.js";

const loopbackHosts = ["localhost", "127.0.0.1", "[::1]"];

/**
 * A machine registration, stored in a 0600 JSON file.
 */
export interface Registration {
    server: string;
    workspace: string;
    id: string;
    token: string;
    buildProfiles?: Record<string, BuildProfile>;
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
        const registration = JSON.parse(await readFile(path, "utf8")) as Partial<Registration>;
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
            buildProfiles: registration.buildProfiles ?? {},
        };
    }

    /**
     * Writes a new registration without replacing an existing one. The token
     * is obtained only after the private file is open, and the complete file
     * is published with a hard link so no reader sees a partial credential.
     */
    static async create(path: string, obtain: () => Promise<Omit<Registration, "buildProfiles">>): Promise<Registration> {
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
