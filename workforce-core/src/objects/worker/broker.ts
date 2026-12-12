import { randomUUID } from "crypto";
import { Subject, Subscription } from "rxjs";
import { Logger } from "../../logging/logger.js";
import { BrokerManager } from "../../manager/broker_manager.js";
import { BrokerMode, SubjectFactory } from "../../manager/impl/subject_factory.js";
import { jsonParse, jsonStringify } from "../../util/json.js";
import { BaseBroker, BrokerConfig } from "../base/broker.js";
import { ChannelMessageDataKey, ChannelType } from "../channel/model.js";
import { CredentialHelper } from "../credential/helper.js";
import { Worker } from "./base.js";
import { WorkRequestDb } from "./db.work_request.js";
import { WorkerSessionManager } from "./session_manager.js";
import { WorkerChatSessionDb } from "./db.worker_chat_session.js";
import { WorkRequest, WorkResponse, WorkerConfig, WorkerSessionCall, WorkerSessionResult } from "./model.js";
import { Configuration } from "../../config/configuration.js";
import { QueueService } from "./service.queue.js";
import { ObjectType } from "../base/factory/types.js";

export class WorkerBroker extends BaseBroker<WorkerConfig, Worker, object> {
	objectType: ObjectType = "worker";
	logger = Logger.getInstance("WorkerBroker");

	private orgWorkers = new Map<string, Worker[]>();

	private workRequestSubject = new Subject<WorkRequest>();
	private workResponseSubject = new Subject<WorkResponse>();
	private removeTaskExecutionSubject = new Subject<string>();
	private sessionCallSubject = new Subject<WorkerSessionCall>();
	private sessionResultSubject = new Subject<WorkerSessionResult>();
	private sessionCallSubscription?: Subscription;
	private flushDaemons = new Map<string, NodeJS.Timeout>();

	constructor(
		config: BrokerConfig,
		workRequestSubject?: Subject<WorkRequest>,
		workResponseSubject?: Subject<WorkResponse>,
		removeTaskExecutionSubject?: Subject<string>,
		sessionCallSubject?: Subject<WorkerSessionCall>,
		sessionResultSubject?: Subject<WorkerSessionResult>,
	) {
		super(config);

		if (sessionCallSubject) {
			this.sessionCallSubject = sessionCallSubject;
		}
		if (sessionResultSubject) {
			this.sessionResultSubject = sessionResultSubject;
		}
		this.sessionCallSubscription = this.sessionCallSubject.subscribe({
			next: (call: WorkerSessionCall) => {
				this.handleSessionCall(call).catch((error: Error) => {
					this.logger.error(`constructor() callId=${call.callId} error handling session call error=${error.message}`);
				});
			},
			error: (error: Error) => {
				this.logger.error(`constructor() error handling session call error=${error}`);
			},
		});

		if (workRequestSubject) {
			this.workRequestSubject = workRequestSubject;
		}
		if (workResponseSubject) {
			this.workResponseSubject = workResponseSubject;
		}

		if (removeTaskExecutionSubject) {
			this.removeTaskExecutionSubject = removeTaskExecutionSubject;
		}

		this.workRequestSubject.subscribe({
			next: (request: WorkRequest) => {
				const requestHandler = this.handleRequest.bind(this)
				requestHandler(request).catch((error: Error) => {
					this.logger.error(`constructor() error handling request ${jsonStringify(request)}`, error);
				});
			},
			error: (error: Error) => {
				this.logger.error(`constructor() error handling request error=${error}`);
			},
		});

		this.removeTaskExecutionSubject.subscribe({
			next: (taskExecutionId: string) => {
				this.executeRemoveTaskExecution(taskExecutionId).catch((error: Error) => {
					this.logger.error(`constructor() error removing task execution ${taskExecutionId}`, error);
				});
			},
			error: (error: Error) => {
				this.logger.error(`constructor() error removing task execution error=${error}`);
			},
		});
	}

