import { InboxCard, InboxMessage, InboxThread } from "workforce-core/model";
import { RestApiInstanceOptions } from "./base/rest_api.js";
import { ChannelSubResourceApi, ChannelSubResourceCallOptions } from "./channel_api.js";

/*
 * A message to send, or a workflow to share with { card: { type: "workflow", flowId } }.
 * Reusing an id retries the same send.
 */
export interface InboxSendRequest {
    id?: string;
    text?: string;
    threadId?: string;
    replyTo?: string;
    card?: InboxCard;
}

export interface InboxHistoryPage {
    messages: InboxMessage[];
    next?: string;
}

/**
 * A channel's inbox: /orgs/:orgId/flows/:flowId/channels/:channelId/inbox
 */
export class InboxAPI extends ChannelSubResourceApi<InboxMessage, string> {
    static instance: InboxAPI | undefined;
    static getInstance(options?: RestApiInstanceOptions): InboxAPI {
        if (!InboxAPI.instance || options?.accessToken !== InboxAPI.instance.accessToken) {
            InboxAPI.instance = new InboxAPI({
                basePath: options?.basePath ?? "/workforce-api",
                resource: "inbox",
                objectType: "inbox-message",
                baseUrl: options?.baseUrl,
                accessToken: options?.accessToken,
                unAuthorizedCallBack: options?.unAuthorizedCallBack,
                validate: () => []
            });
        }
        return InboxAPI.instance;
    }

    public async send(request: InboxSendRequest, options: ChannelSubResourceCallOptions): Promise<InboxMessage> {
        return await this.call<InboxMessage>({
            method: "POST",
            subpath: "",
            body: request,
            options: {
                rootResources: this.rootResources(options),
            },
        });
    }

    public async threads(options: ChannelSubResourceCallOptions): Promise<InboxThread[]> {
        return await this.call<InboxThread[]>({
            method: "GET",
            subpath: "/threads",
            options: {
                rootResources: this.rootResources(options),
            },
        });
    }

    /**
     * Imports a page of the provider's history (Slack and Discord channels).
     */
    public async history(options: ChannelSubResourceCallOptions & { threadId?: string, cursor?: string }): Promise<InboxHistoryPage> {
        const queryParams: Record<string, string> = {};
        if (options.threadId) {
            queryParams.threadId = options.threadId;
        }
        if (options.cursor) {
            queryParams.cursor = options.cursor;
        }
        return await this.call<InboxHistoryPage>({
            method: "GET",
            subpath: "/history",
            options: {
                rootResources: this.rootResources(options),
                queryParams,
            },
        });
    }
}
