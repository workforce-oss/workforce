import { REST, Routes, ChannelType } from "discord.js";
import { ChannelConfig, ChannelHistory, RemoteMessage, RemoteMessagePage } from "../../model.js";

const PAGE_SIZE = 50;
const threadTypes = [ChannelType.PublicThread, ChannelType.PrivateThread, ChannelType.AnnouncementThread];

interface DiscordMessage {
    id: string;
    content: string;
    author: { id: string };
    timestamp: string;
    thread?: { id: string };
    attachments?: { filename: string }[];
}

interface DiscordChannelInfo {
    parent_id: string;
    type: number;
}

export class DiscordChannelHistory implements ChannelHistory {
    private client: REST;
    private channelId: string;

    constructor(config: ChannelConfig) {
        const token = config.variables?.bot_token;
        const channelId = config.variables?.channel_id;
        if (typeof token !== "string" || !token || typeof channelId !== "string" || !channelId) {
            throw new Error("DiscordChannelHistory() configure the channel ID and bot token");
        }
        this.client = new REST({ version: "10", retries: 0, timeout: 10000 }).setToken(token);
        this.channelId = channelId;
    }

    async list(args: { threadId?: string; cursor?: string }): Promise<RemoteMessagePage> {
        const { threadId, cursor } = args;
        if (threadId) {
            const info = await this.client.get(Routes.channel(threadId)) as DiscordChannelInfo;
            // Only read threads that belong to the configured channel.
            if (info.parent_id !== this.channelId || !threadTypes.includes(info.type)) {
                throw new Error(`DiscordChannelHistory.list() thread ${threadId} is not in channel ${this.channelId}`);
            }
        }
        const query = new URLSearchParams({ limit: String(PAGE_SIZE) });
        if (cursor) {
            query.set("before", cursor);
        }
        const page = await this.client.get(Routes.channelMessages(threadId ?? this.channelId), { query }) as DiscordMessage[];

        const messages: RemoteMessage[] = page.map((message) => ({
            remoteId: message.id,
            threadId: threadId ?? message.thread?.id ?? message.id,
            senderId: message.author.id,
            // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
            text: message.content || message.attachments?.map((file) => file.filename).join(", ") || "[Discord message]",
            timestamp: new Date(message.timestamp).getTime(),
        }));
        return {
            messages,
            next: page.length === PAGE_SIZE ? page[page.length - 1].id : undefined,
        };
    }
}
