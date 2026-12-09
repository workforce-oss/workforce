import { Op } from "sequelize";
import type { Channel } from "../objects/channel/base.js";
import type { ChannelMessageEvent } from "../objects/channel/model.js";
import { InboxEntryDb } from "./db.js";

export async function recordIncoming(event: ChannelMessageEvent, provider: boolean) {
    if (event.inboxOrigin || (!event.message && !event.image && !event.inboxFragment)) return;
    const text = event.message || (event.image ? "[Image]" : "");
    const data = event.channelMessageData;
    const threadId = String(data?.threadId || data?.thread_id || data?.thread_ts || data?.ts || event.taskExecutionId || event.messageId);
    const sourceKey = provider ? "provider/" + event.messageId : JSON.stringify([event.senderId, event.inboxFragment?.eventId || event.messageId]);
    await InboxEntryDb.bulkCreate([{ channelId: event.channelId, sourceKey,
        remoteId: provider ? event.messageId : null, threadId, sender: event.senderId, text,
            stream: event.inboxFragment ? { key: event.senderId + "/" + event.messageId, final: event.inboxFragment.final } : null, status: "received" }],
        { ignoreDuplicates: true });
}

export async function deliverQueued(channels: Map<string, Channel>) {
    if (!channels.size) return;
    const channelIds = [...channels.keys()];
    // A crash after a remote send has an ambiguous outcome. Never automatically repeat it.
    await InboxEntryDb.update({ status: "unconfirmed" }, { where: { channelId: channelIds, status: "sending",
        updatedAt: { [Op.lt]: new Date(Date.now() - 300_000) } } });
    const rows = await InboxEntryDb.findAll({ where: { channelId: channelIds, status: ["queued", "pending-receipt"] },
        order: [["createdAt", "ASC"], ["id", "ASC"]], limit: 50 });
    for (const row of rows) {
        const channel = channels.get(row.channelId);
        if (!channel) continue;
        if (row.status === "pending-receipt") {
            if (channel.config.type === "native-channel" && row.threadId) {
                const executionId = row.sourceKey!.split("/")[1];
                if (!await channel.getThreadId(executionId)) await channel.establishSession(executionId, { threadId: row.threadId });
            }
            const [claimed] = await InboxEntryDb.update({ status: "receipt" }, { where: { id: row.id, status: "pending-receipt" } });
            if (claimed) channel.subject.next({ channelId: row.channelId, senderId: row.sender, message: row.text,
                messageId: row.id, users: [row.sender], taskExecutionId: row.sourceKey!.split("/")[1],
                channelMessageData: { threadId: row.threadId, inboxReceipt: true }, inboxOrigin: true });
            continue;
        }
        const [claimed] = await InboxEntryDb.update({ status: "sending" }, { where: { id: row.id, status: "queued" } });
        if (!claimed) continue;
        try {
            const receipt = await channel.sendFromInbox(row.publicItem());
            await row.update({ ...receipt, status: "sent" });
        } catch {
            await row.update({ status: "unconfirmed" });
        }
    }
}
