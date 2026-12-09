import WebSocket from "ws";
import { once } from "node:events";
import { buildWorkflow } from "workforce-core/workflow";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { BrokerManager, ChannelMessageDb, ChannelSessionDb, CodingAgentDb, TaskExecutionUserDb, tokenDigest, TaskExecutionDb, Configuration, FormSecretDb, InboxEntryDb, readPrivateFormValues } from "workforce-core";

export async function testInbox(org: string, jwt: string, outsider: string) {
    const base = Configuration.BaseUrl + "/orgs/" + org;
    const call = (path: string, data?: unknown, token = jwt) => fetch(base + path, {
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, method: data ? "POST" : "GET",
        body: data ? JSON.stringify(data) : undefined,
    });
    const draft = buildWorkflow({ name: "Channel desk", description: "Integration test", steps: [{ name: "Inspect", instruction: "Inspect the request." }] });
    draft.status = "active";
    draft.tools = [{ name: "Collaborate", type: "workforce-collaboration-tool", description: "Request information", orgId: org }];
    draft.tools.push({ name: "Development", type: "workforce-agent-tool", description: "Code on a registered machine", variables: {build_profile: "verified"}, orgId: org });
    draft.tools.push({ name: "Manage test workflows", type: "workflow-management-tool", description: "Manage workflows", orgId: org });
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
    const owner = JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString()).sub;
    const connection = randomUUID(), runId = randomUUID();
    const deviceToken = Buffer.from(randomUUID()).toString("base64url").slice(0,43);
    const device = await CodingAgentDb.create({ name: "Automatic test runner", orgId: org, ownerId: owner,
        digest: tokenDigest(deviceToken), connection, pairingExpires: null });
    await TaskExecutionUserDb.create({ userId: owner, taskExecutionId: execution.id });
    const threads = await (await call(path + "/threads")).json();
    assert(threads.some((thread: {id: string; title: string}) => thread.id === entry.id && thread.title === send.text));
    assert.equal((await call(path + "/threads", undefined, outsider)).status, 404);
    const history = await (await call(path + "/messages?threadId=" + entry.id)).json();
    assert(history.items.length > 0 && history.items.every((item: {threadId: string}) => item.threadId === entry.id));
    const manager = flow.tools.find((t: {type: string}) => t.type === "workflow-management-tool");
    const manage = (name: string, args: Record<string, unknown> = {}) => BrokerManager.toolBroker.execute({
        ...request, toolId: manager.id, requestId: randomUUID(), toolCall: {name, call_id: randomUUID(), arguments: args} });
    const priorFlow = process.env.WORKFORCE_MANAGEMENT_FLOW_ID, priorOwner = process.env.WORKFORCE_PERSONAL_USER_ID;
    try {
        process.env.WORKFORCE_MANAGEMENT_FLOW_ID = flow.id;
        process.env.WORKFORCE_PERSONAL_USER_ID = randomUUID();
        assert.equal((await manage("list_workflows")).success, false);
        process.env.WORKFORCE_PERSONAL_USER_ID = owner;
        await execution.update({inputs: JSON.stringify({message: send.text, channelMessageData: JSON.stringify({threadId: entry.id})})});
        await ChannelSessionDb.findOrCreate({where: {taskExecutionId: execution.id}, defaults: {channelId: channel, taskExecutionId: execution.id, status: "started"}});
        await ChannelMessageDb.create({channelId: channel, taskExecutionId: execution.id, status: "awaiting-response",
            request: JSON.stringify({message: "Earlier workflow answer", messageId: randomUUID(), senderId: request.workerId})});
        const context = await manage("read_management_thread");
        assert(context.success && JSON.parse(context.machine_message!).some((m: {role: string; text: string}) => m.role === "assistant" && m.text === "Earlier workflow answer"));
        assert.equal(context.human_state, undefined);
        const outline = { name: "Management draft test", description: "Review a request", steps: [{name:"Review", instruction:"Review the brief."}] };
        const created = await manage("create_workflow_draft", outline);
        assert(created.success, created.machine_message);
        const saved = JSON.parse(created.machine_message!);
        assert.equal(saved.status, "inactive");
        assert.equal(created.human_state?.type, "workforce-workflow");
        const selected = new URL(created.human_state!.directUrl!, "http://localhost");
        assert.equal(selected.searchParams.get("workflowId"), saved.id);
        assert.equal(selected.searchParams.get("orgId"), org);
        assert.equal(selected.searchParams.get("channelId"), channel);
        assert.equal((await manage("create_workflow_draft", outline)).success, false);
        for (const status of ["active", "inactive"]) {
            assert.equal((await manage("set_workflow_status", {id: saved.id, status})).success, true);
            const inspected = await manage("inspect_workflow", {id: saved.id});
            assert.deepEqual(inspected.human_state, created.human_state);
            assert.equal(JSON.parse(inspected.machine_message!).status, status);
        }
        const list = await manage("list_workflows");
        assert.equal(list.human_state?.type, "workforce-workflow");
        assert(!new URL(list.human_state!.directUrl!, "http://localhost").searchParams.has("workflowId"));
        assert(JSON.parse(list.machine_message!).some((f: {id: string}) => f.id === saved.id));
    } finally {
        if (priorFlow === undefined) delete process.env.WORKFORCE_MANAGEMENT_FLOW_ID; else process.env.WORKFORCE_MANAGEMENT_FLOW_ID = priorFlow;
        if (priorOwner === undefined) delete process.env.WORKFORCE_PERSONAL_USER_ID; else process.env.WORKFORCE_PERSONAL_USER_ID = priorOwner;
    }
    const automatic = BrokerManager.toolBroker.execute({ ...codingRequest, requestId: randomUUID(), toolCall: {
        name: "run_coding_task", call_id: randomUUID(), arguments: { prompt: "Verify the checkout" } } });
    const post = (action: string, extra: object = {}, token = deviceToken) => fetch(Configuration.BaseUrl + "/coding-agent/jobs/" + action, {
        method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ flowId: flow.id, connection, runId, provider: "codex", consoleVersion: 1, workspace: "/checkout", ...extra }) });
    try {
        assert.equal((await post("claim", {}, "unregistered")).status, 401);
        assert.deepEqual(await (await post("claim", {flowId: randomUUID()})).json(), {});
        const defaults = {agentId: device.id, provider: "claude", models: {claude:"sonnet", codex:"test-codex"}};
        assert.equal((await call("/coding-agents/defaults", {...defaults, agentId: randomUUID()})).status, 404);
        assert.equal((await call("/coding-agents/defaults", defaults)).status, 200);
        assert.deepEqual(await (await call("/coding-agents/defaults")).json(), defaults);
        assert.equal((await call("/coding-agents/defaults", {...defaults, models:{codex:"--invalid"}})).status, 400);
        await call("/coding-agents/defaults", {agentId:device.id, provider:"claude"});
        assert.deepEqual(await (await call("/coding-agents/defaults")).json(), defaults);
        assert.deepEqual(await (await post("claim", {consoleVersion: 0})).json(), {});
        assert.deepEqual(await (await post("claim", {buildProfiles:["verified"]})).json(), {});
        let job;
        for (let i = 0; i < 50 && !job?.id; i++) { job = await (await post("claim", {modelSelection:true, buildProfiles:["verified"]})).json(); if (!job.id) await delay(100); }
        assert.equal(job.buildProfile, "verified");
        assert.equal(job.prompt, "Verify the checkout");
        assert.deepEqual(await (await post("claim")).json(), job);
        assert.equal(job.provider, "claude");
        assert.equal(job.model, "sonnet");
        const outputPath = path + "/cards/" + job.id + "/activity";
        const activity = {output: "$ pwd\n/checkout", sequence: 2};
        assert.equal((await post("progress", {id: job.id, runId: randomUUID(), activity})).status, 404);
        assert.equal((await post("progress", {id: job.id, activity})).status, 200);
        await post("progress", {id: job.id, activity: {sequence: 1, output: "stale"}});
        assert.equal((await (await call(outputPath)).json()).output, activity.output);
        assert.equal((await call(outputPath, undefined, outsider)).status, 404);
        assert(!JSON.stringify(await (await call(path + "/cards/" + job.id)).json()).includes(activity.output));
        const verification = {branch:"v2", base:"a".repeat(40), commit:"b".repeat(40), files:["README.md"], build:"npm run build"};
        const outcome = { id: job.id, activity: {sequence: 3, output: "Finished"}, result: "Checkout verified", failed: false };
        assert.equal((await post("finish", outcome)).status, 400);
        assert.equal((await post("finish", { ...outcome, runId: randomUUID() })).status, 404);
        assert.equal((await post("finish", {...outcome, verification})).status, 200);
        assert.equal((await post("finish", {...outcome, verification})).status, 200);
        assert.equal((await post("finish", { ...outcome, result: "different" })).status, 409);
        assert.equal((await (await call(outputPath)).json()).output, "Finished");
        const done = await automatic;
        assert.equal(done.success, true);
        assert.deepEqual(JSON.parse(done.machine_message!).state.verification, verification);
        assert.equal(JSON.parse(done.machine_message!).state.result, outcome.result);
        const override = BrokerManager.toolBroker.execute({...codingRequest, requestId:randomUUID(), toolCall:{
            name:"run_coding_task", call_id:randomUUID(), arguments:{prompt:"Use a specific model", provider:"codex", model:"custom-model"}}});
        let next;
        for (let i=0; i<50 && !next?.id; i++) {
            next = await (await post("claim", {modelSelection:true, buildProfiles:["verified"]})).json();
            if (!next.id) await delay(100);
        }
        assert.equal(next.provider, "codex");
        assert.equal(next.model, "custom-model");
        assert.equal((await post("finish", {id:next.id, result:"Test finished", failed:true})).status, 200);
        assert.equal(JSON.parse((await override).machine_message!).state.model, "custom-model");
    } finally { await device.destroy(); }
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
