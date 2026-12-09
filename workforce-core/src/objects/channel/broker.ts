import { randomUUID } from "crypto";
import { Subject, Subscription } from "rxjs";
import { Op } from "sequelize";
import { Configuration } from "../../config/configuration.js";
import { Logger } from "../../logging/logger.js";
import { SubjectFactory } from "../../manager/impl/subject_factory.js";
import { jsonStringify } from "../../util/json.js";
import { BaseBroker, BrokerConfig } from "../base/broker.js";
import { ObjectError } from "../base/model.js";
import { Channel } from "./base.js";
import { ChannelMessageDb } from "./db.message.js";
import { ChannelSessionDb } from "./db.session.js";
import { InboxMessageCreationAttributes, InboxMessageDb } from "./db.inbox_message.js";
import { ChannelHistoryFactory } from "./factory/history_factory.js";
import { BrokerMode } from "../../manager/impl/subject_factory.js";
import { ChannelConfig, ChannelMessageEvent, ChannelSessionStatus, InboxCard, InboxEvent, InboxMessage, MessageRequest } from "./model.js";
import { ObjectType } from "../base/factory/types.js";

// A delivery still "sending" after this long has an unknown outcome and is never repeated automatically.
const STALE_DELIVERY_MS = 300_000;

export class ChannelBroker extends BaseBroker<ChannelConfig, Channel, ChannelMessageEvent> {
	objectType: ObjectType = "channel";
	logger = Logger.getInstance("ChannelBroker");

	private requestSubject = new Subject<MessageRequest>();
	private messageSubject = new Subject<ChannelMessageEvent>();
	private inboxSubject = new Subject<InboxEvent>();
	private errorSubscriptions: Map<string, Subscription>;
	private channelSubjects = new Map<string, Subject<ChannelMessageEvent>>();
	private channelSubscribers = new Map<string, Set<Subscription>>();

	constructor(
		config: BrokerConfig,
		requestSubject?: Subject<MessageRequest>,
		messageSubject?: Subject<ChannelMessageEvent>,
		inboxSubject?: Subject<InboxEvent>
	) {
		super(config);
		this.logger.debug(`constructor() config=${JSON.stringify(config)}`);
		if (requestSubject) {
			this.requestSubject = requestSubject;
		}
		if (messageSubject) {
			this.messageSubject = messageSubject;
		}
		if (inboxSubject) {
			this.inboxSubject = inboxSubject;
		}
		this.errorSubscriptions = new Map();
		this.requestSubject.subscribe({
			next: this.handleRequest.bind(this),
			error: (error: Error) => {
				this.logger.error(`constructor() error handling request error=${error}`);
			},
		});
		this.inboxSubject.subscribe({
			next: (event: InboxEvent) => {
				this.handleInboxEvent(event).catch((error: Error) => {
					this.logger.error(`handleInboxEvent() channelId=${event.channelId} error=${error.message}`);
				});
			},
			error: (error: Error) => {
				this.logger.error(`constructor() error handling inbox event error=${error}`);
			},
		});
	}

	static async create(config: BrokerConfig): Promise<ChannelBroker> {
		const { mode } = config;
		const requestSubject = await SubjectFactory.createSubject<MessageRequest>({
			channel: "channel.request",
			mode,
		});
		const messageSubject = await SubjectFactory.createSubject<ChannelMessageEvent>({
			channel: "channel.message",
			mode
		});
		const inboxSubject = await SubjectFactory.createSubject<InboxEvent>({
			channel: SubjectFactory.CHANNEL_INBOX,
			mode
		});

		return new ChannelBroker(config, requestSubject, messageSubject, inboxSubject);
	}

	/**
	 * Publishes an inbox event from any process. The engine process that owns
	 * the channel handles it.
	 */
	static async publishInboxEvent(event: InboxEvent, mode?: BrokerMode): Promise<void> {
		const subject = await SubjectFactory.createSubject<InboxEvent>({
			channel: SubjectFactory.CHANNEL_INBOX,
			mode: mode ?? ((Configuration.BrokerMode || "in-memory") as BrokerMode),
		});
		subject.next(event);
	}