	static async create(
		config: BrokerConfig,
	): Promise<WorkerBroker> {
		const { mode } = config;
		const workRequestSubject = await SubjectFactory.createSubject<WorkRequest>({
			channel: SubjectFactory.WORK_REQUEST,
			mode,
		});
		const workResponseSubject = await SubjectFactory.createSubject<WorkResponse>({
			channel: SubjectFactory.WORK_RESPONSE,
			mode,
		});
		const removeTaskExecutionSubject = await SubjectFactory.createSubject<string>({
			channel: SubjectFactory.REMOVE_TASK_EXECUTION,
			mode,
		});
		const sessionCallSubject = await this.sessionCalls(mode);
		const sessionResultSubject = await this.sessionResults(mode);
		return new WorkerBroker(config, workRequestSubject, workResponseSubject, removeTaskExecutionSubject, sessionCallSubject, sessionResultSubject);
	}

	/**
	 * Calls from harness sessions arrive at the REST API, which may not be the
	 * engine that runs the worker.
	 */
	static async sessionCalls(mode?: BrokerMode): Promise<Subject<WorkerSessionCall>> {
		return SubjectFactory.createSubject<WorkerSessionCall>({
			channel: SubjectFactory.WORKER_SESSION_CALL,
			mode: mode ?? this.defaultMode(),
		});
	}

	static async sessionResults(mode?: BrokerMode): Promise<Subject<WorkerSessionResult>> {
		return SubjectFactory.createSubject<WorkerSessionResult>({
			channel: SubjectFactory.WORKER_SESSION_RESULT,
			mode: mode ?? this.defaultMode(),
		});
	}

	private static defaultMode(): BrokerMode {
		return (Configuration.BrokerMode || "in-memory") as BrokerMode;
	}

	/*
	 * Runs a session's function call on the worker, if this engine runs it.
	 */
	private async handleSessionCall(call: WorkerSessionCall): Promise<void> {
		const worker = this.objects.get(call.workerId);
		if (!worker) {
			this.logger.debug(`handleSessionCall() workerId=${call.workerId} not running here`);
			return;
		}
		const result = await worker.callSessionFunction(call).catch((error: Error): WorkerSessionResult => {
			this.logger.error(`handleSessionCall() callId=${call.callId} name=${call.name} error=${error.message}`);
			return {
				callId: call.callId,
				success: false,
				text: `Error calling "${call.name}": ${error.message}`,
			};
		});
		this.sessionResultSubject.next(result);
	}

	async register(worker: Worker): Promise<void> {
		await super.register(worker);
		if (!this.orgWorkers.has(worker.config.orgId)) {
			this.orgWorkers.set(worker.config.orgId, []);
		}
		this.logger.debug(`register() Registering worker ${worker.config.id}`);
		this.orgWorkers.set(worker.config.orgId, [...this.orgWorkers.get(worker.config.orgId)!, worker]);

		// Resume any in-progress work requests
		WorkRequestDb.findAll({
			where: {
				workerId: worker.config.id,
				status: "in-progress",
			},
		}).then((workRequests) => {
			workRequests.forEach((db) => {
				const request = JSON.parse(db.request!) as WorkRequest;
				this.logger.debug(`register() Resending work request ${request.taskExecutionId}`);
				worker.work(request).catch((error: Error) => {
					this.logger.error(`register() Error resending work request ${request.taskExecutionId}`, error);
				});
			});
		}).catch((error: Error) => {
			this.logger.error(`register() Error resending work requests for worker ${worker.config.id}`, error);
		});

		// Start a daemon to flush the queue regularly
		if (!this.flushDaemons.has(worker.config.id!)) {
			const daemon = setInterval(() => {
				this.flushQueue(worker.config.id!).catch((error: Error) => {
					this.logger.error(`register() Error flushing queue for worker ${worker.config.id}`, error);
				});
			}, 5000);
			this.flushDaemons.set(worker.config.id!, daemon);
		}
	}

	private async flushQueue(workerId: string): Promise<void> {
		const worker = this.objects.get(workerId);
		if (!worker) {
			this.logger.error(`flushQueue() Worker ${workerId} not found`);
			return;
		}
		const processed = new Set<string>();
		while (await QueueService.workerIsAvailable(worker.config.id!, worker.config.wipLimit ?? 1)) {
			const workRequestDb = await QueueService.getNext(worker.config.id!);
			if (!workRequestDb) {
				break;
			}

			const workRequest = workRequestDb.toModel();
			if (workRequest.status === "error" || workRequest.status === "complete" || workRequest.status === "in-progress") {
				break;
			}
			if (processed.has(workRequest.taskExecutionId)) {
				break;
			}
			this.logger.debug(`flushQueue() Sending work request`, workRequest);
			if (!workRequest.request) {
				workRequestDb.status = "error";
				workRequestDb.response = jsonStringify(new Error("Work request not found"));
				workRequestDb.save().catch((error: Error) => {
					this.logger.error(`flushQueue() Error saving work request ${workRequest.taskExecutionId}`, error);
				});
				processed.add(workRequest.taskExecutionId);
				continue;
			}

			this.logger.debug(`flushQueue() Sending work request ${workRequest.taskExecutionId} to worker ${worker.config.id}`);
			await worker.queueWork(workRequest.request);
			processed.add(workRequest.taskExecutionId);
		}
	}

