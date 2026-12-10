import { expect } from "chai";
import { randomUUID } from "crypto";
import express from "express";
import { auth } from "express-oauth2-jwt-bearer";
import { mkdtemp, rm, stat } from "fs/promises";
import { setupServer } from "msw/node";
import { tmpdir } from "os";
import { join } from "path";
import { Sequelize } from "sequelize-typescript";
import request from "supertest";
import { GitRepositoryRouter } from "../../src/git/api.js";
import { GitRepository } from "../../src/git/model.js";
import { GitStorage } from "../../src/git/storage.js";
import { OrgUserRelationDb } from "../../src/identity/db.org_user.js";
import { UserDb } from "../../src/identity/db.user.js";
import { createOrg, createUser, newDb } from "../helpers/db.js";
import { createJwt, issuerHandlers } from "../helpers/jwt.js";

describe("Git repository API", () => {
    const app = express();
    const server = setupServer(...issuerHandlers);
    let sequelize: Sequelize;
    let root: string;
    let orgId: string;
    let admin: string;
    let reporter: string;

    const create = (body: Record<string, unknown>, jwt = admin) => request(app).post(`/orgs/${orgId}/git-repositories`).set("Authorization", `Bearer ${jwt}`).send(body);

    before(async () => {
        sequelize = newDb();
        server.listen({ onUnhandledRequest: "bypass" });
        root = await mkdtemp(join(tmpdir(), "workforce-git-api-"));
        process.env.GIT_REPOSITORIES_PATH = root;
        app.use(auth({
            issuerBaseURL: "https://localhost:3100/",
            audience: "https://api/",
        }));
        app.use("/orgs/:orgId/git-repositories", GitRepositoryRouter);
    });

    beforeEach(async () => {
        await sequelize.sync({ force: true });
        orgId = randomUUID();
        const adminId = randomUUID();
        await createOrg(orgId);
        await createUser(adminId, orgId);
        admin = await createJwt({ subject: adminId });
        const reporterId = randomUUID();
        await UserDb.create({ id: reporterId, username: "reporter", email: "reporter@example.com", firstName: "r", lastName: "u" });
        await OrgUserRelationDb.create({ orgId, userId: reporterId, role: "reporter" });
        reporter = await createJwt({ subject: reporterId });
    });

    after(async () => {
        delete process.env.GIT_REPOSITORIES_PATH;
        server.close();
        await sequelize.close();
        await rm(root, { recursive: true, force: true });
    });

    it("creates a bare repository on its default branch, with its clone URL", async () => {
        const response = await create({ name: "app", description: "The app", defaultBranch: "trunk" }).expect(201);
        const repository = response.body as GitRepository;
        expect(repository).to.include({ name: "app", description: "The app", defaultBranch: "trunk", orgId });
        expect(repository.cloneUrl).to.match(new RegExp(`/git/${orgId}/app\\.git$`));
        const path = GitStorage.path(repository);
        expect((await stat(path)).isDirectory()).to.equal(true);
        expect(await GitStorage.git(path, "symbolic-ref", "HEAD")).to.equal("refs/heads/trunk");
        expect(await GitStorage.git(path, "config", "--get", "core.bare")).to.equal("true");
    });

    it("validates names and refuses a taken one", async () => {
        await create({ name: "app" }).expect(201);
        await create({ name: "app" }).expect(400);
        for (const name of ["", "-app", "app.git", "a/b", "a..b", "x".repeat(101)]) {
            await create({ name }).expect(400);
        }
        await create({ name: "web", defaultBranch: "bad..branch" }).expect(400);
    });

    it("lets members read and only admins change repositories", async () => {
        const repository = (await create({ name: "app" }).expect(201)).body as GitRepository;
        const listed = await request(app).get(`/orgs/${orgId}/git-repositories`).set("Authorization", `Bearer ${reporter}`).expect(200);
        expect((listed.body as GitRepository[]).map((item) => item.name)).to.deep.equal(["app"]);
        await create({ name: "web" }, reporter).expect(404);
        await request(app).delete(`/orgs/${orgId}/git-repositories/${repository.id}`).set("Authorization", `Bearer ${reporter}`).expect(404);
    });

    it("renames a repository and changes its default branch without moving its data", async () => {
        const repository = (await create({ name: "app" }).expect(201)).body as GitRepository;
        const updated = await request(app).put(`/orgs/${orgId}/git-repositories/${repository.id}`).set("Authorization", `Bearer ${admin}`)
            .send({ name: "application", defaultBranch: "develop" }).expect(200);
        expect(updated.body).to.include({ name: "application", defaultBranch: "develop" });
        expect(await GitStorage.git(GitStorage.path(repository), "symbolic-ref", "HEAD")).to.equal("refs/heads/develop");
    });

    it("deletes a repository and its data", async () => {
        const repository = (await create({ name: "app" }).expect(201)).body as GitRepository;
        const response = await request(app).delete(`/orgs/${orgId}/git-repositories/${repository.id}`).set("Authorization", `Bearer ${admin}`).expect(200);
        expect(response.body).to.deep.equal({ id: repository.id, deleted: true });
        const exists = await stat(GitStorage.path(repository)).then(() => true, () => false);
        expect(exists).to.equal(false);
    });

    it("hides another organization's repositories", async () => {
        const repository = (await create({ name: "app" }).expect(201)).body as GitRepository;
        const otherOrg = randomUUID();
        await createOrg(otherOrg);
        await request(app).get(`/orgs/${otherOrg}/git-repositories/${repository.id}`).set("Authorization", `Bearer ${admin}`).expect(404);
        await request(app).get(`/orgs/${otherOrg}/git-repositories`).set("Authorization", `Bearer ${admin}`).expect(404);
    });
});