	async register(channel: Channel): Promise<void> {
		await channel.initializeDataCache();
		await super.register(channel);

		if (!this.channelSubjects.has(channel.config.id!)) {
			const channelMessageSubject = new Subject<ChannelMessageEvent>();
			this.channelSubjects.set(channel.config.id!, channelMessageSubject);
		}

		channel.subscribe((message: ChannelMessageEvent) => {
			this.recordIncoming(channel, message).catch((error: Error) => {
				this.logger.error(`register() channelId=${channel.config.id} error recording incoming message error=${error.message}`);
			});
			this.channelSubjects.get(channel.config.id!)?.next(message);
		});

		const errorSubscription = channel.errors.subscribe(this.handleError.bind(this));
		this.errorSubscriptions.set(channel.config.id!, errorSubscription);

		this.resumeInboxDelivery(channel).catch((error: Error) => {
			this.logger.error(`register() channelId=${channel.config.id} error resuming inbox delivery error=${error.message}`);
		});
	}

	private handleError(objectError: ObjectError) {
		this.logger.error(`handleError() channel=${objectError.objectId} error=${objectError.error.message}`);
		const channel = this.objects.get(objectError.objectId);
		if (channel) {
			this.remove(objectError.objectId).catch((err: Error) => {
				this.logger.error(`handleError() channel=${objectError.objectId} error=${err.message}`);
			});
		}
	}

	private handleRequest(request: MessageRequest): void {
		this.logger.debug(`handleRequest() request=${request.messageId}`);
		if (this.objects.has(request.channelId)) {
			this.logger.debug(`handleRequest() request=${request.messageId} matches channelId=${request.channelId}`);
			ChannelMessageDb.create({
				id: randomUUID(),
				channelId: request.channelId,
				taskExecutionId: request.taskExecutionId,
				request: jsonStringify(request),
				status: "awaiting-response",
			}).then((db) => {
				if (!db) {
					throw new Error(`handleRequest() channelId=${request.channelId} db not found`);
				}
				this.recordWorkerMessage(request).catch((error: Error) => {
					this.logger.error(`handleRequest() channelId=${request.channelId} error recording worker message error=${error.message}`);
				});
				this.objects
					.get(request.channelId)
					?.message(request)
					.catch(() => {
						db.status = "error";
						db.save().catch((error: Error) => {
							this.logger.error(`handleRequest() channelId=${request.channelId} error=${error.message}`);
						});
					});
			}).catch((error: Error) => {
				this.logger.error(`handleRequest() channelId=${request.channelId} error=${error.message}`);
				throw error;
			});

		} else {
			this.logger.debug(
				`handleRequest() request=${request.messageId} does not match channelId=${request.channelId}`
			);
		}
	}

	/**
	 * Records a card posted by a tool in the task's channel thread.
	 * Repeating a request returns the card it already created.
	 */
	public async postInboxCard(args: {
		channelId: string;
		taskExecutionId: string;
		requestId: string;
		senderId: string;
		card: InboxCard;
		threadId?: string;
	}): Promise<InboxMessage> {
		const { channelId, taskExecutionId, requestId, senderId, card } = args;
		const threadId = args.threadId ?? (await this.getThreadId(channelId, taskExecutionId)) ?? "";
		const sourceKey = `card/${taskExecutionId}/${requestId}`;
		await this.recordOnce({
			channelId,
			sourceKey,
			threadId,
			senderId,
			text: "",
			status: "sent",
			taskExecutionId,
			card: jsonStringify(card),
		});
		const db = await InboxMessageDb.findOne({
			where: {
				channelId,
				sourceKey,
			},
		});
		return db!.toModel();
	}

	private async handleInboxEvent(event: InboxEvent): Promise<void> {
		const channel = this.objects.get(event.channelId);
		if (!channel) {
			return;
		}
		switch (event.type) {
			case "deliver":
				await this.deliverInboxMessage(channel, event.messageId);
				break;
			case "notify":
				await this.notifySession(channel, event);
				break;
		}
	}

	private async deliverInboxMessage(channel: Channel, messageId: string): Promise<void> {
		const [claimed] = await InboxMessageDb.update(
			{
				status: "sending",
			},
			{
				where: {
					id: messageId,
					channelId: channel.config.id!,
					status: "queued",
				},
			}
		);
		if (!claimed) {
			return;
		}
		const db = await InboxMessageDb.findByPk(messageId);
		if (!db) {
			return;
		}
		try {
			const receipt = await channel.sendInboxMessage(db.toModel());
			db.threadId = receipt.threadId;
			db.remoteId = receipt.remoteId ?? null;
			db.status = "sent";
		} catch (error) {
			this.logger.error(`deliverInboxMessage() channelId=${channel.config.id} messageId=${messageId} error=${(error as Error).message}`);
			db.status = "unconfirmed";
		}
		await db.save();
	}

