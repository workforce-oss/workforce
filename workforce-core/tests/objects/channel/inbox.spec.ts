import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import nock from "nock";
import { Subject } from "rxjs";
import { ChannelType } from "discord.js";
import { SlackChannel } from "../../../src/objects/channel/impl/slack/slack_channel.js";
import { DiscordChannel } from "../../../src/objects/channel/impl/discord/discord_channel.js";
import { providerHistory } from "../../../src/collaboration/history.js";
import { createBasicFlow, createOrg, newDb } from "../../helpers/db.js";
import { ChannelDb } from "../../../src/objects/channel/db.js";
import { InboxEntryDb } from "../../../src/collaboration/db.js";

describe("External channel inbox", () => {
    const message = { id: randomUUID(), channelId: randomUUID(), threadId: "", sender: "human", text: "Hello", status: "queued", timestamp: new Date().toISOString() };
    const cache = { threadSessions: { get: async () => undefined } };
    it("publishes a top-level Slack message as the channel bot and keeps its reply address", async () => {
        const slack = Object.assign(Object.create(SlackChannel.prototype), { subject: new Subject(), channelId: "C123", dataCache: cache,
            config: { id: message.channelId, variables: { bot_token: "fictional" } } });
        const endpoint = nock("https://slack.com").post("/api/chat.postMessage", body => body.channel === "C123" && body.text === "Hello")
            .reply(200, { ok: true, ts: "1000.000001" });
        assert.deepEqual(await slack.sendFromInbox(message), { threadId: "1000.000001", remoteId: "1000.000001" });
        endpoint.done();
    });
    it("routes Discord thread replies only within the configured channel", async () => {
        let count = 0;
        const thread = { id: "thread", parentId: "configured", isThread: () => true, type: ChannelType.PublicThread,
            send: async (body: { content: string }) => { assert.equal(body.content, "Hello"); count++; return { id: "reply" }; } };
        const discord = Object.assign(Object.create(DiscordChannel.prototype), { subject: new Subject(), channelId: "configured", dataCache: cache,
            config: { id: message.channelId }, client: { channels: { fetch: async () => thread } } });
        assert.deepEqual(await discord.sendFromInbox({ ...message, threadId: "thread" }), { remoteId: "reply", threadId: "thread" });
        thread.parentId = "elsewhere";
        await assert.rejects(discord.sendFromInbox({ ...message, threadId: "thread" }));
        assert.equal(count, 1);
    });
    it("imports Slack archive pages idempotently without starting a workflow", async () => {
        const db = newDb();
        try {
            await db.sync({ force: true });
            const org = await createOrg(randomUUID());
            const flow = await createBasicFlow(org.id);
            const channel = new ChannelDb();
            channel.loadModel({ orgId: org.id, flowId: flow.id, name: "Slack", type: "slack-channel", description: "",
                variables: { bot_token: "fictional", channel_id: "C123" } });
            await channel.save();
            const endpoint = nock("https://slack.com").post("/api/conversations.history").twice().reply(200,
                { ok: true, messages: [{ ts: "1700000000.000001", user: "U1", text: "Archived" }], response_metadata: { next_cursor: "next" } });
            const page = await providerHistory(channel);
            assert.equal(page.next, "c:next");
            assert.equal(page.items[0].text, "Archived");
            assert.equal(page.items[0].timestamp.slice(0, 4), "2023");
            assert.equal((await providerHistory(channel)).items[0].id, page.items[0].id);
            assert.equal(await InboxEntryDb.count(), 1);
            endpoint.done();
        } finally { await db.close(); }
    });
});
