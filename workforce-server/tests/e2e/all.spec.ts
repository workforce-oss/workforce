import { expect } from "chai";
import { createHash, randomBytes } from "crypto";
import fs from "fs";
import yaml from "js-yaml";
import path from "path";
import { Configuration, CredentialConfig, FlowConfig, UserDb } from "workforce-core";
import { WorkforceUser, WorkforceUserCreateRequest } from "../../../workforce-core/dist/identity/model.js";
import { testCodingAgent } from "./coding_agent.js";
import { testInbox } from "./inbox.js";
import { TestContext } from "./context/TestContext.js";
import { runPersonalWorkflow } from "./personal_workflow.js";
import { buildWorkflow } from "workforce-core/workflow";

describe("Flows", () => {
    const context = new TestContext();
    let jwt: string;
    let orgId: string;
    let adminJwt: string;

    const getJson = (fileName: string): any => {
        try {
            const buffer = fs.readFileSync(path.join(context.__dirname, fileName), "utf-8");
            const yamlString = buffer.toString();
            // convert yaml to json
            return yaml.load(yamlString);
        } catch (e) {
            console.error(e);
            throw e;
        }
    }


    const setOrgId = async () => {
        const jwtParts = jwt.split(".");
        expect(jwtParts).to.have.lengthOf(3);
        const jwtPayload = JSON.parse(Buffer.from(jwtParts[1], "base64").toString());
        expect(jwtPayload).to.have.property("sub");
        const userId = jwtPayload.sub;

        console.log(`User ID: ${userId}`);
        console.log(`Fetching user: ${userId}`);
        
        const userApiResponse = await fetch(`${Configuration.BaseUrl}/users/${userId}`, {
            method: "GET",
            headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${jwt}`,
            },
        });

        expect(userApiResponse.status).to.equal(200);

        const user = await userApiResponse.json() as WorkforceUser;
        expect(user.relations).to.have.lengthOf(1);
        expect(user.relations![0].role).to.equal("admin");
        
        orgId = user.relations![0].orgId;
    }


    const addUsers = async (fileName: string) => {
        const userJson = getJson(`../configs/${fileName}`) as any;

        // create users
        for (const user of userJson.users as WorkforceUserCreateRequest[]) {
            console.log(`Creating user: ${user.username}`);
            const userResponse = await fetch(`${Configuration.BaseUrl}/users`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${adminJwt}`,
                },
                body: JSON.stringify(user),
            });
            expect(userResponse.status).to.equal(201);

            const userData = await userResponse.json();
            expect(userData).to.have.property("id");

            jwt = await context.createJwt({
                payload: {},
                issuer: Configuration.OAuth2IssuerUri,
                subject: userData.id,
                audience: Configuration.OAuth2Audience,
            })
        }
    }

    const addCredentials = async (fileName: string) => {
        const credentialJson = getJson(`../configs/${fileName}`) as any;
        // create credentials
        for (const credential of credentialJson.credentials as CredentialConfig[]) {
            const credentialResponse = await fetch(`${Configuration.BaseUrl}/orgs/${orgId}/credentials`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${jwt}`,
                },
                body: JSON.stringify(credential),
            });
            expect(credentialResponse.status).to.equal(201);
        }
    }

    const addSkills = async (fileName: string) => {
        const skillsJson = getJson(`../configs/${fileName}`) as any;
        // create skills
        for (const skill of skillsJson.skills) {
            const skillResponse = await fetch(`${Configuration.BaseUrl}/orgs/${orgId}/skills`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${jwt}`,
                },
                body: JSON.stringify(skill),
            });
            expect(skillResponse.status).to.equal(201);
        }
    }

    const addWorkers = async (fileName: string) => {
        const workersJson = getJson(`../configs/${fileName}`) as any;
        // create workers
        for (const worker of workersJson.workers) {
            const workerResponse = await fetch(`${Configuration.BaseUrl}/orgs/${orgId}/workers`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${jwt}`,
                },
                body: JSON.stringify(worker),
            });
            expect(workerResponse.status).to.equal(201);
        }
    }

    

    before(async () => {
        await context.init().catch((e) => {
            console.error(`Error starting Workforce Server: ${JSON.stringify(e)}`);
            throw e;
        });

        const adminUser = await UserDb.findOne({
            where: {
                username: "admin",
            },
        });
        if (!adminUser) {
            throw new Error("Admin user not found");
        }
        adminJwt = await context.createJwt({
            payload: {},
            issuer: Configuration.OAuth2IssuerUri,
            subject: adminUser.id,
            audience: Configuration.OAuth2Audience,
        });

    });

    before(async () => {
        // Create a private organization for this suite.

        // create users
        await addUsers("users.yaml");
        // set org id
        await setOrgId();
      
        // create credentials
        await addCredentials("test-credentials.yaml");

        // create skills
        await addSkills("skills.yaml");

        // create workers
        await addWorkers("workers.yaml");
    });

    it("keeps a failed local sign-in on the login page and resumes the original Excelsior link on retry", async () => {
        const issuer = Configuration.OAuth2IssuerUri;
        // The issuer must be stable whichever loopback name the client used.
        const alias = new URL(issuer);
        alias.hostname = alias.hostname === "localhost" ? "127.0.0.1" : "localhost";
        const discovery = await fetch(`${alias.href}/.well-known/openid-configuration`);
        expect((await discovery.json()).issuer).to.equal(issuer);

        const redirect = `${Configuration.BaseUrl}/excelsior/?view=coding&from=inbox#sessions`;
        const state = `test+${randomBytes(16).toString("hex")}`;
        const verifier = randomBytes(32).toString("base64url");
        const params = new URLSearchParams({
            client_id: "workforce-ui",
            redirect_uri: redirect,
            state,
            response_type: "code",
            scope: "openid",
            code_challenge_method: "S256",
            code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        });
        const authorize = await fetch(`${issuer}/authorize?${params.toString()}`, { redirect: "manual" });
        expect(authorize.status).to.equal(302);
        const page = new URL(authorize.headers.get("location")!);
        expect(page.searchParams.get("redirect_uri")).to.equal(redirect);
        expect(page.searchParams.get("state")).to.equal(state);

        const login = (password: string) => fetch(`${issuer}/login`, {
            method: "POST",
            redirect: "manual",
            body: new URLSearchParams({ login_view: "excelsior", state, username: Configuration.AdminUsername, password }),
        });
        const retry = await login("wrong-password");
        expect(retry.status).to.equal(303);
        const retryPage = new URL(retry.headers.get("location")!);
        expect(retryPage.origin + retryPage.pathname).to.equal(page.origin + page.pathname);
        expect(retryPage.searchParams.get("error")).to.equal("credentials");
        expect(retryPage.searchParams.get("state")).to.equal(state);

        const success = await login(Configuration.AdminPassword);
        expect(success.status).to.equal(302);
        const callback = new URL(success.headers.get("location")!);
        expect(callback.searchParams.get("state")).to.equal(state);
        const code = callback.searchParams.get("code")!;
        callback.searchParams.delete("state");
        callback.searchParams.delete("code");
        expect(callback.href).to.equal(redirect);

        const exchange = await fetch(`${alias.href}/token`, {
            method: "POST",
            body: new URLSearchParams({ grant_type: "authorization_code", client_id: "workforce-ui", code_verifier: verifier, redirect_uri: redirect, code }),
        });
        expect(exchange.status).to.equal(200);
        const { access_token } = await exchange.json();
        const orgs = await fetch(`${Configuration.BaseUrl}/orgs`, { headers: { Authorization: `Bearer ${access_token}` } });
        expect(orgs.status).to.equal(200);
    });

    it("preserves a generated workflow through creation, designer save and named export", async () => {
        const draft = buildWorkflow({
            name: "Release notes",
            description: "Summarize a release",
            steps: [
                { name: "Extract changes", instruction: "List the changes." },
                { name: "Write brief", instruction: "Write a concise brief." },
            ],
        });
        const url = `${Configuration.BaseUrl}/orgs/${orgId}/flows`;
        const headers = { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
        const created = await fetch(url, { method: "POST", headers, body: JSON.stringify(draft) });
        expect(created.status).to.equal(201);
        const stored = await created.json() as FlowConfig;
        const updated = await fetch(`${url}/${stored.id}`, { method: "PUT", headers, body: JSON.stringify(stored) });
        expect(updated.status).to.equal(200);
        const exported = await fetch(`${url}/${stored.id}?replaceIdsWithNames=true`, { headers });
        expect(exported.status).to.equal(200);

        const flow = await exported.json() as FlowConfig;
        const coordinator = flow.tasks!.find((task) => task.name === "Coordinate workflow")!;
        expect(coordinator.triggers).to.deep.equal(["Workflow chat"]);
        expect(coordinator.outputs).to.deep.equal(["Workflow chat"]);
        expect(coordinator.subtasks?.map((subtask) => subtask.name)).to.deep.equal(["Extract changes", "Write brief"]);
        for (const step of flow.tasks!.filter((task) => task !== coordinator)) {
            expect(step.inputs).to.deep.equal({ brief: coordinator.name });
        }
    });

    it("runs a subscription-backed coordinator and child through authenticated chat", async () => {
        await runPersonalWorkflow(orgId, jwt, adminJwt);
    }).timeout(45000);

    it("delivers inbox messages, isolates private form values and completes coding runs", async () => {
        await testInbox(orgId, jwt, adminJwt);
    }).timeout(30000);

    it("pairs a private coding agent and proxies an interactive terminal", async () => {
        await testCodingAgent(orgId, jwt, adminJwt);
    }).timeout(45000);

    it("Should exercise Excelsior", async () => {

        const documentRepositoryJson = getJson("../configs/document-repositories.yaml");
        // create document repositories
        for (const documentRepository of documentRepositoryJson.documentRepositories) {
            const documentRepositoryResponse = await fetch(`${Configuration.BaseUrl}/orgs/${orgId}/document-repositories`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${jwt}`,
                },
                body: JSON.stringify(documentRepository),
            });
            expect(documentRepositoryResponse.status).to.equal(201);
        }


        const flowJson = getJson("../configs/Excelsior.yaml");
        // create flow
        const response = await fetch(`${Configuration.BaseUrl}/orgs/${orgId}/flows`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${jwt}`,
            },
            body: JSON.stringify(flowJson),
        });

        expect(response.status).to.equal(201);

    }).timeout(10000);
});
