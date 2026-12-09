import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { expect } from "chai";
import { randomUUID } from "crypto";
import { mkdtemp, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { connectClient, resultJson } from "./helpers/client.js";
import { FakeApi } from "./helpers/fake_api.js";

describe("MCP stdio server", () => {
    const orgId = randomUUID();
    const flowId = randomUUID();
    const channelId = randomUUID();
    const workflowId = randomUUID();
    const formMessageId = randomUUID();
    const formId = randomUUID();
    const orgPath = `/orgs/${orgId}`;
    const inboxPath = `${orgPath}/flows/${flowId}/channels/${channelId}/inbox`;

    let api: FakeApi;
    let client: Client;
    let tokenFile: string;

    beforeEach(async () => {
        api = new FakeApi("/workforce-api", {
            [`GET ${orgPath}/flows`]: () => [{
                id: flowId,
                name: "Support",
                status: "active",
                channels: [{ id: channelId, name: "Chat", type: "native-channel", description: "Chat" }],
            }],
            [`GET ${orgPath}/flows/${workflowId}`]: () => ({ id: workflowId, name: "Review", status: "inactive" }),
            [`POST ${orgPath}/flows`]: (request) => ({ ...(request.body as object), id: workflowId }),
            [`GET ${inboxPath}`]: () => [],
            [`GET ${inboxPath}/history`]: () => ({ messages: [], next: "next-page" }),
            [`POST ${inboxPath}`]: (request) => ({ id: randomUUID(), threadId: "thread-1", ...(request.body as object) }),
            [`GET ${inboxPath}/${formMessageId}`]: () => ({ id: formMessageId, threadId: "thread-1", card: { type: "form", formId } }),
            [`GET ${orgPath}/forms/${formId}`]: () => ({ id: formId, status: "submitted", answers: { name: "Ada", token: "{{secret:6f1c2f6e-0000-4000-8000-000000000001}}" }, secretFields: ["token"] }),
        });
        const apiUrl = await api.start();
        tokenFile = join(await mkdtemp(join(tmpdir(), "workforce-mcp-")), "token");
        await writeFile(tokenFile, "first-token\n");
        client = await connectClient({
            WORKFORCE_API_URL: apiUrl,
            WORKFORCE_ORG_ID: orgId,
            WORKFORCE_TOKEN_FILE: tokenFile,
        });
    });

    afterEach(async () => {
        await client.close();
        await api.stop();
    });

    it("should list tools without any way to create a form or submit values", async () => {
        const { tools } = await client.listTools();
        expect(tools.map((tool) => tool.name)).to.have.members([
            "list_channels",
            "list_workflows",
            "get_workflow",
            "create_workflow_draft",
            "get_messages",
            "get_provider_history",
            "send_message",
            "show_workflow",
            "read_card",
        ]);
        expect(tools.some((tool) => /form|submit|credential|secret/.test(tool.name))).to.equal(false);
    });

    it("should list channels from flows with the token file read on each call", async () => {
        const channels = resultJson<{ id: string; flowId: string; flowStatus: string }[]>(
            await client.callTool({ name: "list_channels", arguments: {} }),
        );
        expect(channels).to.deep.equal([{
            id: channelId,
            name: "Chat",
            description: "Chat",
            type: "native-channel",
            flowId,
            flowName: "Support",
            flowStatus: "active",
        }]);
        await writeFile(tokenFile, "second-token\n");
        await client.callTool({ name: "list_workflows", arguments: {} });
        expect(api.requests.map((request) => request.authorization)).to.deep.equal([
            "Bearer first-token",
            "Bearer second-token",
        ]);
    });

    it("should read a workflow with names instead of ids", async () => {
        await client.callTool({ name: "get_workflow", arguments: { flowId: workflowId } });
        expect(api.requests[0].query.get("replaceIdsWithNames")).to.equal("true");
    });

    it("should create an inactive workflow draft", async () => {
        const result = await client.callTool({
            name: "create_workflow_draft",
            arguments: {
                name: "Review",
                description: "Process a request",
                steps: [{ name: "Read", instruction: "Summarize the request." }],
            },
        });
        expect(result.isError).to.not.equal(true);
        const request = api.requests[0];
        expect(request.path).to.equal(`${orgPath}/flows`);
        expect(request.query.get("createOnly")).to.equal("true");
        const body = request.body as { status: string; tasks: unknown[] };
        expect(body.status).to.equal("inactive");
        expect(body.tasks).to.have.length(2);
        expect(resultJson(result)).to.deep.equal({ id: workflowId, name: "Review", status: "inactive" });
    });

    it("should read the inbox and provider history under the channel's flow", async () => {
        const before = randomUUID();
        await client.callTool({ name: "get_messages", arguments: { flowId, channelId, before, threadId: "thread-1" } });
        await client.callTool({ name: "get_provider_history", arguments: { flowId, channelId, cursor: "page-2" } });
        expect(api.requests[0].path).to.equal(inboxPath);
        expect(api.requests[0].query.get("before")).to.equal(before);
        expect(api.requests[0].query.get("threadId")).to.equal("thread-1");
        expect(api.requests[1].path).to.equal(`${inboxPath}/history`);
        expect(api.requests[1].query.get("cursor")).to.equal("page-2");
    });

    it("should send a message with the request id as the message id", async () => {
        const requestId = randomUUID();
        await client.callTool({ name: "send_message", arguments: { flowId, channelId, text: "Hello", requestId } });
        expect(api.requests[0].method).to.equal("POST");
        expect(api.requests[0].path).to.equal(inboxPath);
        expect(api.requests[0].body).to.deep.equal({ id: requestId, text: "Hello" });
    });

    it("should share a workflow card and return its Excelsior link", async () => {
        const result = await client.callTool({ name: "show_workflow", arguments: { flowId, channelId, workflowId } });
        expect(api.requests[0].body).to.deep.equal({ card: { type: "workflow", flowId: workflowId } });
        const link = new URL(resultJson<{ url: string }>(result).url);
        expect(link.pathname).to.equal("/excelsior/");
        expect(link.searchParams.get("orgId")).to.equal(orgId);
        expect(link.searchParams.get("flowId")).to.equal(flowId);
        expect(link.searchParams.get("channelId")).to.equal(channelId);
        expect(link.searchParams.get("workflowId")).to.equal(workflowId);
        expect(link.searchParams.get("threadId")).to.equal("thread-1");
    });

    it("should read a form card's answers with references for private values", async () => {
        const result = await client.callTool({ name: "read_card", arguments: { flowId, channelId, messageId: formMessageId } });
        const card = resultJson<{ form: { answers: Record<string, string>; secretFields: string[] } }>(result);
        expect(card.form.answers).to.deep.equal({ name: "Ada", token: "{{secret:6f1c2f6e-0000-4000-8000-000000000001}}" });
        expect(card.form.secretFields).to.deep.equal(["token"]);
        expect(api.requests.map((request) => request.path)).to.deep.equal([
            `${inboxPath}/${formMessageId}`,
            `${orgPath}/forms/${formId}`,
        ]);
    });

    it("should report API failures as tool errors", async () => {
        const result = await client.callTool({ name: "get_workflow", arguments: { flowId: randomUUID() } });
        expect(result.isError).to.equal(true);
    });
});