	/**
	 * Delivers the messages queued while no engine owned this channel.
	 */
	private async resumeInboxDelivery(channel: Channel): Promise<void> {
		await InboxMessageDb.update(
			{
				status: "unconfirmed",
			},
			{
				where: {
					channelId: channel.config.id!,
					status: "sending",
					updatedAt: {
						[Op.lt]: new Date(Date.now() - STALE_DELIVERY_MS),
					},
				},
			}
		);
		const queued = await InboxMessageDb.findAll({
			where: {
				channelId: channel.config.id!,
				status: "queued",
			},
			order: [["createdAt", "ASC"], ["id", "ASC"]],
		});
		for (const db of queued) {
			await this.deliverInboxMessage(channel, db.id);
		}
	}

	/**
	 * Lets a waiting task know that a human finished something it requested,
	 * for example a form or a manual coding run.
	 */
	private async notifySession(channel: Channel, event: Extract<InboxEvent, { type: "notify" }>): Promise<void> {
		// Native chat only maps a thread to a session after the first message, so restore the mapping first.
		if (channel.config.type === "native-channel" && event.threadId && !(await channel.getThreadId(event.taskExecutionId))) {
			await channel.establishSession(event.taskExecutionId, { threadId: event.threadId });
		}
		channel.subject.next({
			channelId: event.channelId,
			senderId: event.senderId,
			users: [event.senderId],
			messageId: event.messageId,
			message: event.text,
			taskExecutionId: event.taskExecutionId,
			inboxOrigin: true,
			channelMessageData: {
				threadId: event.threadId,
			},
		});
	}

	private async recordIncoming(channel: Channel, event: ChannelMessageEvent): Promise<void> {
		if (event.inboxOrigin || (event.partial && !event.partial.final)) {
			return;
		}
		const text = event.message || (event.image ? "[Image]" : "");
		if (!text) {
			return;
		}
		const data = event.channelMessageData;
		const threadId = (data?.threadId ?? data?.thread_id ?? data?.thread_ts ?? data?.ts ?? event.taskExecutionId ?? event.messageId) as string;
		// Provider ids let history imports recognize messages that were already recorded.
		const fromProvider = ChannelHistoryFactory.supports(channel.config.type);
		const messageId = event.partial?.eventId ?? event.messageId;
		await this.recordOnce({
			channelId: event.channelId,
			sourceKey: fromProvider ? `provider/${messageId}` : `incoming/${event.senderId}/${messageId}`,
			remoteId: fromProvider ? messageId : null,
			threadId,
			senderId: event.senderId,
			text,
			status: "received",
			taskExecutionId: event.taskExecutionId ?? null,
		});
	}

	private async recordWorkerMessage(request: MessageRequest): Promise<void> {
		// Streamed replies are recorded once, when the final message carries the complete text.
		if (request.final === false || !request.message) {
			return;
		}
		const threadId = await this.getThreadId(request.channelId, request.taskExecutionId);
		await this.recordOnce({
			channelId: request.channelId,
			sourceKey: `worker/${request.taskExecutionId}/${request.messageId}`,
			threadId: threadId ?? "",
			senderId: request.senderId,
			text: request.message,
			status: "sent",
			taskExecutionId: request.taskExecutionId,
		});
	}

	/*
	 * Inserts the message unless its source was already recorded. Unlike
	 * findOrCreate this needs no transaction, so recording never contends
	 * with the task that is handling the message.
	 */
	private async recordOnce(message: InboxMessageCreationAttributes): Promise<void> {
		await InboxMessageDb.bulkCreate([message], { ignoreDuplicates: true });
	}

	async remove(channelId: string): Promise<void> {
		this.logger.debug(`remove() channelId=${channelId}`);
		await this.objects
			.get(channelId)
			?.destroy()
			.catch((error: Error) => {
				this.logger.error(`remove() channelId=${channelId} error=${error.message}`);
			});
		const subscribers = this.channelSubscribers.get(channelId);
		if (!subscribers || subscribers.size === 0) {
			this.channelSubjects.get(channelId)?.unsubscribe();
			this.channelSubjects.delete(channelId);
		}

		this.errorSubscriptions.get(channelId)?.unsubscribe();
		this.errorSubscriptions.delete(channelId);
		this.objects.delete(channelId);
	}

