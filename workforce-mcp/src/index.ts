#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WorkforceAPIClient } from "workforce-api-client";
import { loadConfiguration, readAccessToken } from "./config.js";
import { registerTools } from "./tools.js";

const config = loadConfiguration(process.env);

WorkforceAPIClient.init({
    baseUrl: config.apiUrl.origin,
    basePath: config.apiUrl.pathname,
});

const server = new McpServer({
    name: "workforce",
    version: "0.1.0",
});

registerTools(server, config, async () => {
    WorkforceAPIClient.setAccessToken(await readAccessToken(process.env));
});

await server.connect(new StdioServerTransport());
