import { randomUUID } from "crypto";
import { readFile, rename, rm, writeFile } from "fs/promises";
import { join } from "path";
import { BuildReceipt, CodingProvider, CodingRunClaim, CodingRunFinish, CodingRunStage } from "workforce-core/model";
import { ActivityBuffer } from "./activity.js";
import { CodingTask } from "./coding_task.js";
import { DeviceAPIError, DeviceClient } from "./device_api.js";
import { BuildProfile, VerifiedJob } from "./verified_job.js";

const runId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_RESULT_LENGTH = 12000;
const PROGRESS_INTERVAL_MS = 1000;
const RETRY_DELAY_MS = 10_000;

/**
 * A result that has not been accepted by the server yet.
 */
export interface PendingFinish extends CodingRunFinish {
    id: string;
}

/**
 * The receipt journal: written before a verified commit moves the branch, so
 * a restarted agent reports the commit instead of repeating the run.
 */
export interface ReceiptJournal {
    server: string;
    workspace: string;
    flowId?: string;
    profile: string;
    published?: boolean;
    pending: PendingFinish;
}

export interface CodingRunnerOptions {
    api: DeviceClient;
    server: string;
    workspace: string;
    provider: CodingProvider;
    flowId?: string;
    defaultModel?: string;
    profiles?: Record<string, BuildProfile>;
    // Path of the receipt journal; verified build profiles need one.
    journal?: string;
    log?: (message: string) => void;
}

/**
 * Claims and performs the owner's automatic coding runs, one at a time.
 *
 * The agent claims when it connects, when the server announces a run, and
 * after each run, to pick up the next queued one. Every claim attempt has an
 * attemptId; it is kept until a claim returns a run, so a claim whose response
 * was lost resumes the same run.
 */
export class CodingRunner {
    private readonly controller = new AbortController();
    private readonly profiles: Record<string, BuildProfile>;
    private readonly log: (message: string) => void;
    private connectionId?: string;
    private attemptId = randomUUID();
    private pending?: PendingFinish;
    private recorded?: ReceiptJournal;
    private requested = false;
    private draining?: Promise<void>;
    private retryTimer?: NodeJS.Timeout;

    constructor(private readonly options: CodingRunnerOptions) {
        this.profiles = options.profiles ?? {};
        this.log = options.log ?? ((message) => console.error(message));
    }

