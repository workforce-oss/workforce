import { expect } from "chai";
import { randomUUID } from "crypto";
import express, { Application } from "express";
import { auth } from "express-oauth2-jwt-bearer";
import expressWs from "express-ws";
import { setupServer } from "msw/node";
import { Subscription } from "rxjs";
import { Sequelize } from "sequelize-typescript";
import request from "supertest";
import { BrokerManager } from "../../../src/manager/broker_manager.js";
import { SubjectFactory } from "../../../src/manager/impl/subject_factory.js";
import { ChannelDb } from "../../../src/objects/channel/db.js";
import { InboxMessageDb } from "../../../src/objects/channel/db.inbox_message.js";
import { InboxEvent } from "../../../src/objects/channel/model.js";
import { TaskExecutionDb } from "../../../src/objects/task/db.task_execution.js";
import { FormRouter } from "../../../src/objects/tool/api.form.js";
import { ToolDb } from "../../../src/objects/tool/db.js";
import { SecretReferenceHelper } from "../../../src/objects/credential/secret_reference_helper.js";
import { CollaborationTool } from "../../../src/objects/tool/impl/collaboration/collaboration_tool.js";
import { Form, ToolRequest } from "../../../src/objects/tool/model.js";
import { createBasicFlow, createBasicTask, createOrg, createTaskExecution, createUser, newDb } from "../../helpers/db.js";
import { createJwt, issuerHandlers } from "../../helpers/jwt.js";
import { configureSecretService, secretServiceHandlers } from "../../helpers/secrets.js";

