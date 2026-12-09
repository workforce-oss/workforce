import { readFile } from "fs/promises";
import { z } from "zod";

const loopbackHosts = ["localhost", "127.0.0.1", "[::1]"];

export interface McpConfiguration {
    apiUrl: URL;
    orgId: string;
    excelsiorUrl: URL;
}

/**
 * Reads the server's configuration from the environment and fails fast when it is unsafe or incomplete.
 */
export function loadConfiguration(env: NodeJS.ProcessEnv): McpConfiguration {
    const apiUrl = new URL(env.WORKFORCE_API_URL ?? "http://localhost:8084/workforce-api/");
    const loopback = apiUrl.protocol === "http:" && loopbackHosts.includes(apiUrl.hostname);
    if (apiUrl.protocol !== "https:" && !loopback) {
        throw new Error("Use HTTPS or a loopback Workforce API URL.");
    }
    const orgId = z.string().uuid().parse(env.WORKFORCE_ORG_ID);
    if (!env.WORKFORCE_TOKEN_FILE && !env.WORKFORCE_ACCESS_TOKEN) {
        throw new Error("Configure the Workforce access token or token file.");
    }
    const excelsiorUrl = new URL(env.WORKFORCE_EXCELSIOR_URL ?? "/excelsior/", apiUrl);
    return {
        apiUrl,
        orgId,
        excelsiorUrl,
    };
}

/**
 * The token file is re-read on every call so a renewed token takes effect without a restart.
 */
export async function readAccessToken(env: NodeJS.ProcessEnv): Promise<string> {
    if (env.WORKFORCE_TOKEN_FILE) {
        const token = await readFile(env.WORKFORCE_TOKEN_FILE, "utf8");
        return token.trim();
    }
    return env.WORKFORCE_ACCESS_TOKEN ?? "";
}
