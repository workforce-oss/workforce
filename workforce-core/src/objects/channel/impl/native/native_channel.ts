import { Configuration } from "../../../../config/configuration.js";
import { Subscription } from "rxjs";
import { Logger } from "../../../../logging/logger.js";
import { WebhookAuthClaimsValidation, WebhookRoute, WebhookRouteManager } from "../../../../manager/webhook_route_manager.js";
import { VariablesSchema } from "../../../base/variables_schema.js";
import { Channel } from "../../base.js";
import { ChannelMessageDb } from "../../db.message.js";
import { ChannelConfig, ChannelMessageEvent, InboxDeliveryReceipt, InboxMessage, MessageRequest } from "../../model.js";
import { NativeChannelMetadata } from "./native_channel_metadata.js";
import { NativeChannelFormEvent, NativeChannelMessage } from "./native_channel_model.js";
import { CollaborationForms } from "../../../tool/impl/collaboration/collaboration_forms.js";
import { isUuid } from "../../../../util/util.js";
import { NativeChannelVoiceInterface } from "./native_channel_voice_interface.js";
import { RequestHandler } from "express";
import { jsonParse } from "../../../../util/json.js";
import { TaskExecutionDb } from "../../../task/db.task_execution.js";

export class NativeChannel extends Channel {
    logger = Logger.getInstance("NativeChannel");
    webhookRoute: WebhookRoute;
    webhookPath: string;
    subscription?: Subscription;
    voiceInterface?: NativeChannelVoiceInterface;
    ensureRouteDaemon?: NodeJS.Timeout;

    constructor(config: ChannelConfig, onFailure: (objectId: string, error: string) => void) {
        super(config, onFailure);
        this.webhookPath = `/${config.orgId}/${this.config.id}/chat`;

        let claims: Record<string, WebhookAuthClaimsValidation> | undefined = undefined
        if (config.variables?.oauth2_claims) {
            claims = jsonParse<Record<string, WebhookAuthClaimsValidation>>(config.variables?.oauth2_claims as string);
        }

        this.webhookRoute = {
            objectId: config.id!,
            path: this.webhookPath,
            orgId: config.orgId,
            authOptions: {
                authRequired: !config.variables?.anonymous_access,
                // Without a channel-specific issuer, chat users sign in with the engine's own identity provider.
                // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
                issuerBaseURL: (config.variables?.oauth2_issuer_uri as string | undefined) || Configuration.OAuth2IssuerUri,
                // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
                audience: (config.variables?.oauth2_audience as string | undefined) || Configuration.OAuth2Audience,
                claims
            },
            client_identifier: "threadId",
            webSocket: true
        };
        // do a short delay to ensure any existing destroy() calls have completed
        this.initWebsocket();
        this.ensureRoute();
    }

    public static defaultConfig(orgId: string): ChannelConfig {
        return NativeChannelMetadata.defaultConfig(orgId);
    }

    private initWebsocket() {
        WebhookRouteManager.getInstance().then((manager) => {
            manager.addRoute(this.webhookRoute);
            this.logger.debug(`initWebsocket() added route ${JSON.stringify(this.webhookRoute)}`);
            if (this.subscription) {
                this.subscription.unsubscribe();
            }
            this.subscription = manager.subscribeToWebhookEvents(this.config.orgId, this.config.id!, this.webhookRoute.path, (event) => {
                // Messages are not logged: form submissions carry secret values.
                this.logger.debug(`Received event for path=${event.path}`);
                const message = jsonParse<NativeChannelMessage>(event.body as string);
                if (!message) {
                    this.logger.error(`Invalid message received ${event.body as string}`);
                    return;
                }
                // An authenticated client speaks as its token's subject, whatever it claims in the message.
                if (event.authenticatedSubject) {
                    message.senderId = event.authenticatedSubject;
                }
                this.handleMessage(message).catch((error) => {
                    this.logger.error(`Error handling message `, error);
                });
            });
            this.logger.debug(`initWebsocket() subscribed to events for orgId=${this.config.orgId}, objectId=${this.config.id}`);
        }).catch((error: Error) => {
            this.logger.error(`initWebsocket() error adding route `, error);
            this.onFailure?.(this.config.id!, error.message);
        });
    }

    /*
     * A person answered a form a worker sent into this conversation. The
     * answers reach the worker through CollaborationForms, with private values
     * replaced by secret references; the conversation's clients learn the result.
     */
    private async handleFormSubmission(message: NativeChannelMessage): Promise<void> {
        const submission = message.form;
        let event: NativeChannelFormEvent;
        if (!submission || !isUuid(submission.formId)) {
            event = { type: "form-error", formId: submission?.formId ?? "", message: "Invalid form submission" };
        } else {
            const result = await CollaborationForms.submit({
                orgId: this.config.orgId,
                formId: submission.formId,
                values: submission.values,
                privateFields: submission.privateFields ?? [],
                userId: message.senderId,
                channelId: this.config.id!,
            });
            event = "form" in result
                ? { type: "form-submitted", formId: submission.formId, form: result.form }
                : { type: "form-error", formId: submission.formId, message: result.message };
        }
        const manager = await WebhookRouteManager.getInstance();
        manager.sendWebhookEvent({
            orgId: this.config.orgId,
            objectId: this.config.id!,
            path: this.webhookPath,
            clientId: message.threadId,
            body: event,
        });
    }

