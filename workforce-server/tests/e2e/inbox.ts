import WebSocket from "ws";
import { once } from "node:events";
import { buildWorkflow } from "workforce-core/workflow";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { BrokerManager, TaskExecutionDb, Configuration, FormSecretDb, InboxEntryDb, readPrivateFormValues } from "workforce-core";

export async function testInbox(org: string, jwt: string, outsider: string) {
    const base = Configuration.BaseUrl + "/orgs/" + org;
    const call = (path: string, data?: unknown, token = jwt) => fetch(base + path, {
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, method: data ? "POST" : "GET",
        body: data ? JSON.stringify(data) : undefined,
    });
    const draft = buildWorkflow({ name: "Channel desk", description: "Integration test", steps: [{ name: "Inspect", instruction: "Inspect the request." }] });
    draft.status = "active";
    draft.tools = [{ name: "Collaborate", type: "workforce-collaboration-tool", description: "Request information", orgId: org }];
    draft.tools.push({ name: "Development", type: "workforce-agent-tool", description: "Code on a registered machine", orgId: org });
    // Exercise message transport without dispatching paid inference in this test.
    for (const task of draft.tasks!) { task.triggers = []; }
    const raw = await call("/flows", draft);
    assert.equal(raw.status, 201, raw.status === 201 ? "" : await raw.text());
    const flow = await raw.json();
    const channel = flow.channels[0].id;
    const path = "/inbox/channels/" + channel;
    assert.equal((await call(path + "/messages", undefined, outsider)).status, 404);
    assert((await (await call("/inbox/channels")).json()).some((c: {id: string}) => c.id === channel));
    const requestId = randomUUID();
    const send = { text: "Native delivery test", requestId };
    const sent = await call(path + "/messages", send);
    assert.equal(sent.status, 202);
    const entry = await sent.json();
    assert.equal((await call(path + "/messages", send)).status, 200);
    for (let i = 0; i < 50; i++) {
        if ((await InboxEntryDb.findByPk(entry.id))?.status === "sent") break;
        await delay(100);
    }
    assert.equal((await InboxEntryDb.findByPk(entry.id))?.status, "sent");
    assert.equal((await call(path + "/messages", { ...send, replyTo: entry.id })).status, 409);
    const socket = new WebSocket(Configuration.BaseUrl.replace(/^http/, "ws") + "/" + org + "/" + channel + "/chat");
    const signal = AbortSignal.timeout(5000);
    try {
        await once(socket, "open", { signal });
        const auth = once(socket, "message", { signal });
        socket.send(JSON.stringify({ token: jwt }));
        assert(JSON.parse((await auth)[0].toString()).success);
        socket.send(JSON.stringify({ command: "message", senderId: "ignored", messageId: randomUUID(), text: "Ready", threadId: entry.id, timestamp: Date.now() }));
        for (let i = 0; i < 40 && !await InboxEntryDb.count({ where: { channelId: channel, text: "Ready" } }); i++) await delay(50);
        const incoming = await InboxEntryDb.findOne({ where: { channelId: channel, text: "Ready" } });
        assert.equal(incoming?.sender, JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString()).sub);
        const received = once(socket, "message", { signal });
        assert.equal((await call(path + "/messages", { text: "A reply", replyTo: entry.id })).status, 202);
        assert.equal(JSON.parse((await received)[0].toString()).text, "A reply");
    } finally { socket.terminate(); }
    const view = await call(path + "/cards", { kind: "workflow", flowId: flow.id });
    assert.equal(view.status, 201);
    assert.equal((await view.json()).state.workflow.channels[0].id, channel);
    const execution = await TaskExecutionDb.create({ orgId: org, taskId: flow.tasks[0].id, timestamp: Date.now(), users: [], status: "pending" });
    const toolId = flow.tools.find((t: { type: string }) => t.type === "workforce-collaboration-tool").id;
    const request = { toolId, requestId: randomUUID(), channelId: channel, channelThreadId: entry.id,
        taskExecutionId: execution.id, workerId: randomUUID(), timestamp: Date.now() };
    const development = flow.tools.find((t: { type: string }) => t.type === "workforce-agent-tool");
    const codingRequest = { ...request, toolId: development.id, requestId: randomUUID() };
    const handoff = await BrokerManager.toolBroker.execute({ ...codingRequest, toolCall: { name: "request_coding_task",
        call_id: randomUUID(), arguments: { prompt: "Add a unit test for empty input." } } });
    assert(handoff.success);
    const codingCard = JSON.parse(handoff.machine_message!);
    assert.equal(codingCard.state.kind, "coding");
    const resultPath = path + "/cards/" + codingCard.id + "/result";
    assert.equal((await call(resultPath, { result: "Done" }, outsider)).status, 404);
    assert.equal((await call(resultPath, { result: "Test added" })).status, 200);
    assert.equal((await call(resultPath, { result: "Test added" })).status, 200);
    assert.equal((await call(resultPath, { result: "Replacement" })).status, 409);
    const shared = await BrokerManager.toolBroker.execute({ ...codingRequest, requestId: randomUUID(), toolCall: {
        name: "read_coding_task", call_id: randomUUID(), arguments: { id: codingCard.id } } });
    assert.equal(JSON.parse(shared.machine_message!).state.result, "Test added");
    const result = await BrokerManager.toolBroker.execute({ ...request, toolCall: { name: "request_form", call_id: randomUUID(), arguments: {
        title: "Connect a service", fields: [
            { key: "project", label: "Project", type: "text", required: true },
            { key: "token", label: "API key", type: "secret", required: true },
            { key: "contact", label: "Contact", type: "text" },
        ] } } });
    assert(result.success);
    assert.equal(result.human_state?.type, "workforce-card");
    const card = JSON.parse(result.machine_message!);
    const submit = path + "/cards/" + card.id + "/submit";
    const canary = "private-test-" + randomUUID();
    const payload = { values: { project: "Example", token: canary, contact: canary }, privateFields: ["contact"] };
    assert.equal((await call(submit, payload, outsider)).status, 404);
    const success = await call(submit, payload);
    assert.equal(success.status, 200);
    assert(!JSON.stringify(await success.json()).includes(canary));
    assert.equal((await call(submit, payload)).status, 409);
    const publicCard = await (await call(path + "/cards/" + card.id)).json();
    assert.deepEqual(publicCard.state.answers, { project: "Example" });
    assert.deepEqual(publicCard.state.privateFields, ["token", "contact"]);
    assert(!JSON.stringify(await (await call(path + "/messages")).json()).includes(canary));
    assert(!(await FormSecretDb.findByPk(card.id))!.envelope.includes(canary));
    const { connectClient } = await import(new URL("../../../workforce-mcp/tests/client.mjs", import.meta.url).href);
    const mcp = await connectClient(Configuration.BaseUrl, org, jwt);
    try {
        const draftResult = await mcp.callTool({ name: "create_workflow_draft", arguments: {
            name: "MCP draft", description: "Inspect a request", steps: [{ name: "Review", instruction: "Review the request." }] } });
        assert(!draftResult.isError);
        const savedDraft = JSON.parse(draftResult.content[0].text);
        assert.equal(savedDraft.status, "inactive");
        const collision = await mcp.callTool({ name: "create_workflow_draft", arguments: {
            name: draft.name, description: "Conflicting name", steps: [{ name: "Review", instruction: "Review the request." }] } });
        assert(collision.isError);
        assert.match(collision.content[0].text, /409/);
        assert.equal((await (await call("/inbox/workflows/" + flow.id)).json()).status, "active");
        const workflowResult = await mcp.callTool({ name: "get_workflow", arguments: { flowId: savedDraft.id } });
        assert.equal(JSON.parse(workflowResult.content[0].text).tasks.length, 2);
        const receipt = await mcp.callTool({ name: "read_card", arguments: { channelId: channel, cardId: card.id } });
        assert(!receipt.isError);
        assert.deepEqual(JSON.parse(receipt.content[0].text).state.privateFields, ["token", "contact"]);
        assert(!JSON.stringify(receipt).includes(canary));
    } finally { await mcp.close(); }
    const state = await BrokerManager.toolBroker.getState({ taskExecutionId: execution.id, channelId: channel });
    assert(state);
    assert.equal((state.machineState?.card as { status: string }).status, "submitted");
    assert(!JSON.stringify(state).includes(canary));
    assert.deepEqual(await readPrivateFormValues(org, card.id), { token: canary, contact: canary });
    assert.equal(await readPrivateFormValues(randomUUID(), card.id), undefined);
}
