import { Subscription } from "rxjs";
import { Op } from "sequelize";
import { CodingAgentAuthorizationHelper } from "../coding_agent/authorization_helper.js";
import { CodingAgentBroker } from "../coding_agent/broker.js";
import { CodingAgentDb } from "../coding_agent/db.coding_agent.js";
import { CodingAgentRepositoryDb } from "../coding_agent/db.coding_agent_repository.js";
import { CodingAgentHelper } from "../coding_agent/helper.js";
import { CodingAgentCheckEventEnvelope } from "../coding_agent/model.js";
import { Logger } from "../logging/logger.js";
import { WorkerDb } from "../objects/worker/db.js";
import { jsonStringify } from "../util/json.js";
import { isUuid } from "../util/util.js";
import { GitAuthorizationHelper } from "./authorization_helper.js";
import { GitBroker } from "./broker.js";
import { GitCiConfig, GitCiConfigError } from "./ci_config.js";
import { GitCheckRunDb } from "./db.git_check_run.js";
import { GitPullRequestDb } from "./db.git_pull_request.js";
import { GitRepositoryDb } from "./db.git_repository.js";
import { GitCheckRunEvent, GitCheckRunStatus, GitCheckRunTrigger, GitCiJob, GitPullRequestEvent, GitPushEvent, GitRequiredCheck } from "./model.js";
import { GitStorage } from "./storage.js";

// The end of a run's output that's kept.
const MAX_OUTPUT_BYTES = 64 * 1024;
const MAX_ERROR_LENGTH = 2000;
// A machine has this long to start a run it was given, before another machine gets it.
const START_WAIT_MS = 2 * 60_000;
// And this long past a job's timeout to report it, after losing its connection.
const REPORT_GRACE_MS = 5 * 60_000;
// The run that reports a ci.yaml Workforce couldn't use.
const CONFIG_JOB = "ci.yaml";

/**
 * A repository's check runs. Pushes and pull requests start the jobs its
 * .workforce/ci.yaml names; each run goes to a connected machine of the
 * organization that has the repository and all of the job's tags, one run
 * per machine at a time. The machine reads the job's script from the commit. Machines report through the relay. Runs in the
 * Git component, which reads ci.yaml from the repository.
 */
export class CheckManager {
    private static logger = Logger.getInstance("CheckManager");
    private static subscriptions: Subscription[] = [];
    private static deadlines = new Map<string, NodeJS.Timeout>();
    // Each machine's reports, handled one at a time in the order it sent them.
    private static reports = new Map<string, Promise<void>>();

    static async listen(): Promise<void> {
        if (this.subscriptions.length) {
            return;
        }
        const pushes = await GitBroker.pushes();
        this.subscriptions.push(pushes.subscribe((event) => {
            this.handlePush(event).catch((err: Error) => {
                this.logger.error(`listen() repositoryId=${event.repositoryId} push error=${err.message}`);
            });
        }));
        const pullRequests = await GitBroker.pullRequests();
        this.subscriptions.push(pullRequests.subscribe((event) => {
            this.handlePullRequest(event).catch((err: Error) => {
                this.logger.error(`listen() pullRequestId=${event.pullRequestId} error=${err.message}`);
            });
        }));
        const checkEvents = await CodingAgentBroker.checkEvents();
        this.subscriptions.push(checkEvents.subscribe((event) => {
            // A machine that reconnects reports a run's result, then the runs it still holds: the
            // result must be recorded before the list would count the run as lost.
            const previous = this.reports.get(event.agentId) ?? Promise.resolve();
            const next = previous.then(() => this.handleCheckEvent(event)).catch((err: Error) => {
                this.logger.error(`listen() agentId=${event.agentId} check event error=${err.message}`);
            });
            this.reports.set(event.agentId, next);
            next.finally(() => {
                if (this.reports.get(event.agentId) === next) {
                    this.reports.delete(event.agentId);
                }
            }).catch(() => undefined);
        }));
        await this.resumeDeadlines();
    }

