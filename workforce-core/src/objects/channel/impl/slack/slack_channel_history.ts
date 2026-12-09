import { WebClient } from "@slack/web-api";
import { ChannelConfig, ChannelHistory, RemoteMessage, RemoteMessagePage } from "../../model.js";

const PAGE_SIZE = 15;

/*
 * Cursors are prefixed: "c:" is a Slack pagination cursor and "t:" is a
 * message timestamp used when Slack reports more messages without a cursor.
 */
export class SlackChannelHistory implements ChannelHistory {
    private client: WebClient;
    private channelId: string;

    constructor(config: ChannelConfig) {
        const token = config.variables?.history_token ?? config.variables?.bot_token;
        const channelId = config.variables?.channel_id;
        if (typeof token !== "string" || !token || typeof channelId !== "string" || !channelId) {
            throw new Error("SlackChannelHistory() configure the channel ID and a bot or history token");
        }
        this.client = new WebClient(token, {
            retryConfig: {
                retries: 0,
            },
            rejectRateLimitedCalls: true,
        });
        this.channelId = channelId;
    }

    async list(args: { threadId?: string; cursor?: string }): Promise<RemoteMessagePage> {
        const { threadId, cursor } = args;
        const paging: { channel: string; limit: number; cursor?: string; oldest?: string; latest?: string } = {
            channel: this.channelId,
            limit: PAGE_SIZE,
        };
        if (cursor?.startsWith("c:")) {
            paging.cursor = cursor.slice(2);
        } else if (cursor?.startsWith("t:")) {
            // Replies are listed oldest first, channel history newest first.
            if (threadId) {
                paging.oldest = cursor.slice(2);
            } else {
                paging.latest = cursor.slice(2);
            }
        }
        const page = threadId
            ? await this.client.conversations.replies({ ...paging, ts: threadId })
            : await this.client.conversations.history(paging);

        const messages: RemoteMessage[] = [];
        for (const message of page.messages ?? []) {
            if (!message.ts) {
                continue;
            }
            messages.push({
                remoteId: message.ts,
                threadId: message.thread_ts ?? message.ts,
                senderId: message.user ?? message.bot_id ?? "Slack",
                // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
                text: message.text || message.files?.map((file) => file.name).join(", ") || "[Slack message]",
                timestamp: Number(message.ts) * 1000,
            });
        }

        let next: string | undefined;
        if (page.response_metadata?.next_cursor) {
            next = `c:${page.response_metadata.next_cursor}`;
        } else if (page.has_more && messages.length > 0) {
            next = `t:${messages[messages.length - 1].remoteId}`;
        }
        return {
            messages,
            next,
        };
    }
}
