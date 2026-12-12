import { expect } from "chai";
import { execFile } from "child_process";
import { randomUUID } from "crypto";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { Subscription } from "rxjs";
import { Sequelize } from "sequelize-typescript";
import { promisify } from "util";
import { GitBroker } from "../../src/git/broker.js";
import { GitCheckRunDb } from "../../src/git/db.git_check_run.js";
import { GitRepositoryDb } from "../../src/git/db.git_repository.js";
import { GitPullRequestDb } from "../../src/git/db.git_pull_request.js";
import { GitPullRequestEvent, GitPushEvent } from "../../src/git/model.js";
import { PullRequestManager } from "../../src/git/pull_request_manager.js";
import { GitRequestHandler } from "../../src/git/request_handler.js";
import { GitStorage } from "../../src/git/storage.js";
import { ResourceVersion } from "../../src/objects/resource/model.js";
import { GitPullRequestResource } from "../../src/objects/resource/impl/git_pull_request/git_pull_request_resource.js";
import { GitRepoResource } from "../../src/objects/resource/impl/git_repo/git_repo_resource.js";
import { WorkRequestDb } from "../../src/objects/worker/db.work_request.js";
import { createBasicFlow, createBasicTask, createBasicWorker, createOrg, createTaskExecution, createUser, newDb } from "../helpers/db.js";

const execute = promisify(execFile);