    private ensureRoute() {
        if (this.ensureRouteDaemon) {
            clearInterval(this.ensureRouteDaemon);
        }
        this.ensureRouteDaemon = setInterval(() => {
            WebhookRouteManager.routeExists(this.webhookRoute.path).then((exists) => {
                if (!exists) {
                    this.initWebsocket();
                }
            }).catch((error: Error) => {
                this.logger.error(`Error checking if route exists: ${error.message}`);
            });
        }, 1000 * 5);
    }

    private async handleMessage(message: NativeChannelMessage): Promise<void> {
        this.logger.debug(`Received message messageId=${message.messageId} command=${message.command ?? "message"}`);
        let threadId: string | undefined = message.threadId;
        let sessionId: string | undefined = message.taskExecutionId;

        if (sessionId) {
            threadId = await this.dataCache.sessionThreads.get(sessionId) ?? threadId;
        } else if (threadId) {
            sessionId = await this.dataCache.threadSessions.get(threadId) ?? sessionId;
        }

        if (message.command === "join") {
            if (sessionId) {
                await this.addUser(sessionId);
            }
            return;
        }

        if (message.command === "form") {
            await this.handleFormSubmission(message);
            return;
        }

        const channelEvent: ChannelMessageEvent = {
            channelId: this.config.id!,
            senderId: message.senderId,
            users: [message.senderId],
            messageId: message.messageId,
            message: message.text,
            taskExecutionId: sessionId,
            channelMessageData: {
                "threadId": threadId,
            }
        }

        if (message.toolCalls) {
            channelEvent.toolCalls = message.toolCalls?.map((toolCall) => {
                return {
                    name: toolCall.name ?? "",
                    arguments: toolCall.arguments ?? {},
                    call_id: toolCall.call_id,
                    sessionId: sessionId ?? threadId,
                    result: toolCall.result,
                    humanState: toolCall.humanState,
                    toolRequestId: toolCall.toolRequestId,
                    toolType: toolCall.toolType,
                    timestamp: toolCall.timestamp,
                    image: toolCall.image
                }
            });
            if (channelEvent.toolCalls?.some(tc => tc.result)) {
                channelEvent.messageType = "tool-response";
            } else {
                channelEvent.messageType = "tool-call"
            }
        }
        if (message.image) {
            channelEvent.image = message.image;
        }

        this.logger.debug(`NativeChannel.handleMessage() Emitting message event ${JSON.stringify(channelEvent)}`);
        this.subject.next(channelEvent);

    }

    private async addUser(taskExecutionId: string) {
        const threadId = await this.dataCache.sessionThreads.get(taskExecutionId);
        if (!threadId) {
            this.logger.error(`No thread found for taskExecutionId=${taskExecutionId}`);
            throw new Error(`No thread found for taskExecutionId=${taskExecutionId}`);
        }
        this.logger.debug(`addUser() threadId=${threadId}`);
        // broadcast all messages
        const messages = await ChannelMessageDb.findAll({
            where: {
                taskExecutionId: taskExecutionId,
                channelId: this.config.id,
            }
        });

        const manager = await WebhookRouteManager.getInstance();

        // wait 1 second1 before sending messages to ensure the client has had time to connect
        await new Promise((resolve) => setTimeout(resolve, 1000));

        const taskExecution = await TaskExecutionDb.findByPk(taskExecutionId);
        if (taskExecution?.status === "completed") {
            this.logger.debug(`addUser() Task execution ${taskExecutionId} is completed, not sending messages`);
            return;
        }

        messages.forEach((message) => {
            const request: MessageRequest | undefined = jsonParse(message.request);
            if (!request) {
                this.logger.error(`addUser() Invalid message request ${message.request}`);
                return;
            }
            const nativeMessage: NativeChannelMessage = {
                threadId: threadId,
                senderId: request.workerId,
                messageId: request.messageId,
                timestamp: request.timestamp,
                text: request.message,
                final_part: request.final,
                image: request.image
            }
            this.logger.debug(`addUser() sending message in channel ${this.config.id} message=${nativeMessage.text}`);
            manager.sendWebhookEvent({
                body: nativeMessage,
                objectId: this.config.id!,
                orgId: this.config.orgId,
                path: this.webhookPath,
                clientId: threadId
            })
        });
    }

    join(workerId: string, token: string, username?: string): Promise<void> {
        return this.dataCache.workerIdsToChannelUserIds.set(workerId, username ?? "Assistant");
    }

