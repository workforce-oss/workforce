#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { buildWorkflow } from "workforce-core/workflow";

const api = new URL(process.env.WORKFORCE_API_URL || "http://localhost:8084/workforce-api/");
if (api.protocol !== "https:" && !(api.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(api.hostname))) {
    throw new Error("Use HTTPS or a loopback Workforce API URL.");
}
const org = z.string().uuid().parse(process.env.WORKFORCE_ORG_ID);
if (!process.env.WORKFORCE_TOKEN_FILE && !process.env.WORKFORCE_ACCESS_TOKEN) throw new Error("Configure the Workforce access token or token file.");
const orgRoot = api.href.replace(/\/$/, "") + "/orgs/" + org;
const ui = new URL(process.env.WORKFORCE_EXCELSIOR_URL || "/excelsior/", api);
const id = z.string().uuid();
const server = new McpServer({ name: "workforce", version: "0.1.0" });

async function request(path, body, root = orgRoot + "/inbox") {
    const token = process.env.WORKFORCE_TOKEN_FILE ? (await readFile(process.env.WORKFORCE_TOKEN_FILE, "utf8")).trim() : process.env.WORKFORCE_ACCESS_TOKEN;
    const response = await fetch(root + path, { method: body ? "POST" : "GET", redirect: "error",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error("Workforce API returned HTTP " + response.status);
    return response.json();
}
function tool(name, description, inputSchema, run, readOnlyHint = true) {
    server.registerTool(name, { description, inputSchema, annotations: { readOnlyHint } }, async args => {
        try {
            const result = await run(args);
            return { content: [{ type: "text", text: JSON.stringify(result) }] };
        } catch (error) {
            const message = /^Workforce API returned HTTP \d+$/.test(error.message) ? error.message : "Workforce request failed.";
            return { isError: true, content: [{ type: "text", text: message }] };
        }
    });
}
const channels = "/channels/";
tool("list_channels", "List accessible Workforce channels and their workflows.", {}, () => request("/channels"));
tool("list_workflows", "List workflows in the configured organization.", {}, () => request("/workflows"));
tool("create_workflow_draft", "Create an inactive workflow with a native channel and ordered tasks in the configured organization.", {
    name: z.string().min(1).max(255), description: z.string().min(1).max(2048),
    steps: z.array(z.object({ name: z.string().min(1).max(255), instruction: z.string().min(1).max(2048) })).min(1).max(64)
}, async outline => {
    const flow = await request("/flows?createOnly=true", buildWorkflow(outline, org), orgRoot);
    return { id: flow.id, name: flow.name, status: flow.status };
}, false);
tool("get_workflow", "Read a workflow's tasks, channels and connections.", { flowId: id }, ({ flowId }) => request("/workflows/" + flowId));
tool("get_messages", "Read a channel timeline. Pass the returned before cursor for older entries.", {
    channelId: id, before: z.string().max(120).optional()
}, ({ channelId, before }) => request(channels + channelId + "/messages" + (before ? "?before=" + encodeURIComponent(before) : "")));
tool("get_provider_history", "Import a page of Slack or Discord history. Use parent for replies or cursor for the next page.", {
    channelId: id, parent: id.optional(), cursor: z.string().max(1024).optional()
}, ({ channelId, ...options }) => request(channels + channelId + "/provider-history?" + new URLSearchParams(options)), false);
tool("send_message", "Send text through a Workforce channel. Use replyTo for an existing thread. Reuse requestId on retry.", {
    channelId: id, text: z.string().min(1).max(12000), replyTo: id.optional(), requestId: id.optional()
}, ({ channelId, ...args }) => request(channels + channelId + "/messages", { ...args, requestId: args.requestId || randomUUID() }), false);
async function openCard(channelId, body) {
    const card = await request(channels + channelId + "/cards", body);
    const link = new URL(ui);
    link.searchParams.set("orgId", org);
    link.searchParams.set("channelId", channelId);
    link.searchParams.set("card", card.id);
    return { card, url: link.href };
}
tool("show_workflow", "Share a workflow diagram and machine-readable state in an Excelsior channel.", {
    channelId: id, flowId: id, threadId: z.string().max(160).optional()
}, ({ channelId, ...args }) => openCard(channelId, { kind: "workflow", ...args }), false);
tool("request_form", "Open a form in Excelsior. Supply field definitions only. Direct the human to the returned URL to enter values. Use secret fields for confidential data.", {
    channelId: id, title: z.string().min(1).max(160), threadId: z.string().max(160).optional(),
    fields: z.array(z.object({ key: z.string().max(48), label: z.string().max(160), type: z.enum(["text", "number", "select", "secret"]),
        required: z.boolean().optional(), options: z.array(z.string().max(160)).max(50).optional() }).strict()).min(1).max(32)
}, ({ channelId, ...args }) => openCard(channelId, { kind: "form", ...args }), false);
tool("read_card", "Read the workflow view or the form's public answers and private-field receipt.", {
    channelId: id, cardId: id
}, ({ channelId, cardId }) => request(channels + channelId + "/cards/" + cardId));
await server.connect(new StdioServerTransport());