    static stop(): void {
        this.subscriptions.forEach((subscription) => subscription.unsubscribe());
        this.subscriptions = [];
        this.deadlines.forEach((timer) => clearTimeout(timer));
        this.deadlines.clear();
        this.reports.clear();
    }

    // A push starts the push jobs of each updated branch, at its new commit.
    static async handlePush(event: GitPushEvent): Promise<void> {
        const repository = await GitRepositoryDb.findByPk(event.repositoryId);
        if (!repository) {
            return;
        }
        for (const update of event.updates) {
            if (!update.ref.startsWith("refs/heads/") || !update.after) {
                continue;
            }
            await this.start(repository, {
                trigger: "push",
                branch: update.ref.slice("refs/heads/".length),
                commit: update.after,
            });
        }
    }

    /**
     * Opening, updating or reopening a pull request starts the pull request
     * jobs of its target branch, at its source commit. Closing it stops them.
     */
    static async handlePullRequest(event: GitPullRequestEvent): Promise<void> {
        if (!["opened", "updated", "reopened", "closed"].includes(event.type)) {
            return;
        }
        const pullRequest = await GitPullRequestDb.findByPk(event.pullRequestId);
        const repository = pullRequest && await GitRepositoryDb.findByPk(pullRequest.repositoryId);
        if (!pullRequest || !repository) {
            return;
        }
        if (event.type === "closed") {
            const active = await GitCheckRunDb.findAll({
                where: {
                    pullRequestId: pullRequest.id,
                    status: {
                        [Op.in]: ["queued", "running"],
                    },
                },
            });
            for (const run of active) {
                await this.cancel(run, "The pull request was closed.");
            }
            return;
        }
        if (pullRequest.status !== "open") {
            return;
        }
        const commit = pullRequest.sourceCommit ?? await GitStorage.resolve(repository, pullRequest.sourceBranch);
        if (!commit) {
            return;
        }
        await this.start(repository, {
            trigger: "pull_request",
            branch: pullRequest.sourceBranch,
            commit,
            pullRequest,
        });
    }

    /**
     * Queues the jobs ci.yaml at the commit names for this push or pull
     * request, once per commit, and cancels the runs they replace.
     */
    static async start(repository: GitRepositoryDb, args: { trigger: GitCheckRunTrigger, branch: string, commit: string, pullRequest?: GitPullRequestDb }): Promise<GitCheckRunDb[]> {
        let text: string | undefined;
        let problem: string | undefined;
        try {
            text = await GitStorage.readFile(repository, args.commit, GitCiConfig.path);
        } catch (error) {
            problem = (error as Error).message;
        }
        if (text === undefined && !problem) {
            return [];
        }
        let jobs: { name: string, tags?: string[], timeoutMinutes: number }[] = [];
        if (text !== undefined) {
            try {
                const parsed = GitCiConfig.parse(text);
                const branch = args.pullRequest ? args.pullRequest.targetBranch : args.branch;
                jobs = GitCiConfig.jobsFor(parsed, args.trigger, branch);
            } catch (error) {
                if (!(error instanceof GitCiConfigError)) {
                    throw error;
                }
                problem = error.message;
            }
        }
        if (problem) {
            jobs = [{ name: CONFIG_JOB, timeoutMinutes: 1 }];
        }
        const started: GitCheckRunDb[] = [];
        for (const job of jobs) {
            const same = {
                repositoryId: repository.id,
                job: job.name,
                trigger: args.trigger,
                ...(args.pullRequest ? { pullRequestId: args.pullRequest.id } : { branch: args.branch, pullRequestId: null }),
            };
            if (await GitCheckRunDb.count({ where: { ...same, commit: args.commit } })) {
                continue;
            }
            const replaced = await GitCheckRunDb.findAll({
                where: {
                    ...same,
                    status: {
                        [Op.in]: ["queued", "running"],
                    },
                },
            });
            for (const run of replaced) {
                await this.cancel(run, "A newer commit replaced it.");
            }
            const run = await GitCheckRunDb.create({
                orgId: repository.orgId,
                repositoryId: repository.id,
                job: job.name,
                tags: problem ? null : jsonStringify(job.tags ?? []),
                trigger: args.trigger,
                branch: args.branch,
                commit: args.commit,
                pullRequestId: args.pullRequest?.id ?? null,
                status: problem ? "error" : "queued",
                timeoutMinutes: job.timeoutMinutes,
                error: problem ? problem.slice(0, MAX_ERROR_LENGTH) : null,
                finishedAt: problem ? new Date() : null,
            });
            started.push(run);
            await this.publish(problem ? "finished" : "queued", run);
        }
        if (started.length) {
            this.logger.info(`start() repositoryId=${repository.id} trigger=${args.trigger} branch=${args.branch} commit=${args.commit} runs=${started.length}`);
            await this.dispatch(repository.orgId);
        }
        return started;
    }