describe("Workforce repository resources", function () {
    // Each test runs real Git commands.
    this.timeout(20_000);
    let sequelize: Sequelize;
    let root: string;
    let work: string;
    let orgId: string;
    let userId: string;
    let workerId: string;
    let workerName: string;
    let taskExecutionId: string;
    let repository: GitRepositoryDb;
    let local: string;
    let pushes: GitPushEvent[];
    let events: GitPullRequestEvent[];
    const subscriptions: Subscription[] = [];
    const resources: { destroy: () => Promise<void> }[] = [];

    const git = async (...args: string[]): Promise<string> => {
        const { stdout } = await execute("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd: local });
        return stdout.trim();
    };
    const commit = async (file: string, content: string, message: string): Promise<string> => {
        await writeFile(join(local, file), content);
        await git("add", file);
        await git("commit", "-qm", message);
        return git("rev-parse", "HEAD");
    };
    const until = async (check: () => boolean): Promise<void> => {
        for (let i = 0; i < 200 && !check(); i++) {
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
    };
    const versionsOf = (resource: GitRepoResource | GitPullRequestResource): ResourceVersion[] => {
        const seen: ResourceVersion[] = [];
        subscriptions.push(resource.versions.subscribe((version) => {
            if (version.objectNames?.length) {
                seen.push(version);
            }
        }));
        return seen;
    };
    const repoResource = (variables: Record<string, unknown>) => {
        const resource = new GitRepoResource({ id: randomUUID(), orgId, name: "Docs", description: "", type: "git-repo-resource", variables: { repository: repository.name, ...variables } }, () => undefined);
        resources.push(resource);
        return resource;
    };
    const pullRequestResource = (variables: Record<string, unknown> = {}) => {
        const resource = new GitPullRequestResource({ id: randomUUID(), orgId, name: "Reviews", description: "", type: "git-pull-request-resource", variables: { repository: repository.name, ...variables } }, () => undefined);
        resources.push(resource);
        return resource;
    };

    before(async () => {
        sequelize = newDb();
        root = await mkdtemp(join(tmpdir(), "workforce-git-resources-"));
        work = await mkdtemp(join(tmpdir(), "workforce-git-resources-work-"));
        process.env.GIT_REPOSITORIES_PATH = root;
        await GitRequestHandler.serve();
        subscriptions.push((await GitBroker.pushes()).subscribe((event) => pushes.push(event)));
        subscriptions.push((await GitBroker.pullRequests()).subscribe((event) => events.push(event)));
    });

    beforeEach(async () => {
        await sequelize.sync({ force: true });
        pushes = [];
        events = [];
        orgId = randomUUID();
        userId = randomUUID();
        await createOrg(orgId);
        await createUser(userId, orgId, ["developer"]);
        const worker = await createBasicWorker(orgId);
        workerId = worker.id;
        workerName = worker.name;
        const flow = await createBasicFlow(orgId);
        const task = await createBasicTask(orgId, flow.id);
        taskExecutionId = (await createTaskExecution(orgId, task.id)).id;
        await WorkRequestDb.create({ taskExecutionId, workerId, status: "in-progress", request: "{}" } as never);
        repository = await GitRepositoryDb.create({ orgId, name: `app-${randomUUID().slice(0, 8)}`, defaultBranch: "main" });
        await GitStorage.create(repository);
        local = await mkdtemp(join(work, "local-"));
        await git("init", "-q", "-b", "main");
        await commit("README.md", "hello\n", "first");
        await git("push", "-q", GitStorage.path(repository), "main");
    });

    afterEach(async () => {
        await Promise.all(resources.splice(0).map((resource) => resource.destroy()));
    });

    after(async () => {
        subscriptions.forEach((subscription) => subscription.unsubscribe());
        GitRequestHandler.stop();
        delete process.env.GIT_REPOSITORIES_PATH;
        await sequelize.close();
        await rm(root, { recursive: true, force: true });
        await rm(work, { recursive: true, force: true });
    });

    it("commits a file for a worker and publishes the push, once per change", async () => {
        const actor = { workerId, resourceId: "r1" };
        const written = await GitBroker.call<{ branch: string, commit: string, changed: boolean }>({ op: "writeFile", orgId, repository: repository.name, actor, branch: "docs", path: "docs/guide.md", content: "# Guide\n", message: "Add the guide" });
        expect(written).to.include({ branch: "docs", changed: true });
        expect(await GitStorage.readFile(repository, "docs", "docs/guide.md")).to.equal("# Guide\n");
        expect(await GitStorage.readFile(repository, "docs", "README.md")).to.equal("hello\n");
        expect(await GitStorage.git(GitStorage.path(repository), "log", "-1", "--format=%an %s", "docs")).to.equal(`${workerName} Add the guide`);
        expect(pushes.at(-1)).to.deep.include({ workerId, resourceId: "r1" });
        expect(pushes.at(-1)!.updates[0]).to.deep.include({ ref: "refs/heads/docs", after: written.commit });

        const again = await GitBroker.call<{ changed: boolean }>({ op: "writeFile", orgId, repository: repository.name, actor, branch: "docs", path: "docs/guide.md", content: "# Guide\n", message: "Same" });
        expect(again.changed).to.equal(false);
        expect(pushes).to.have.length(1);
    });

    it("refuses paths outside the repository and unknown repositories", async () => {
        for (const path of ["/etc/passwd", "../x", "a/../b", ".git/config", "a//b"]) {
            const error = await GitBroker.call({ op: "writeFile", orgId, repository: repository.name, actor: {}, path, content: "x", message: "m" }).then(() => undefined, (e: Error) => e);
            expect(error?.message, path).to.contain("relative file path");
        }
        const missing = await GitBroker.call({ op: "readFile", orgId, repository: "missing", actor: {}, commit: "main", path: "README.md" }).then(() => undefined, (e: Error) => e);
        expect(missing?.message).to.contain("no repository named missing");
    });

    it("makes a version for each matching file a push to its branch changes, and reads it", async () => {
        const resource = repoResource({ path_template: "docs/{{filename}}" });
        const versions = versionsOf(resource);
        const before = await git("rev-parse", "HEAD");
        await commit("notes.txt", "not a doc\n", "notes");
        await execute("mkdir", ["-p", join(local, "docs")]);
        const after = await commit("docs/intro.md", "# Intro\n", "intro");
        await git("push", "-q", GitStorage.path(repository), "main");
        await resource.handlePush({ orgId, repositoryId: repository.id, userId, updates: [{ ref: "refs/heads/main", before, after }], timestamp: Date.now() });
        expect(versions.map((version) => version.objectNames)).to.deep.equal([["docs/intro.md"]]);
        expect(versions[0].metadata.users).to.deep.equal([userId]);
        const object = await resource.fetchObject(versions[0]);
        expect(object).to.include({ name: "docs/intro.md", content: "# Intro\n" });

        // Another branch, and the resource's own writes, aren't news.
        await resource.handlePush({ orgId, repositoryId: repository.id, userId, updates: [{ ref: "refs/heads/other", before, after }], timestamp: Date.now() });
        await resource.handlePush({ orgId, repositoryId: repository.id, resourceId: resource.config.id, updates: [{ ref: "refs/heads/main", before, after }], timestamp: Date.now() });
        expect(versions).to.have.length(1);
    });

    it("writes a task's output as its worker", async () => {
        const resource = repoResource({ path_template: "docs/{{filename}}", branch: "docs" });
        await resource.write({ resourceId: resource.config.id!, requestId: randomUUID(), message: "Write the summary", data: { name: "summary.md", content: "Summary\n" }, taskExecutionId });
        expect(await GitStorage.readFile(repository, "docs", "docs/summary.md")).to.equal("Summary\n");
        expect(pushes.at(-1)).to.deep.include({ workerId, resourceId: resource.config.id });
    });

    it("makes a version for pull request activity, except its own", async () => {
        const resource = pullRequestResource();
        const versions = versionsOf(resource);
        await git("checkout", "-q", "-b", "feature");
        await commit("feature.txt", "feature\n", "feature");
        await git("push", "-q", GitStorage.path(repository), "feature");
        const opened = await PullRequestManager.open(repository, { title: "Add feature", body: "Adds it.", sourceBranch: "feature", targetBranch: "main" }, { userId });
        // The resource follows pull request events itself.
        await until(() => versions.length === 1);
        expect(versions.map((version) => version.objectNames)).to.deep.equal([[`${opened.number}`]]);
        // The person who opened it takes part in the task it triggers.
        expect(versions[0].metadata.users).to.deep.equal([userId]);

        await resource.write({ resourceId: resource.config.id!, requestId: randomUUID(), message: "", data: { pullRequestId: `${opened.number}`, content: "Looks good to me." }, taskExecutionId });
        await until(() => events.length === 2);
        expect(events[1]).to.deep.include({ type: "commented", workerId, resourceId: resource.config.id });
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(versions, "its own comment isn't news").to.have.length(1);

        const object = await resource.fetchObject(versions[0]);
        expect(object.content).to.contain("Pull request #1").and.contain("Add feature").and.contain("Merges feature into main");
        expect(object.content).to.contain(`${workerName}: Looks good to me.`);
        expect(object.content).to.contain("added feature.txt (+1 -0)").and.contain("+feature");
    });

    it("makes a version when a required check fails, and shows the worker why", async () => {
        const author = { name: "Test", email: "test@example.invalid" };
        await GitStorage.commitFile(repository, { branch: "main", path: ".workforce/ci.yaml", content: "jobs:\n  build:\n    on: [pull_request]\n    run: npm test\n    required: true\n", message: "ci", author });
        const { after: source } = await GitStorage.commitFile(repository, { branch: "feature", path: "feature.txt", content: "feature\n", message: "feature", author });
        const resource = pullRequestResource();
        const versions = versionsOf(resource);
        const opened = await PullRequestManager.open(repository, { title: "Add feature", sourceBranch: "feature", targetBranch: "main" }, { userId });
        await until(() => versions.length === 1);
        const run = await GitCheckRunDb.create({ orgId, repositoryId: repository.id, job: "build", tags: JSON.stringify([]), trigger: "pull_request", branch: "feature", commit: source, pullRequestId: opened.id, status: "failed", exitCode: 2, timeoutMinutes: 30, output: `src/a.ts(1,1): error TS2322\n${"warn - later packages kept building\n".repeat(500)}`, finishedAt: new Date() });
        (await GitBroker.pullRequests()).next({ type: "check_failed", orgId, repositoryId: repository.id, pullRequestId: opened.id, number: opened.number, checkRunId: run.id, ownerId: userId, timestamp: Date.now() });
        await until(() => versions.length === 2);
        expect(versions[1].metadata).to.deep.include({ pullRequestId: opened.number, event: "check_failed", users: [userId] });

        const object = await resource.fetchObject(versions[1]);
        expect(object.content).to.contain("It can't merge yet: Required checks haven't passed: build failed.");
        expect(object.content).to.contain("What happened: A required check failed on its latest commit.");
        expect(object.content).to.contain("Required checks: build failed");
        expect(object.content).to.contain(`Check build failed on ${source.slice(0, 10)} with exit code 2`);
        // The error came before the end of the output the worker sees.
        expect(object.content).to.contain("Lines that mention errors, from earlier in its output:\nsrc/a.ts(1,1): error TS2322\nThe end of its output:");
    });

    it("makes versions only for feedback when asked to", async () => {
        const resource = pullRequestResource({ activity: "feedback" });
        const versions = versionsOf(resource);
        await git("checkout", "-q", "-b", "feature");
        await commit("feature.txt", "feature\n", "feature");
        await git("push", "-q", GitStorage.path(repository), "feature");
        const opened = await PullRequestManager.open(repository, { title: "Add feature", sourceBranch: "feature", targetBranch: "main" }, { userId });
        await commit("feature.txt", "more\n", "more");
        await git("push", "-q", GitStorage.path(repository), "feature");
        await PullRequestManager.handlePush({ orgId, repositoryId: repository.id, userId, updates: [{ ref: "refs/heads/feature" }], timestamp: Date.now() });
        await PullRequestManager.comment(opened, { userId }, { body: "Rename it." });
        await until(() => versions.length === 1);
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(versions.map((version) => version.metadata.event)).to.deep.equal(["commented"]);
        expect((await resource.fetchObject(versions[0])).content).to.contain("What happened: Someone commented on it.").and.contain("Rename it.");
    });

    it("opens a pull request as the task's worker", async () => {
        const resource = pullRequestResource();
        await git("checkout", "-q", "-b", "fix");
        await commit("fix.txt", "fix\n", "fix");
        await git("push", "-q", GitStorage.path(repository), "fix");
        await resource.write({ resourceId: resource.config.id!, requestId: randomUUID(), message: "", data: { title: "Fix it", sourceBranch: "fix", content: "Fixes it." }, taskExecutionId });
        const opened = await GitPullRequestDb.findOne({ where: { repositoryId: repository.id } });
        expect(opened?.toModel()).to.deep.include({ title: "Fix it", targetBranch: "main", authorWorkerId: workerId, body: "Fixes it." });
        expect(opened?.authorId).to.equal(null);
    });
});
