import { BaseConfig, ToolCall } from "../base/model.js";

export interface ChannelMessageEvent {
    channelId: string;
    senderId: string;
    messageId: string;
    message: string;
    users: string[];
    image?: string;
    taskExecutionId?: string;
    channelMessageData?: Record<string, unknown>;
    messageType?: string;
    toolCalls?: ToolCall[] | null;
    // Already recorded in the channel inbox, so the broker does not record it again.
    inboxOrigin?: boolean;
    // Part of a streamed incoming message. Only the final part is recorded in the inbox.
    partial?: { eventId: string; final: boolean };
}

export const ChannelMessageDataKey = "channelMessageData";

export interface MessageRequest {
    channelId: string;
    workerId: string;
    taskExecutionId: string;
    senderId: string;
    messageId: string;
    message: string;
    timestamp: number;
    image?: string;
    toolCalls?: ToolCall[] | null;
    final?: boolean;
    username?: string;
    newConversation?: boolean;
    channelMessageData?: Record<string, unknown>;
    ignoreResponse?: boolean;
    messageType?: string;
    completionFunction?: Record<string, unknown>;
}

export interface ChannelMessage {
    id: string;
    channelId: string;
    taskExecutionId: string;
    status: ChannelMessageStatus;
    request?: MessageRequest;
    channelMessageId?: string;
}

export type ChannelMessageStatus = "awaiting-response" | "response-received" | "error";

export interface ChannelSession {
    id: string;
    taskExecutionId: string;
    channelId: string;
    status: ChannelSessionStatus;
    channelThreadId?: string;
}

export type ChannelSessionStatus = "started" | "complete" | "error";


export type ChannelType = typeof channelTypes[number];

export const channelTypes = [
    "mock-channel",
    "slack-channel",
    "native-channel",
    "discord-channel",
    "custom-channel",
] as const;

export interface ChannelConfig extends BaseConfig {
    type: ChannelType;
}

export type InboxMessageStatus = "queued" | "sending" | "sent" | "unconfirmed" | "received";

export type InboxCard =
    | { type: "form"; formId: string }
    | { type: "workflow"; flowId: string }
    | { type: "coding-run"; runId: string };

/*
 * A durable entry in a channel's timeline. Human sends, incoming provider
 * messages, final worker replies, imported provider history and cards.
 */
export interface InboxMessage {
    id: string;
    channelId: string;
    threadId: string;
    senderId: string;
    text: string;
    status: InboxMessageStatus;
    timestamp: number;
    replyTo?: string;
    remoteId?: string;
    taskExecutionId?: string;
    card?: InboxCard;
}

export interface InboxThread {
    id: string;
    title: string;
    updated: number;
    taskExecutionIds: string[];
}

/*
 * Published by any process (for example the REST API) and handled by the
 * engine process that owns the channel.
 */
export type InboxEvent =
    | { type: "deliver"; channelId: string; messageId: string }
    | { type: "notify"; channelId: string; taskExecutionId: string; threadId: string; senderId: string; messageId: string; text: string };

export interface RemoteMessage {
    remoteId: string;
    threadId: string;
    senderId: string;
    text: string;
    timestamp: number;
}

export interface RemoteMessagePage {
    messages: RemoteMessage[];
    next?: string;
}

export interface InboxDeliveryReceipt {
    threadId: string;
    remoteId?: string;
}

/*
 * Reads a provider's message history. Implemented by channel types whose
 * provider keeps history (Slack, Discord).
 */
export interface ChannelHistory {
    list(args: { threadId?: string; cursor?: string }): Promise<RemoteMessagePage>;
}
