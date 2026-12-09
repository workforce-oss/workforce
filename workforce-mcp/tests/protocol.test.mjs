import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { connectClient } from "./client.mjs";

test("a real stdio client lists tools, opens an out-of-band form and reads the public receipt", async () => {
    const channelId = randomUUID(), cardId = randomUUID(), org = randomUUID();
    const routes = [];
    const http = createServer(async (req, res) => {
        assert.equal(req.headers.authorization, "Bearer test-only");
        let body = "";
        for await (const chunk of req) body += chunk;
        routes.push({ url: req.url, body });
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(req.method === "POST" ? { id: cardId } : { id: cardId, state: { privateFields: ["token"] } }));
    });
    await new Promise(resolve => http.listen(0, "127.0.0.1", resolve));
    let client;
    try {
        client = await connectClient("http://127.0.0.1:" + http.address().port + "/workforce-api", org, "test-only");
        const tools = (await client.listTools()).tools;
        assert.equal(tools.length, 10);
        assert(!tools.some(t => /submit|credential|secret_value/.test(t.name)));
        const result = await client.callTool({ name: "request_form", arguments: { channelId, title: "Connect",
            fields: [{ key: "token", label: "Access token", type: "secret" }] } });
        assert(!result.isError);
        const link = new URL(JSON.parse(result.content[0].text).url);
        assert.equal(link.searchParams.get("card"), cardId);
        const got = await client.callTool({ name: "read_card", arguments: { channelId, cardId } });
        assert.deepEqual(JSON.parse(got.content[0].text).state.privateFields, ["token"]);
        assert.equal(routes[0].url, "/workforce-api/orgs/" + org + "/inbox/channels/" + channelId + "/cards");
        const draft = await client.callTool({ name: "create_workflow_draft", arguments: {
            name: "Review", description: "Process a request", steps: [{ name: "Read", instruction: "Summarize the request." }] } });
        assert(!draft.isError);
        assert.equal(routes[2].url, "/workforce-api/orgs/" + org + "/flows?createOnly=true");
        assert.equal(JSON.parse(routes[2].body).status, "inactive");
        assert.equal(JSON.parse(routes[2].body).tasks.length, 2);
        assert.equal(routes.length, 3);
    } finally { await client?.close(); await new Promise(resolve => http.close(resolve)); }
});
