import { expect } from "chai";
import { randomUUID } from "crypto";
import express, { Application } from "express";
import { auth } from "express-oauth2-jwt-bearer";
import expressWs from "express-ws";
import { setupServer } from "msw/node";
import { Sequelize } from "sequelize-typescript";
import request from "supertest";
import { CodingAgentRouter } from "../../src/coding_agent/api.js";
import { CodingAgentDeviceRouter } from "../../src/coding_agent/api.device.js";
import { CodingAgentDb } from "../../src/coding_agent/db.coding_agent.js";
import { CodingAgent, CodingAgentPairing, CodingAgentRegistration } from "../../src/coding_agent/model.js";
import { CodingAgentRelay } from "../../src/coding_agent/relay.js";
import { CodingAgentBroker } from "../../src/coding_agent/broker.js";
import { CodingTurnDb } from "../../src/coding_agent/db.coding_turn.js";
import { CodingTurnClaim } from "../../src/coding_agent/model.js";
import { CodingTurnManager } from "../../src/coding_agent/turn_manager.js";
import { UserDb } from "../../src/identity/db.user.js";
import { OrgUserRelationDb } from "../../src/identity/db.org_user.js";
import { ChannelDb } from "../../src/objects/channel/db.js";
import { TaskExecutionDb } from "../../src/objects/task/db.task_execution.js";
import { createBasicFlow, createBasicTask, createOrg, createTaskExecution, createUser, newDb } from "../helpers/db.js";
import { createJwt, issuerHandlers } from "../helpers/jwt.js";

const receipt = {
    branch: "main",
    base: "a".repeat(40),
    commit: "b".repeat(40),
    build: "npm run build",
    files: ["src/index.ts"],
};

