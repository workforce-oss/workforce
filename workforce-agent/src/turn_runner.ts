import { CodingTurnClaim, CodingTurnClaimRequest, CodingTurnFinish, SubscriptionProvider } from "workforce-core/model";
import { SubscriptionCli } from "workforce-core/subscription";
import { DeviceAPIError } from "./device_api.js";
import { ProviderHelper } from "./provider.js";

const DEFAULT_CONCURRENCY = 2;
const RETRY_DELAY_MS = 10_000;

/**
 * The calls a turn runner makes; tests substitute their own.
 */
export interface TurnClient {
    claimTurn(request: CodingTurnClaimRequest): Promise<CodingTurnClaim | undefined>;
    finishTurn(turnId: string, finish: CodingTurnFinish): Promise<void>;
}

export interface TurnRunnerOptions {
    api: TurnClient;
    // The subscriptions whose CLIs are installed, checked before each claim.
    providers?: () => SubscriptionProvider[];
    complete?: (provider: SubscriptionProvider, prompt: string, signal: AbortSignal) => Promise<string>;
    concurrency?: number;
    log?: (message: string) => void;
}

/**
 * Answers the turns subscription workers send this machine, by running the
 * subscription's CLI signed in as the machine's owner.
 *
 * Turns are short and leave the workspace alone, so several run at once and
 * alongside a coding run. A turn is stopped when its worker withdraws it or
 * the connection that claimed it drops; the server queues it again for the
 * next connection.
 */
export class TurnRunner {
    private readonly providers: () => SubscriptionProvider[];
    private readonly complete: (provider: SubscriptionProvider, prompt: string, signal: AbortSignal) => Promise<string>;
    private readonly concurrency: number;
    private readonly log: (message: string) => void;
    private readonly running = new Map<string, AbortController>();
    private connectionId?: string;
    private requested = false;
    private draining?: Promise<void>;
    private retryTimer?: NodeJS.Timeout;
    private stopped = false;

    constructor(private readonly options: TurnRunnerOptions) {
        this.providers = options.providers ?? (() => ProviderHelper.subscriptions());
        this.complete = options.complete ?? ((provider, prompt, signal) => SubscriptionCli.complete(provider, prompt, signal));
        this.concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
        this.log = options.log ?? ((message) => console.error(message));
    }

    connected(connectionId: string): void {
        this.connectionId = connectionId;
        this.wake();
    }

    disconnected(): void {
        this.connectionId = undefined;
        clearTimeout(this.retryTimer);
        this.abortAll();
    }

    /**
     * Claims as many turns as there is room for.
     */
    wake(): void {
        this.requested = true;
        if (this.draining) {
            return;
        }
        this.draining = this.drain().catch((error: Error) => {
            this.log(`TurnRunner.wake() error=${error.message}`);
        }).finally(() => {
            this.draining = undefined;
        });
    }

    // The worker withdrew the turn.
    cancel(turnId: string): void {
        this.running.get(turnId)?.abort();
    }

    async stop(): Promise<void> {
        this.stopped = true;
        clearTimeout(this.retryTimer);
        this.abortAll();
        await this.draining;
    }

    private async drain(): Promise<void> {
        while (this.requested && this.connectionId && !this.stopped && this.running.size < this.concurrency) {
            this.requested = false;
            const connectionId = this.connectionId;
            const providers = this.providers();
            if (providers.length === 0) {
                return;
            }
            let claim: CodingTurnClaim | undefined;
            try {
                claim = await this.options.api.claimTurn({
                    connectionId,
                    providers,
                });
            } catch (error) {
                this.log(`TurnRunner.drain() error=${(error as Error).message}`);
                this.retryLater();
                return;
            }
            if (!claim) {
                continue;
            }
            this.start(claim, connectionId);
            // There may be more turns waiting.
            this.requested = true;
        }
    }

    private start(claim: CodingTurnClaim, connectionId: string): void {
        const controller = new AbortController();
        this.running.set(claim.id, controller);
        this.answer(claim, connectionId, controller.signal).catch((error: Error) => {
            this.log(`TurnRunner.start() turnId=${claim.id} error=${error.message}`);
        }).finally(() => {
            this.running.delete(claim.id);
            this.wake();
        });
    }

    private async answer(claim: CodingTurnClaim, connectionId: string, signal: AbortSignal): Promise<void> {
        let finish: CodingTurnFinish;
        try {
            const output = await this.complete(claim.provider, claim.prompt, signal);
            finish = {
                connectionId,
                failed: false,
                output,
            };
        } catch (error) {
            finish = {
                connectionId,
                failed: true,
                output: (error as Error).message || `${claim.provider} failed`,
            };
        }
        // Nobody is waiting for a withdrawn turn, and a dropped connection's turns go to the next one.
        if (signal.aborted) {
            return;
        }
        try {
            await this.options.api.finishTurn(claim.id, finish);
        } catch (error) {
            if (error instanceof DeviceAPIError && error.status === 404) {
                return;
            }
            throw error;
        }
    }

    private retryLater(): void {
        clearTimeout(this.retryTimer);
        this.retryTimer = setTimeout(() => {
            this.wake();
        }, RETRY_DELAY_MS);
    }

    private abortAll(): void {
        for (const controller of this.running.values()) {
            controller.abort();
        }
    }
}
