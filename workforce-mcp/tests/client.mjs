import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export async function connectClient(api, org, token) {
    const client = new Client({ name: "workforce-integration-test", version: "1" });
    await client.connect(new StdioClientTransport({ command: process.execPath,
        args: [fileURLToPath(new URL("../server.mjs", import.meta.url))], env: {
            WORKFORCE_API_URL: api, WORKFORCE_ORG_ID: org, WORKFORCE_ACCESS_TOKEN: token,
        } }));
    return client;
}