describe("Coding agent API", () => {
    const app = expressWs(express() as unknown as expressWs.Application).app as unknown as Application & expressWs.WithWebsocketMethod;
    const server = setupServer(...issuerHandlers);

    let sequelize: Sequelize;
    let orgId: string;
    let userId: string;
    let jwt: string;
    let channel: ChannelDb;
    let execution: TaskExecutionDb;

    const pair = async (name = "Laptop"): Promise<CodingAgentPairing> => {
        const response = await request(app).post(`/orgs/${orgId}/coding-agents`).set("Authorization", `Bearer ${jwt}`).send({ name }).expect(201);
        return response.body as CodingAgentPairing;
    };

    const register = async (): Promise<CodingAgentRegistration> => {
        const pairing = await pair();
        const response = await request(app).post("/coding-agent/register").set("Authorization", `Bearer ${pairing.code}`).expect(201);
        return response.body as CodingAgentRegistration;
    };

    // The relay assigns the connection when the machine connects.
    const connect = async (registration: CodingAgentRegistration): Promise<string> => {
        const connectionId = randomUUID();
        await CodingAgentDb.update({ connectionId, lastSeenAt: new Date() }, { where: { id: registration.id } });
        return connectionId;
    };

    before(async () => {
        sequelize = newDb();
        server.listen({ onUnhandledRequest: "bypass" });
        app.use("/coding-agent", CodingAgentDeviceRouter);
        app.use(
            auth({
                issuerBaseURL: "https://localhost:3100/",
                audience: "https://api/",
            })
        );
        app.use("/orgs/:orgId/coding-agents", CodingAgentRouter);
    });

    beforeEach(async () => {
        await sequelize.sync({ force: true });
        orgId = randomUUID();
        userId = randomUUID();
        await createOrg(orgId);
        await createUser(userId, orgId);
        jwt = await createJwt({ subject: userId });
        const flow = await createBasicFlow(orgId);
        channel = new ChannelDb().loadModel({ orgId, flowId: flow.id, name: "chat", description: "", type: "native-channel", variables: {} });
        await channel.save();
        const task = await createBasicTask(orgId, flow.id);
        execution = await createTaskExecution(orgId, task.id);
        execution.status = "in-progress";
        await execution.save();
    });

    after(async () => {
        server.close();
        await sequelize.close();
    });

    describe("machines", () => {
        it("pairs a machine with a one-use code", async () => {
            const pairing = await pair();
            const listed = await request(app).get(`/orgs/${orgId}/coding-agents`).set("Authorization", `Bearer ${jwt}`).expect(200);
            expect((listed.body as CodingAgent[])[0].status).to.equal("pairing");

            await request(app).post("/coding-agent/register").set("Authorization", `Bearer ${pairing.code}`).expect(201);
            await request(app).post("/coding-agent/register").set("Authorization", `Bearer ${pairing.code}`).expect(401);

            const registered = await request(app).get(`/orgs/${orgId}/coding-agents/${pairing.id}`).set("Authorization", `Bearer ${jwt}`).expect(200);
            expect((registered.body as CodingAgent).status).to.equal("offline");
        });

        it("shows each user only their own machines", async () => {
            const pairing = await pair();
            const otherId = randomUUID();
            await UserDb.create({ id: otherId, username: "other", email: "other@example.com", firstName: "o", lastName: "u" });
            await OrgUserRelationDb.create({ orgId, userId: otherId, role: "admin" });
            const other = await createJwt({ subject: otherId });

            const listed = await request(app).get(`/orgs/${orgId}/coding-agents`).set("Authorization", `Bearer ${other}`).expect(200);
            expect(listed.body).to.deep.equal([]);
            await request(app).delete(`/orgs/${orgId}/coding-agents/${pairing.id}`).set("Authorization", `Bearer ${other}`).expect(404);
        });

        it("lists the repositories a machine reports, each report replacing the last", async () => {
            const registration = await register();
            const agent = (await CodingAgentDb.findByPk(registration.id))!;
            // An older machine also sends build profile names, which are ignored.
            const first = [
                { repository: "github.com/acme/web" },
                { repository: "github.com/acme/api", buildProfiles: ["test"] },
            ];
            expect(await CodingAgentRelay.updateRepositories(agent, first)).to.equal(true);
            const listed = await request(app).get(`/orgs/${orgId}/coding-agents`).set("Authorization", `Bearer ${jwt}`).expect(200);
            expect((listed.body as CodingAgent[])[0].repositories).to.deep.equal([{ repository: "github.com/acme/api" }, { repository: "github.com/acme/web" }]);

            expect(await CodingAgentRelay.updateRepositories(agent, [{ repository: "gitlab.com/acme/app" }])).to.equal(true);
            const read = await request(app).get(`/orgs/${orgId}/coding-agents/${registration.id}`).set("Authorization", `Bearer ${jwt}`).expect(200);
            expect((read.body as CodingAgent).repositories).to.deep.equal([{ repository: "gitlab.com/acme/app" }]);
        });

        it("rejects a malformed repository report and keeps the last one", async () => {
            const registration = await register();
            const agent = (await CodingAgentDb.findByPk(registration.id))!;
            const kept = [{ repository: "github.com/acme/app" }];
            await CodingAgentRelay.updateRepositories(agent, kept);
            const malformed: unknown[] = [
                "github.com/acme/app",
                [{ repository: "https://github.com/acme/app.git" }],
                [{ repository: "/Users/me/git/app" }],
                [kept[0], kept[0]],
                [{}],
            ];
            for (const report of malformed) {
                expect(await CodingAgentRelay.updateRepositories(agent, report)).to.equal(false);
            }
            const read = await request(app).get(`/orgs/${orgId}/coding-agents/${registration.id}`).set("Authorization", `Bearer ${jwt}`).expect(200);
            expect((read.body as CodingAgent).repositories).to.deep.equal(kept);
        });

        it("lets its owner rename and tag a machine, and no one else", async () => {
            const registration = await register();
            const url = `/orgs/${orgId}/coding-agents/${registration.id}`;
            const tagged = await request(app).put(url).set("Authorization", `Bearer ${jwt}`).send({ tags: ["release", "macos", "release"] }).expect(200);
            expect((tagged.body as CodingAgent).tags).to.deep.equal(["macos", "release"]);
            const renamed = await request(app).put(url).set("Authorization", `Bearer ${jwt}`).send({ name: "Studio" }).expect(200);
            expect(renamed.body as CodingAgent).to.deep.include({ name: "Studio", tags: ["macos", "release"] });
            await request(app).put(url).set("Authorization", `Bearer ${jwt}`).send({ tags: ["no spaces"] }).expect(400);
            await request(app).put(url).set("Authorization", `Bearer ${jwt}`).send({ tags: "release" }).expect(400);
            const cleared = await request(app).put(url).set("Authorization", `Bearer ${jwt}`).send({ tags: [] }).expect(200);
            expect((cleared.body as CodingAgent).tags).to.equal(undefined);

            const otherId = randomUUID();
            await UserDb.create({ id: otherId, username: "other", email: "other@example.com", firstName: "o", lastName: "u" });
            await OrgUserRelationDb.create({ orgId, userId: otherId, role: "admin" });
            const other = await createJwt({ subject: otherId });
            await request(app).put(url).set("Authorization", `Bearer ${other}`).send({ tags: ["mine"] }).expect(404);
        });

        it("revokes a machine", async () => {
            const registration = await register();
            await request(app).delete(`/orgs/${orgId}/coding-agents/${registration.id}`).set("Authorization", `Bearer ${jwt}`).expect(200);
            // The machine's token stops working.
            await request(app).post("/coding-agent/turns/claim").set("Authorization", `Bearer ${registration.token}`).send({ connectionId: randomUUID(), providers: ["openai"] }).expect(401);
        });
    });

    describe("turns", () => {
        const queueTurn = (registration: CodingAgentRegistration, provider: "openai" | "anthropic" = "openai") => CodingTurnManager.create({
            orgId,
            agentId: registration.id,
            taskExecutionId: execution.id,
            provider,
            prompt: "Reply with a greeting",
        });

        const claimTurn = (registration: CodingAgentRegistration, connectionId: string, providers: string[] = ["openai", "anthropic"]) => request(app)
            .post("/coding-agent/turns/claim")
            .set("Authorization", `Bearer ${registration.token}`)
            .send({ connectionId, providers });

        const answer = (registration: CodingAgentRegistration, turnId: string, connectionId: string, output = "{\"text\":\"Hello\"}") => request(app)
            .post(`/coding-agent/turns/${turnId}/finish`)
            .set("Authorization", `Bearer ${registration.token}`)
            .send({ connectionId, failed: false, output });

        it("gives the current connection its oldest turn for an installed CLI", async () => {
            const registration = await register();
            const connectionId = await connect(registration);
            await claimTurn(registration, randomUUID()).expect(409);
            await claimTurn(registration, connectionId).expect(204);

            const claude = await queueTurn(registration, "anthropic");
            const codex = await queueTurn(registration, "openai");
            const claimed = await claimTurn(registration, connectionId, ["openai"]).expect(200);
            expect((claimed.body as CodingTurnClaim).id).to.equal(codex.id);
            expect((claimed.body as CodingTurnClaim).prompt).to.equal("Reply with a greeting");
            await claimTurn(registration, connectionId, ["openai"]).expect(204);
            const next = await claimTurn(registration, connectionId).expect(200);
            expect((next.body as CodingTurnClaim).id).to.equal(claude.id);
        });

        it("gives another machine's turns to no one else", async () => {
            const registration = await register();
            const other = await register();
            await queueTurn(registration);
            await claimTurn(other, await connect(other)).expect(204);
        });

        it("accepts one answer from the claiming connection and deletes the turn", async () => {
            const registration = await register();
            const connectionId = await connect(registration);
            const turn = await queueTurn(registration);
            await claimTurn(registration, connectionId).expect(200);
            await answer(registration, turn.id, randomUUID()).expect(404);

            const events = await CodingAgentBroker.turnEvents("in-memory");
            const outputs: string[] = [];
            const subscription = events.subscribe((event) => {
                if (event.type === "finished") {
                    outputs.push(event.output);
                }
            });
            await answer(registration, turn.id, connectionId).expect(204);
            subscription.unsubscribe();
            expect(outputs).to.deep.equal(["{\"text\":\"Hello\"}"]);
            expect(await CodingTurnDb.count()).to.equal(0);
            await answer(registration, turn.id, connectionId).expect(404);
        });

        it("queues a turn again when a new connection takes over", async () => {
            const registration = await register();
            const first = await connect(registration);
            const turn = await queueTurn(registration);
            await claimTurn(registration, first).expect(200);

            await CodingAgentDb.update({ connectionId: null }, { where: { id: registration.id } });
            const second = await connect(registration);
            const reclaimed = await claimTurn(registration, second).expect(200);
            expect((reclaimed.body as CodingTurnClaim).id).to.equal(turn.id);
            await answer(registration, turn.id, first).expect(404);
            await answer(registration, turn.id, second).expect(204);
        });

        it("withdraws a turn the machine does not answer in time", async () => {
            const registration = await register();
            const broker = await CodingAgentBroker.create({ mode: "in-memory" });
            const error = await broker.requestTurn({
                orgId,
                agentId: registration.id,
                taskExecutionId: execution.id,
                provider: "openai",
                prompt: "Reply with a greeting",
                timeoutMs: 50,
            }).then(() => undefined, (e: Error) => e);
            await broker.destroy();
            expect(error?.message).to.match(/did not answer in time/);
            await new Promise((resolve) => setTimeout(resolve, 20));
            expect(await CodingTurnDb.count()).to.equal(0);
        });
    });
});