	async destroy(): Promise<void> {
		this.logger.debug(`destroy()`);
		await Promise.all(Array.from(this.objects.keys()).map((objectId) => this.remove(objectId)));
		this.channelSubjects.forEach((subscription) => subscription.unsubscribe());
		this.channelSubjects.clear();
		this.errorSubscriptions.forEach((subscription) => subscription.unsubscribe());
		this.errorSubscriptions.clear();
		this.requestSubject.complete();
		this.messageSubject.complete();
		this.inboxSubject.complete();
	}

	public message(request: MessageRequest): Promise<void> {
		if (!this.objects.has(request.channelId)) {
			throw new Error(`ChannelBroker.message() channel ${request.channelId} not found`);
		}
		try {
			this.requestSubject.next(request);
		} catch (error) {
			this.logger.error(`message() channelId=${request.channelId} error=`, error);
		}
		return Promise.resolve();
	}

	public async join(channelId: string, workerId: string, token: string, username?: string, taskExecutionId?: string) {
		if (!this.objects.has(channelId)) {
			throw new Error(`join() channel ${channelId} not found`);
		}
		await this.objects.get(channelId)?.join(workerId, token, username, taskExecutionId);
	}

	public async leave(channelId: string, workerId: string) {
		if (!this.objects.has(channelId)) {
			throw new Error(`leave() channel ${channelId} not found`);
		}
		await this.objects.get(channelId)?.leave(workerId);
	}

	public async establishSession(
		channelId: string,
		taskExecutionId: string,
		originalMessageData?: Record<string, string>
	) {
		if (!this.objects.has(channelId)) {
			throw new Error(`establishSession() channel ${channelId} not found`);
		}
		this.logger.debug(`establishSession() channelId=${channelId} taskExecutionId=${taskExecutionId}`);
		const db = await ChannelSessionDb.findOrCreate({
			where: {
				id: taskExecutionId,
				taskExecutionId,
				channelId,
				status: "started",
			},
			defaults: {
				id: taskExecutionId,
				taskExecutionId,
				channelId,
				status: "started",
			},
		})
			.then((db: [ChannelSessionDb, boolean]) => {
				if (!db[0]) {
					throw new Error(`establishSession() channelId=${channelId} db create or find did not return a value`);
				}
				this.logger.debug(`establishSession() channelId=${channelId} created db=${db[0].id}`);
				return db[0];
			})
			.catch((error: Error) => {
				this.logger.error(`establishSession() channelId=${channelId} error=${error.message}`);
				throw error;
			});
		await this.objects
			.get(channelId)
			?.establishSession(taskExecutionId, originalMessageData)
			.catch((error: Error) => {
				this.logger.error(`establishSession() channelId=${channelId} error=${error.message}`);
				db.status = "error";
				db.save().catch((error: Error) => {
					this.logger.error(`establishSession() channelId=${channelId} error=${error.message}`);
				});
				throw error;
			});
	}

	public async setSessionStatus(channelId: string, taskExecutionId: string, status: ChannelSessionStatus) {
		if (!this.objects.has(channelId)) {
			throw new Error(`setSessionStatus() channel ${channelId} not found`);
		}
		const db = await ChannelSessionDb.findOne({
			where: {
				taskExecutionId: taskExecutionId,
			},
		})
		if (!db) {
			throw new Error(`setSessionStatus() session ${taskExecutionId} not found`);
		}
		db.status = status;
		await db.save().catch((error: Error) => {
			this.logger.error(`setSessionStatus() channelId=${channelId} error=${error.message}`);
		});
	}



	public async releaseSession(channelId: string, taskExecutionId: string): Promise<void> {
		if (!this.objects.has(channelId)) {
			throw new Error(`releaseThread() channel ${channelId} not found`);
		}
		await this.objects.get(channelId)?.releaseThread(taskExecutionId);
	}