    /**
     * The jobs ci.yaml at the target branch requires before the pull request
     * merges, with each one's latest run on the source commit.
     */
    static async requiredChecks(repository: GitRepositoryDb, pullRequest: GitPullRequestDb, targetCommit: string, sourceCommit: string): Promise<GitRequiredCheck[]> {
        const jobs = await this.requiredJobs(repository, pullRequest.targetBranch, targetCommit);
        if (!jobs.length) {
            return [];
        }
        const runs = await GitCheckRunDb.findAll({
            where: {
                pullRequestId: pullRequest.id,
                commit: sourceCommit,
                job: {
                    [Op.in]: jobs.map((job) => job.name),
                },
            },
            order: [["createdAt", "DESC"]],
        });
        return jobs.map((job) => {
            const run = runs.find((candidate) => candidate.job === job.name);
            if (!run) {
                return { job: job.name };
            }
            return {
                job: job.name,
                status: run.status as GitCheckRunStatus,
                checkRunId: run.id,
            };
        });
    }

    /*
     * A target branch whose ci.yaml doesn't parse requires nothing, so the
     * pull request that fixes it can merge. Its own runs show the problem.
     */
    private static async requiredJobs(repository: GitRepositoryDb, targetBranch: string, targetCommit: string): Promise<GitCiJob[]> {
        const text = await GitStorage.readFile(repository, targetCommit, GitCiConfig.path);
        if (text === undefined) {
            return [];
        }
        try {
            return GitCiConfig.requiredFor(GitCiConfig.parse(text), targetBranch);
        } catch (error) {
            if (!(error instanceof GitCiConfigError)) {
                throw error;
            }
            this.logger.warn(`requiredJobs() repositoryId=${repository.id} branch=${targetBranch} error=${error.message}`);
            return [];
        }
    }

    // Runs a job again on the same commit, as a new run.
    static async rerun(run: GitCheckRunDb): Promise<GitCheckRunDb> {
        if (!run.tags) {
            throw new CheckRunError(`Fix ${GitCiConfig.path} and push it again`);
        }
        if (run.status === "queued" || run.status === "running") {
            throw new CheckRunError("The run hasn't finished");
        }
        const again = await GitCheckRunDb.create({
            orgId: run.orgId,
            repositoryId: run.repositoryId,
            job: run.job,
            tags: run.tags,
            trigger: run.trigger,
            branch: run.branch,
            commit: run.commit,
            pullRequestId: run.pullRequestId ?? null,
            status: "queued",
            timeoutMinutes: run.timeoutMinutes,
        });
        await this.publish("queued", again);
        await this.dispatch(run.orgId);
        return again;
    }

    // Stops a queued or running run. Its machine is told to stop the job.
    static async cancel(run: GitCheckRunDb, reason = "Cancelled."): Promise<GitCheckRunDb> {
        if (run.status !== "queued" && run.status !== "running") {
            return run;
        }
        const agentId = run.agentId;
        run.status = "cancelled";
        run.error = reason;
        run.finishedAt = new Date();
        await run.save();
        this.clearDeadline(run.id);
        if (agentId) {
            const commands = await CodingAgentBroker.checkCommands();
            commands.next({ type: "check-cancel", agentId, checkRunId: run.id });
        }
        await this.publish("finished", run);
        if (agentId) {
            await this.dispatch(run.orgId);
        }
        return run;
    }

