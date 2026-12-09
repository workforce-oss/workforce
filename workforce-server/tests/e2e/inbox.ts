import { expect } from "chai";
import { randomUUID } from "crypto";
import { once } from "events";
import WebSocket from "ws";
import { BrokerManager, CodingAgentDb, Configuration, FlowConfig, SecretReferenceHelper, TaskExecutionDb, TaskExecutionUserDb } from "workforce-core";
import { Form, InboxMessage } from "workforce-core/model";
import { buildWorkflow } from "workforce-core/workflow";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
    let value = await read();
    for (let i = 0; i < 50 && !done(value); i++) {
        await delay(100);
        value = await read();
    }
    return value;
}

function subject(jwt: string): string {
    return JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString()).sub as string;
}

/**
 * Exercises the channel inbox, forms and coding runs through the mounted
 * routes, the engine's brokers and a native chat socket.
 */
export async function testInbox(orgId: string, jwt: string, outsider: string): Promise<void> {
    const call = (path: string, init: { method?: string; body?: unknown; token?: string } = {}) => fetch(`${Configuration.BaseUrl}/orgs/${orgId}${path}`, {
        method: init.method ?? (init.body ? "POST" : "GET"),
        headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${init.token ?? jwt}`,
        },
        body: init.body ? JSON.stringify(init.body) : undefined,
    });

    const draft = buildWorkflow({ name: "Channel desk", description: "Integration test", steps: [{ name: "Inspect", instruction: "Inspect the request." }] });
    draft.status = "active";
    draft.tools = [
        { name: "Collaborate", type: "workforce-collaboration-tool", description: "Request information", orgId },
        { name: "Development", type: "workforce-agent-tool", description: "Code on a registered machine", variables: { build_profile: "verified" }, orgId },
    ];
    // Exercise transport without dispatching inference in this test.
    for (const task of draft.tasks!) {
        task.triggers = [];
    }
    const created = await call("/flows", { body: draft });
    expect(created.status).to.equal(201);
    const flow = await created.json() as FlowConfig;
    const channelId = flow.channels![0].id!;
    const inbox = `/flows/${flow.id}/channels/${channelId}/inbox`;

    // Messages
    expect((await call(inbox, { token: outsider })).status).to.equal(404);
    const send = { id: randomUUID(), text: "Native delivery test" };
    const sent = await call(inbox, { body: send });
    expect(sent.status).to.equal(201);
    const message = await sent.json() as InboxMessage;
    expect((await call(inbox, { body: send })).status).to.equal(200);
    const delivered = await until(async () => (await (await call(`${inbox}/${message.id}`)).json()) as InboxMessage, (m) => m.status === "sent");
    expect(delivered.status).to.equal("sent");
    expect(delivered.threadId).to.equal(message.id);

    // Native chat: the socket's user speaks as their token's subject, and inbox replies reach the socket.
    const socket = new WebSocket(`${Configuration.BaseUrl.replace(/^http/, "ws")}/${orgId}/${channelId}/chat`);
    const signal = AbortSignal.timeout(5000);
    try {
        await once(socket, "open", { signal });
        const authed = once(socket, "message", { signal });
        socket.send(JSON.stringify({ token: jwt }));
        expect(JSON.parse(((await authed)[0] as Buffer).toString()).success).to.equal(true);
        socket.send(JSON.stringify({ command: "message", senderId: "untrusted", messageId: randomUUID(), text: "Ready", threadId: message.id, timestamp: Date.now() }));
        const recorded = await until(async () => (await (await call(`${inbox}?threadId=${message.id}`)).json()) as InboxMessage[], (messages) => messages.some((m) => m.text === "Ready"));
        expect(recorded.find((m) => m.text === "Ready")?.senderId).to.equal(subject(jwt));

        const received = once(socket, "message", { signal });
        expect((await call(inbox, { body: { text: "A reply", replyTo: message.id } })).status).to.equal(201);
        expect(JSON.parse(((await received)[0] as Buffer).toString()).text).to.equal("A reply");
    } finally {
        socket.terminate();
    }
    const threads = await (await call(`${inbox}/threads`)).json() as { id: string; title: string }[];
    expect(threads.some((thread) => thread.id === message.id && thread.title === send.text)).to.equal(true);

    const shared = await call(inbox, { body: { card: { type: "workflow", flowId: flow.id } } });
    expect(shared.status).to.equal(201);
    expect(((await shared.json()) as InboxMessage).card).to.deep.equal({ type: "workflow", flowId: flow.id });

    // Tools run as part of a task owned by the signed-in user.
    const owner = subject(jwt);
    const execution = await TaskExecutionDb.create({ id: randomUUID(), orgId, taskId: flow.tasks![0].id!, timestamp: Date.now(), status: "in-progress", users: [] });
    await TaskExecutionUserDb.create({ taskExecutionId: execution.id, userId: owner });
    const tool = (type: string) => flow.tools!.find((candidate) => candidate.type === type)!.id!;
    const execute = (type: string, name: string, args: Record<string, unknown>) => BrokerManager.toolBroker.execute({
        toolId: tool(type),
        requestId: randomUUID(),
        channelId,
        channelThreadId: message.id,
        taskExecutionId: execution.id,
        workerId: randomUUID(),
        timestamp: Date.now(),
        toolCall: {
            name,
            call_id: randomUUID(),
            arguments: args,
        },
    });

    // Forms: the worker sends a form into the chat and the person answers it over the chat socket.
    // Private values go to the secret manager; everything the worker or the chat sees holds references.
    const requested = await execute("workforce-collaboration-tool", "request_form", {
        title: "Connect a service",
        fields: [
            { key: "project", label: "Project", type: "text", required: true },
            { key: "token", label: "API key", type: "secret", required: true },
            { key: "contact", label: "Contact", type: "text" },
        ],
    });
    expect(requested.success).to.equal(true);
    expect(requested.human_state?.type).to.equal("workforce-form");
    expect((requested.human_state?.data?.form as Form).fields).to.have.length(3);
    const form = requested.machine_state!.form as Form;
    const canary = `private-test-${randomUUID()}`;

    const chat = new WebSocket(`${Configuration.BaseUrl.replace(/^http/, "ws")}/${orgId}/${channelId}/chat`);
    let submitted: Form;
    try {
        const chatSignal = AbortSignal.timeout(10000);
        await once(chat, "open", { signal: chatSignal });
        const authed = once(chat, "message", { signal: chatSignal });
        chat.send(JSON.stringify({ token: jwt }));
        expect(JSON.parse(((await authed)[0] as Buffer).toString()).success).to.equal(true);

        const reply = new Promise<{ type: string; form?: Form; message?: string }>((resolve) => {
            chat.on("message", (raw: Buffer) => {
                const event = JSON.parse(raw.toString()) as { type?: string; formId?: string; form?: Form; message?: string };
                if (event.formId === form.id) {
                    resolve(event as { type: string; form?: Form; message?: string });
                }
            });
        });
        chat.send(JSON.stringify({
            command: "form",
            senderId: "untrusted",
            messageId: randomUUID(),
            threadId: message.id,
            text: "",
            timestamp: Date.now(),
            form: {
                formId: form.id,
                values: { project: "Example", token: canary, contact: canary },
                privateFields: ["contact"],
            },
        }));
        const event = await reply;
        expect(event.type, event.message).to.equal("form-submitted");
        submitted = event.form!;
    } finally {
        chat.terminate();
    }
    expect(JSON.stringify(submitted)).to.not.include(canary);
    expect(submitted.submittedBy).to.equal(subject(jwt));
    expect(submitted.answers!.project).to.equal("Example");
    expect(submitted.secretFields).to.have.members(["token", "contact"]);
    expect(submitted.answers!.token).to.match(/^\{\{secret:[0-9a-f-]{36}\}\}$/);
    expect((await call(`/forms/${form.id}/submit`, { body: { values: { project: "Again", token: "x" }, privateFields: [] } })).status).to.equal(409);
    expect(JSON.stringify(await (await call(inbox)).json())).to.not.include(canary);
    const state = await BrokerManager.toolBroker.getState({ taskExecutionId: execution.id, channelId });
    expect(JSON.stringify(state)).to.not.include(canary);

    // The worker can hand a reference to a tool, which resolves it within this workflow.
    const { value } = await SecretReferenceHelper.instance.resolve(submitted.answers!.token, { orgId, flowId: flow.id! });
    expect(value).to.equal(canary);

    // Slack and Discord conversations answer forms on Excelsior's form page.
    const linked = await execute("workforce-collaboration-tool", "request_form", { title: "Region", fields: [{ key: "region", label: "Region", type: "text" }] });
    const linkedForm = linked.machine_state!.form as Form;
    expect((await call(`/forms/${linkedForm.id}/submit`, { body: { values: { region: "eu" }, privateFields: [] }, token: outsider })).status).to.equal(404);
    expect((await call(`/forms/${linkedForm.id}/submit`, { body: { values: { region: "eu" }, privateFields: [] } })).status).to.equal(200);

    // Manual coding runs are completed by a person.
    const manual = await execute("workforce-agent-tool", "request_coding_task", { prompt: "Add a unit test for empty input." });
    const manualRun = JSON.parse(manual.machine_message!) as { id: string; status: string };
    expect(manualRun.status).to.equal("open");
    expect((await call(`/coding-runs/${manualRun.id}/result`, { body: { result: "Done" }, token: outsider })).status).to.equal(404);
    expect((await call(`/coding-runs/${manualRun.id}/result`, { body: { result: "Test added" } })).status).to.equal(200);
    expect((await call(`/coding-runs/${manualRun.id}/result`, { body: { result: "Replacement" } })).status).to.equal(409);

    // Automatic coding runs are claimed and finished by the owner's paired machine.
    const pairing = await (await call("/coding-agents", { body: { name: "Test runner" } })).json() as { id: string; code: string };
    const registration = await fetch(`${Configuration.BaseUrl}/coding-agent/register`, { method: "POST", headers: { Authorization: `Bearer ${pairing.code}` } });
    expect(registration.status).to.equal(201);
    const { token } = await registration.json() as { token: string };
    // The relay assigns the connection; this test drives the device API directly.
    const connectionId = randomUUID();
    await CodingAgentDb.update({ connectionId, lastSeenAt: new Date() }, { where: { id: pairing.id } });
    const device = (path: string, body: unknown) => fetch(`${Configuration.BaseUrl}/coding-agent${path}`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
    });

    const automatic = execute("workforce-agent-tool", "run_coding_task", { prompt: "Verify the checkout", provider: "claude", model: "sonnet" });
    const attemptId = randomUUID();
    const claimRequest = { connectionId, attemptId, provider: "codex", workspace: "/checkout", buildProfiles: ["verified"] };
    const claimResponse = await until(() => device("/runs/claim", claimRequest), (response) => response.status === 200);
    const claim = await claimResponse.json() as { id: string; prompt: string; provider: string; model: string; buildProfile: string };
    expect(claim).to.include({ prompt: "Verify the checkout", provider: "claude", model: "sonnet", buildProfile: "verified" });

    expect((await device(`/runs/${claim.id}/progress`, { attemptId, sequence: 1, output: "$ pwd\n/checkout" })).status).to.equal(204);
    const output = await (await call(`/coding-runs/${claim.id}/output`)).json() as { output: string };
    expect(output.output).to.equal("$ pwd\n/checkout");
    expect((await call(`/coding-runs/${claim.id}/output`, { token: outsider })).status).to.equal(404);

    const receipt = { branch: "v2", base: "a".repeat(40), commit: "b".repeat(40), files: ["README.md"], build: "npm run build" };
    expect((await device(`/runs/${claim.id}/finish`, { attemptId, failed: false, result: "Checkout verified" })).status).to.equal(400);
    expect((await device(`/runs/${claim.id}/finish`, { attemptId, failed: false, result: "Checkout verified", receipt })).status).to.equal(200);
    const finished = await automatic;
    expect(finished.success).to.equal(true);
    expect(JSON.parse(finished.machine_message!)).to.deep.include({ result: "Checkout verified", receipt });

    expect((await call(`/coding-agents/${pairing.id}`, { method: "DELETE" })).status).to.equal(200);
}