	public async handOffSession(channelId: string, oldTaskExecutionId: string, newTaskExecutionId: string): Promise<void> {
		if (!this.objects.has(channelId)) {
			throw new Error(`handOffSession() channel ${channelId} not found`);
		}
		await this.objects.get(channelId)?.handOffSession(oldTaskExecutionId, newTaskExecutionId);
	}

	public async getThreadId(channelId: string, taskExecutionId: string): Promise<string | undefined> {
		if (!this.objects.has(channelId)) {
			throw new Error(`getThreadId() channel ${channelId} not found`);
		}
		return this.objects.get(channelId)?.getThreadId(taskExecutionId);
	}

	public subscribeToSession(
		channelId: string,
		sessionId: string,
		workerId: string,
		messageTypes: string[],
		callback: (message: MessageRequest) => void
	): Subscription {
		const channel = this.objects.get(channelId);
		this.logger.debug(`subscribeToSession() channelId=${channelId} sessionId=${sessionId}`);
		if (!channel) {
			throw new Error(`subscribeToSession() channel ${channelId} not found`);
		}
		const channelSubject = this.channelSubjects.get(channelId);
		if (!channelSubject) {
			throw new Error(`subscribeToSession() channel ${channelId} subject not found`);
		}
		return channelSubject.subscribe((message: ChannelMessageEvent) => {
			this.logger.debug(
				`subscribeToSession() message.sessionId=${message.taskExecutionId} sessionId=${sessionId}`
			);

			if (message.taskExecutionId === sessionId) {
				this.logger.debug(`subscribeToSession() match found`)
			} else {
				this.logger.debug(`subscribeToSession() no match found`)
				return;
			}
			const isWorker = message.senderId === workerId;
			if (isWorker) {
				this.logger.debug(`subscribeToSession() message belongs to worker`)
			}

			const isToolCall = message.messageType === "tool-call";
			if (isWorker && !isToolCall) {
				this.logger.debug(`subscribeToSession() ignoring non-tool-call from worker`)
				return;
			}

			if (!messageTypes.includes(message.messageType ?? "chat-message")) {
				this.logger.debug(`subscribeToSession() messageType ${message.messageType ?? "chat-message"} not included in ${JSON.stringify(messageTypes)}`)
				return;
			}


			const request = {
				messageId: message.messageId,
				channelId: message.channelId,
				message: message.message,
				timestamp: Date.now(),
				senderId: message.senderId,
				taskExecutionId: sessionId,
				workerId: workerId,
			} as MessageRequest
			if (message.toolCalls) {
				request.toolCalls = message.toolCalls;
			}
			if (message.channelMessageData) {
				request.channelMessageData = message.channelMessageData;
			}
			if (message.image) {
				request.image = message.image;
			}
			ChannelMessageDb.findOrCreate({
				where: {
					id: message.messageId,
				},
				defaults: {
					id: message.messageId,
					channelId: request.channelId,
					taskExecutionId: request.taskExecutionId,
					request: jsonStringify(request),
					status: "awaiting-response",
				},
			}).catch((error: Error) => {
				this.logger.error(`handleRequest() channelId=${request.channelId} error=${error.message}`);
			});
			callback(request);
		});
	}

	subscribe(
		channelId: string,
		callback: (message: ChannelMessageEvent) => Promise<void>
	): Promise<Subscription> {
		const channelSubject = this.channelSubjects.get(channelId);
		if (!channelSubject) {
			throw new Error(`subscribe() channel ${channelId} subject not found`);
		}
		if (!this.channelSubscribers.has(channelId)) {
			this.channelSubscribers.set(channelId, new Set());
		}

		const subcription = channelSubject.subscribe((message: ChannelMessageEvent) => {
			if (message.taskExecutionId) {
				// ignore messages that are part of a session
				this.logger.debug(`subscribe() message.sessionId=${message.taskExecutionId}`);
				return;
			}
			this.logger.debug(`subscribe() message.channelId=${message.channelId} channelId=${channelId}`);
			if (message.channelId === channelId) {
				callback(message).catch((error: Error) => {
					this.logger.error(`subscribe() channelId=${channelId} error=${error.message}`);
				});
			}
		});

		this.channelSubscribers.get(channelId)?.add(subcription);
		return Promise.resolve(subcription);
	}

	unsubscribe(channelId: string, subscription: Subscription): void {
		const subscribers = this.channelSubscribers.get(channelId);
		if (subscribers) {
			subscribers.delete(subscription);
		}
	}
}