    /**
     * Gives an organization's waiting runs, oldest first, to its connected
     * machines that have the repository and all of the job's tags and aren't
     * running a job. A machine's owner must be able to push to the repository.
     */
    static async dispatch(orgId: string): Promise<void> {
        const waiting = await GitCheckRunDb.findAll({
            where: {
                orgId,
                status: "queued",
                agentId: null,
            },
            order: [["createdAt", "ASC"]],
        });
        if (!waiting.length) {
            return;
        }
        const agents = (await CodingAgentDb.findAll({
            where: {
                orgId,
                pairingExpiresAt: null,
            },
            include: [CodingAgentRepositoryDb],
        })).filter((agent) => agent.status() === "online");
        const busy = new Set((await GitCheckRunDb.findAll({
            where: {
                agentId: {
                    [Op.in]: agents.map((agent) => agent.id),
                },
                status: {
                    [Op.in]: ["queued", "running"],
                },
            },
            attributes: ["agentId"],
        })).map((run) => run.agentId));
        const allowed = new Map<string, boolean>();
        const repositories = new Map<string, string | undefined>();
        const commands = await CodingAgentBroker.checkCommands();
        for (const run of waiting) {
            if (!repositories.has(run.repositoryId)) {
                const repository = await GitRepositoryDb.findByPk(run.repositoryId);
                repositories.set(run.repositoryId, repository ? CodingAgentHelper.normalizeRepository(repository.toModel().cloneUrl) : undefined);
            }
            const repository = repositories.get(run.repositoryId);
            if (!repository) {
                continue;
            }
            for (const agent of agents) {
                if (busy.has(agent.id)) {
                    continue;
                }
                if (!agent.repositories?.some((candidate) => candidate.repository === repository)) {
                    continue;
                }
                const machineTags = agent.toModel().tags ?? [];
                if (!(run.tagList() ?? []).every((tag) => machineTags.includes(tag))) {
                    continue;
                }
                if (!allowed.has(agent.id)) {
                    allowed.set(agent.id, await CodingAgentAuthorizationHelper.ownerMayUse(agent) && await GitAuthorizationHelper.may(agent.userId, orgId, GitAuthorizationHelper.writeRoles));
                }
                if (!allowed.get(agent.id)) {
                    continue;
                }
                // Another dispatch may have given it out first.
                const [claimed] = await GitCheckRunDb.update({ agentId: agent.id }, {
                    where: {
                        id: run.id,
                        status: "queued",
                        agentId: null,
                    },
                });
                if (claimed) {
                    busy.add(agent.id);
                    this.schedule(run.id, START_WAIT_MS, (current) => this.unstarted(current, agent.id));
                    commands.next({
                        type: "check-run",
                        agentId: agent.id,
                        checkRunId: run.id,
                        repository,
                        branch: run.branch,
                        commit: run.commit,
                        trigger: run.trigger as GitCheckRunTrigger,
                        job: run.job,
                        timeoutMs: run.timeoutMinutes * 60_000,
                    });
                    this.logger.debug(`dispatch() checkRunId=${run.id} agentId=${agent.id}`);
                }
                break;
            }
        }
    }

