import { expect } from "chai";
import { randomUUID } from "crypto";
import express from "express";
import { auth } from "express-oauth2-jwt-bearer";
import { setupServer } from "msw/node";
import { Sequelize } from "sequelize-typescript";
import request from "supertest";
import { TagRouter } from "../../../src/objects/worker/api.tag.js";
import { TagDb } from "../../../src/objects/worker/db.tag.js";
import { createOrg, createUser, newDb } from "../../helpers/db.js";
import { createJwt, issuerHandlers } from "../../helpers/jwt.js";

describe("Tag API", () => {
    const app = express();
    const server = setupServer(...issuerHandlers);

    let sequelize: Sequelize;
    let orgId: string;
    let jwt: string;

    before(() => {
        sequelize = newDb();
        server.listen({ onUnhandledRequest: "bypass" });
        app.use(
            auth({
                issuerBaseURL: "https://localhost:3100/",
                audience: "https://api/",
            })
        );
        app.use("/orgs/:orgId/tags", TagRouter);
    });

    beforeEach(async () => {
        await sequelize.sync({ force: true });
        orgId = randomUUID();
        await createOrg(orgId);
        const user = await createUser(randomUUID(), orgId);
        jwt = await createJwt({ subject: user.id });
    });

    after(async () => {
        server.close();
        await sequelize.close();
    });

    it("creates a tag once and lists it", async () => {
        const created = await request(app)
            .post(`/orgs/${orgId}/tags`)
            .set("Authorization", `Bearer ${jwt}`)
            .send({ name: "research", description: "Finds things out." });
        expect(created.status).to.equal(201);
        expect(created.body).to.include({ orgId, name: "research", description: "Finds things out." });

        const again = await request(app)
            .post(`/orgs/${orgId}/tags`)
            .set("Authorization", `Bearer ${jwt}`)
            .send({ name: "research" });
        expect(again.status).to.equal(200);
        expect(again.body.id).to.equal(created.body.id);

        const listed = await request(app)
            .get(`/orgs/${orgId}/tags`)
            .set("Authorization", `Bearer ${jwt}`);
        expect(listed.status).to.equal(200);
        expect(listed.body.map((tag: { name: string }) => tag.name)).to.deep.equal(["research"]);
    });

    it("doesn't show another organization's tags", async () => {
        const otherOrgId = randomUUID();
        await createOrg(otherOrgId);
        const tag = await TagDb.create({ orgId: otherOrgId, name: "secret" });

        const read = await request(app)
            .get(`/orgs/${otherOrgId}/tags/${tag.id}`)
            .set("Authorization", `Bearer ${jwt}`);
        expect(read.status).to.equal(404);

        const listed = await request(app)
            .get(`/orgs/${orgId}/tags`)
            .set("Authorization", `Bearer ${jwt}`);
        expect(listed.body).to.deep.equal([]);
    });
});