describe("Collaboration forms", () => {
    const app = expressWs(express() as unknown as expressWs.Application).app as unknown as Application & expressWs.WithWebsocketMethod;
    const server = setupServer(...issuerHandlers, ...secretServiceHandlers());

    let sequelize: Sequelize;
    let orgId: string;
    let jwt: string;
    let channel: ChannelDb;
    let execution: TaskExecutionDb;
    let tool: CollaborationTool;
    let events: InboxEvent[];
    let subscription: Subscription;

    const toolRequest = (name: string, args: Record<string, unknown>): ToolRequest => ({
        toolId: tool.config.id!,
        requestId: randomUUID(),
        taskExecutionId: execution.id,
        workerId: "worker",
        timestamp: Date.now(),
        channelId: channel.id,
        channelThreadId: "thread",
        toolCall: {
            name,
            arguments: args,
        },
    });

    const requestForm = async (): Promise<Form> => {
        const response = await tool.execute(toolRequest("request_form", {
            title: "Deployment details",
            fields: [
                { key: "region", label: "Region", type: "select", options: ["eu", "us"], required: true },
                { key: "note", label: "Note", type: "text" },
                { key: "api_key", label: "API key", type: "secret", required: true },
            ],
        }));
        expect(response.success).to.equal(true);
        return response.machine_state!.form as Form;
    };

    before(async () => {
        sequelize = newDb();
        server.listen({ onUnhandledRequest: "bypass" });
        app.use(
            auth({
                issuerBaseURL: "https://localhost:3100/",
                audience: "https://api/",
            })
        );
        app.use("/orgs/:orgId/forms", FormRouter);
        await configureSecretService();
        await BrokerManager.reset({ mode: "in-memory" });
        const subject = await SubjectFactory.createSubject<InboxEvent>({ channel: SubjectFactory.CHANNEL_INBOX, mode: "in-memory" });
        subscription = subject.subscribe((event) => events.push(event));
    });

    beforeEach(async () => {
        events = [];
        await sequelize.sync({ force: true });
        orgId = randomUUID();
        await createOrg(orgId);
        const user = await createUser(randomUUID(), orgId);
        jwt = await createJwt({ subject: user.id });
        const flow = await createBasicFlow(orgId);
        channel = new ChannelDb().loadModel({ orgId, flowId: flow.id, name: "chat", description: "", type: "native-channel", variables: {} });
        await channel.save();
        const toolDb = new ToolDb().loadModel({ orgId, flowId: flow.id, name: "collaboration", description: "", type: "workforce-collaboration-tool", channel: channel.id });
        await toolDb.save();
        tool = new CollaborationTool(toolDb.toModel(), () => undefined);
        const task = await createBasicTask(orgId, flow.id);
        execution = await createTaskExecution(orgId, task.id);
    });

    after(async () => {
        subscription.unsubscribe();
        server.close();
        await sequelize.close();
    });

    describe("CollaborationTool", () => {
        it("sends the form's schema into the conversation", async () => {
            const response = await tool.execute(toolRequest("request_form", {
                title: "Deployment details",
                fields: [{ key: "api_key", label: "API key", type: "secret", required: true }],
            }));
            expect(response.human_state?.type).to.equal("workforce-form");
            const inline = response.human_state?.data?.form as Form;
            expect(inline.title).to.equal("Deployment details");
            expect(inline.fields[0]).to.include({ key: "api_key", type: "secret" });
            expect(response.machine_message).to.include("{{secret:<id>}}");

            const form = response.machine_state!.form as Form;
            expect(form.status).to.equal("open");
            expect(form.threadId).to.equal("thread");
            const card = await InboxMessageDb.findOne({ where: { channelId: channel.id } });
            expect(card?.toModel().card).to.deep.equal({ type: "form", formId: form.id });
        });

        it("explains an invalid form definition to the worker", async () => {
            const response = await tool.execute(toolRequest("request_form", { title: "Bad", fields: [{ key: "1x", label: "One", type: "text" }] }));
            expect(response.success).to.equal(false);
            expect(response.machine_message).to.match(/field key/);
        });

        it("reads only the forms requested in its own task", async () => {
            const form = await requestForm();
            const own = await tool.execute(toolRequest("read_form", { id: form.id }));
            expect(own.success).to.equal(true);

            const task = await createBasicTask(orgId, channel.flowId, undefined, "other-task");
            const other = await createTaskExecution(orgId, task.id);
            const foreign = await tool.execute({ ...toolRequest("read_form", { id: form.id }), taskExecutionId: other.id });
            expect(foreign.success).to.equal(false);
        });

        it("shares the workflow", async () => {
            const response = await tool.execute(toolRequest("show_workflow", {}));
            expect(response.success).to.equal(true);
            expect(response.human_state?.type).to.equal("workforce-workflow");
            const card = await InboxMessageDb.findOne({ where: { channelId: channel.id } });
            expect(card?.toModel().card).to.deep.equal({ type: "workflow", flowId: channel.flowId });
        });
    });

    describe("FormRouter", () => {
        it("reads a form in the caller's organization only", async () => {
            const form = await requestForm();
            await request(app).get(`/orgs/${orgId}/forms/${form.id}`).set("Authorization", `Bearer ${jwt}`).expect(200);

            const otherOrgId = randomUUID();
            await createOrg(otherOrgId);
            await request(app).get(`/orgs/${otherOrgId}/forms/${form.id}`).set("Authorization", `Bearer ${jwt}`).expect(404);
        });

        it("keeps private values in the secret manager and gives the worker references", async () => {
            const form = await requestForm();
            const response = await request(app)
                .post(`/orgs/${orgId}/forms/${form.id}/submit`)
                .set("Authorization", `Bearer ${jwt}`)
                .send({ values: { region: "eu", note: "key is s3cret-value", api_key: "s3cret-value" }, privateFields: [] })
                .expect(200);

            const submitted = response.body as Form;
            expect(submitted.status).to.equal("submitted");
            expect(submitted.secretFields).to.have.members(["api_key", "note"]);
            expect(submitted.answers!.region).to.equal("eu");
            // The note repeats the secret, so it is private too.
            expect(submitted.answers!.api_key).to.match(/^\{\{secret:[0-9a-f-]{36}\}\}$/);
            expect(submitted.answers!.note).to.match(/^\{\{secret:[0-9a-f-]{36}\}\}$/);
            expect(JSON.stringify(submitted)).to.not.include("s3cret-value");

            const { value } = await SecretReferenceHelper.instance.resolve(submitted.answers!, { orgId, flowId: channel.flowId });
            expect(value).to.deep.equal({ region: "eu", api_key: "s3cret-value", note: "key is s3cret-value" });

            // The worker continues with the answers and references.
            expect(events).to.have.length(1);
            expect(events[0]).to.include({ type: "notify", channelId: channel.id, taskExecutionId: execution.id, threadId: "thread" });
            const notified = events[0].type === "notify" ? events[0].text : "";
            expect(notified).to.not.include("s3cret-value");
            expect(notified).to.include(submitted.answers!.api_key);
        });

        it("accepts one submission", async () => {
            const form = await requestForm();
            const submission = { values: { region: "us", api_key: "key" }, privateFields: [] };
            await request(app).post(`/orgs/${orgId}/forms/${form.id}/submit`).set("Authorization", `Bearer ${jwt}`).send(submission).expect(200);
            await request(app).post(`/orgs/${orgId}/forms/${form.id}/submit`).set("Authorization", `Bearer ${jwt}`).send(submission).expect(409);
        });

        it("validates the answers", async () => {
            const form = await requestForm();
            await request(app).post(`/orgs/${orgId}/forms/${form.id}/submit`).set("Authorization", `Bearer ${jwt}`)
                .send({ values: { region: "mars", api_key: "key" }, privateFields: [] }).expect(400);
            await request(app).post(`/orgs/${orgId}/forms/${form.id}/submit`).set("Authorization", `Bearer ${jwt}`)
                .send({ values: { region: "eu" }, privateFields: [] }).expect(400);
            await request(app).post(`/orgs/${orgId}/forms/${form.id}/submit`).set("Authorization", `Bearer ${jwt}`)
                .send({ values: { region: "eu", api_key: "key", extra: "x" }, privateFields: [] }).expect(400);
        });
    });
});
