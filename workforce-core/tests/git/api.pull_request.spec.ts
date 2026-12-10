import { expect } from "chai";
import { execFile } from "child_process";
import { randomUUID } from "crypto";
import express from "express";
import { auth } from "express-oauth2-jwt-bearer";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { setupServer } from "msw/node";
import { tmpdir } from "os";
import { join } from "path";
import { Subscription } from "rxjs";
import { Sequelize } from "sequelize-typescript";
import request from "supertest";
import { promisify } from "util";
import { GitPullRequestRouter } from "../../src/git/api.pull_request.js";
import { GitRepositoryRouter } from "../../src/git/api.js";
import { GitBroker } from "../../src/git/broker.js";
import { GitRepositoryDb } from "../../src/git/db.git_repository.js";
import { GitBranch, GitDiff, GitPullRequest, GitPullRequestComment, GitPullRequestDetail, GitPullRequestEvent, GitPushEvent } from "../../src/git/model.js";
import { PullRequestManager } from "../../src/git/pull_request_manager.js";
import { GitStorage } from "../../src/git/storage.js";
import { OrgUserRelationDb } from "../../src/identity/db.org_user.js";
import { UserDb } from "../../src/identity/db.user.js";
import { createOrg, createUser, newDb } from "../helpers/db.js";
import { createJwt, issuerHandlers } from "../helpers/jwt.js";

const execute = promisify(execFile);

