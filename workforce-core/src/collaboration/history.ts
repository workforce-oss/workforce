import { WebClient } from "@slack/web-api";
import { REST, Routes, ChannelType } from "discord.js";
import { CredentialDb } from "../objects/credential/db.js";
import { CredentialHelper } from "../objects/credential/helper.js";
import { ChannelDb } from "../objects/channel/db.js";
import { InboxEntryDb } from "./db.js";
import { InboxError } from "./state.js";
import type { InboxItem } from "./model.js";

type RemoteMessage = { id: string; thread: string; sender: string; text: string; date: Date };
type DiscordMessage = { id: string; content: string; author: { id: string; username: string }; timestamp: string;
    thread?: { id: string }; attachments?: { filename: string }[] };

export async function providerHistory(channel: ChannelDb, cursor?: string, parent?: string) {
    if (!["slack-channel", "discord-channel"].includes(channel.type)) throw new InboxError(400, "Use the Workforce timeline for this channel.");
    const anchor = parent && await InboxEntryDb.findOne({ where: { id: parent, channelId: channel.id } });
    if (parent && (!anchor || anchor.state || anchor.sourceKey?.startsWith("receipt/"))) throw new InboxError(404, "Thread unavailable.");
    const thread = anchor ? anchor.threadId : "";
    if (parent && !thread) throw new InboxError(409, "This message has no provider thread yet.");
    const config = channel.toModel();
    if (config.credential && !await CredentialDb.count({ where: { orgId: channel.orgId, id: config.credential } })) throw new InboxError(403, "Channel credential unavailable.");
    const vars = (await CredentialHelper.instance.mergeCredential(config, "channel")).variables;
    const token = channel.type === "slack-channel" ? vars?.history_token || vars?.bot_token : vars?.bot_token, destination = vars?.channel_id;
    if (typeof token !== "string" || !token || typeof destination !== "string" || !destination) throw new InboxError(409, "Configure the channel ID and bot token first.");
    let messages: RemoteMessage[];
    let next: string | undefined;
    try {
        if (channel.type === "slack-channel") {
            const api = new WebClient(token, { retryConfig: { retries: 0 }, rejectRateLimitedCalls: true });
            const paging = { channel: destination, limit: 15, cursor: cursor?.startsWith("c:") ? cursor.slice(2) : undefined,
                ...(cursor?.startsWith("t:") ? { [thread ? "oldest" : "latest"]: cursor.slice(2) } : {}) };
            const page = thread ? await api.conversations.replies({ ...paging, ts: thread }) : await api.conversations.history(paging);
            messages = (page.messages ?? []).filter(m => !!m.ts).map(m => ({
                id: m.ts!, thread: m.thread_ts || m.ts!, sender: m.user || m.bot_id || "Slack",
                text: m.text || m.files?.map(f => f.name).join(", ") || "[Slack message]",
                date: new Date(Number(m.ts) * 1000)
            }));
            if (page.response_metadata?.next_cursor) next = "c:" + page.response_metadata.next_cursor;
            else if (page.has_more && messages.length) next = "t:" + messages[messages.length - 1].id;
        } else {
            const api = new REST({ version: "10", retries: 0, timeout: 10000 }).setToken(token);
            if (thread) {
                let info: { parent_id: string; type: number };
                try { info = await api.get(Routes.channel(thread)) as typeof info; }
                catch (error) {
                    if ((error as { status?: number }).status === 404) return { items: [], next: null };
                    throw error;
                }
                if (info.parent_id !== destination || ![ChannelType.PublicThread, ChannelType.PrivateThread, ChannelType.AnnouncementThread].includes(info.type)) throw new InboxError(404, "Thread unavailable.");
            }
            const query = new URLSearchParams({ limit: "50" });
            if (cursor) query.set("before", cursor);
            const page = await api.get(Routes.channelMessages(thread || destination), { query }) as DiscordMessage[];
            messages = page.map(m => ({ id: m.id, thread: thread || m.thread?.id || m.id, date: new Date(m.timestamp),
                text: m.content || m.attachments?.map(a => a.filename).join(", ") || "[Discord message]", sender: m.author.id }));
            if (page.length === 50) next = page[page.length - 1].id;
        }
    } catch (e) {
        if (e instanceof InboxError) throw e;
        throw new InboxError(502, "Provider history unavailable. Check channel membership, history permissions and provider rate limits.");
    }
    const items: InboxItem[] = [];
    for (const m of messages) {
        const already = await InboxEntryDb.findOne({ where: { channelId: channel.id, remoteId: m.id } });
        if (already) { items.push(already.publicItem()); continue; }
        const sourceKey = "provider/" + m.id;
        const [row] = await InboxEntryDb.findOrCreate({ where: { channelId: channel.id, sourceKey }, defaults: {
            channelId: channel.id, sourceKey, remoteId: m.id, sender: m.sender, text: m.text, threadId: m.thread,
            status: "received", createdAt: m.date, updatedAt: m.date,
        } });
        items.push(row.publicItem());
    }
    return { items, next: next ?? null };
}