	/*
	 * Native chat authenticates its users at the socket and adds workers by id,
	 * so only provider channels need a worker token.
	 */
	private async channelToken(worker: Worker, channelType: ChannelType): Promise<string> {
		if (channelType === "native-channel") {
			return "";
		}
		const workerTokenCredentialId = worker.config.channelUserConfig?.[channelType];
		if (!workerTokenCredentialId) {
			this.logger.error(`channelToken() Worker ${worker.config.id} does not have a channel credential for channel type ${channelType}`);
			throw new Error(`Worker ${worker.config.id} does not have a token for channel type ${channelType}`);
		}
		const workerTokenCredential = await CredentialHelper.instance.getSecret(workerTokenCredentialId).catch((error: Error) => {
			this.logger.error(`channelToken() Error getting worker token for worker ${worker.config.id} and channel type ${channelType}`, error);
			throw error;
		});
		if (!workerTokenCredential?.token) {
			this.logger.error(`channelToken() Worker ${worker.config.id} does not have a token for channel type ${channelType}`);
			throw new Error(`Worker ${worker.config.id} does not have a token for channel type ${channelType}`);
		}
		// remove any pipes
		return (workerTokenCredential.token as string).replace(/\|/g, "");
	}

	async updateChatSessionChannel(workerId: string, channelId: string, taskExecutionId: string): Promise<void> {
		this.logger.debug(`updateChatSessionChannel() Updating chat session channel for worker ${workerId} and taskExecutionId ${taskExecutionId}`);
		const worker = this.objects.get(workerId);
		if (worker) {
			const chatSession = await WorkerChatSessionDb.findOne({
				where: {
					taskExecutionId: taskExecutionId,
				},
			}).catch((error: Error) => {
				this.logger.error(`updateChatSessionChannel() Error finding chat session for taskExecutionId ${taskExecutionId}`, error);
				throw error;
			});

			if (!chatSession) {
				this.logger.error(`updateChatSessionChannel() Chat session not found for taskExecutionId ${taskExecutionId}`);
				return;
			}

			if (chatSession.channelId) {
				await BrokerManager.channelBroker.leave(chatSession.channelId, worker.config.id!).catch((error: Error) => {
					this.logger.error(`updateChatSessionChannel() Error leaving channel ${chatSession.channelId} and worker ${worker.config.id}`, error);
					throw error;
				});
			}

			chatSession.channelId = channelId;

			const channelType = BrokerManager.channelBroker.getObject(channelId)?.config.type;

			if (!channelType) {
				throw new Error(`Channel ${channelId} not found`);
			}
			const workerToken = await this.channelToken(worker, channelType);

			await chatSession.save().catch((error: Error) => {
				this.logger.error(`updateChatSessionChannel() Error saving chat session for taskExecutionId ${taskExecutionId}`, error);
				throw error;
			});

			await BrokerManager.channelBroker.establishSession(channelId, taskExecutionId, { "threadId": taskExecutionId }).catch((error: Error) => {
				this.logger.error(`updateChatSessionChannel() Error establishing session for channel ${channelId} and taskExecutionId ${taskExecutionId}`, error);
			});
			await BrokerManager.channelBroker.join(channelId, worker.config.id!, workerToken, worker.config.name, taskExecutionId).catch((error: Error) => {
				this.logger.error(`updateChatSessionChannel() Error joining channel ${channelId} and worker ${worker.config.id}`, error);
			});
		} else {
			this.logger.error(`updateChatSessionChannel() Worker ${workerId} not found`);
		}

	}


