import { expect } from "chai";
import { randomUUID } from "crypto";
import express from "express";
import { auth } from "express-oauth2-jwt-bearer";
import { setupServer } from "msw/node";
import { Sequelize } from "sequelize-typescript";
import request from "supertest";
import { UserAccessTokenHelper } from "../../src/identity/access_token_helper.js";
import { UserAccessTokenRouter } from "../../src/identity/api.user_access_token.js";
import { UserAccessTokenDb } from "../../src/identity/db.user_access_token.js";
import { OrgUserRelationDb } from "../../src/identity/db.org_user.js";
import { UserDb } from "../../src/identity/db.user.js";
import { UserAccessToken, UserAccessTokenCreated } from "../../src/identity/model.js";
import { createOrg, createUser, newDb } from "../helpers/db.js";
import { createJwt, issuerHandlers } from "../helpers/jwt.js";

describe("Access token API", () => {
    const app = express();
    const server = setupServer(...issuerHandlers);
    let sequelize: Sequelize;
    let orgId: string;
    let userId: string;
    let jwt: string;

    const create = (body: Record<string, unknown>, token = jwt, org = orgId) => request(app).post(`/orgs/${org}/access-tokens`).set("Authorization", `Bearer ${token}`).send(body);

    before(() => {
        sequelize = newDb();
        server.listen({ onUnhandledRequest: "bypass" });
        app.use(auth({
            issuerBaseURL: "https://localhost:3100/",
            audience: "https://api/",
        }));
        app.use("/orgs/:orgId/access-tokens", UserAccessTokenRouter);
    });

    beforeEach(async () => {
        await sequelize.sync({ force: true });
        orgId = randomUUID();
        userId = randomUUID();
        await createOrg(orgId);
        await createUser(userId, orgId, ["reporter"]);
        jwt = await createJwt({ subject: userId });
    });

    after(async () => {
        server.close();
        await sequelize.close();
    });

    it("shows a new token once and keeps only its digest", async () => {
        const created = (await create({ name: "laptop git", expiresInDays: 30 }).expect(201)).body as UserAccessTokenCreated;
        expect(created.token).to.match(/^wfpat_/);
        expect(created.expiresAt).to.be.closeTo(Date.now() + 30 * 86_400_000, 60_000);
        const stored = await UserAccessTokenDb.findByPk(created.id);
        expect(stored?.tokenDigest).to.equal(UserAccessTokenHelper.digest(created.token));
        expect(JSON.stringify(stored?.toJSON())).to.not.contain(created.token);

        const listed = await request(app).get(`/orgs/${orgId}/access-tokens`).set("Authorization", `Bearer ${jwt}`).expect(200);
        expect((listed.body as UserAccessToken[]).map((token) => token.name)).to.deep.equal(["laptop git"]);
        expect(JSON.stringify(listed.body)).to.not.contain(created.token);
    });

    it("validates the name and expiry", async () => {
        await create({}).expect(400);
        await create({ name: "x", expiresInDays: 0 }).expect(400);
        await create({ name: "x", expiresInDays: 366 }).expect(400);
        await create({ name: "x", expiresInDays: 1.5 }).expect(400);
    });

    it("finds a token's user only in its organization and while it is unexpired", async () => {
        const created = (await create({ name: "git" }).expect(201)).body as UserAccessTokenCreated;
        expect(await UserAccessTokenHelper.findUser(created.token, orgId)).to.equal(userId);
        expect(await UserAccessTokenHelper.findUser(created.token, randomUUID())).to.equal(undefined);
        expect(await UserAccessTokenHelper.findUser(created.token.replace("wfpat_", ""), orgId)).to.equal(undefined);
        await UserAccessTokenDb.update({ expiresAt: new Date(Date.now() - 1000) }, { where: { id: created.id } });
        expect(await UserAccessTokenHelper.findUser(created.token, orgId)).to.equal(undefined);
    });

    it("lets each person see and revoke only their own tokens", async () => {
        const created = (await create({ name: "git" }).expect(201)).body as UserAccessTokenCreated;
        const otherId = randomUUID();
        await UserDb.create({ id: otherId, username: "other", email: "other@example.com", firstName: "o", lastName: "u" });
        await OrgUserRelationDb.create({ orgId, userId: otherId, role: "admin" });
        const other = await createJwt({ subject: otherId });
        await request(app).delete(`/orgs/${orgId}/access-tokens/${created.id}`).set("Authorization", `Bearer ${other}`).expect(404);
        const listed = await request(app).get(`/orgs/${orgId}/access-tokens`).set("Authorization", `Bearer ${other}`).expect(200);
        expect(listed.body).to.deep.equal([]);

        const deleted = await request(app).delete(`/orgs/${orgId}/access-tokens/${created.id}`).set("Authorization", `Bearer ${jwt}`).expect(200);
        expect(deleted.body).to.deep.equal({ id: created.id, deleted: true });
        expect(await UserAccessTokenHelper.findUser(created.token, orgId)).to.equal(undefined);
    });

    it("refuses tokens in an organization the person isn't in", async () => {
        const otherOrg = randomUUID();
        await createOrg(otherOrg);
        await create({ name: "git" }, jwt, otherOrg).expect(404);
    });
});
