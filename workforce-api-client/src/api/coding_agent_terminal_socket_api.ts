import { Subject, Subscription } from "rxjs";
import { WebsocketAPI, WebsocketApiCreationArgs, WebsocketApiInstanceOptions } from "./base/websocket_api.js";

/*
 * Messages a machine sends to a terminal: sessions, models, attached,
 * detached, output, exit and error, plus offline from the relay.
 */
export interface CodingAgentTerminalEvent {
    type: string;
    [key: string]: unknown;
}

/**
 * A terminal on one of the user's registered machines, relayed through
 * /coding-agent/terminal/:orgId/:agentId. Each instance is one connection.
 */
export class CodingAgentTerminalSocketAPI extends WebsocketAPI {
    private eventSubject = new Subject<CodingAgentTerminalEvent>();

    static create(options: WebsocketApiInstanceOptions): CodingAgentTerminalSocketAPI {
        return new CodingAgentTerminalSocketAPI({
            basePath: options.basePath ? `${options.basePath}/${options.path}` : `/workforce-api/${options.path}`,
            baseUrl: options.baseUrl,
            accessToken: options.accessToken,
            unAuthorizedCallBack: options.unAuthorizedCallBack,
        });
    }

    constructor(args: WebsocketApiCreationArgs) {
        super(args);
    }

    public subscribe(callback: (event: CodingAgentTerminalEvent) => void): Subscription {
        return this.eventSubject.subscribe(callback);
    }

    public sendTerminalMessage(message: CodingAgentTerminalEvent): void {
        this.send(message).catch((error: Error) => {
            console.error("Failed to send terminal message", error);
        });
    }

    public async handleMessages(data: any): Promise<void> {
        if (data.success === true) {
            return;
        } else if (data.success === false) {
            this.unAuthorizedCallBack?.();
            return;
        }
        await super.handleMessages(data);
        this.eventSubject.next(data as CodingAgentTerminalEvent);
    }

    public close(): void {
        super.close();
        this.eventSubject.complete();
    }
}