    // Records what a machine reports about its own runs.
    static async handleCheckEvent(event: CodingAgentCheckEventEnvelope): Promise<void> {
        const agent = await CodingAgentDb.findByPk(event.agentId);
        if (!agent) {
            return;
        }
        if (event.type === "checks-held") {
            await this.resume(agent, event.checkRunIds);
            return;
        }
        const run = await GitCheckRunDb.findOne({
            where: {
                id: event.checkRunId,
                agentId: agent.id,
            },
        });
        if (!run) {
            return;
        }
        if (event.type === "check-started") {
            if (run.status !== "queued") {
                return;
            }
            run.status = "running";
            run.startedAt = new Date();
            await run.save();
            this.schedule(run.id, run.timeoutMinutes * 60_000 + REPORT_GRACE_MS, (current) => this.lost(current));
            await this.publish("started", run);
            return;
        }
        if (run.status !== "queued" && run.status !== "running") {
            return;
        }
        if (event.error === undefined && typeof event.exitCode === "number") {
            run.status = event.exitCode === 0 ? "passed" : "failed";
            run.exitCode = event.exitCode;
            run.error = null;
        } else {
            run.status = "error";
            run.error = (event.error ?? "The machine didn't say why the run stopped.").slice(0, MAX_ERROR_LENGTH);
        }
        run.output = this.tail(event.output);
        run.startedAt ??= new Date();
        run.finishedAt = new Date();
        await run.save();
        this.clearDeadline(run.id);
        await this.publish("finished", run);
        await this.reportFailure(run);
        await this.dispatch(run.orgId);
    }

    /*
     * A required check that fails on an open pull request's current commit is
     * activity on the pull request, so the task that opened it can fix it.
     */
    private static async reportFailure(run: GitCheckRunDb): Promise<void> {
        if (run.status !== "failed" || !run.pullRequestId) {
            return;
        }
        const pullRequest = await GitPullRequestDb.findByPk(run.pullRequestId);
        const repository = pullRequest && await GitRepositoryDb.findByPk(pullRequest.repositoryId);
        if (!pullRequest || !repository || pullRequest.status !== "open" || pullRequest.sourceCommit !== run.commit) {
            return;
        }
        const targetCommit = await GitStorage.resolve(repository, pullRequest.targetBranch);
        if (!targetCommit) {
            return;
        }
        const jobs = await this.requiredJobs(repository, pullRequest.targetBranch, targetCommit);
        if (!jobs.some((job) => job.name === run.job)) {
            return;
        }
        const ownerId = await this.ownerOf(pullRequest);
        const events = await GitBroker.pullRequests();
        events.next({
            type: "check_failed",
            orgId: pullRequest.orgId,
            repositoryId: pullRequest.repositoryId,
            pullRequestId: pullRequest.id,
            number: pullRequest.number,
            checkRunId: run.id,
            ...(ownerId ? { ownerId } : {}),
            timestamp: Date.now(),
        });
    }

    /*
     * The person a pull request belongs to: its author, or the owner of the
     * machine of the worker that opened it. A subscription worker only works
     * on tasks for its machine's owner.
     */
    private static async ownerOf(pullRequest: GitPullRequestDb): Promise<string | undefined> {
        if (pullRequest.authorId) {
            return pullRequest.authorId;
        }
        const worker = pullRequest.authorWorkerId ? await WorkerDb.findByPk(pullRequest.authorWorkerId) : null;
        const machineId = worker?.toModel().variables?.machine;
        if (!isUuid(machineId)) {
            return undefined;
        }
        const machine = await CodingAgentDb.findOne({
            where: {
                id: machineId,
                orgId: pullRequest.orgId,
            },
        });
        return machine?.userId;
    }

    /**
     * A machine lists the runs it holds when it connects and whenever it
     * reports its repositories. A run it was given but doesn't hold waits for
     * another machine; one it was running has been lost. Runs it holds that
     * have ended are stopped there. Then it may get more.
     */
    static async resume(agent: CodingAgentDb, held: string[]): Promise<void> {
        const assigned = await GitCheckRunDb.findAll({
            where: {
                agentId: agent.id,
                status: {
                    [Op.in]: ["queued", "running"],
                },
            },
        });
        for (const run of assigned.filter((candidate) => !held.includes(candidate.id))) {
            if (run.status === "queued") {
                run.agentId = null;
                await run.save();
                this.clearDeadline(run.id);
            } else {
                await this.lost(run, "The machine stopped before the run finished.");
            }
        }
        const ended = held.filter((id) => !assigned.some((run) => run.id === id));
        if (ended.length) {
            const commands = await CodingAgentBroker.checkCommands();
            ended.forEach((checkRunId) => commands.next({ type: "check-cancel", agentId: agent.id, checkRunId }));
        }
        await this.dispatch(agent.orgId);
    }

