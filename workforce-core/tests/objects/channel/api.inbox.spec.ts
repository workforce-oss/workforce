import { expect } from "chai";
import { randomUUID } from "crypto";
import express, { Application } from "express";
import { auth } from "express-oauth2-jwt-bearer";
import expressWs from "express-ws";
import { setupServer } from "msw/node";
import nock from "nock";
import { Subscription } from "rxjs";
import { Sequelize } from "sequelize-typescript";
import request from "supertest";
import { SubjectFactory } from "../../../src/manager/impl/subject_factory.js";
import { InboxRouter } from "../../../src/objects/channel/api.inbox.js";
import { ChannelDb } from "../../../src/objects/channel/db.js";
import { InboxMessageDb } from "../../../src/objects/channel/db.inbox_message.js";
import { InboxEvent, InboxMessage, InboxThread } from "../../../src/objects/channel/model.js";
import { FlowDb } from "../../../src/objects/flow/db.js";
import { createBasicFlow, createOrg, createUser, newDb } from "../../helpers/db.js";
import { createJwt, issuerHandlers } from "../../helpers/jwt.js";

describe("Inbox API", () => {
    const app = expressWs(express() as unknown as expressWs.Application).app as unknown as Application & expressWs.WithWebsocketMethod;
    const server = setupServer(...issuerHandlers);

    let sequelize: Sequelize;
    let orgId: string;
    let userId: string;
    let jwt: string;
    let flow: FlowDb;
    let channel: ChannelDb;
    let events: InboxEvent[];
    let subscription: Subscription;

    const inbox = (channelId = channel.id, flowId = flow.id, org = orgId) => `/orgs/${org}/flows/${flowId}/channels/${channelId}/inbox`;

    const createChannel = async (type: "native-channel" | "slack-channel", variables: Record<string, unknown>): Promise<ChannelDb> => {
        const db = new ChannelDb().loadModel({
            orgId,
            flowId: flow.id,
            name: `${type}-${randomUUID()}`,
            description: "test",
            type,
            variables,
        });
        await db.save();
        return db;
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
        app.use("/orgs/:orgId/flows/:flowId/channels/:channelId/inbox", InboxRouter);
        const subject = await SubjectFactory.createSubject<InboxEvent>({ channel: SubjectFactory.CHANNEL_INBOX, mode: "in-memory" });
        subscription = subject.subscribe((event) => events.push(event));
    });

    beforeEach(async () => {
        events = [];
        await sequelize.sync({ force: true });
        orgId = randomUUID();
        userId = randomUUID();
        await createOrg(orgId);
        await createUser(userId, orgId);
        jwt = await createJwt({ subject: userId });
        flow = await createBasicFlow(orgId);
        channel = await createChannel("native-channel", { anonymous_access: false });
    });

    after(async () => {
        subscription.unsubscribe();
        server.close();
        await sequelize.close();
    });

    describe("POST /inbox", () => {
        it("queues a message and asks the channel's engine to deliver it", async () => {
            const response = await request(app)
                .post(inbox())
                .set("Authorization", `Bearer ${jwt}`)
                .send({ text: "Hello" })
                .expect(201);

            const message = response.body as InboxMessage;
            expect(message.status).to.equal("queued");
            expect(message.senderId).to.equal(userId);
            expect(events).to.deep.equal([{ type: "deliver", channelId: channel.id, messageId: message.id }]);
        });

        it("accepts a retried send once and rejects a reused id with different content", async () => {
            const id = randomUUID();
            await request(app).post(inbox()).set("Authorization", `Bearer ${jwt}`).send({ id, text: "Hello" }).expect(201);
            await request(app).post(inbox()).set("Authorization", `Bearer ${jwt}`).send({ id, text: "Hello" }).expect(200);
            await request(app).post(inbox()).set("Authorization", `Bearer ${jwt}`).send({ id, text: "Changed" }).expect(409);

            expect(await InboxMessageDb.count()).to.equal(1);
            expect(events).to.have.length(1);
        });

        it("replies in the thread of the message it answers", async () => {
            const previous = await InboxMessageDb.create({
                channelId: channel.id,
                sourceKey: "incoming/someone/1",
                threadId: "thread-1",
                senderId: "someone",
                text: "Question",
                status: "received",
            });
            const response = await request(app)
                .post(inbox())
                .set("Authorization", `Bearer ${jwt}`)
                .send({ text: "Answer", replyTo: previous.id })
                .expect(201);

            expect((response.body as InboxMessage).threadId).to.equal("thread-1");
        });

        it("shares a workflow card without delivering it", async () => {
            const response = await request(app)
                .post(inbox())
                .set("Authorization", `Bearer ${jwt}`)
                .send({ card: { type: "workflow", flowId: flow.id } })
                .expect(201);

            const message = response.body as InboxMessage;
            expect(message.status).to.equal("sent");
            expect(message.card).to.deep.equal({ type: "workflow", flowId: flow.id });
            expect(events).to.have.length(0);
        });

        it("refuses to send to an inactive workflow", async () => {
            flow.status = "inactive";
            await flow.save();
            await request(app).post(inbox()).set("Authorization", `Bearer ${jwt}`).send({ text: "Hello" }).expect(409);
        });

        it("rejects an empty message", async () => {
            await request(app).post(inbox()).set("Authorization", `Bearer ${jwt}`).send({ text: "  " }).expect(400);
        });
    });

    describe("GET /inbox", () => {
        it("lists a thread oldest first and pages backwards", async () => {
            for (let i = 0; i < 3; i++) {
                await InboxMessageDb.create({
                    channelId: channel.id,
                    sourceKey: `incoming/someone/${i}`,
                    threadId: "thread-1",
                    senderId: "someone",
                    text: `Message ${i}`,
                    status: "received",
                    createdAt: new Date(Date.now() + i * 1000),
                });
            }
            const latest = await request(app)
                .get(`${inbox()}?threadId=thread-1&limit=2`)
                .set("Authorization", `Bearer ${jwt}`)
                .expect(200);
            const page = latest.body as InboxMessage[];
            expect(page.map((message) => message.text)).to.deep.equal(["Message 1", "Message 2"]);

            const earlier = await request(app)
                .get(`${inbox()}?threadId=thread-1&before=${page[0].id}`)
                .set("Authorization", `Bearer ${jwt}`)
                .expect(200);
            expect((earlier.body as InboxMessage[]).map((message) => message.text)).to.deep.equal(["Message 0"]);
        });

        it("groups messages into threads titled by their first message", async () => {
            await InboxMessageDb.create({
                channelId: channel.id,
                sourceKey: "incoming/someone/1",
                threadId: "thread-1",
                senderId: "someone",
                text: "Plan the release",
                status: "received",
            });
            await InboxMessageDb.create({
                channelId: channel.id,
                sourceKey: "worker/execution/1",
                threadId: "thread-1",
                senderId: "worker",
                text: "Done",
                status: "sent",
                taskExecutionId: randomUUID(),
                createdAt: new Date(Date.now() + 1000),
            });

            const response = await request(app).get(`${inbox()}/threads`).set("Authorization", `Bearer ${jwt}`).expect(200);
            const threads = response.body as InboxThread[];
            expect(threads).to.have.length(1);
            expect(threads[0].title).to.equal("Plan the release");
            expect(threads[0].taskExecutionIds).to.have.length(1);
        });
    });

    describe("access", () => {
        it("hides channels in other organizations", async () => {
            const otherOrgId = randomUUID();
            await createOrg(otherOrgId);
            await request(app).get(inbox(channel.id, flow.id, otherOrgId)).set("Authorization", `Bearer ${jwt}`).expect(404);
        });

        it("hides channels whose claim rules exclude the caller", async () => {
            const restricted = await createChannel("native-channel", {
                anonymous_access: false,
                oauth2_claims: JSON.stringify({ sub: { exact: "someone-else" } }),
            });
            await request(app).get(inbox(restricted.id)).set("Authorization", `Bearer ${jwt}`).expect(404);
            await request(app).post(inbox(restricted.id)).set("Authorization", `Bearer ${jwt}`).send({ text: "Hello" }).expect(404);
        });

        it("requires an organization role", async () => {
            const outsider = await createJwt({ subject: randomUUID() });
            await request(app).get(inbox()).set("Authorization", `Bearer ${outsider}`).expect(404);
        });
    });

    describe("GET /inbox/history", () => {
        afterEach(() => nock.cleanAll());

        it("is only available for channels whose provider keeps history", async () => {
            await request(app).get(`${inbox()}/history`).set("Authorization", `Bearer ${jwt}`).expect(400);
        });

        it("imports Slack history once without starting a task", async () => {
            const slack = await createChannel("slack-channel", { bot_token: "fictional", channel_id: "C123", app_token: "fictional" });
            const endpoint = nock("https://slack.com")
                .post("/api/conversations.history")
                .twice()
                .reply(200, {
                    ok: true,
                    messages: [{ ts: "1700000000.000001", user: "U1", text: "Archived" }],
                    response_metadata: { next_cursor: "next" },
                });

            const first = await request(app).get(`${inbox(slack.id)}/history`).set("Authorization", `Bearer ${jwt}`).expect(200);
            const page = first.body as { messages: InboxMessage[]; next?: string };
            expect(page.next).to.equal("c:next");
            expect(page.messages[0].text).to.equal("Archived");
            expect(new Date(page.messages[0].timestamp).getUTCFullYear()).to.equal(2023);

            const second = await request(app).get(`${inbox(slack.id)}/history`).set("Authorization", `Bearer ${jwt}`).expect(200);
            expect((second.body as { messages: InboxMessage[] }).messages[0].id).to.equal(page.messages[0].id);
            expect(await InboxMessageDb.count()).to.equal(1);
            expect(events).to.have.length(0);
            endpoint.done();
        });
    });
});