describe("Git pull request API", function () {
    // Each test runs real Git commands.
    this.timeout(20_000);
    const app = express();
    const server = setupServer(...issuerHandlers);
    let sequelize: Sequelize;
    let root: string;
    let work: string;
    let orgId: string;
    let authorId: string;
    let author: string;
    let reviewer: string;
    let reporter: string;
    let repository: GitRepositoryDb;
    let local: string;
    let events: GitPullRequestEvent[];
    let pushes: GitPushEvent[];
    const subscriptions: Subscription[] = [];

    const path = (suffix = "") => `/orgs/${orgId}/git-repositories/${repository.id}/pull-requests${suffix}`;
    const as = (jwt: string, method: "get" | "post" | "put" | "delete", url: string) => request(app)[method](url).set("Authorization", `Bearer ${jwt}`);
    const open = (body: Record<string, unknown> = {}, jwt = author) => as(jwt, "post", path()).send({ title: "Add greeting", sourceBranch: "feature", targetBranch: "main", ...body });

    const git = async (...args: string[]): Promise<string> => {
        const { stdout } = await execute("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd: local });
        return stdout.trim();
    };

    // Commits a file on the current branch of the local checkout.
    const commit = async (file: string, content: string, message: string): Promise<string> => {
        await writeFile(join(local, file), content);
        await git("add", file);
        await git("commit", "-qm", message);
        return git("rev-parse", "HEAD");
    };

    const push = (...refs: string[]) => git("push", "-q", "--force", GitStorage.path(repository), ...refs);

    const user = async (role: string): Promise<{ id: string, jwt: string }> => {
        const id = randomUUID();
        await UserDb.create({ id, username: `${role}-${id.slice(0, 8)}`, email: `${id}@example.com`, firstName: role, lastName: "u" });
        await OrgUserRelationDb.create({ orgId, userId: id, role });
        return { id, jwt: await createJwt({ subject: id }) };
    };

    before(async () => {
        sequelize = newDb();
        server.listen({ onUnhandledRequest: "bypass" });
        root = await mkdtemp(join(tmpdir(), "workforce-git-pr-"));
        work = await mkdtemp(join(tmpdir(), "workforce-git-pr-work-"));
        process.env.GIT_REPOSITORIES_PATH = root;
        app.use(auth({
            issuerBaseURL: "https://localhost:3100/",
            audience: "https://api/",
        }));
        app.use("/orgs/:orgId/git-repositories/:repositoryId/pull-requests", GitPullRequestRouter);
        app.use("/orgs/:orgId/git-repositories", GitRepositoryRouter);
        subscriptions.push((await GitBroker.pullRequests("in-memory")).subscribe((event) => events.push(event)));
        subscriptions.push((await GitBroker.pushes("in-memory")).subscribe((event) => pushes.push(event)));
    });

    beforeEach(async () => {
        await sequelize.sync({ force: true });
        events = [];
        pushes = [];
        orgId = randomUUID();
        await createOrg(orgId);
        await createUser(randomUUID(), orgId);
        const developer = await user("developer");
        authorId = developer.id;
        author = developer.jwt;
        reviewer = (await user("developer")).jwt;
        reporter = (await user("reporter")).jwt;
        repository = await GitRepositoryDb.create({ orgId, name: `app-${randomUUID().slice(0, 8)}`, defaultBranch: "main" });
        await GitStorage.create(repository);
        local = await mkdtemp(join(work, "local-"));
        await git("init", "-q", "-b", "main");
        await commit("README.md", "hello\n", "first");
        await push("main");
        await git("checkout", "-q", "-b", "feature");
        await commit("greeting.txt", "hi there\n", "add greeting");
        await push("feature");
    });

    after(async () => {
        subscriptions.forEach((subscription) => subscription.unsubscribe());
        delete process.env.GIT_REPOSITORIES_PATH;
        server.close();
        await sequelize.close();
        await rm(root, { recursive: true, force: true });
        await rm(work, { recursive: true, force: true });
    });

    it("lists a repository's branches", async () => {
        const response = await as(reporter, "get", `/orgs/${orgId}/git-repositories/${repository.id}/branches`).expect(200);
        expect((response.body as GitBranch[]).map((branch) => branch.name)).to.deep.equal(["feature", "main"]);
    });

    it("opens numbered pull requests and publishes them", async () => {
        const first = (await open({ body: "Says hi." }).expect(201)).body as GitPullRequestDetail;
        expect(first).to.include({ number: 1, status: "open", title: "Add greeting", body: "Says hi.", authorId });
        expect(first.authorName).to.match(/^developer-/);
        expect(first.mergeability).to.deep.equal({ mergeable: true });
        await git("checkout", "-q", "-b", "other", "main");
        await commit("other.txt", "x\n", "other");
        await push("other");
        const second = (await open({ sourceBranch: "other" }).expect(201)).body as GitPullRequest;
        expect(second.number).to.equal(2);
        expect(events.map((event) => [event.type, event.number])).to.deep.equal([["opened", 1], ["opened", 2]]);

        const listed = await as(reporter, "get", path()).expect(200);
        expect((listed.body as GitPullRequest[]).map((pr) => pr.number)).to.deep.equal([2, 1]);
    });

    it("refuses pull requests that can't merge anything", async () => {
        await open({ sourceBranch: "main" }).expect(400);
        await open({ sourceBranch: "missing" }).expect(400);
        await open({ sourceBranch: "main", targetBranch: "feature" }).expect(400);
        await open({ title: "" }).expect(400);
        await open({}, reporter).expect(404);
    });

    it("shows the changes the source branch makes", async () => {
        await open().expect(201);
        const diff = (await as(reporter, "get", path("/1/diff")).expect(200)).body as GitDiff;
        expect(diff.files).to.have.length(1);
        expect(diff.files[0]).to.include({ path: "greeting.txt", status: "added", additions: 1, deletions: 0, binary: false });
        expect(diff.files[0].patch).to.match(/^@@ .* @@\n\+hi there$/);
        expect(diff.truncated).to.equal(false);
    });

    it("records comments, on a line with the commit it was made on", async () => {
        await open().expect(201);
        const feature = await git("rev-parse", "feature");
        const general = (await as(reviewer, "post", path("/1/comments")).send({ body: "Looks fine" }).expect(201)).body as GitPullRequestComment;
        expect(general.path).to.equal(undefined);
        const line = (await as(reviewer, "post", path("/1/comments")).send({ body: "Say hello?", path: "greeting.txt", line: 1 }).expect(201)).body as GitPullRequestComment;
        expect(line).to.include({ path: "greeting.txt", line: 1, commit: feature });
        await as(reviewer, "post", path("/1/comments")).send({ body: "x", path: "greeting.txt" }).expect(400);
        await as(reporter, "post", path("/1/comments")).send({ body: "x" }).expect(404);

        const detail = (await as(reporter, "get", path("/1")).expect(200)).body as GitPullRequestDetail;
        expect(detail.comments.map((comment) => comment.body)).to.deep.equal(["Looks fine", "Say hello?"]);
        expect(events.filter((event) => event.type === "commented")).to.have.length(2);
    });

    it("takes reviews from others than the author", async () => {
        await open().expect(201);
        await as(author, "post", path("/1/reviews")).send({ state: "approved" }).expect(400);
        await as(reviewer, "post", path("/1/reviews")).send({ state: "maybe" }).expect(400);
        await as(reviewer, "post", path("/1/reviews")).send({ state: "approved", body: "Ship it" }).expect(201);
        const detail = (await as(reporter, "get", path("/1")).expect(200)).body as GitPullRequestDetail;
        expect(detail.reviews.map((review) => [review.state, review.body])).to.deep.equal([["approved", "Ship it"]]);
    });

    it("merges with a merge commit on the target branch, and publishes the push", async () => {
        await open().expect(201);
        const main = await git("rev-parse", "main");
        const feature = await git("rev-parse", "feature");
        const merged = (await as(reviewer, "post", path("/1/merge")).expect(200)).body as GitPullRequestDetail;
        expect(merged.status).to.equal("merged");
        const tip = await GitStorage.resolve(repository, "main");
        expect(merged.mergeCommit).to.equal(tip);
        const parents = await GitStorage.git(GitStorage.path(repository), "rev-list", "--parents", "-n", "1", tip!);
        expect(parents.split(" ").slice(1)).to.deep.equal([main, feature]);
        expect(await GitStorage.git(GitStorage.path(repository), "log", "-1", "--format=%s", tip!)).to.equal("Merge pull request #1 from feature");
        expect(pushes.at(-1)!.updates).to.deep.equal([{ ref: "refs/heads/main", before: main, after: tip }]);
        expect(events.at(-1)!.type).to.equal("merged");

        await as(reviewer, "post", path("/1/merge")).expect(400);
        await as(reviewer, "post", path("/1/reopen")).expect(400);
        const diff = (await as(reporter, "get", path("/1/diff")).expect(200)).body as GitDiff;
        expect(diff.files.map((file) => file.path)).to.deep.equal(["greeting.txt"]);
    });

    it("reports conflicts and refuses to merge them", async () => {
        await commit("README.md", "hello from feature\n", "feature readme");
        await push("feature");
        await git("checkout", "-q", "main");
        await commit("README.md", "hello from main\n", "main readme");
        await push("main");
        const opened = (await open().expect(201)).body as GitPullRequestDetail;
        expect(opened.mergeability).to.deep.equal({ mergeable: false, conflicts: ["README.md"] });
        const refused = await as(reviewer, "post", path("/1/merge")).expect(400);
        expect(JSON.stringify(refused.body)).to.contain("README.md");
        expect((await as(reporter, "get", path("/1")).expect(200)).body).to.include({ status: "open" });
    });

    it("closes and reopens", async () => {
        await open().expect(201);
        expect(((await as(author, "post", path("/1/close")).expect(200)).body as GitPullRequest).status).to.equal("closed");
        await as(author, "post", path("/1/close")).expect(400);
        expect(((await as(author, "post", path("/1/reopen")).expect(200)).body as GitPullRequest).status).to.equal("open");
        expect(events.map((event) => event.type)).to.deep.equal(["opened", "closed", "reopened"]);
        await as(author, "delete", path("/1")).expect(405);
    });

    it("follows pushes: new source commits update it, and a merge by hand merges it", async () => {
        await open().expect(201);
        const next = await commit("greeting.txt", "hi there!\n", "more greeting");
        await push("feature");
        await PullRequestManager.handlePush({ orgId, repositoryId: repository.id, userId: authorId, updates: [{ ref: "refs/heads/feature", after: next }], timestamp: Date.now() });
        let detail = (await as(reporter, "get", path("/1")).expect(200)).body as GitPullRequestDetail;
        expect(detail.sourceCommit).to.equal(next);
        expect(events.at(-1)!.type).to.equal("updated");

        await git("checkout", "-q", "main");
        await git("merge", "-q", "--no-edit", "feature");
        await push("main");
        await PullRequestManager.handlePush({ orgId, repositoryId: repository.id, userId: authorId, updates: [{ ref: "refs/heads/main", after: await git("rev-parse", "main") }], timestamp: Date.now() });
        detail = (await as(reporter, "get", path("/1")).expect(200)).body as GitPullRequestDetail;
        expect(detail.status).to.equal("merged");
        expect(events.at(-1)!.type).to.equal("merged");
    });

    it("hides pull requests from other organizations", async () => {
        await open().expect(201);
        const otherOrg = randomUUID();
        await createOrg(otherOrg);
        await as(author, "get", `/orgs/${otherOrg}/git-repositories/${repository.id}/pull-requests/1`).expect(404);
        await as(author, "get", path("/7")).expect(404);
        await as(author, "get", path("/abc")).expect(404);
    });
});
