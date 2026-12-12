import { expect } from "chai";
import { randomUUID } from "crypto";
import express from "express";
import { auth } from "express-oauth2-jwt-bearer";
import { setupServer } from "msw/node";
import { Sequelize } from "sequelize-typescript";
import request from "supertest";
import { GitCheckRunRouter } from "../../src/git/api.check_run.js";
import { CheckManager } from "../../src/git/check_manager.js";
import { GitCheckRunDb } from "../../src/git/db.git_check_run.js";
import { GitPullRequestDb } from "../../src/git/db.git_pull_request.js";
import { GitRepositoryDb } from "../../src/git/db.git_repository.js";
import { GitCheckRun } from "../../src/git/model.js";
import { createOrg, createUser, newDb } from "../helpers/db.js";
import { createJwt, issuerHandlers } from "../helpers/jwt.js";

const commit = "c".repeat(40);
const other = "d".repeat(40);

describe("Git check run API", () => {
    const app = express();
    const server = setupServer(...issuerHandlers);
    let sequelize: Sequelize;
    let orgId: string;
    let developer: string;
    let reporter: string;
    let repository: GitRepositoryDb;

    const path = (suffix = "", repositoryId = repository.id, org = orgId) => `/orgs/${org}/git-repositories/${repositoryId}/check-runs${suffix}`;
    const as = (jwt: string, method: "get" | "post" | "put" | "delete", url: string) => request(app)[method](url).set("Authorization", `Bearer ${jwt}`);
    const run = (fields: Partial<{ job: string, commit: string, branch: string, status: string, pullRequestId: string, output: string }> = {}) => GitCheckRunDb.create({
        orgId,
        repositoryId: repository.id,
        job: "build",
        tags: JSON.stringify([]),
        trigger: "push",
        branch: "main",
        commit,
        status: "passed",
        timeoutMinutes: 30,
        exitCode: 0,
        ...fields,
    });
    const user = async (role: string): Promise<string> => {
        const id = randomUUID();
        await createUser(id, orgId, [role]);
        return createJwt({ subject: id });
    };

    before(() => {
        sequelize = newDb();
        server.listen({ onUnhandledRequest: "bypass" });
        app.use(auth({
            issuerBaseURL: "https://localhost:3100/",
            audience: "https://api/",
        }));
        app.use("/orgs/:orgId/git-repositories/:repositoryId/check-runs", GitCheckRunRouter);
    });

    beforeEach(async () => {
        await sequelize.sync({ force: true });
        orgId = randomUUID();
        await createOrg(orgId);
        developer = await user("developer");
        reporter = await user("reporter");
        repository = await GitRepositoryDb.create({ orgId, name: "app", defaultBranch: "main" });
    });

    afterEach(() => {
        CheckManager.stop();
    });

    after(async () => {
        server.close();
        await sequelize.close();
    });

    it("lists the newest runs, of a commit, a branch or a pull request, without their output", async () => {
        const pullRequest = await GitPullRequestDb.create({ orgId, repositoryId: repository.id, number: 3, title: "Greet", sourceBranch: "feature", targetBranch: "main", status: "open" });
        await run({ output: "long log" });
        // Newest first, by when each was queued.
        await new Promise((resolve) => setTimeout(resolve, 10));
        await run({ commit: other, branch: "feature", trigger: "pull_request", pullRequestId: pullRequest.id } as never);
        const all = (await as(reporter, "get", path()).expect(200)).body as GitCheckRun[];
        expect(all.map((found) => found.commit)).to.deep.equal([other, commit]);
        expect(all[1]).to.not.have.property("output");
        const ofCommit = (await as(reporter, "get", path(`?commit=${commit}`)).expect(200)).body as GitCheckRun[];
        expect(ofCommit).to.have.length(1);
        const ofBranch = (await as(reporter, "get", path("?branch=feature")).expect(200)).body as GitCheckRun[];
        expect(ofBranch.map((found) => found.commit)).to.deep.equal([other]);
        const ofPullRequest = (await as(reporter, "get", path("?pullRequest=3")).expect(200)).body as GitCheckRun[];
        expect(ofPullRequest[0]).to.deep.include({ pullRequestId: pullRequest.id, pullRequestNumber: 3 });
        expect((await as(reporter, "get", path("?pullRequest=9")).expect(200)).body).to.deep.equal([]);
        await as(reporter, "get", path("?commit=main")).expect(400);
    });

    it("reads one run with its output", async () => {
        const found = await run({ output: "all good" });
        const response = await as(reporter, "get", path(`/${found.id}`)).expect(200);
        expect(response.body).to.deep.include({ id: found.id, status: "passed", exitCode: 0, output: "all good" });
    });

    it("runs a finished job again as a new run, and cancels a queued one", async () => {
        const finished = await run();
        const again = (await as(developer, "post", path(`/${finished.id}/rerun`)).expect(201)).body as GitCheckRun;
        expect(again).to.deep.include({ job: "build", commit, status: "queued" });
        expect(again.id).to.not.equal(finished.id);
        await as(developer, "post", path(`/${again.id}/rerun`)).expect(400);
        const cancelled = (await as(developer, "post", path(`/${again.id}/cancel`)).expect(200)).body as GitCheckRun;
        expect(cancelled).to.deep.include({ status: "cancelled" });
        await as(developer, "post", path(`/${again.id}/cancel`)).expect(400);
    });

    it("refuses to run a ci.yaml problem again", async () => {
        const problem = await GitCheckRunDb.create({ orgId, repositoryId: repository.id, job: "ci.yaml", trigger: "push", branch: "main", commit, status: "error", timeoutMinutes: 1, error: "bad" });
        const response = await as(developer, "post", path(`/${problem.id}/rerun`)).expect(400);
        expect(response.body).to.deep.equal([{ message: "Fix .workforce/ci.yaml and push it again" }]);
    });

    it("lets readers see runs but not run or cancel them", async () => {
        const found = await run();
        await as(reporter, "post", path(`/${found.id}/rerun`)).expect(404);
        await as(reporter, "post", path(`/${found.id}/cancel`)).expect(404);
    });

    it("doesn't create, change or delete runs", async () => {
        const found = await run();
        await as(developer, "post", path()).send({}).expect(405);
        await as(developer, "put", path(`/${found.id}`)).send({}).expect(405);
        await as(developer, "delete", path(`/${found.id}`)).expect(405);
    });

    it("hides runs of other organizations' repositories", async () => {
        const found = await run();
        const otherOrg = randomUUID();
        await createOrg(otherOrg);
        const outsider = randomUUID();
        await createUser(outsider, otherOrg, ["admin"]);
        const jwt = await createJwt({ subject: outsider });
        await as(jwt, "get", path(`/${found.id}`, repository.id, otherOrg)).expect(404);
        await as(jwt, "get", path("", repository.id, otherOrg)).expect(404);
        await as(developer, "get", path(`/${randomUUID()}`)).expect(404);
    });
});
