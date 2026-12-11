import { Subject, Subscription } from "rxjs";
import { Configuration } from "../config/configuration.js";
import { Logger } from "../logging/logger.js";
import { BrokerMode, SubjectFactory } from "../manager/impl/subject_factory.js";
import { BrokerConfig } from "../objects/base/broker.js";
import { SubscriptionProvider } from "../objects/worker/impl/ai/ai_models.js";
import { CodingTurnDb } from "./db.coding_turn.js";
import { CodingAgentCheckCommand, CodingAgentCheckEventEnvelope, CodingAgentRelayEnvelope, CodingAgentSessionCommand, CodingAgentSessionEventEnvelope, CodingAgentWorkspaceCommand, CodingAgentWorkspaceEventEnvelope, CodingTurnEvent } from "./model.js";
import { CodingTurnManager } from "./turn_manager.js";

export class CodingAgentBroker {
    private logger: Logger = Logger.getInstance("CodingAgentBroker");
    private turnSubject: Subject<CodingTurnEvent>;
    private waits = new Set<Subscription>();

    private constructor(turnSubject: Subject<CodingTurnEvent>) {
        this.turnSubject = turnSubject;
    }

    static async create(config: BrokerConfig): Promise<CodingAgentBroker> {
        const turnSubject = await SubjectFactory.createSubject<CodingTurnEvent>({
            channel: SubjectFactory.CODING_AGENT_TURN,
            mode: config.mode,
        });
        return new CodingAgentBroker(turnSubject);
    }

    /**
     * Turn events are published by the process that changed the turn: the
     * engine queues and cancels turns, the REST API records the machine's answer.
     */
    static async publishTurnEvent(event: CodingTurnEvent, mode?: BrokerMode): Promise<void> {
        const subject = await this.turnEvents(mode);
        subject.next(event);
    }

    static async turnEvents(mode?: BrokerMode): Promise<Subject<CodingTurnEvent>> {
        return SubjectFactory.createSubject<CodingTurnEvent>({
            channel: SubjectFactory.CODING_AGENT_TURN,
            mode: mode ?? this.defaultMode(),
        });
    }

    // Commands for machines' harness sessions, sent by whichever process runs the worker.
    static async sessionCommands(mode?: BrokerMode): Promise<Subject<CodingAgentSessionCommand>> {
        return SubjectFactory.createSubject<CodingAgentSessionCommand>({
            channel: SubjectFactory.CODING_AGENT_SESSION_COMMAND,
            mode: mode ?? this.defaultMode(),
        });
    }

    // What machines report about their harness sessions, published by the relay.
    static async sessionEvents(mode?: BrokerMode): Promise<Subject<CodingAgentSessionEventEnvelope>> {
        return SubjectFactory.createSubject<CodingAgentSessionEventEnvelope>({
            channel: SubjectFactory.CODING_AGENT_SESSION_EVENT,
            mode: mode ?? this.defaultMode(),
        });
    }

    static async workspaceCommands(mode?: BrokerMode): Promise<Subject<CodingAgentWorkspaceCommand>> {
        return SubjectFactory.createSubject<CodingAgentWorkspaceCommand>({
            channel: SubjectFactory.CODING_AGENT_WORKSPACE_COMMAND,
            mode: mode ?? this.defaultMode(),
        });
    }

    static async workspaceEvents(mode?: BrokerMode): Promise<Subject<CodingAgentWorkspaceEventEnvelope>> {
        return SubjectFactory.createSubject<CodingAgentWorkspaceEventEnvelope>({
            channel: SubjectFactory.CODING_AGENT_WORKSPACE_EVENT,
            mode: mode ?? this.defaultMode(),
        });
    }

    // Check runs for machines, sent by the Git component.
    static async checkCommands(mode?: BrokerMode): Promise<Subject<CodingAgentCheckCommand>> {
        return SubjectFactory.createSubject<CodingAgentCheckCommand>({
            channel: SubjectFactory.CODING_AGENT_CHECK_COMMAND,
            mode: mode ?? this.defaultMode(),
        });
    }

    // What machines report about their check runs, published by the relay for the Git component.
    static async checkEvents(mode?: BrokerMode): Promise<Subject<CodingAgentCheckEventEnvelope>> {
        return SubjectFactory.createSubject<CodingAgentCheckEventEnvelope>({
            channel: SubjectFactory.CODING_AGENT_CHECK_EVENT,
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
     * Queues a turn for the machine and resolves with the CLI's reply. The
     * turn is withdrawn when the signal aborts or the machine has not
     * answered within timeoutMs.
     */
    requestTurn(args: {
        orgId: string;
        agentId: string;
        taskExecutionId: string;
        provider: SubscriptionProvider;
        prompt: string;
        timeoutMs: number;
        signal?: AbortSignal;
    }): Promise<string> {
        const { signal, timeoutMs, ...turn } = args;
        return new Promise<string>((resolve, reject) => {
            let turnId: string | undefined;
            let created: CodingTurnDb | undefined;
            let settled = false;

            const finish = (output?: string, error?: Error) => {
                if (settled) {
                    return;
                }
                settled = true;
                clearTimeout(timer);
                signal?.removeEventListener("abort", abort);
                subscription.unsubscribe();
                this.waits.delete(subscription);
                if (error) {
                    reject(error);
                } else {
                    resolve(output ?? "");
                }
            };

            const withdraw = (error: Error) => {
                finish(undefined, error);
                if (created) {
                    CodingTurnManager.cancel(created).catch((err: Error) => {
                        this.logger.error(`requestTurn() turnId=${created?.id} error withdrawing turn error=${err.message}`);
                    });
                }
            };

            const abort = () => withdraw(new Error(`CodingAgentBroker.requestTurn() agentId=${turn.agentId} cancelled`));
            const timer = setTimeout(() => {
                withdraw(new Error("The worker's machine did not answer in time. Check that workforce-agent is running there."));
            }, timeoutMs);

            const subscription = this.turnSubject.subscribe({
                next: (event: CodingTurnEvent) => {
                    if (event.type !== "finished" || !turnId || event.turnId !== turnId) {
                        return;
                    }
                    if (event.failed) {
                        finish(undefined, new Error(event.output));
                    } else {
                        finish(event.output);
                    }
                },
                error: (error: Error) => finish(undefined, error),
                complete: () => finish(undefined, new Error(`CodingAgentBroker.requestTurn() agentId=${turn.agentId} broker closed`)),
            });
            this.waits.add(subscription);

            if (signal?.aborted) {
                abort();
                return;
            }
            signal?.addEventListener("abort", abort, { once: true });
            CodingTurnManager.create(turn).then((db) => {
                created = db;
                turnId = db.id;
                if (settled) {
                    CodingTurnManager.cancel(db).catch((err: Error) => {
                        this.logger.error(`requestTurn() turnId=${db.id} error withdrawing turn error=${err.message}`);
                    });
                }
            }).catch((error: Error) => finish(undefined, error));
        });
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
