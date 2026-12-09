import { expect } from "chai";
import { randomUUID } from "crypto";
import { ChannelType } from "discord.js";
import nock from "nock";
import { Subject } from "rxjs";
import { Sequelize } from "sequelize-typescript";
import { ChannelBroker } from "../../../src/objects/channel/broker.js";
import { ChannelDb } from "../../../src/objects/channel/db.js";
import { InboxMessageDb } from "../../../src/objects/channel/db.inbox_message.js";
import { DiscordChannel } from "../../../src/objects/channel/impl/discord/discord_channel.js";
import { MockChannel } from "../../../src/objects/channel/impl/mock/mock_channel.js";
import { SlackChannel } from "../../../src/objects/channel/impl/slack/slack_channel.js";
import { ChannelMessageEvent, InboxEvent, InboxMessage } from "../../../src/objects/channel/model.js";
import { createBasicChannel, createBasicFlow, createBasicTask, createOrg, createTaskExecution, newDb } from "../../helpers/db.js";

const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

describe("Channel inbox", () => {
    describe("ChannelBroker", () => {
        let sequelize: Sequelize;
        let broker: ChannelBroker;
        let channelDb: ChannelDb;
        let channel: MockChannel;
        let emitted: ChannelMessageEvent[];
        let inboxEvents: Subject<InboxEvent>;

        before(() => (sequelize = newDb()));

        beforeEach(async () => {
            await sequelize.sync({ force: true });
            const orgId = randomUUID();
            await createOrg(orgId);
            const flow = await createBasicFlow(orgId);
            channelDb = await createBasicChannel(orgId, flow.id);
            channel = new MockChannel(channelDb.toModel(), () => undefined);
            emitted = [];
            channel.subscribe((event) => emitted.push(event));
            inboxEvents = new Subject<InboxEvent>();
            broker = new ChannelBroker({ mode: "in-memory" }, undefined, undefined, inboxEvents);
        });

        afterEach(async () => {
            await broker.destroy();
        });

        after(async () => {
            await sequelize.close();
        });

        const queue = (text: string) => InboxMessageDb.create({
            channelId: channelDb.id,
            sourceKey: `send/user/${randomUUID()}`,
            senderId: "user",
            text,
            status: "queued",
        });

        it("delivers queued messages when it takes ownership of the channel", async () => {
            const queued = await queue("Hello");
            await broker.register(channel);
            await settle();

            await queued.reload();
            expect(queued.status).to.equal("sent");
            expect(queued.threadId).to.equal(queued.id);
            const delivered = emitted.find((event) => event.messageId === queued.id);
            expect(delivered?.inboxOrigin).to.equal(true);
            expect(delivered?.message).to.equal("Hello");
        });

        it("delivers a message once when asked more than once", async () => {
            await broker.register(channel);
            const queued = await queue("Once");
            inboxEvents.next({ type: "deliver", channelId: channelDb.id, messageId: queued.id });
            inboxEvents.next({ type: "deliver", channelId: channelDb.id, messageId: queued.id });
            await settle();

            expect(emitted.filter((event) => event.messageId === queued.id)).to.have.length(1);
        });

        it("records incoming messages, but not its own deliveries or partial messages", async () => {
            await broker.register(channel);
            channel.subject.next({ channelId: channelDb.id, senderId: "someone", messageId: "m1", message: "Question", users: [], channelMessageData: { threadId: "t1" } });
            channel.subject.next({ channelId: channelDb.id, senderId: "someone", messageId: "m2", message: "Echo", users: [], inboxOrigin: true });
            channel.subject.next({ channelId: channelDb.id, senderId: "someone", messageId: "m3", message: "Par", users: [], partial: { eventId: "e1", final: false } });
            await settle();

            const recorded = await InboxMessageDb.findAll();
            expect(recorded.map((message) => message.text)).to.deep.equal(["Question"]);
            expect(recorded[0].threadId).to.equal("t1");
        });

        it("records a worker's final reply in the conversation's thread", async () => {
            await broker.register(channel);
            const task = await createBasicTask(channelDb.orgId, channelDb.flowId);
            const execution = await createTaskExecution(channelDb.orgId, task.id);
            await broker.establishSession(channelDb.id, execution.id);
            const reply = {
                channelId: channelDb.id,
                workerId: "worker",
                taskExecutionId: execution.id,
                senderId: "worker",
                messageId: "reply",
                timestamp: Date.now(),
            };
            await broker.message({ ...reply, message: "Partial", final: false });
            await broker.message({ ...reply, message: "Complete answer", final: true });
            await settle();

            const recorded = await InboxMessageDb.findAll({ where: { senderId: "worker" } });
            expect(recorded.map((message) => message.text)).to.deep.equal(["Complete answer"]);
            expect(recorded[0].taskExecutionId).to.equal(execution.id);
        });

        it("posts a tool's card once per request", async () => {
            await broker.register(channel);
            const task = await createBasicTask(channelDb.orgId, channelDb.flowId);
            const execution = await createTaskExecution(channelDb.orgId, task.id);
            const card = {
                channelId: channelDb.id,
                taskExecutionId: execution.id,
                requestId: "request",
                senderId: "worker",
                threadId: "thread",
                card: { type: "workflow" as const, flowId: channelDb.flowId },
            };
            const first = await broker.postInboxCard(card);
            const second = await broker.postInboxCard(card);

            expect(second.id).to.equal(first.id);
            expect(first.card).to.deep.equal(card.card);
        });
    });

    describe("provider publishing", () => {
        const message: InboxMessage = {
            id: randomUUID(),
            channelId: randomUUID(),
            threadId: "",
            senderId: "human",
            text: "Hello",
            status: "queued",
            timestamp: Date.now(),
        };
        const dataCache = { threadSessions: { get: () => Promise.resolve(undefined) } };

        afterEach(() => nock.cleanAll());

        it("posts a new Slack message as the bot and answers in its thread", async () => {
            const slack = Object.assign(Object.create(SlackChannel.prototype) as SlackChannel, {
                subject: new Subject(),
                channelId: "C123",
                dataCache,
                config: { id: message.channelId, variables: { bot_token: "fictional" } },
            });
            const endpoint = nock("https://slack.com")
                .post("/api/chat.postMessage", (body: Record<string, string>) => body.channel === "C123" && body.text === "Hello")
                .reply(200, { ok: true, ts: "1000.000001" });

            expect(await slack.sendInboxMessage(message)).to.deep.equal({ threadId: "1000.000001", remoteId: "1000.000001" });
            endpoint.done();
        });

        it("sends Discord replies only to threads of the configured channel", async () => {
            let sent = 0;
            const thread = {
                id: "thread",
                parentId: "configured",
                type: ChannelType.PublicThread,
                isThread: () => true,
                send: (body: { content: string }) => {
                    expect(body.content).to.equal("Hello");
                    sent++;
                    return Promise.resolve({ id: "reply" });
                },
            };
            const discord = Object.assign(Object.create(DiscordChannel.prototype) as DiscordChannel, {
                subject: new Subject(),
                channelId: "configured",
                dataCache,
                config: { id: message.channelId },
                client: { channels: { fetch: () => Promise.resolve(thread) } },
            });

            expect(await discord.sendInboxMessage({ ...message, threadId: "thread" })).to.deep.equal({ threadId: "thread", remoteId: "reply" });
            thread.parentId = "elsewhere";
            let rejected = false;
            await discord.sendInboxMessage({ ...message, threadId: "thread" }).catch(() => {
                rejected = true;
            });
            expect(rejected).to.equal(true);
            expect(sent).to.equal(1);
        });
    });
});
