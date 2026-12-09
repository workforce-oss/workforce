import { Subject, Subscription } from "rxjs";
import { Configuration } from "../config/configuration.js";
import { Logger } from "../logging/logger.js";
import { BrokerMode, SubjectFactory } from "../manager/impl/subject_factory.js";
import { BrokerConfig } from "../objects/base/broker.js";
import { CodingRunDb } from "./db.coding_run.js";
import { CodingAgentRelayEnvelope, CodingRunEvent } from "./model.js";

export class CodingAgentBroker {
    private logger: Logger = Logger.getInstance("CodingAgentBroker");
    private runSubject: Subject<CodingRunEvent>;
    private waits = new Set<Subscription>();

    private constructor(runSubject: Subject<CodingRunEvent>) {
        this.runSubject = runSubject;
    }

    static async create(config: BrokerConfig): Promise<CodingAgentBroker> {
        const runSubject = await SubjectFactory.createSubject<CodingRunEvent>({
            channel: SubjectFactory.CODING_AGENT_RUN,
            mode: config.mode,
        });
        return new CodingAgentBroker(runSubject);
    }

    /**
     * Run events are published by the process that changed the run, which
     * is often the REST API rather than the engine.
     */
    static async publishRunEvent(event: CodingRunEvent, mode?: BrokerMode): Promise<void> {
        const subject = await SubjectFactory.createSubject<CodingRunEvent>({
            channel: SubjectFactory.CODING_AGENT_RUN,
            mode: mode ?? this.defaultMode(),
        });
        subject.next(event);
    }

    static async runEvents(mode?: BrokerMode): Promise<Subject<CodingRunEvent>> {
        return SubjectFactory.createSubject<CodingRunEvent>({
            channel: SubjectFactory.CODING_AGENT_RUN,
            mode: mode ?? this.defaultMode(),
        });
    }

    static async relay(mode?: BrokerMode): Promise<Subject<CodingAgentRelayEnvelope>> {
        return SubjectFactory.createSubject<CodingAgentRelayEnvelope>({
            channel: SubjectFactory.CODING_AGENT_RELAY,
            mode: mode ?? this.defaultMode(),
        });
    }

    /**
     * Resolves with the run once it completes or fails. A run that a machine
     * claimed but did not finish within timeoutMs is failed, since its
     * outcome can no longer be trusted.
     */
    waitForRun(runId: string, timeoutMs: number): Promise<CodingRunDb> {
        return new Promise<CodingRunDb>((resolve, reject) => {
            let timer: NodeJS.Timeout | undefined;
            let settled = false;

            const finish = (run?: CodingRunDb, error?: Error) => {
                if (settled) {
                    return;
                }
                settled = true;
                clearTimeout(timer);
                subscription.unsubscribe();
                this.waits.delete(subscription);
                if (run) {
                    resolve(run);
                } else {
                    reject(error ?? new Error(`CodingAgentBroker.waitForRun() runId=${runId} ended without a result`));
                }
            };

            const check = async () => {
                const run = await CodingRunDb.findByPk(runId);
                if (!run) {
                    finish(undefined, new Error(`CodingAgentBroker.waitForRun() runId=${runId} not found`));
                    return;
                }
                if (run.isFinished()) {
                    finish(run);
                    return;
                }
                if (run.status === "running" && run.claimedAt && !timer) {
                    const remaining = run.claimedAt.getTime() + timeoutMs - Date.now();
                    timer = setTimeout(() => {
                        this.expireRun(run).catch((error: Error) => {
                            this.logger.error(`waitForRun() runId=${runId} error expiring run error=${error.message}`);
                        });
                    }, Math.max(remaining, 0));
                }
            };

            const subscription = this.runSubject.subscribe({
                next: (event: CodingRunEvent) => {
                    if (event.runId !== runId || event.type !== "updated") {
                        return;
                    }
                    check().catch((error: Error) => finish(undefined, error));
                },
                error: (error: Error) => finish(undefined, error),
                complete: () => finish(undefined, new Error(`CodingAgentBroker.waitForRun() runId=${runId} broker closed`)),
            });
            this.waits.add(subscription);
            check().catch((error: Error) => finish(undefined, error));
        });
    }

    private async expireRun(run: CodingRunDb): Promise<void> {
        const [expired] = await CodingRunDb.update(
            {
                status: "failed",
                result: "The machine did not report an outcome in time. Review the checkout before retrying.",
            },
            {
                where: {
                    id: run.id,
                    status: "running",
                    attemptId: run.attemptId!,
                },
            }
        );
        if (expired) {
            this.runSubject.next({
                type: "updated",
                runId: run.id,
                status: "failed",
            });
        }
    }

    destroy(): Promise<void> {
        for (const subscription of this.waits) {
            subscription.unsubscribe();
        }
        this.waits.clear();
        return Promise.resolve();
    }

    private static defaultMode(): BrokerMode {
        return (Configuration.BrokerMode || "in-memory") as BrokerMode;
    }
}