    /**
     * Loads the result of a run interrupted by a restart. A commit that never
     * reached the branch is reported as a failure.
     */
    async resume(): Promise<void> {
        const { journal, server, workspace, flowId } = this.options;
        if (!journal) {
            return;
        }
        let recorded: ReceiptJournal | undefined;
        try {
            recorded = JSON.parse(await readFile(journal, "utf8")) as ReceiptJournal;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
                throw error;
            }
        }
        if (!recorded) {
            return;
        }
        if (recorded.workspace !== workspace || recorded.flowId !== flowId || recorded.server !== server) {
            throw new Error("An unfinished coding receipt belongs to another registration or checkout.");
        }
        this.recorded = recorded;
        this.pending = recorded.pending;
        if (!this.pending.failed && (!this.pending.receipt || !(await VerifiedJob.containsCommit(workspace, this.pending.receipt)))) {
            this.pending = {
                id: this.pending.id,
                attemptId: this.pending.attemptId,
                failed: true,
                result: "Commit interrupted before the branch was updated. Inspect the shared checkout.",
            };
        }
    }

    connected(connectionId: string): void {
        this.connectionId = connectionId;
        this.wake();
    }

    disconnected(): void {
        this.connectionId = undefined;
        clearTimeout(this.retryTimer);
    }

    /**
     * Claims (or reports) as soon as the current run allows.
     */
    wake(): void {
        this.requested = true;
        if (this.draining) {
            return;
        }
        this.draining = this.drain().catch((error: Error) => {
            this.log(`CodingRunner.wake() error=${error.message}`);
        }).finally(() => {
            this.draining = undefined;
        });
    }

    async stop(): Promise<void> {
        this.controller.abort();
        clearTimeout(this.retryTimer);
        await this.draining;
    }

    private get signal(): AbortSignal {
        return this.controller.signal;
    }

    private async drain(): Promise<void> {
        while (this.requested && this.connectionId && !this.signal.aborted) {
            this.requested = false;
            try {
                if (this.pending) {
                    await this.deliver(this.pending);
                    this.requested = true;
                    continue;
                }
                const claim = await this.claim(this.connectionId);
                if (claim) {
                    this.pending = await this.perform(claim);
                    this.requested = true;
                }
            } catch (error) {
                this.log(`CodingRunner.drain() error=${(error as Error).message}`);
                this.retryLater();
                return;
            }
        }
    }

    private retryLater(): void {
        clearTimeout(this.retryTimer);
        this.retryTimer = setTimeout(() => {
            this.wake();
        }, RETRY_DELAY_MS);
    }

    private async claim(connectionId: string): Promise<CodingRunClaim | undefined> {
        const claim = await this.options.api.claim({
            connectionId,
            attemptId: this.attemptId,
            provider: this.options.provider,
            workspace: this.options.workspace,
            flowId: this.options.flowId,
            defaultModel: this.options.defaultModel,
            buildProfiles: Object.keys(this.profiles),
        });
        if (!claim || this.signal.aborted) {
            return undefined;
        }
        // The next run gets a new attempt.
        this.attemptId = randomUUID();
        return claim;
    }

    /**
     * Runs a claimed run to its result. Failures become failed results.
     */
    private async perform(claim: CodingRunClaim): Promise<PendingFinish> {
        const { workspace } = this.options;
        const provider = claim.provider;
        const model = claim.model ?? (provider === this.options.provider ? this.options.defaultModel : undefined);
        const activity = new ActivityBuffer();
        const report = (line: string | undefined) => activity.append(line);
        let stage: CodingRunStage = "coding";
        let uploaded = 0;
        let uploading = false;

        const flush = async (): Promise<void> => {
            const snapshot = activity.snapshot();
            if (!this.connectionId || uploading || uploaded === snapshot.sequence) {
                return;
            }
            uploading = true;
            try {
                await this.options.api.progress(claim.id, {
                    attemptId: claim.attemptId,
                    sequence: snapshot.sequence,
                    output: snapshot.output,
                    stage,
                });
                uploaded = snapshot.sequence;
            } catch {
                // The next flush retries with the latest snapshot.
            } finally {
                uploading = false;
            }
        };
        const flushLater = () => {
            flush().catch((error: Error) => this.log(`CodingRunner.perform() runId=${claim.id} error=${error.message}`));
        };

        activity.append(`Starting ${provider}${model ? ` (${model})` : ""} in ${workspace}`);
        const timer = setInterval(flushLater, PROGRESS_INTERVAL_MS);
        flushLater();
        try {
            let finish: PendingFinish;
            if (claim.buildProfile) {
                const outcome = await this.verified(claim, claim.buildProfile, model, report, (value) => {
                    stage = value;
                    activity.append(value);
                    flushLater();
                });
                finish = {
                    id: claim.id,
                    attemptId: claim.attemptId,
                    failed: false,
                    result: outcome.result,
                    receipt: outcome.receipt,
                };
            } else {
                const result = await CodingTask.run({
                    provider,
                    workspace,
                    prompt: claim.prompt,
                    model,
                    signal: this.signal,
                    report,
                });
                finish = {
                    id: claim.id,
                    attemptId: claim.attemptId,
                    failed: false,
                    result,
                };
            }
            activity.append("Task completed.");
            return {
                ...finish,
                output: activity.snapshot(),
            };
        } catch (error) {
            const result = ((error as Error).message || "Provider failed").slice(0, MAX_RESULT_LENGTH);
            activity.append(`Task failed: ${result}`);
            return {
                id: claim.id,
                attemptId: claim.attemptId,
                failed: true,
                result,
                output: activity.snapshot(),
            };
        } finally {
            clearInterval(timer);
        }
    }

    private async verified(
        claim: CodingRunClaim,
        profileName: string,
        model: string | undefined,
        report: (line: string | undefined) => void,
        phase: (stage: CodingRunStage) => void
    ): Promise<{ result: string; receipt: BuildReceipt }> {
        const { workspace, journal, server, flowId } = this.options;
        // The run id names a build directory.
        if (!runId.test(claim.id)) {
            throw new Error("Invalid verified run ID.");
        }
        if (!journal || !Object.hasOwn(this.profiles, profileName)) {
            throw new Error("Required local build profile is unavailable.");
        }
        const profile = this.profiles[profileName];
        return VerifiedJob.run({
            workspace,
            id: claim.id,
            signal: this.signal,
            profile: {
                ...profile,
                env: this.environment(profile, claim.id),
            },
            code: (cwd) => CodingTask.run({
                provider: claim.provider,
                workspace: cwd,
                prompt: `${claim.prompt}\nWork in the current task worktree. Leave source edits for Workforce to build and commit.`,
                model,
                signal: this.signal,
                report,
            }),
            report,
            phase,
            prepare: (outcome) => this.save({
                server,
                workspace,
                flowId,
                profile: profileName,
                pending: {
                    id: claim.id,
                    attemptId: claim.attemptId,
                    failed: false,
                    ...outcome,
                },
            }),
        });
    }

    /**
     * Publishes a verified commit if its profile asks for that, reports the
     * result, and removes the receipt once the server has it.
     */
    private async deliver(pending: PendingFinish): Promise<void> {
        const recorded = this.recorded;
        const profile = recorded ? this.profiles[recorded.profile] : undefined;
        if (recorded && profile?.publish && pending.receipt && !pending.failed && !recorded.published) {
            try {
                await VerifiedJob.localCommand(profile.publish, this.options.workspace, {
                    ...this.environment(profile, pending.id),
                    WORKFORCE_COMMIT: pending.receipt.commit,
                }, this.signal, (line) => this.log(line));
                await this.save({
                    ...recorded,
                    published: true,
                });
            } catch (error) {
                pending = {
                    ...pending,
                    failed: true,
                    result: `Committed ${pending.receipt.commit}; publishing failed: ${(error as Error).message}`,
                };
                this.pending = pending;
                await this.save({
                    ...recorded,
                    pending,
                });
            }
        }

        const { id, ...finish } = pending;
        try {
            await this.options.api.finish(id, finish);
        } catch (error) {
            if (!(error instanceof DeviceAPIError) || (error.status !== 404 && error.status !== 409)) {
                throw error;
            }
            this.log(`CodingRunner.deliver() runId=${id} The run is no longer assigned to this attempt; its recorded outcome was preserved.`);
        }

        if (this.recorded) {
            const built = profile?.env?.WORKFORCE_EXCELSIOR_BUILD_PATH;
            if (built && this.recorded.published && runId.test(id)) {
                await rm(join(built, id), {
                    recursive: true,
                    force: true,
                });
            }
            await rm(this.options.journal!, { force: true });
            this.recorded = undefined;
        }
        this.pending = undefined;
    }

    private async save(record: ReceiptJournal): Promise<void> {
        const journal = this.options.journal!;
        const temporary = `${journal}.${randomUUID()}.tmp`;
        await writeFile(temporary, JSON.stringify(record), { mode: 0o600 });
        await rename(temporary, journal);
        this.recorded = record;
    }

    private environment(profile: BuildProfile, id: string): Record<string, string> {
        const env: Record<string, string> = {
            ...profile.env,
            WORKFORCE_TASK_ID: id,
        };
        if (env.WORKFORCE_EXCELSIOR_BUILD_PATH) {
            env.WORKFORCE_EXCELSIOR_BUILD_PATH = join(env.WORKFORCE_EXCELSIOR_BUILD_PATH, id);
        }
        return env;
    }
}
