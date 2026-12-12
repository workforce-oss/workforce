import { expect } from "chai";
import { randomUUID } from "crypto";
import { mkdtemp } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { Subscription } from "rxjs";
import { Sequelize } from "sequelize-typescript";
import { CodingAgentBroker } from "../../src/coding_agent/broker.js";
import { CodingAgentDb } from "../../src/coding_agent/db.coding_agent.js";
import { CodingAgentRepositoryDb } from "../../src/coding_agent/db.coding_agent_repository.js";
import { CodingAgentHelper } from "../../src/coding_agent/helper.js";
import { CodingAgentCheckCommand, CodingAgentCheckEvent, CodingAgentCheckEventEnvelope } from "../../src/coding_agent/model.js";
import { CodingAgentRelay } from "../../src/coding_agent/relay.js";
import { GitBroker } from "../../src/git/broker.js";
import { CheckManager } from "../../src/git/check_manager.js";
import { GitCheckRunDb } from "../../src/git/db.git_check_run.js";
import { GitPullRequestDb } from "../../src/git/db.git_pull_request.js";
import { GitRepositoryDb } from "../../src/git/db.git_repository.js";
import { GitCheckRunEvent, GitPullRequestEvent } from "../../src/git/model.js";
import { PullRequestError, PullRequestManager } from "../../src/git/pull_request_manager.js";
import { GitStorage } from "../../src/git/storage.js";
import { createBasicWorker, createOrg, createUser, newDb } from "../helpers/db.js";

const ci = `jobs:
  build:
    on: [pull_request]
    run: npm test
  deploy:
    on:
      push: [main]
    tags: [release]
    run: ./deploy.sh
    timeout_minutes: 10
`;
// The same jobs, with build required before a pull request merges.
const requiredCi = ci.replace("    run: npm test\n", "    run: npm test\n    required: true\n");
const author = { name: "Test", email: "test@example.invalid" };

