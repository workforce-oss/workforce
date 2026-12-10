import { expect } from "chai";
import { randomUUID } from "crypto";
import { setTimeout as delay } from "timers/promises";
import { CodingTurnClaim, CodingTurnClaimRequest, CodingTurnFinish, SubscriptionProvider } from "workforce-core/model";
import { DeviceAPIError } from "../src/device_api.js";
import { TurnClient, TurnRunner } from "../src/turn_runner.js";

/**
 * Hands out the queued turns in order, then nothing.
 */
class MockTurnClient implements TurnClient {
    claims: CodingTurnClaimRequest[] = [];
    finishes: { turnId: string; finish: CodingTurnFinish }[] = [];
    finishError?: DeviceAPIError;
    claimError?: Error;

    constructor(readonly queue: CodingTurnClaim[] = []) {}

    async claimTurn(request: CodingTurnClaimRequest): Promise<CodingTurnClaim | undefined> {
        this.claims.push(request);
        if (this.claimError) {
            throw this.claimError;
        }
        return this.queue.shift();
    }

    async finishTurn(turnId: string, finish: CodingTurnFinish): Promise<void> {
        this.finishes.push({ turnId, finish });
        if (this.finishError) {
            throw this.finishError;
        }
    }
}

async function until(check: () => boolean): Promise<void> {
    for (let i = 0; i < 200; i++) {
        if (check()) {
            return;
        }
        await delay(10);
    }
    throw new Error("Timed out waiting for the turn runner");
}

const turn = (prompt: string, provider: SubscriptionProvider = "openai"): CodingTurnClaim => ({
    id: randomUUID(),
    provider,
    prompt,
});

describe("TurnRunner", () => {
    let runner: TurnRunner | undefined;

    afterEach(async () => {
        await runner?.stop();
        runner = undefined;
    });

    function create(api: MockTurnClient, options: {
        providers?: SubscriptionProvider[];
        complete?: (provider: SubscriptionProvider, prompt: string, signal: AbortSignal) => Promise<string>;
        concurrency?: number;
    } = {}): TurnRunner {
        runner = new TurnRunner({
            api,
            providers: () => options.providers ?? ["openai", "anthropic"],
            complete: options.complete ?? (async (provider, prompt) => `${provider}:${prompt}`),
            concurrency: options.concurrency,
            log: () => undefined,
        });
        return runner;
    }

    it("answers each waiting turn with the reply of its subscription's CLI", async () => {
        const first = turn("hello");
        const second = turn("again", "anthropic");
        const api = new MockTurnClient([first, second]);
        const connectionId = randomUUID();
        create(api).connected(connectionId);
        await until(() => api.finishes.length === 2);
        expect(api.claims[0]).to.deep.equal({ connectionId, providers: ["openai", "anthropic"] });
        expect(api.finishes.map((answer) => answer.finish.output).sort()).to.deep.equal(["anthropic:again", "openai:hello"]);
        expect(api.finishes.every((answer) => answer.finish.connectionId === connectionId && !answer.finish.failed)).to.equal(true);
    });

    it("reports a CLI failure as a failed answer", async () => {
        const api = new MockTurnClient([turn("hello")]);
        create(api, {
            complete: async () => {
                throw new Error("Use codex login and select Sign in with ChatGPT.");
            },
        }).connected(randomUUID());
        await until(() => api.finishes.length === 1);
        expect(api.finishes[0].finish).to.include({ failed: true, output: "Use codex login and select Sign in with ChatGPT." });
    });

    it("claims nothing without an installed CLI", async () => {
        const api = new MockTurnClient([turn("hello")]);
        create(api, { providers: [] }).connected(randomUUID());
        await delay(50);
        expect(api.claims).to.deep.equal([]);
    });

    it("runs no more turns at once than its concurrency", async () => {
        const api = new MockTurnClient([turn("a"), turn("b"), turn("c")]);
        let active = 0;
        let peak = 0;
        create(api, {
            concurrency: 2,
            complete: async (_provider, prompt) => {
                active++;
                peak = Math.max(peak, active);
                await delay(30);
                active--;
                return prompt;
            },
        }).connected(randomUUID());
        await until(() => api.finishes.length === 3);
        expect(peak).to.equal(2);
    });

    it("stops a withdrawn turn without answering it", async () => {
        const withdrawn = turn("long");
        const api = new MockTurnClient([withdrawn]);
        let aborted = false;
        const instance = create(api, {
            complete: (_provider, _prompt, signal) => new Promise<string>((_resolve, reject) => {
                signal.addEventListener("abort", () => {
                    aborted = true;
                    reject(new Error("aborted"));
                });
            }),
        });
        instance.connected(randomUUID());
        await until(() => api.claims.length >= 1);
        await delay(20);
        instance.cancel(withdrawn.id);
        await until(() => aborted);
        await delay(20);
        expect(api.finishes).to.deep.equal([]);
    });

    it("stops its turns when the connection drops", async () => {
        const api = new MockTurnClient([turn("long")]);
        let aborted = false;
        const instance = create(api, {
            complete: (_provider, _prompt, signal) => new Promise<string>((_resolve, reject) => {
                signal.addEventListener("abort", () => {
                    aborted = true;
                    reject(new Error("aborted"));
                });
            }),
        });
        instance.connected(randomUUID());
        await until(() => api.claims.length >= 1);
        await delay(20);
        instance.disconnected();
        await until(() => aborted);
        await delay(20);
        expect(api.finishes).to.deep.equal([]);
    });

    it("ignores a turn the server no longer holds", async () => {
        const api = new MockTurnClient([turn("hello"), turn("next")]);
        api.finishError = new DeviceAPIError(404, "Not Found");
        create(api).connected(randomUUID());
        await until(() => api.finishes.length === 2);
    });
});
