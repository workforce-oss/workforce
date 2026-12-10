// A stand-in agent harness that speaks the Agent Client Protocol over stdio.
// It appends what it was asked to FAKE_LOG as JSON lines.
import { appendFileSync } from "fs";
import { randomUUID } from "crypto";
import { Readable, Writable } from "stream";
import { agent, methods, ndJsonStream } from "@agentclientprotocol/sdk";

const record = (entry) => appendFileSync(process.env.FAKE_LOG, JSON.stringify(entry) + "\n");
const cancelled = new Set();
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const app = agent({ name: "fake-harness" })
    .onRequest(methods.agent.initialize, () => ({
        protocolVersion: 1,
        agentCapabilities: {
            loadSession: true,
            mcpCapabilities: {
                http: !process.env.FAKE_NO_HTTP,
            },
        },
    }))
    .onRequest(methods.agent.session.new, ({ params }) => {
        record({ method: "session/new", cwd: params.cwd, mcpServers: params.mcpServers, meta: params._meta ?? null });
        return { sessionId: `h-${randomUUID()}` };
    })
    .onRequest(methods.agent.session.load, async ({ params, client }) => {
        record({ method: "session/load", sessionId: params.sessionId, mcpServers: params.mcpServers, meta: params._meta ?? null });
        await client.notify(methods.client.session.update, {
            sessionId: params.sessionId,
            update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "replayed history" } },
        });
        return {};
    })
    .onNotification(methods.agent.session.cancel, ({ params }) => {
        cancelled.add(params.sessionId);
    })
    .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
        const text = params.prompt.map((block) => block.text).join("");
        record({ method: "session/prompt", sessionId: params.sessionId, text });
        const say = (chunk) => client.notify(methods.client.session.update, {
            sessionId: params.sessionId,
            update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: chunk } },
        });
        if (text === "slow") {
            cancelled.delete(params.sessionId);
            for (let i = 0; i < 500 && !cancelled.has(params.sessionId); i++) {
                await delay(10);
            }
            return { stopReason: cancelled.has(params.sessionId) ? "cancelled" : "end_turn" };
        }
        if (text === "ask") {
            const answer = await client.request(methods.client.session.requestPermission, {
                sessionId: params.sessionId,
                toolCall: { toolCallId: "t1", title: "Write file" },
                options: [
                    { optionId: "no", name: "Reject", kind: "reject_once" },
                    { optionId: "yes", name: "Allow", kind: "allow_once" },
                ],
            });
            record({ method: "permission", outcome: answer.outcome });
        }
        await client.notify(methods.client.session.update, {
            sessionId: params.sessionId,
            update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "workforce: lookup_order", status: "in_progress" },
        });
        await client.notify(methods.client.session.update, {
            sessionId: params.sessionId,
            update: { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" },
        });
        await say(`echo: ${text}`);
        return { stopReason: "end_turn" };
    });

app.connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
