// Stands in for codex-acp on the owner's machine. Each prompt connects to the
// Workforce MCP server that CODEX_CONFIG defines, as Codex would, and does the
// personal workflow: the coordinator calls its step and then completes; the
// step completes with a summary.
import { randomUUID } from "crypto";
import { Readable, Writable } from "stream";
import { agent, methods, ndJsonStream } from "@agentclientprotocol/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const server = JSON.parse(process.env.CODEX_CONFIG).mcp_servers.workforce;

async function workforce() {
    const client = new Client({ name: "fake-codex", version: "0.0.1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.http_headers } }));
    return client;
}

const app = agent({ name: "fake-codex-acp" })
    .onRequest(methods.agent.initialize, () => ({
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } },
    }))
    .onRequest(methods.agent.session.new, () => ({ sessionId: randomUUID() }))
    .onRequest(methods.agent.session.load, () => ({}))
    .onRequest(methods.agent.session.prompt, async ({ params, client: editor }) => {
        const mcp = await workforce();
        try {
            const { tools } = await mcp.listTools();
            if (tools.some((tool) => tool.name === "draft")) {
                const step = await mcp.callTool({ name: "draft", arguments: { brief: "sample notes" } });
                if (!JSON.stringify(step.content).includes("child result")) {
                    throw new Error(`unexpected step result ${JSON.stringify(step.content)}`);
                }
                await mcp.callTool({ name: "complete_task", arguments: { final_message_workflow_chat: { message: "Workflow finished" } } });
            } else {
                await mcp.callTool({ name: "complete_task", arguments: { provide_summary: { summary: "child result" }, final_message_workflow_chat: { message: "Drafted" } } });
            }
        } finally {
            await mcp.close();
        }
        await editor.notify(methods.client.session.update, {
            sessionId: params.sessionId,
            update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } },
        });
        return { stopReason: "end_turn" };
    });

app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
