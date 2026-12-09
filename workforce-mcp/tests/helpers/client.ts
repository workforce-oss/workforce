import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "url";

/**
 * Starts the built server over stdio, as an MCP client would.
 */
export async function connectClient(env: Record<string, string>): Promise<Client> {
    const client = new Client({
        name: "workforce-integration-test",
        version: "1",
    });
    await client.connect(new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL("../../dist/index.js", import.meta.url))],
        env,
    }));
    return client;
}

export function resultJson<T>(result: Awaited<ReturnType<Client["callTool"]>>): T {
    const content = result.content as { type: string; text: string }[];
    return JSON.parse(content[0].text) as T;
}