describe("Check runs", function () {
    // Each test runs real Git commands.
    this.timeout(20_000);
    let sequelize: Sequelize;
    let orgId: string;
    let userId: string;
    let repository: GitRepositoryDb;
    let repositoryName: string;
    let machine: CodingAgentDb;
    let commands: CodingAgentCheckCommand[];
    let events: GitCheckRunEvent[];
    const subscriptions: Subscription[] = [];
    const baseUrl = process.env.BASE_URL;

    // Commits a file to a branch of the repository, as a push would, and returns the new commit.
    const commitFile = async (branch: string, path: string, content: string): Promise<string> => {
        const { after } = await GitStorage.commitFile(repository, { branch, path, content, message: `change ${path}`, author });
        return after;
    };
    const push = (branch: string, after: string) => CheckManager.handlePush({ orgId, repositoryId: repository.id, updates: [{ ref: `refs/heads/${branch}`, after }], timestamp: Date.now() });
    const report = (event: CodingAgentCheckEvent, agent = machine) => CheckManager.handleCheckEvent({ ...event, agentId: agent.id });
    const online = (name: string, tags: string[], owner = userId) => CodingAgentDb.create({ orgId, userId: owner, name, secretDigest: randomUUID(), connectionId: randomUUID(), lastSeenAt: new Date(), tags: JSON.stringify(tags) }).then(async (agent) => {
        await CodingAgentRepositoryDb.create({ agentId: agent.id, repository: repositoryName });
        return agent;
    });
    const runs = () => GitCheckRunDb.findAll({ order: [["createdAt", "ASC"]] });

    before(async () => {
        sequelize = newDb();
        process.env.GIT_REPOSITORIES_PATH = await mkdtemp(join(tmpdir(), "workforce-checks-"));
        process.env.BASE_URL = "https://workforce.test/workforce-api";
    });

    beforeEach(async () => {
        await sequelize.sync({ force: true });
        orgId = randomUUID();
        userId = randomUUID();
        await createOrg(orgId);
        await createUser(userId, orgId, ["developer"]);
        repository = await GitRepositoryDb.create({ orgId, name: `app-${randomUUID().slice(0, 8)}`, defaultBranch: "main" });
        await GitStorage.create(repository);
        repositoryName = CodingAgentHelper.normalizeRepository(repository.toModel().cloneUrl)!;
        machine = await online("Laptop", ["release", "macos"]);
        commands = [];
        events = [];
        subscriptions.push((await CodingAgentBroker.checkCommands("in-memory")).subscribe((command) => commands.push(command)));
        subscriptions.push((await GitBroker.checkRuns("in-memory")).subscribe((event) => events.push(event)));
    });

    afterEach(() => {
        subscriptions.splice(0).forEach((subscription) => subscription.unsubscribe());
        CheckManager.stop();
    });

    after(async () => {
        // Assigning undefined would leave the string "undefined" for later specs.
        if (baseUrl === undefined) {
            delete process.env.BASE_URL;
        } else {
            process.env.BASE_URL = baseUrl;
        }
        delete process.env.GIT_REPOSITORIES_PATH;
        await sequelize.close();
    });

    it("runs a branch's push jobs on a machine with the repository and the job's tags", async () => {
        const commit = await commitFile("main", ".workforce/ci.yaml", ci);
        await push("main", commit);
        const [run] = await runs();
        expect(run.toModel()).to.deep.include({ job: "deploy", tags: ["release"], trigger: "push", branch: "main", commit, status: "queued", agentId: machine.id, timeoutMinutes: 10 });
        expect(commands).to.deep.equal([{ type: "check-run", agentId: machine.id, checkRunId: run.id, repository: repositoryName, branch: "main", commit, trigger: "push", job: "deploy", timeoutMs: 600_000 }]);
        expect(events.map((event) => event.type)).to.deep.equal(["queued"]);
    });

    it("starts nothing for a repository without ci.yaml, or a branch no job names", async () => {
        await push("main", await commitFile("main", "README.md", "hello\n"));
        await commitFile("main", ".workforce/ci.yaml", ci);
        await push("feature", await commitFile("feature", "a.txt", "a\n"));
        expect(await runs()).to.have.length(0);
    });

    it("records the machine's result, keeps the end of the output, and gives the machine the next run", async () => {
        const twoJobs = `${ci}  smoke:
    on:
      push: [main]
    run: ./smoke.sh
`;
        await push("main", await commitFile("main", ".workforce/ci.yaml", twoJobs));
        const [run, waiting] = await runs();
        // One run at a time: the second waits for the machine.
        expect(commands.map((command) => command.type === "check-run" ? command.checkRunId : undefined)).to.deep.equal([run.id]);
        expect(waiting.agentId ?? undefined).to.equal(undefined);
        await report({ type: "check-started", checkRunId: run.id });
        expect((await run.reload()).status).to.equal("running");
        await report({ type: "check-finished", checkRunId: run.id, exitCode: 0, output: `${"x".repeat(70_000)}\nlast line` });
        await run.reload();
        expect(run.status).to.equal("passed");
        expect(run.exitCode).to.equal(0);
        expect(run.output!.endsWith("last line")).to.equal(true);
        expect(Buffer.byteLength(run.output!)).to.be.at.most(64 * 1024);
        expect((await waiting.reload()).agentId).to.equal(machine.id);
        expect(events.map((event) => event.type)).to.deep.equal(["queued", "queued", "started", "finished"]);
    });

    it("fails a run whose command exits with another code, and errors one that didn't run to the end", async () => {
        await push("main", await commitFile("main", ".workforce/ci.yaml", ci));
        const [run] = await runs();
        await report({ type: "check-finished", checkRunId: run.id, exitCode: 2, output: "boom" });
        expect((await run.reload()).toModel()).to.deep.include({ status: "failed", exitCode: 2 });
        const again = await CheckManager.rerun(await run.reload());
        await report({ type: "check-finished", checkRunId: again.id, output: "", error: "The worktree's .workforce/ci.yaml has no job deploy." });
        expect((await again.reload()).toModel()).to.deep.include({ status: "error", error: "The worktree's .workforce/ci.yaml has no job deploy." });
    });

    it("ignores reports about another machine's run", async () => {
        await push("main", await commitFile("main", ".workforce/ci.yaml", ci));
        const [run] = await runs();
        const stranger = await online("Desktop", []);
        await report({ type: "check-finished", checkRunId: run.id, exitCode: 0, output: "" }, stranger);
        expect((await run.reload()).status).to.equal("queued");
    });

    it("runs a job once per commit, and cancels runs a newer commit replaces", async () => {
        const first = await commitFile("main", ".workforce/ci.yaml", ci);
        await push("main", first);
        await push("main", first);
        expect(await runs()).to.have.length(1);
        const [old] = await runs();
        await report({ type: "check-started", checkRunId: old.id });
        const second = await commitFile("main", "README.md", "hello\n");
        await push("main", second);
        expect((await old.reload()).toModel()).to.deep.include({ status: "cancelled", error: "A newer commit replaced it." });
        expect(commands).to.deep.include({ type: "check-cancel", agentId: machine.id, checkRunId: old.id });
        const latest = (await runs())[1];
        expect(latest.toModel()).to.deep.include({ commit: second, status: "queued", agentId: machine.id });
    });

    it("runs a pull request's jobs on its source commit, and stops them when it's closed", async () => {
        await commitFile("main", ".workforce/ci.yaml", ci);
        const source = await commitFile("feature", "greeting.txt", "hi\n");
        const pullRequest = await PullRequestManager.open(repository, { title: "Greet", sourceBranch: "feature", targetBranch: "main" }, { userId });
        await CheckManager.handlePullRequest({ type: "opened", orgId, repositoryId: repository.id, pullRequestId: pullRequest.id, number: pullRequest.number, timestamp: Date.now() });
        const [run] = await runs();
        expect(run.toModel()).to.deep.include({ job: "build", tags: [], trigger: "pull_request", branch: "feature", commit: source, pullRequestId: pullRequest.id, agentId: machine.id });
        await CheckManager.handlePullRequest({ type: "closed", orgId, repositoryId: repository.id, pullRequestId: pullRequest.id, number: pullRequest.number, timestamp: Date.now() });
        expect((await run.reload()).status).to.equal("cancelled");
        expect(await GitPullRequestDb.count()).to.equal(1);
    });

    it("refuses a merge until the target's required checks pass on the source commit", async () => {
        await commitFile("main", ".workforce/ci.yaml", requiredCi);
        // Dropping the requirement on the pull request's own branch doesn't count until it merges.
        await commitFile("feature", ".workforce/ci.yaml", ci);
        const pullRequest = await PullRequestManager.open(repository, { title: "Relax", sourceBranch: "feature", targetBranch: "main" }, { userId });
        expect(await PullRequestManager.mergeability(pullRequest)).to.deep.equal({ mergeable: false, reason: "Required checks haven't passed: build hasn't run", requiredChecks: [{ job: "build" }] });

        await CheckManager.handlePullRequest({ type: "opened", orgId, repositoryId: repository.id, pullRequestId: pullRequest.id, number: pullRequest.number, timestamp: Date.now() });
        const [run] = await runs();
        expect((await PullRequestManager.mergeability(pullRequest)).reason).to.equal("Required checks haven't passed: build is queued");
        await report({ type: "check-started", checkRunId: run.id });
        await report({ type: "check-finished", checkRunId: run.id, exitCode: 1, output: "1 failing" });
        expect(await PullRequestManager.mergeability(pullRequest)).to.deep.include({ mergeable: false, reason: "Required checks haven't passed: build failed" });
        const refused = await PullRequestManager.merge(pullRequest, { userId }).catch((error: Error) => error);
        expect(refused).to.be.instanceOf(PullRequestError);
        expect((refused as Error).message).to.equal("Required checks haven't passed: build failed");

        const again = await CheckManager.rerun(await run.reload());
        await report({ type: "check-started", checkRunId: again.id });
        await report({ type: "check-finished", checkRunId: again.id, exitCode: 0, output: "ok" });
        expect(await PullRequestManager.mergeability(pullRequest)).to.deep.equal({ mergeable: true, requiredChecks: [{ job: "build", status: "passed", checkRunId: again.id }] });
        expect((await PullRequestManager.merge(pullRequest, { userId })).status).to.equal("merged");
    });

    it("tells the pull request's flows when a required check fails on its current commit", async () => {
        const seen: GitPullRequestEvent[] = [];
        subscriptions.push((await GitBroker.pullRequests("in-memory")).subscribe((event) => seen.push(event)));
        await commitFile("main", ".workforce/ci.yaml", `${requiredCi}  lint:\n    on: [pull_request]\n    run: npm run lint\n`);
        await commitFile("feature", "greeting.txt", "hi\n");
        const pullRequest = await PullRequestManager.open(repository, { title: "Greet", sourceBranch: "feature", targetBranch: "main" }, { userId });
        await CheckManager.handlePullRequest({ type: "opened", orgId, repositoryId: repository.id, pullRequestId: pullRequest.id, number: pullRequest.number, timestamp: Date.now() });
        const [build, lint] = await runs();
        expect([build.job, lint.job]).to.deep.equal(["build", "lint"]);
        await report({ type: "check-started", checkRunId: build.id });
        await report({ type: "check-finished", checkRunId: build.id, exitCode: 2, output: "type error" });
        // The machine gets lint next; it isn't required, so its failure isn't news.
        await report({ type: "check-started", checkRunId: lint.id });
        await report({ type: "check-finished", checkRunId: lint.id, exitCode: 1, output: "style" });
        const failures = seen.filter((event) => event.type === "check_failed");
        expect(failures).to.have.length(1);
        // Nobody did it: the task it starts is for the pull request's author.
        expect(failures[0]).to.deep.include({ orgId, repositoryId: repository.id, pullRequestId: pullRequest.id, number: pullRequest.number, checkRunId: build.id, ownerId: userId });
        expect(failures[0].userId).to.equal(undefined);
    });

    it("gives a failed check on a worker's pull request to the owner of the worker's machine", async () => {
        const seen: GitPullRequestEvent[] = [];
        subscriptions.push((await GitBroker.pullRequests("in-memory")).subscribe((event) => seen.push(event)));
        const worker = await createBasicWorker(orgId, { model: "subscription-openai", machine: machine.id });
        await commitFile("main", ".workforce/ci.yaml", requiredCi);
        await commitFile("feature", "greeting.txt", "hi\n");
        const pullRequest = await PullRequestManager.open(repository, { title: "Greet", sourceBranch: "feature", targetBranch: "main" }, { workerId: worker.id });
        await CheckManager.handlePullRequest({ type: "opened", orgId, repositoryId: repository.id, pullRequestId: pullRequest.id, number: pullRequest.number, timestamp: Date.now() });
        const [build] = await runs();
        await report({ type: "check-started", checkRunId: build.id });
        await report({ type: "check-finished", checkRunId: build.id, exitCode: 2, output: "type error" });
        expect(seen.find((event) => event.type === "check_failed")).to.deep.include({ checkRunId: build.id, ownerId: machine.userId });
    });

    it("reports a ci.yaml it can't use as an errored run", async () => {
        const commit = await commitFile("main", ".workforce/ci.yaml", "jobs:\n  build:\n    on: [push]\n    run: make\n");
        await push("main", commit);
        const [run] = await runs();
        expect(run.toModel()).to.deep.include({ job: "ci.yaml", status: "error", commit });
        expect(run.error).to.contain("push: [branches]");
        expect(commands).to.have.length(0);
    });

    it("keeps a run queued until a machine with the repository and the job's tags reports", async () => {
        await machine.destroy();
        await push("main", await commitFile("main", ".workforce/ci.yaml", ci));
        const [run] = await runs();
        expect(run.agentId ?? undefined).to.equal(undefined);
        expect(commands).to.have.length(0);
        const untagged = await online("Server", ["linux"]);
        await report({ type: "checks-held", checkRunIds: [] }, untagged);
        expect((await run.reload()).agentId ?? undefined).to.equal(undefined);
        const later = await online("Desktop", ["release"]);
        await report({ type: "checks-held", checkRunIds: [] }, later);
        expect((await run.reload()).agentId).to.equal(later.id);
        expect(commands[0]).to.deep.include({ type: "check-run", agentId: later.id, checkRunId: run.id });
    });

    it("doesn't give runs to an offline machine, or one whose owner can't push", async () => {
        machine.connectionId = null;
        await machine.save();
        const reporter = randomUUID();
        await createUser(reporter, orgId, ["reporter"]);
        await online("Reporter's laptop", ["release"], reporter);
        await push("main", await commitFile("main", ".workforce/ci.yaml", ci));
        expect(commands).to.have.length(0);
    });

    it("hands back runs a reconnecting machine doesn't hold, and stops those it holds that ended", async () => {
        await push("main", await commitFile("main", ".workforce/ci.yaml", ci));
        const [given] = await runs();
        const running = await GitCheckRunDb.create({ orgId, repositoryId: repository.id, job: "other", tags: JSON.stringify([]), trigger: "push", branch: "main", commit: given.commit, status: "running", timeoutMinutes: 10, agentId: machine.id, startedAt: new Date() });
        const ended = randomUUID();
        commands = [];
        await report({ type: "checks-held", checkRunIds: [ended] });
        expect((await running.reload()).toModel()).to.deep.include({ status: "error", error: "The machine stopped before the run finished." });
        expect(commands).to.deep.include({ type: "check-cancel", agentId: machine.id, checkRunId: ended });
        // The run it never started is given out again, to the same machine since it's free.
        expect(commands).to.deep.include({ type: "check-run", agentId: machine.id, checkRunId: given.id, repository: repositoryName, branch: "main", commit: given.commit, trigger: "push", job: "deploy", timeoutMs: 600_000 });
    });
    it("has the relay publish a machine's well-formed check reports, and refuse malformed ones", async () => {
        const published: CodingAgentCheckEventEnvelope[] = [];
        subscriptions.push((await CodingAgentBroker.checkEvents("in-memory")).subscribe((event) => published.push(event)));
        const checkRunId = randomUUID();
        expect(await CodingAgentRelay.handleCheckEvent(machine, { type: "check-finished", checkRunId, exitCode: 1, output: "x" })).to.equal(true);
        expect(await CodingAgentRelay.handleCheckEvent(machine, { type: "checks-held", checkRunIds: [checkRunId] })).to.equal(true);
        expect(published).to.deep.equal([
            { type: "check-finished", checkRunId, exitCode: 1, output: "x", agentId: machine.id },
            { type: "checks-held", checkRunIds: [checkRunId], agentId: machine.id },
        ]);
        expect(await CodingAgentRelay.handleCheckEvent(machine, { type: "check-finished", checkRunId, exitCode: 1.5, output: "x" })).to.equal(false);
        expect(await CodingAgentRelay.handleCheckEvent(machine, { type: "check-finished", checkRunId, exitCode: 0 })).to.equal(false);
        expect(await CodingAgentRelay.handleCheckEvent(machine, { type: "check-started", checkRunId: "x" })).to.equal(false);
        expect(await CodingAgentRelay.handleCheckEvent(machine, { type: "checks-held", checkRunIds: ["x"] })).to.equal(false);
        expect(await CodingAgentRelay.handleCheckEvent(machine, { type: "check-exploded", checkRunId })).to.equal(false);
        expect(published).to.have.length(2);
    });
    it("records a result a reconnecting machine sends before the runs it holds, in that order", async () => {
        await CheckManager.listen();
        await push("main", await commitFile("main", ".workforce/ci.yaml", ci));
        const [run] = await runs();
        await report({ type: "check-started", checkRunId: run.id });
        const events = await CodingAgentBroker.checkEvents("in-memory");
        events.next({ type: "check-finished", checkRunId: run.id, exitCode: 0, output: "deployed", agentId: machine.id });
        events.next({ type: "checks-held", checkRunIds: [], agentId: machine.id });
        for (let i = 0; i < 100 && (await run.reload()).status === "running"; i++) {
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect((await run.reload()).toModel()).to.deep.include({ status: "passed", exitCode: 0 });
        expect(run.error ?? undefined).to.equal(undefined);
    });
});
