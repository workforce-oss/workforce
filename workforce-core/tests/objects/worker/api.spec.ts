import { expect } from "chai";
import { randomUUID } from "crypto";
import express, { Application } from "express";
import { auth } from "express-oauth2-jwt-bearer";
import expressWs from "express-ws";
import { setupServer } from "msw/node";
import { Sequelize } from "sequelize-typescript";
import request from "supertest";
import { CredentialDb } from "../../../src/objects/credential/db.js";
import { WorkerRouter } from "../../../src/objects/worker/api.js";
import { WorkerDb } from "../../../src/objects/worker/db.js";
import { WorkerConfig } from "../../../src/objects/worker/model.js";
import { createBasicWorker, createBasicWorkerConfig, createOrg, createUser, newDb } from "../../helpers/db.js";
import { createJwt, issuerHandlers } from "../../helpers/jwt.js";
import { CredentialConfig } from "../../../src/objects/credential/model.js";
import { CodingAgentDb } from "../../../src/coding_agent/db.coding_agent.js";
import { OrgUserRelationDb } from "../../../src/identity/db.org_user.js";
import { UserDb } from "../../../src/identity/db.user.js";

describe("Worker API", () => {
    const app = expressWs(express() as unknown as expressWs.Application).app as unknown as Application & expressWs.WithWebsocketMethod;

    const basicCredentialConfig = (customOrgId?: string): CredentialConfig => ({
        name: "test-credential",
        description: "test",
        type: "mock-worker",
        orgId: customOrgId || orgId,
        variables: {
            output: "test"
        }
    });

    let sequelize: Sequelize;
    let orgId: string;
    let userId: string;
    let jwt: string;
    const server = setupServer(...issuerHandlers);

    before(async () => {
        sequelize = newDb();
        server.listen({ onUnhandledRequest: 'bypass' });
        app.use(auth({
            issuerBaseURL: 'https://localhost:3100/',
            audience: 'https://api/',
        }));
        orgId = randomUUID();
        jwt = await createJwt({ payload: { orgId } });

        app.use("/orgs/:orgId/workers", WorkerRouter)
    });
    beforeEach(async () => {
        await sequelize.sync({ force: true });
        await createOrg(orgId);
        const user = await createUser("test-user", orgId);
        userId = user.id;
        jwt = await createJwt({ subject: user.id });
    });
    after(() => server.close());

    describe("POST /workers", () => {
        it("should create a new worker", async () => {
            const workerConfig: WorkerConfig = createBasicWorkerConfig(orgId);
            const credentialConfig: CredentialConfig = basicCredentialConfig();
            await CredentialDb.create(credentialConfig);
            workerConfig.credential = credentialConfig.name;

            const response = await request(app)
                .post(`/orgs/${orgId}/workers`)
                .set("Authorization", `Bearer ${jwt}`)
                .set("Content-Type", "application/json")
                .send(workerConfig)
                .expect(201)

            const workerDb = await WorkerDb.findByPk(response.body.id);
            const retrievedWorkerConfig = workerDb!.toModel();
            retrievedWorkerConfig.credential = credentialConfig.name;

            workerConfig.id = workerDb!.id;

            expect(retrievedWorkerConfig).to.deep.equal(workerConfig);
            expect(response.body).to.deep.equal(workerConfig);
        });
        it("should not create a new worker for a different org", async () => {
            const otherOrgId = randomUUID();
            await createOrg(otherOrgId);

            const workerConfig: WorkerConfig = createBasicWorkerConfig(otherOrgId);
            await request(app)
                .post(`/orgs/${otherOrgId}/workers`)
                .set("Authorization", `Bearer ${jwt}`)
                .set("Content-Type", "application/json")
                .send(workerConfig)
                .expect(404)
        });
        it("should not create a new worker for an invalid variables schema", async () => {
            const workerConfig: WorkerConfig = createBasicWorkerConfig(orgId);
            workerConfig.variables = {};

            await request(app)
                .post(`/orgs/${orgId}/workers`)
                .set("Authorization", `Bearer ${jwt}`)
                .set("Content-Type", "application/json")
                .send(workerConfig)
                .expect(400)
        });
    });
    describe("GET /workers/:id", () => {
        it("should retrieve a worker", async () => {
            const credentialConfig: CredentialConfig = basicCredentialConfig();
            const credentialDb = await CredentialDb.create(credentialConfig);

            const workerDb = await createBasicWorker(orgId);
            workerDb.credentialId = credentialDb.id!;
            await workerDb.save();

            const response = await request(app)
                .get(`/orgs/${orgId}/workers/${workerDb.id}`)
                .set("Authorization", `Bearer ${jwt}`)
                .set("Content-Type", "application/json")
                .expect(200)

            const retrievedWorkerDb = await WorkerDb.findByPk(workerDb.id);
            const retrievedWorkerConfig = retrievedWorkerDb!.toModel();
            retrievedWorkerConfig.credential = credentialConfig.name;


            expect(response.body).to.deep.equal(retrievedWorkerConfig);
        });
        it("should not retrieve a worker for a different org", async () => {
            const otherOrgId = randomUUID();
            await createOrg(otherOrgId);

            const credentialConfig: CredentialConfig = basicCredentialConfig(otherOrgId);
            await CredentialDb.create(credentialConfig);

            const workerConfig: WorkerConfig = createBasicWorkerConfig(otherOrgId);
            workerConfig.credential = credentialConfig.id!;

            const workerDb = new WorkerDb().loadModel(workerConfig);
            workerConfig.id = workerDb.id;
            await workerDb.save();

            await request(app)
                .get(`/orgs/${orgId}/workers/${workerDb.id}`)
                .set("Authorization", `Bearer ${jwt}`)
                .set("Content-Type", "application/json")
                .expect(404)
        });
    });
    describe("GET /workers", () => {
        it("should retrieve all workers for an org", async () => {
            const credentialConfig: CredentialConfig = basicCredentialConfig();
            const credentialDb = await CredentialDb.create(credentialConfig);

            const workerConfig: WorkerConfig = createBasicWorkerConfig(orgId);
            workerConfig.credential = credentialDb.id!;

            const workerDb = new WorkerDb().loadModel(workerConfig);
            workerConfig.id = workerDb.id;
            await workerDb.save();

            const response = await request(app)
                .get(`/orgs/${orgId}/workers`)
                .set("Authorization", `Bearer ${jwt}`)
                .expect(200)

            workerConfig.credential = credentialConfig.name;

            expect(response.body).to.deep.equal([workerConfig]);
        });

        it("should not retrieve workers for a different org", async () => {
            const otherOrgId = randomUUID();
            await createOrg(otherOrgId);

            const credentialConfig: CredentialConfig = basicCredentialConfig();
            await CredentialDb.create(credentialConfig);

            const workerConfig: WorkerConfig = createBasicWorkerConfig(otherOrgId);
            workerConfig.credential = credentialConfig.id!;

            const workerDb = new WorkerDb().loadModel(workerConfig);
            workerConfig.id = workerDb.id;
            await workerDb.save();

            const response = await request(app)
                .get(`/orgs/${otherOrgId}/workers`)
                .set("Authorization", `Bearer ${jwt}`)
                .set("Content-Type", "application/json")
                .expect(404)

            expect(response.body).to.deep.equal({});
        });
    });
    describe("PUT /workers/:id", () => {
        it("should update a worker", async () => {
            const credentialConfig: CredentialConfig = basicCredentialConfig();
            await CredentialDb.create(credentialConfig);

            const workerConfig: WorkerConfig = createBasicWorkerConfig(orgId);
            workerConfig.credential = credentialConfig.id!;

            const workerDb = new WorkerDb().loadModel(workerConfig);
            workerConfig.id = workerDb.id;
            await workerDb.save();

            const updatedWorkerConfig: WorkerConfig = createBasicWorkerConfig(orgId);
            updatedWorkerConfig.credential = credentialConfig.name;
            updatedWorkerConfig.name = "updated name";

            await request(app)
                .put(`/orgs/${orgId}/workers/${workerDb.id}`)
                .set("Authorization", `Bearer ${jwt}`)
                .set("Content-Type", "application/json")
                .send(updatedWorkerConfig)
                .expect(200)

            const updatedWorkerDb = await WorkerDb.findByPk(workerDb.id);
            const retrievedWorkerConfig = updatedWorkerDb!.toModel();
            retrievedWorkerConfig.credential = credentialConfig.name;

            updatedWorkerConfig.id = workerDb.id;

            expect(retrievedWorkerConfig).to.deep.equal(updatedWorkerConfig);
        });
        it("should not update a worker for a different org", async () => {
            const otherOrgId = randomUUID();
            await createOrg(otherOrgId);

            const credentialConfig: CredentialConfig = basicCredentialConfig(otherOrgId);
            await CredentialDb.create(credentialConfig);

            const workerConfig: WorkerConfig = createBasicWorkerConfig(otherOrgId);
            workerConfig.credential = credentialConfig.id!;

            const workerDb = new WorkerDb().loadModel(workerConfig);
            workerConfig.id = workerDb.id;
            await workerDb.save();

            const updatedWorkerConfig: WorkerConfig = createBasicWorkerConfig(otherOrgId);

            await request(app)
                .put(`/orgs/${orgId}/workers/${workerDb.id}`)
                .set("Authorization", `Bearer ${jwt}`)
                .set("Content-Type", "application/json")
                .send(updatedWorkerConfig)
                .expect(404)
        });
        it("should not update a worker for a with an invalid variables schema", async () => {
            const credentialConfig: CredentialConfig = basicCredentialConfig();
            await CredentialDb.create(credentialConfig);

            const workerConfig: WorkerConfig = createBasicWorkerConfig(orgId);
            workerConfig.credential = credentialConfig.id!;

            const workerDb = new WorkerDb().loadModel(workerConfig);
            workerConfig.id = workerDb.id;
            await workerDb.save();

            const updatedWorkerConfig: WorkerConfig = createBasicWorkerConfig(orgId);
            updatedWorkerConfig.variables = {};

            await request(app)
                .put(`/orgs/${orgId}/workers/${workerDb.id}`)
                .set("Authorization", `Bearer ${jwt}`)
                .set("Content-Type", "application/json")
                .send(updatedWorkerConfig)
                .expect(400)
        });
    });
    describe("DELETE /workers/:id", () => {
        it("should delete a worker", async () => {
            const credentialConfig: CredentialConfig = basicCredentialConfig();
            await CredentialDb.create(credentialConfig);

            const workerConfig: WorkerConfig = createBasicWorkerConfig(orgId);
            workerConfig.credential = credentialConfig.id!;

            const workerDb = new WorkerDb().loadModel(workerConfig);
            workerConfig.id = workerDb.id;
            await workerDb.save();

            await request(app)
                .delete(`/orgs/${orgId}/workers/${workerDb.id}`)
                .set("Authorization", `Bearer ${jwt}`)
                .set("Content-Type", "application/json")
                .expect(200)

            const retrievedWorkerDb = await WorkerDb.findByPk(workerDb.id);
            expect(retrievedWorkerDb).to.be.null;
        });
        it("should not delete a worker for a different org", async () => {
            const otherOrgId = randomUUID();
            await createOrg(otherOrgId);

            const credentialConfig: CredentialConfig = basicCredentialConfig(otherOrgId);
            await CredentialDb.create(credentialConfig);

            const workerConfig: WorkerConfig = createBasicWorkerConfig(otherOrgId);
            workerConfig.credential = credentialConfig.id!;

            const workerDb = new WorkerDb().loadModel(workerConfig);
            workerConfig.id = workerDb.id;
            await workerDb.save();

            await request(app)
                .delete(`/orgs/${otherOrgId}/workers/${workerDb.id}`)
                .set("Authorization", `Bearer ${jwt}`)
                .set("Content-Type", "application/json")
                .expect(404)
        });
    });

    describe("subscription workers", () => {
        const machine = (owner: string) => CodingAgentDb.create({
            orgId,
            userId: owner,
            name: "Laptop",
            secretDigest: randomUUID(),
        });

        const subscriptionWorker = (variables: Record<string, unknown>): WorkerConfig => ({
            orgId,
            name: "Personal",
            description: "Runs on a laptop",
            type: "ai-worker",
            variables: {
                model: "subscription-openai",
                ...variables,
            },
        });

        const teammate = async (): Promise<{ id: string; jwt: string }> => {
            const id = randomUUID();
            await UserDb.create({ id, username: "teammate", email: "teammate@example.com", firstName: "t", lastName: "m" });
            await OrgUserRelationDb.create({ orgId, userId: id, role: "admin" });
            return { id, jwt: await createJwt({ subject: id }) };
        };

        it("requires a machine for a subscription model", async () => {
            await request(app)
                .post(`/orgs/${orgId}/workers`)
                .set("Authorization", `Bearer ${jwt}`)
                .send(subscriptionWorker({}))
                .expect(400);
        });

        it("accepts only a machine of the user saving the worker", async () => {
            const other = await teammate();
            const theirs = await machine(other.id);
            await request(app)
                .post(`/orgs/${orgId}/workers`)
                .set("Authorization", `Bearer ${jwt}`)
                .send(subscriptionWorker({ machine: theirs.id }))
                .expect(404);

            const pairing = await machine(userId);
            pairing.pairingExpiresAt = new Date(Date.now() + 60_000);
            await pairing.save();
            await request(app)
                .post(`/orgs/${orgId}/workers`)
                .set("Authorization", `Bearer ${jwt}`)
                .send(subscriptionWorker({ machine: pairing.id }))
                .expect(404);

            const mine = await machine(userId);
            const response = await request(app)
                .post(`/orgs/${orgId}/workers`)
                .set("Authorization", `Bearer ${jwt}`)
                .send(subscriptionWorker({ machine: mine.id }))
                .expect(201);
            expect((response.body as WorkerConfig).variables?.machine).to.equal(mine.id);
        });

        it("lets a teammate edit the worker but not move it to another machine", async () => {
            const mine = await machine(userId);
            const created = await request(app)
                .post(`/orgs/${orgId}/workers`)
                .set("Authorization", `Bearer ${jwt}`)
                .send(subscriptionWorker({ machine: mine.id }))
                .expect(201);
            const worker = created.body as WorkerConfig;

            const other = await teammate();
            await request(app)
                .put(`/orgs/${orgId}/workers/${worker.id}`)
                .set("Authorization", `Bearer ${other.jwt}`)
                .send({ ...worker, description: "Renamed by a teammate" })
                .expect(200);

            const theirs = await machine(other.id);
            const second = await machine(userId);
            await request(app)
                .put(`/orgs/${orgId}/workers/${worker.id}`)
                .set("Authorization", `Bearer ${other.jwt}`)
                .send({ ...worker, variables: { ...worker.variables, machine: second.id } })
                .expect(404);
            await request(app)
                .put(`/orgs/${orgId}/workers/${worker.id}`)
                .set("Authorization", `Bearer ${other.jwt}`)
                .send({ ...worker, variables: { ...worker.variables, machine: theirs.id } })
                .expect(200);
        });
    });
});