	async handleRequest(request: WorkRequest): Promise<void> {
		this.logger.debug(`handleRequest() Handling work request`, request);
		const worker = this.objects.get(request.workerId);
		if (worker) {
			this.logger.debug(`handleRequest() Sending work request to worker ${request.workerId}`, request);
			// automatically update the workRequest to include the worker's default channel if it is not set
			if (request.channelId) {
				try {
					const channel = BrokerManager.channelBroker.getObject(request.channelId);
					if (channel) {
						const workerToken = await this.channelToken(worker, channel.config.type);

						const channelMessageData: Record<string, string> = {};
						if (request.input[ChannelMessageDataKey]) {

							const parsed = jsonParse<Record<string, string>>(request.input[ChannelMessageDataKey] as string);
							if (parsed) {
								Object.assign(channelMessageData, parsed)
							}
						}

						const realtimeSessionData = await worker.startRealtimeSession(request);

						Object.assign(channelMessageData, {
							...realtimeSessionData,
							...channelMessageData
						});


						await BrokerManager.channelBroker
							.establishSession(channel.config.id!, request.taskExecutionId, channelMessageData)
							.catch((error: Error) => {
								this.logger.error(
									`handleRequest() Error establishing session for channel ${channel.config.id} and taskExecutionId ${request.taskExecutionId}`,
									error
								);
								throw error;
							});
						await BrokerManager.channelBroker.join(channel.config.id!, worker.config.id!, workerToken, worker.config.name, request.taskExecutionId).catch((error: Error) => {
							this.logger.error(
								`handleRequest() Error joining channel ${channel.config.id} and worker ${worker.config.id}`,
								error
							);
							throw error;
						});
					} else {
						this.logger.error(`handleRequest() Channel ${request.channelId} not found`);
					}
				} catch (error) {
					this.logger.error(`handleRequest() Error setting up channel for work request ${request.taskExecutionId}`, error);
					await WorkRequestDb.create({
						id: randomUUID(),
						workerId: request.workerId,
						taskExecutionId: request.taskExecutionId,
						status: "error",
						request: jsonStringify(request),
						response: jsonStringify(error),
					}).then(() => {
						this.logger.debug(`handleRequest() Created error work request ${request.taskExecutionId}`);
						this.failRequest(request, error as Error);
					}).catch((createError: Error) => {
						this.logger.error(`handleRequest() Error creating error work request ${request.taskExecutionId}`, createError);
					});
				}
			} else {
				this.logger.debug(`handleRequest() No channel specified for work request ${request.taskExecutionId}`);
			}
			const found = await WorkRequestDb.findOne({
				where: {
					taskExecutionId: request.taskExecutionId,
				},
			});
			if (found) {
				this.logger.debug(`handleRequest() Work request ${request.taskExecutionId} already exists`);
				return;
			}
			await WorkRequestDb.create({
				id: randomUUID(),
				workerId: request.workerId,
				taskExecutionId: request.taskExecutionId,
				status: "queued",
				request: jsonStringify(request),
			})
				.then(() => {
					this.logger.debug(`handleRequest() Created work request ${request.taskExecutionId}`);
					worker.queueWork(request).catch((error: Error) => {
						this.logger.error(`handleRequest() Error queueing work request ${request.taskExecutionId}`, error);
						throw error;
					});
				})
				.catch((error: Error) => {
					this.logger.error(`handleRequest() Error creating work request ${request.taskExecutionId}`, error);
					throw error;
				});
		} else {
			this.logger.error(`handleRequest() Worker ${request.workerId} not found`);
		}
	}

	private failRequest(request: WorkRequest, error: Error): void {
		this.logger.error(`failRequest() Failed work request ${request.taskExecutionId}`, error);
		this.respond({
			output: error.message,
			taskExecutionId: request.taskExecutionId,
			taskId: request.taskId,
			timestamp: new Date().getTime(),
			workerId: request.workerId,
		} as WorkResponse, "error");
	}

	request(workRequest: WorkRequest): void {
		this.workRequestSubject.next(workRequest);
	}

