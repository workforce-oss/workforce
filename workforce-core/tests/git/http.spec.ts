import { expect } from "chai";
import { execFile } from "child_process";
import { randomUUID } from "crypto";
import express from "express";
import { mkdtemp, rm } from "fs/promises";
import { Server } from "http";
import { AddressInfo } from "net";
import { tmpdir } from "os";
import { join } from "path";
import { Subscription } from "rxjs";
import { Sequelize } from "sequelize-typescript";
import request from "supertest";
import { promisify } from "util";
import { CodingAgentDb } from "../../src/coding_agent/db.coding_agent.js";
import { CodingAgentHelper } from "../../src/coding_agent/helper.js";
import { GitBroker } from "../../src/git/broker.js";
import { GitRepositoryDb } from "../../src/git/db.git_repository.js";
import { GitHttpRouter } from "../../src/git/http.js";
import { GitPushEvent } from "../../src/git/model.js";
import { GitStorage } from "../../src/git/storage.js";
import { UserAccessTokenHelper } from "../../src/identity/access_token_helper.js";
import { UserAccessTokenDb } from "../../src/identity/db.user_access_token.js";
import { OrgUserRelationDb } from "../../src/identity/db.org_user.js";
import { UserDb } from "../../src/identity/db.user.js";
import { createOrg, createUser, newDb } from "../helpers/db.js";

const execute = promisify(execFile);

