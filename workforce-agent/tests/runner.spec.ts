import { expect } from "chai";
import { randomUUID } from "crypto";
import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { setTimeout as delay } from "timers/promises";
import { CodingRun, CodingRunClaim, CodingRunClaimRequest, CodingRunFinish, CodingRunProgress } from "workforce-core/model";
import { DeviceAPIError, DeviceClient } from "../src/device_api.js";
import { CodingRunner, CodingRunnerOptions, ReceiptJournal } from "../src/runner.js";
import { VerifiedJob } from "../src/verified_job.js";
import { createCheckout, installFakeProviders } from "./helpers/fixtures.js";

const server = "http://localhost:1";
const flowId = randomUUID();

/**
 * Hands out the queued claims in order, then nothing.
 */
class MockDeviceClient implements DeviceClient {
    claims: CodingRunClaimRequest[] = [];
    progresses: { runId: string; progress: CodingRunProgress }[] = [];
    finishes: { runId: string; finish: CodingRunFinish }[] = [];
    finishError?: DeviceAPIError;
    onClaim?: () => void;

    constructor(private readonly queue: Omit<CodingRunClaim, "attemptId">[] = []) {}

    async claim(request: CodingRunClaimRequest): Promise<CodingRunClaim | undefined> {
        this.claims.push(request);
        this.onClaim?.();
        const next = this.queue.shift();
        if (!next) {
            return undefined;
        }
        return {
            ...next,
            attemptId: request.attemptId,
        };
    }

    async progress(runId: string, progress: CodingRunProgress): Promise<void> {
        this.progresses.push({ runId, progress });
    }

    async finish(runId: string, finish: CodingRunFinish): Promise<CodingRun> {
        this.finishes.push({ runId, finish });
        if (this.finishError) {
            throw this.finishError;
        }
        return { id: runId } as CodingRun;
    }
}

async function until(check: () => boolean): Promise<void> {
    for (let i = 0; i < 200; i++) {
        if (check()) {
            return;
        }
        await delay(25);
    }
    throw new Error("Timed out waiting for the runner");
}