    // The last MAX_OUTPUT_BYTES of a run's output, cut at a line.
    static tail(output: string): string {
        if (Buffer.byteLength(output) <= MAX_OUTPUT_BYTES) {
            return output;
        }
        const end = Buffer.from(output).subarray(-MAX_OUTPUT_BYTES).toString();
        const newline = end.indexOf("\n");
        return newline >= 0 ? end.slice(newline + 1) : end;
    }

    // A run given to a machine that didn't start it waits for another.
    private static async unstarted(run: GitCheckRunDb, agentId: string): Promise<void> {
        if (run.status !== "queued" || run.agentId !== agentId) {
            return;
        }
        run.agentId = null;
        await run.save();
        const commands = await CodingAgentBroker.checkCommands();
        commands.next({ type: "check-cancel", agentId, checkRunId: run.id });
        await this.dispatch(run.orgId);
    }

    // A running run whose machine stopped reporting.
    private static async lost(run: GitCheckRunDb, reason = "The run took longer than its timeout, or its machine stopped reporting."): Promise<void> {
        if (run.status !== "running") {
            return;
        }
        const agentId = run.agentId;
        run.status = "error";
        run.error = reason;
        run.finishedAt = new Date();
        await run.save();
        this.clearDeadline(run.id);
        if (agentId) {
            const commands = await CodingAgentBroker.checkCommands();
            commands.next({ type: "check-cancel", agentId, checkRunId: run.id });
        }
        await this.publish("finished", run);
        await this.dispatch(run.orgId);
    }

    // After a restart: runs that were running get their deadlines again; given-out runs wait for a machine.
    private static async resumeDeadlines(): Promise<void> {
        const active = await GitCheckRunDb.findAll({
            where: {
                status: {
                    [Op.in]: ["queued", "running"],
                },
                agentId: {
                    [Op.ne]: null,
                },
            },
        });
        for (const run of active) {
            if (run.status === "running") {
                const deadline = (run.startedAt?.getTime() ?? Date.now()) + run.timeoutMinutes * 60_000 + REPORT_GRACE_MS;
                this.schedule(run.id, Math.max(0, deadline - Date.now()), (current) => this.lost(current));
            } else {
                const agentId = run.agentId!;
                this.schedule(run.id, START_WAIT_MS, (current) => this.unstarted(current, agentId));
            }
        }
    }

    private static schedule(checkRunId: string, delayMs: number, check: (run: GitCheckRunDb) => Promise<void>): void {
        this.clearDeadline(checkRunId);
        const timer = setTimeout(() => {
            this.deadlines.delete(checkRunId);
            GitCheckRunDb.findByPk(checkRunId).then((run) => run ? check(run) : undefined).catch((err: Error) => {
                this.logger.error(`schedule() checkRunId=${checkRunId} error=${err.message}`);
            });
        }, delayMs);
        timer.unref?.();
        this.deadlines.set(checkRunId, timer);
    }

    private static clearDeadline(checkRunId: string): void {
        clearTimeout(this.deadlines.get(checkRunId));
        this.deadlines.delete(checkRunId);
    }

    private static async publish(type: "queued" | "started" | "finished", run: GitCheckRunDb): Promise<void> {
        const events = await GitBroker.checkRuns();
        events.next({
            type,
            orgId: run.orgId,
            repositoryId: run.repositoryId,
            checkRunId: run.id,
            job: run.job,
            commit: run.commit,
            status: run.status as GitCheckRunEvent["status"],
            ...(run.pullRequestId ? { pullRequestId: run.pullRequestId } : {}),
            timestamp: Date.now(),
        });
    }
}

// A request about a run that can't be done; the API answers 400 with its message.
export class CheckRunError extends Error {
}