describe("Git over HTTP", function () {
    // Each test runs real Git commands.
    this.timeout(20_000);
    const app = express();
    let server: Server;
    let baseUrl: string;
    let sequelize: Sequelize;
    let root: string;
    let work: string;
    let orgId: string;
    let repository: GitRepositoryDb;
    let developerToken: string;
    let reporterToken: string;
    let pushes: GitPushEvent[];
    let subscription: Subscription;

    const token = async (userId: string, org = orgId): Promise<string> => {
        const value = `${UserAccessTokenHelper.prefix}${randomUUID()}`;
        await UserAccessTokenDb.create({ orgId: org, userId, name: "git", tokenDigest: UserAccessTokenHelper.digest(value), expiresAt: new Date(Date.now() + 60_000) });
        return value;
    };

    const user = async (role: string): Promise<string> => {
        const id = randomUUID();
        await UserDb.create({ id, username: `${role}-${id}`, email: `${id}@example.com`, firstName: role, lastName: "u" });
        await OrgUserRelationDb.create({ orgId, userId: id, role });
        return id;
    };

    // Runs git with only the given credential: no helpers, no prompts.
    const git = async (cwd: string, credential: string | undefined, ...args: string[]): Promise<string> => {
        const header = credential ? ["-c", `http.extraHeader=Authorization: Basic ${Buffer.from(`git:${credential}`).toString("base64")}`] : [];
        const { stdout } = await execute("git", ["-c", "credential.helper=", ...header, ...args], {
            cwd,
            env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        });
        return stdout.trim();
    };

    const fails = async (promise: Promise<unknown>): Promise<string> => {
        const error = await promise.then(() => undefined, (e: Error & { stderr?: string }) => e);
        expect(error, "expected the git command to fail").to.not.equal(undefined);
        return `${error!.message}\n${error!.stderr ?? ""}`;
    };

    const url = (name = repository.name, org = orgId) => `${baseUrl}/git/${org}/${name}.git`;

    // A local checkout with one commit on main.
    const checkout = async (): Promise<string> => {
        const directory = await mkdtemp(join(work, "checkout-"));
        await execute("git", ["init", "-q", "-b", "main"], { cwd: directory });
        await execute("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-q", "--allow-empty", "-m", "first"], { cwd: directory });
        return directory;
    };

    before(async () => {
        sequelize = newDb();
        root = await mkdtemp(join(tmpdir(), "workforce-git-http-"));
        work = await mkdtemp(join(tmpdir(), "workforce-git-work-"));
        process.env.GIT_REPOSITORIES_PATH = root;
        app.use("/git", GitHttpRouter);
        server = app.listen(0, "127.0.0.1");
        await new Promise((resolve) => server.once("listening", resolve));
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        subscription = (await GitBroker.pushes("in-memory")).subscribe((event) => pushes.push(event));
    });

    beforeEach(async () => {
        await sequelize.sync({ force: true });
        pushes = [];
        orgId = randomUUID();
        await createOrg(orgId);
        await createUser(randomUUID(), orgId);
        repository = await GitRepositoryDb.create({ orgId, name: "app", defaultBranch: "main" });
        await GitStorage.create(repository);
        developerToken = await token(await user("developer"));
        reporterToken = await token(await user("reporter"));
    });

    after(async () => {
        subscription.unsubscribe();
        delete process.env.GIT_REPOSITORIES_PATH;
        server.close();
        await sequelize.close();
        await rm(root, { recursive: true, force: true });
        await rm(work, { recursive: true, force: true });
    });

    it("asks Git clients to sign in", async () => {
        const response = await request(app).get(`/git/${orgId}/app.git/info/refs?service=git-upload-pack`).expect(401);
        expect(response.headers["www-authenticate"]).to.match(/^Basic realm="Workforce"/);
        await request(app).get(`/git/${orgId}/app.git/info/refs?service=git-upload-pack`).auth("git", "wfpat_wrong").expect(401);
        // Only the smart protocol is served.
        await request(app).get(`/git/${orgId}/app.git/HEAD`).auth("git", developerToken).expect(404);
    });

    it("lets a developer push and anyone in the organization clone, and publishes what the push changed", async () => {
        const local = await checkout();
        const commit = await git(local, undefined, "rev-parse", "HEAD");
        await git(local, developerToken, "push", "-q", url(), "main");
        expect(pushes).to.have.length(1);
        expect(pushes[0]).to.include({ orgId, repositoryId: repository.id });
        expect(pushes[0].updates).to.deep.equal([{ ref: "refs/heads/main", before: undefined, after: commit }]);

        const clone = join(work, `clone-${randomUUID()}`);
        await git(work, reporterToken, "clone", "-q", url(), clone);
        expect(await git(clone, undefined, "rev-parse", "HEAD")).to.equal(commit);
    });

    it("refuses pushes from members who can only read", async () => {
        const local = await checkout();
        const message = await fails(git(local, reporterToken, "push", "-q", url(), "main"));
        expect(message).to.contain("403");
        expect(pushes).to.deep.equal([]);
    });

    it("refuses deleting the default branch and allows deleting others", async () => {
        const local = await checkout();
        await git(local, developerToken, "push", "-q", url(), "main", "main:feature");
        const message = await fails(git(local, developerToken, "push", "-q", url(), ":main"));
        expect(message).to.contain("403");
        expect((await GitStorage.refs(repository)).has("refs/heads/main")).to.equal(true);

        pushes = [];
        await git(local, developerToken, "push", "-q", url(), ":feature");
        expect(pushes).to.have.length(1);
        expect(pushes[0].updates).to.have.length(1);
        expect(pushes[0].updates[0]).to.include({ ref: "refs/heads/feature" });
        expect(pushes[0].updates[0].after).to.equal(undefined);
    });

    it("refuses a push larger than the limit and keeps serving", async () => {
        process.env.GIT_MAX_PUSH_BYTES = "4096";
        try {
            const local = await checkout();
            await execute("sh", ["-c", "head -c 65536 /dev/urandom > big && git add big && git -c user.name=Test -c user.email=test@example.invalid commit -qm big"], { cwd: local });
            await fails(git(local, developerToken, "push", "-q", url(), "main"));
            expect((await GitStorage.refs(repository)).size).to.equal(0);
            expect(pushes).to.deep.equal([]);
        } finally {
            delete process.env.GIT_MAX_PUSH_BYTES;
        }
        const local = await checkout();
        await git(local, developerToken, "push", "-q", url(), "main");
        expect(pushes).to.have.length(1);
    });

    it("accepts a machine's device token for its owner", async () => {
        const ownerId = await user("developer");
        const deviceToken = CodingAgentHelper.newSecret();
        await CodingAgentDb.create({ orgId, userId: ownerId, name: "laptop", secretDigest: CodingAgentHelper.digest(deviceToken) });
        const local = await checkout();
        await git(local, deviceToken, "push", "-q", url(), "main");
        expect(pushes[0].userId).to.equal(ownerId);
    });

    it("hides repositories from other organizations' credentials", async () => {
        const otherOrg = randomUUID();
        await createOrg(otherOrg);
        await request(app).get(`/git/${otherOrg}/app.git/info/refs?service=git-upload-pack`).auth("git", developerToken).expect(401);
        await request(app).get(`/git/${orgId}/missing.git/info/refs?service=git-upload-pack`).auth("git", developerToken).expect(404);
    });
});