	// Records the work's end and passes the response to the task. A failed request is recorded as an error.
	respond(response: WorkResponse, status: "complete" | "error" = "complete"): void {
		this.logger.debug(`respond() Responding to work request for task ${response.taskExecutionId}`, response);
		WorkRequestDb.findOne({
			where: {
				taskExecutionId: response.taskExecutionId,
			},
		})
			.then((db) => {
				if (db) {
					const request = JSON.parse(db.request!) as WorkRequest;
					try {
						if (request.channelId) {
							BrokerManager.channelBroker
								.setSessionStatus(request.channelId, request.taskExecutionId, status)
								.catch((error: Error) => {
									// A work request that failed while joining its channel has no session; the task must still hear.
									this.logger.error(
										`respond() Error setting session status for channel ${request.channelId} and taskExecutionId ${request.taskExecutionId}`,
										error
									);
								})
								.then(() => {
									this.handleResponse(db, request, response, status);
								})
								.catch((error: Error) => {
									this.logger.error(`respond() Error handling response ${request.taskExecutionId}`, error);
								});
						} else {
							this.handleResponse(db, request, response, status);
						}
					} catch (error) {
						if (request.channelId) {
							BrokerManager.channelBroker
								.setSessionStatus(request.channelId, request.taskExecutionId, "error")
								.catch((error: Error) => {
									this.logger.error(
										`respond() Error setting session status for channel ${request.channelId} and taskExecutionId ${request.taskExecutionId}`,
										error
									);
								});
						}
						db.status = "error";
						db.response = jsonStringify(error);
						db.save().catch((error: Error) => {
							this.logger.error(
								`respond() Error saving work request ${request.taskExecutionId}`,
								error
							);
						});
						this.logger.error(
							`respond() Error processing work request ${request.taskExecutionId}`,
							error
						);
						throw error;
					}
				} else {
					this.logger.error(`respond() Work request ${response.taskExecutionId} not found`);
				}
			})
			.catch((error: Error) => {
				this.logger.error(`respond() Error finding work request ${response.taskExecutionId}`, error);
			});
	}

	handleResponse(db: WorkRequestDb, request: WorkRequest, response: WorkResponse, status: "complete" | "error" = "complete"): void {
		this.logger.debug(`handleResponse() Completed work request ${request.taskExecutionId}`, response);

		db.status = status;
		db.response = jsonStringify(response);

		db.save()
			.then(() => {
				this.logger.debug(`handleResponse() Saved work request ${response.taskExecutionId}`);
				this.workResponseSubject.next(response);
			})
			.catch((error: Error) => {
				this.logger.error(`handleResponse() Error saving work request ${response.taskExecutionId}`);
				throw error;
			});
	}

	subscribe(objectId: string, callback: (response: WorkResponse) => void): Promise<Subscription> {
		return Promise.resolve(this.workResponseSubject.subscribe(callback));
	}

	async remove(workerId: string): Promise<void> {
		this.logger.debug(`remove() Removing worker ${workerId}`);

		await this.objects
			.get(workerId)
			?.destroy()
			.catch((error: Error) => {
				this.logger.error(`remove() Error destroying worker ${workerId}`, error);
			});
		const worker = this.objects.get(workerId);
		if (worker) {
			this.logger.debug(`remove() Removing worker ${workerId} from orgWorkers`);
			const orgWorkers = this.orgWorkers.get(worker.config.orgId);
			if (orgWorkers) {
				this.orgWorkers.set(
					worker.config.orgId,
					orgWorkers.filter((w: Worker) => w.config.id !== workerId)
				);
			}
			if (this.flushDaemons.has(workerId)) {
				clearInterval(this.flushDaemons.get(workerId));
				this.flushDaemons.delete(workerId);
			}
		}
		this.objects.delete(workerId);
	}

	private async executeRemoveTaskExecution(taskExecutionId: string): Promise<void> {
		this.logger.debug(`executeRemoveTaskExecution() Removing taskExecution ${taskExecutionId}`);
		await WorkerSessionManager.close(taskExecutionId).catch((error: Error) => {
			this.logger.error(`executeRemoveTaskExecution() taskExecutionId=${taskExecutionId} error closing session error=${error.message}`);
		});
		const workRequests = await WorkRequestDb.findAll({
			where: {
				taskExecutionId: taskExecutionId,
			},
		}).catch((error: Error) => {
			this.logger.error(`removeTaskExecution() Error finding work requests for taskExecution ${taskExecutionId}`, error);
		});
		const deletionPromises = workRequests?.map(async (db) => {
			if (!this.objects.has(db.workerId)) {
				this.logger.warn(`removeTaskExecution() Worker ${db.workerId} not found`);
				return Promise.resolve();
			}
			this.objects.get(db.workerId)?.removeTask(taskExecutionId);
			try {
				return await db.destroy();
			} catch (error) {
				this.logger.error(`removeTaskExecution() Error removing work request ${taskExecutionId}`, error);
			}
		});
		await Promise.all(deletionPromises ?? []).catch((error: Error) => {
			this.logger.error(`removeTaskExecution() Error removing work requests for taskExecution ${taskExecutionId}`, error);
		});
	}