describe("CodingRunner", () => {
    let fake: Awaited<ReturnType<typeof installFakeProviders>>;
    let state: string;

    before(async function () {
        if (process.platform === "win32") {
            this.skip();
        }
        fake = await installFakeProviders();
    });

    after(async () => {
        await fake?.restore();
    });

    beforeEach(async () => {
        state = await mkdtemp(join(tmpdir(), "workforce-agent-runner-"));
    });

    afterEach(async () => {
        await rm(state, { recursive: true, force: true });
    });

    function runner(api: DeviceClient, options: Partial<CodingRunnerOptions> = {}): CodingRunner {
        return new CodingRunner({
            api,
            server,
            workspace: fake.dir,
            provider: "codex",
            flowId,
            journal: join(state, "registration.json.receipt"),
            log: () => undefined,
            ...options,
        });
    }

    it("claims only once connected, then runs each queued run and finishes it with its attempt", async () => {
        const first = randomUUID();
        const second = randomUUID();
        const api = new MockDeviceClient([
            { id: first, prompt: "first task", provider: "codex" },
            { id: second, prompt: "fail now", provider: "claude", model: "select-model" },
        ]);
        const subject = runner(api, { defaultModel: "test-model" });
        subject.wake();
        await delay(20);
        expect(api.claims).to.have.length(0);

        const connectionId = randomUUID();
        subject.connected(connectionId);
        await until(() => api.claims.length === 3);
        await subject.stop();

        expect(api.claims[0]).to.deep.include({
            connectionId,
            provider: "codex",
            workspace: fake.dir,
            flowId,
            defaultModel: "test-model",
            buildProfiles: [],
        });
        const attempts = api.claims.map((claim) => claim.attemptId);
        expect(new Set(attempts).size).to.equal(3);
        expect(api.finishes.map((finish) => finish.runId)).to.deep.equal([first, second]);

        const [completed, failed] = api.finishes.map((finish) => finish.finish);
        expect(completed.attemptId).to.equal(attempts[0]);
        // The default model belongs to the agent's provider, so codex rejects it for this prompt.
        expect(completed.failed).to.equal(true);
        expect(completed.result).to.match(/exited with 7/);
        expect(completed.output?.output).to.match(/Starting codex \(test-model\)/);
        expect(failed.attemptId).to.equal(attempts[1]);
        expect(failed.failed).to.equal(true);
        expect(failed.output?.output).to.match(/Starting claude \(select-model\)/);
    });

    it("finishes a completed run with its summary and reports progress with the attempt", async () => {
        const id = randomUUID();
        const api = new MockDeviceClient([{ id, prompt: "do the work", provider: "codex" }]);
        const subject = runner(api);
        subject.connected(randomUUID());
        await until(() => api.finishes.length === 1 && api.claims.length === 2);
        await subject.stop();

        const { finish } = api.finishes[0];
        expect(finish).to.deep.include({
            failed: false,
            result: "do the work",
        });
        expect(finish.output?.sequence).to.be.greaterThan(0);
        expect(finish.output?.output).to.match(/\$ pwd/);
        expect(api.progresses.length).to.be.greaterThan(0);
        expect(api.progresses.every((progress) => progress.runId === id && progress.progress.attemptId === finish.attemptId)).to.equal(true);
    });

    it("keeps the attempt until a claim returns a run, and claims again when a run becomes available", async () => {
        const api = new MockDeviceClient();
        const subject = runner(api);
        subject.connected(randomUUID());
        await until(() => api.claims.length === 1);
        subject.wake();
        await until(() => api.claims.length === 2);
        await subject.stop();
        expect(api.claims[1].attemptId).to.equal(api.claims[0].attemptId);
    });

    it("claims again when a run is announced during a claim", async () => {
        const api = new MockDeviceClient();
        const subject = runner(api);
        api.onClaim = () => {
            api.onClaim = undefined;
            subject.wake();
        };
        subject.connected(randomUUID());
        await until(() => api.claims.length === 2);
        await subject.stop();
    });

    it("stops claiming while disconnected", async () => {
        const api = new MockDeviceClient();
        const subject = runner(api);
        subject.connected(randomUUID());
        await until(() => api.claims.length === 1);
        subject.disconnected();
        subject.wake();
        await delay(50);
        await subject.stop();
        expect(api.claims).to.have.length(1);
    });

    describe("receipt journal", () => {
        let checkout: Awaited<ReturnType<typeof createCheckout>>;

        beforeEach(async () => {
            checkout = await createCheckout();
        });

        afterEach(async () => {
            await checkout.remove();
        });

        async function commitWithJournal(journal: string, attemptId: string, id: string): Promise<string> {
            const outcome = await VerifiedJob.run({
                workspace: checkout.workspace,
                id,
                profile: {
                    branch: "v2",
                    command: [process.execPath, "-e", "process.exit(0)"],
                },
                report: () => undefined,
                phase: () => undefined,
                code: async (cwd) => {
                    await writeFile(join(cwd, "change"), "task");
                    return "Implement change";
                },
                prepare: async (prepared) => {
                    const record: ReceiptJournal = {
                        server,
                        workspace: checkout.workspace,
                        flowId,
                        profile: "test",
                        pending: {
                            id,
                            attemptId,
                            failed: false,
                            ...prepared,
                        },
                    };
                    await writeFile(journal, JSON.stringify(record));
                },
            });
            return outcome.receipt.commit;
        }

        it("reports a restarted run's committed receipt with its original attempt before claiming", async () => {
            const journal = join(state, "registration.json.receipt");
            const attemptId = randomUUID();
            const id = randomUUID();
            const commit = await commitWithJournal(journal, attemptId, id);
            const api = new MockDeviceClient();
            const subject = runner(api, { workspace: checkout.workspace, journal });
            await subject.resume();
            subject.connected(randomUUID());
            await until(() => api.claims.length === 1);
            await subject.stop();

            expect(api.finishes).to.have.length(1);
            expect(api.finishes[0].runId).to.equal(id);
            expect(api.finishes[0].finish.attemptId).to.equal(attemptId);
            expect(api.finishes[0].finish.failed).to.equal(false);
            expect(api.finishes[0].finish.receipt?.commit).to.equal(commit);
            expect(api.claims[0].attemptId).to.not.equal(attemptId);
            const missing = await readFile(journal).catch((error: NodeJS.ErrnoException) => error.code);
            expect(missing).to.equal("ENOENT");
        });

        it("reports a commit that never reached the branch as failed", async () => {
            const journal = join(state, "registration.json.receipt");
            const attemptId = randomUUID();
            const id = randomUUID();
            await commitWithJournal(journal, attemptId, id);
            checkout.git("reset", "-q", "--hard", "HEAD~1");
            const api = new MockDeviceClient();
            const subject = runner(api, { workspace: checkout.workspace, journal });
            await subject.resume();
            subject.connected(randomUUID());
            await until(() => api.claims.length === 1);
            await subject.stop();

            expect(api.finishes[0].finish).to.deep.include({
                attemptId,
                failed: true,
            });
            expect(api.finishes[0].finish.result).to.match(/interrupted/);
        });

        it("drops the receipt when the run is no longer assigned to the attempt", async () => {
            const journal = join(state, "registration.json.receipt");
            await commitWithJournal(journal, randomUUID(), randomUUID());
            const api = new MockDeviceClient();
            api.finishError = new DeviceAPIError(409, "This run has already finished");
            const subject = runner(api, { workspace: checkout.workspace, journal });
            await subject.resume();
            subject.connected(randomUUID());
            await until(() => api.claims.length === 1);
            await subject.stop();
            const missing = await readFile(journal).catch((error: NodeJS.ErrnoException) => error.code);
            expect(missing).to.equal("ENOENT");
        });

        it("refuses a receipt from another registration", async () => {
            const journal = join(state, "registration.json.receipt");
            await commitWithJournal(journal, randomUUID(), randomUUID());
            const subject = runner(new MockDeviceClient(), { workspace: checkout.workspace, journal, flowId: randomUUID() });
            const error = await subject.resume().then(() => undefined, (e: Error) => e);
            expect(error?.message).to.match(/another registration/);
        });
    });
});
