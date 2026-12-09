import { WebsocketAPI, WebsocketApiCreationArgs, WebsocketApiInstanceOptions } from "./base/websocket_api.js";
import { Subject, Subscription } from "rxjs";
import { NativeChannelFormSubmission, NativeChannelMessage } from "workforce-core/model";

export class NativeChatSocketAPI extends WebsocketAPI {
    static instance: NativeChatSocketAPI | undefined;
    private eventSubject?: Subject<NativeChannelMessage>;
    private chatMessageCallback?: (message: NativeChannelMessage) => void;

    static getInstance(options: WebsocketApiInstanceOptions): NativeChatSocketAPI {
        if (!NativeChatSocketAPI.instance || options.accessToken !== NativeChatSocketAPI.instance.currentAuthToken) {
            if (NativeChatSocketAPI.instance) {
                NativeChatSocketAPI.instance.close();
            }
            NativeChatSocketAPI.instance = new NativeChatSocketAPI({
                basePath: options.basePath ? `${options.basePath}/${options.path}` : `/workforce-api/${options.path}`,
                baseUrl: options.baseUrl,
                accessToken: options.accessToken,
                anonymous: options.anonymous,
                unAuthorizedCallBack: options.unAuthorizedCallBack,
            });

        }
        return NativeChatSocketAPI.instance;
    }

    constructor(args: WebsocketApiCreationArgs) {
        super(args);
        this.eventSubject = new Subject<NativeChannelMessage>();
        this.subscribeToChatMessages();
    }

    public setChatMessageCallback(callback: (message: NativeChannelMessage) => void): void {
        this.chatMessageCallback = callback;
    }

    private subscribeToChatMessages(): void {
        this.eventSubject?.subscribe((event: NativeChannelMessage) => {
            this.chatMessageCallback?.(event);
        });
    }

    public subscribe(callback: (message: NativeChannelMessage) => void): Subscription {
        return this.eventSubject?.subscribe(callback);
    }

    public sendChatMessage(message: NativeChannelMessage, callback?: {messageType: string, callback: (data: any) => void}): void {
        this.send(message, callback);
    }

    /**
     * Answers a form a worker sent into the conversation. The channel replies
     * with a NativeChannelFormEvent ("form-submitted" or "form-error") to the
     * conversation's subscribers.
     */
    public submitForm(args: { senderId: string, threadId: string, submission: NativeChannelFormSubmission }): void {
        const message: NativeChannelMessage = {
            command: "form",
            senderId: args.senderId,
            threadId: args.threadId,
            messageId: crypto.randomUUID(),
            text: "",
            timestamp: Date.now(),
            form: args.submission,
        };
        this.send(message).catch((error: Error) => {
            console.error("Failed to submit form", error);
        });
    }

    public async handleMessages(data: any): Promise<void> {
        if (data.success) {
            console.log("Auth successful");
            return;
        } else if (data.success === false) {
            console.log("Auth failed");
            this.unAuthorizedCallBack?.();
            return;
        }
        await super.handleMessages(data);
        if (data.type === "webrtc-session-response") return;
        this.eventSubject?.next(data);
    }
}