	removeTaskExecution(taskExecutionId: string): void {
		this.logger.debug(`removeTaskExecution() Removing taskExecution ${taskExecutionId}`);
		this.removeTaskExecutionSubject.next(taskExecutionId);
	}

	async destroy(): Promise<void> {
		await Promise.all(Array.from(this.objects.keys()).map((objectId) => this.remove(objectId)));
		this.workRequestSubject.complete();
		this.workResponseSubject.complete();
		this.sessionCallSubscription?.unsubscribe();
		this.flushDaemons.forEach((daemon) => {
			clearInterval(daemon);
		});
		this.flushDaemons.clear();
		this.orgWorkers.clear();
	}


	// Gets a worker with the specified tags and channel type
	// Returns the workerId of the worker with the least number of in-progress tasks
	async getWorkerWithTagsAndChannel(
		orgId: string,
		tags: string[],
		channelType?: ChannelType
	): Promise<string | undefined> {
		this.logger.debug(
			`getWorkerWithTagsAndChannel() Getting worker with tags ${JSON.stringify(tags)} and channelType ${channelType}`
		);
		let workers = this.orgWorkers.get(orgId)?.filter((worker: Worker) => {
			this.logger.debug(`getWorkerWithTagsAndChannel() Checking worker ${worker.config.id}`);
			if (worker.config.tags) {
				this.logger.debug(
					`getWorkerWithTagsAndChannel() Worker ${worker.config.id} has tags ${jsonStringify(worker.config.tags)}`
				);
				for (const tag of tags) {
					if (!worker.config.tags.includes(tag)) {
						this.logger.debug(
							`getWorkerWithTagsAndChannel() Worker ${worker.config.id} does not have tag ${tag}`
						);
						return false;
					}
				}
			}
			return true;
		});
		if (!workers || workers.length === 0) {
			this.logger.debug(`getWorkerWithTagsAndChannel() No workers found with tags ${JSON.stringify(tags)}`);
			return undefined;
		}
		if (channelType && channelType !== "native-channel") {
			workers = workers.filter((worker: Worker) => {
				if (worker.config.channelUserConfig?.[channelType]) {
					return true;
				}
				return false;
			});

			if (!workers || workers.length === 0) {
				this.logger.debug(`getWorkerWithTagsAndChannel() No workers found with channelType ${channelType}`);
				return undefined;
			}
		}

		const bestWorker = await this.mostAvailableWorker(workers);

		if (!bestWorker) {
			this.logger.debug(`getWorkerWithTagsAndChannel() no workers available among ${jsonStringify(workers?.map((w) => w.config.id!) ?? [])}`);
			return undefined;
		}

		return bestWorker.config.id;
	}


	async mostAvailableWorker(workers: Worker[]): Promise<Worker | undefined> {
		let bestWorker: Worker | undefined = undefined;
		let bestWorkerAvailability = 0;
		for (const worker of workers) {
			const currentWorker = this.objects.get(worker.config.id!);
			const wipLimit = currentWorker?.config.wipLimit ?? 1;
			if (currentWorker && wipLimit > 0) {
				const currentWorkerAvailability = await this.getWorkerAvailabilityMetric(currentWorker.config.id!, wipLimit);
				if (!bestWorker) {
					bestWorker = currentWorker;
					bestWorkerAvailability = currentWorkerAvailability;
				} else {
					if (currentWorkerAvailability > bestWorkerAvailability) {
						bestWorker = currentWorker;
						bestWorkerAvailability = currentWorkerAvailability;
					}
				}
			}

		}
		return bestWorker;
	}

	async getWorkerAvailabilityMetric(workerId: string, capacity: number): Promise<number> {
		const wipCount = await QueueService.getInProgressCount(workerId);

		if (wipCount < capacity) {
			return capacity - wipCount;
		}
		const queuedCount = await QueueService.getQueuedCount(workerId);
		const queuedWeight = 1 / capacity;
		const queuedAvailability = queuedCount * queuedWeight;
		return capacity - wipCount - queuedAvailability;
	}
}

export type WorkerRegistrationArgs = object