    async establishSession(taskExecutionId: string, originalMessageData?: Record<string, string>): Promise<void> {
        if (await this.dataCache.sessionThreads.has(taskExecutionId) || await this.dataCache.threadSessions.has(taskExecutionId)) {
            this.logger.debug(`establishSession() Task execution ${taskExecutionId} already has a session`);
            return;
        }
        // A task started by a message continues its thread; one started otherwise, by a resource or a
        // tracker, gets a thread of its own in the channel, named after the task.
        const threadId = originalMessageData?.threadId ?? taskExecutionId;
        this.logger.debug(`establishSession() taskExecutionId=${taskExecutionId} threadId=${threadId}`);
        await this.dataCache.sessionThreads.set(taskExecutionId, threadId);
        await this.dataCache.threadSessions.set(threadId, taskExecutionId);
        if (!originalMessageData?.threadId) {
            return;
        }

        WebhookRouteManager.getInstance().then((manager) => {
            manager.sendWebhookEvent({
                body: {
                    type: "webrtc-session-response",
                    sessionId: taskExecutionId,
                    ...originalMessageData
                    
                },
                objectId: this.config.id!,
                orgId: this.config.orgId,
                path: this.webhookPath,
                clientId: threadId
            })
        }).catch((error: Error) => {
            this.logger.error(`Error sending message to client: ${error.message}`);
        });

    }

    async leave(): Promise<void> {
        // nothing to do    
    }

    /**
     * Shows an inbox message in the conversation's open chat sockets.
     */
    protected async publishInboxMessage(message: InboxMessage): Promise<InboxDeliveryReceipt> {
        const threadId = message.threadId || message.id;
        const nativeMessage: NativeChannelMessage = {
            senderId: message.senderId,
            text: message.text,
            threadId,
            timestamp: Date.now(),
            messageId: message.id,
            final_part: true,
        };
        const manager = await WebhookRouteManager.getInstance();
        manager.sendWebhookEvent({
            orgId: this.config.orgId,
            objectId: this.config.id!,
            path: this.webhookPath,
            clientId: threadId,
            body: nativeMessage,
        });
        return {
            threadId,
        };
    }

    async message(message: MessageRequest): Promise<void> {
        this.logger.debug(`message() sending message for workerId=${message.workerId} in channel ${this.config.id} message=${message.message}`);
        this.logger.debug(`message() toolcall count ${message.toolCalls?.length ?? 0}`)
        this.logger.debug(`message() ${JSON.stringify(message)}`)
        const threadId = await this.dataCache.sessionThreads.get(message.taskExecutionId);
        if (!threadId) {
            this.logger.error(`No thread found for taskExecutionId=${message.taskExecutionId}`);
            throw new Error(`No thread found for taskExecutionId=${message.taskExecutionId}`);
        }

        const userName = (await this.dataCache.workerIdsToChannelUserIds.get(message.workerId)) ?? "Assistant";

        const nativeMessage: NativeChannelMessage = {
            threadId: threadId,
            senderId: message.workerId,
            messageId: message.messageId,
            timestamp: message.timestamp,
            text: message.message,
            final_part: message.final,
            image: message.image,
            taskExecutionId: message.taskExecutionId,
            displayName: userName
        }

        if (message.toolCalls) {
            nativeMessage.toolCalls = message.toolCalls.map((toolCall) => {
                return {
                    name: toolCall.name,
                    arguments: toolCall.arguments,
                    call_id: toolCall.call_id,
                    sessionId: message.taskExecutionId,
                    result: toolCall.result,
                    humanState: toolCall.humanState,
                    toolType: toolCall.toolType,
                    toolRequestId: toolCall.toolRequestId,
                    timestamp: toolCall.timestamp,
                    image: toolCall.image,
                    taskExecutionId: message.taskExecutionId
                }
            });

            // if (message.toolCalls?.some(tc => tc.result)) {
            //     nativeMessage.final_part = true;
            // }
        }
        if (message.image) {
            nativeMessage.image = message.image;
        }
        WebhookRouteManager.getInstance().then((manager) => {
            manager.sendWebhookEvent({
                body: nativeMessage,
                objectId: this.config.id!,
                orgId: this.config.orgId,
                path: this.webhookPath,
                clientId: threadId
            })
        }).catch((error: Error) => {
            this.logger.error(`Error sending message to client: ${error.message}`);
        });

        this.voiceInterface?.handleTextMessage(nativeMessage.threadId, nativeMessage.text);
    }

    webhookHandler: RequestHandler = (req, res) => {
        this.logger.debug(`webhookHandler() req=${JSON.stringify(req.body)}`);
        res.status(200).send("OK");
    }


    async destroy(): Promise<void> {
        this.logger.info(`destroy() channel ${this.config.id}`);
        if (this.ensureRouteDaemon) {
            clearInterval(this.ensureRouteDaemon);
        }
        if (this.subscription) {
            this.subscription.unsubscribe();
        }
        if (this.voiceInterface) {
            this.voiceInterface.destroy();
        }
        const manager = await WebhookRouteManager.getInstance();
        manager.removeRoute(this.webhookRoute);

        return super.destroy();
    }

    static VariablesSchema(): VariablesSchema {
        return NativeChannelMetadata.variablesSchema();
    }

}