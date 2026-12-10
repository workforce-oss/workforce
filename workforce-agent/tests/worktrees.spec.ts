import { expect } from "chai";
import { execFileSync } from "child_process";
import { randomUUID } from "crypto";
import { existsSync } from "fs";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { setTimeout as delay } from "timers/promises";
import { CodingAgentWorkspaceEvent } from "workforce-core/model";
import { IdentifiedCheckout } from "../src/repositories.js";
import { WorkspaceCommand, Worktrees } from "../src/worktrees.js";
import { createCheckout } from "./helpers/fixtures.js";

const repository = "example.invalid/acme/app";

describe("Worktrees", function () {
    // Each test runs real Git commands.
    this.timeout(20_000);
    let dir: string;
    let origin: string;
    let checkout: Awaited<ReturnType<typeof createCheckout>>;
    let checkouts: IdentifiedCheckout[];
    let events: CodingAgentWorkspaceEvent[];
    let worktrees: Worktrees;

    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

    // Sends a command and waits for its answer.
    const send = async (command: Record<string, unknown>): Promise<CodingAgentWorkspaceEvent> => {
        const requestId = randomUUID();
        const before = events.length;
        worktrees.handle({ ...command, requestId } as unknown as WorkspaceCommand);
        for (let i = 0; i < 400 && events.length === before; i++) {
            await delay(25);
        }
        const event = events[before];
        expect(event, "the machine answered").to.not.equal(undefined);
        expect(event.requestId).to.equal(requestId);
        return event;
    };
    const open = (workspaceId: string, repo = repository) => send({ type: "workspace-open", workspaceId, repository: repo, baseBranch: "v2" });

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), "workforce-agent-worktrees-"));
        origin = join(dir, "origin.git");
        execFileSync("git", ["init", "-q", "--bare", origin]);
        checkout = await createCheckout();
        checkout.git("remote", "add", "origin", origin);
        checkout.git("push", "-q", "origin", "v2");
        checkout.git("config", "user.name", "Local test");
        checkouts = [{ path: checkout.workspace, repository, buildProfiles: {
            pass: { branch: "v2", command: ["node", "-e", "process.exit(0)"] },
            fail: { branch: "v2", command: ["node", "-e", "console.log('tests failed'); process.exit(3)"] },
        } }];
        events = [];
        worktrees = new Worktrees({ root: join(dir, "worktrees"), checkouts: () => checkouts, send: (event) => events.push(event), log: () => undefined });
    });

    afterEach(async () => {
        await checkout.remove();
        await rm(dir, { recursive: true, force: true });
    });

    it("makes a detached worktree at the base branch, once", async () => {
        const id = randomUUID();
        const opened = await open(id);
        expect(opened.type).to.equal("workspace-opened");
        const path = (opened as Extract<CodingAgentWorkspaceEvent, { type: "workspace-opened" }>).path;
        expect(path).to.equal(join(dir, "worktrees", id));
        expect((opened as { commit: string }).commit).to.equal(git(origin, "rev-parse", "v2"));
        expect(git(path, "rev-parse", "--abbrev-ref", "HEAD")).to.equal("HEAD");
        expect(worktrees.held()).to.deep.equal([id]);
        expect(worktrees.path(id)).to.equal(path);
        expect((await open(id)).type).to.equal("workspace-opened");
    });

    it("fails for a repository this machine has no checkout of", async () => {
        const failed = await open(randomUUID(), "example.invalid/acme/other");
        expect(failed).to.include({ type: "workspace-failed" });
        expect((failed as { message: string }).message).to.contain("no checkout of example.invalid/acme/other");
    });

    it("commits and pushes to a new branch, then to the same branch", async () => {
        const id = randomUUID();
        await open(id);
        const path = worktrees.path(id)!;
        await writeFile(join(path, "change.txt"), "one\n");
        const pushed = await send({ type: "workspace-push", workspaceId: id, branch: "fix", existing: false, message: "First change", buildProfile: "pass" });
        expect(pushed).to.include({ type: "workspace-pushed", branch: "fix", build: "node -e process.exit(0)" });
        expect(git(origin, "rev-parse", "fix")).to.equal((pushed as { commit: string }).commit);
        expect(git(origin, "log", "-1", "--format=%s", "fix")).to.equal("First change");

        await writeFile(join(path, "change.txt"), "two\n");
        const again = await send({ type: "workspace-push", workspaceId: id, branch: "fix", existing: true, message: "Second change" });
        expect(again).to.include({ branch: "fix" });
        expect(git(origin, "rev-list", "--count", "v2..fix")).to.equal("2");
    });

    it("adds a suffix to a new branch that already exists on origin", async () => {
        checkout.git("push", "-q", "origin", "v2:fix");
        const id = randomUUID();
        await open(id);
        await writeFile(join(worktrees.path(id)!, "change.txt"), "x\n");
        const pushed = await send({ type: "workspace-push", workspaceId: id, branch: "fix", existing: false, message: "Change" });
        expect((pushed as { branch: string }).branch).to.match(/^fix-\d{13}$/);
        expect(git(origin, "rev-parse", "fix")).to.equal(git(origin, "rev-parse", "v2"));
    });

    it("pushes nothing when there's nothing new, or when the build fails", async () => {
        const id = randomUUID();
        await open(id);
        const nothing = await send({ type: "workspace-push", workspaceId: id, branch: "fix", existing: false, message: "Nothing" });
        expect((nothing as { message: string }).message).to.contain("nothing to push");
        await writeFile(join(worktrees.path(id)!, "change.txt"), "x\n");
        const failed = await send({ type: "workspace-push", workspaceId: id, branch: "fix", existing: false, message: "Change", buildProfile: "fail" });
        expect((failed as { message: string }).message).to.contain("The build failed").and.contain("tests failed");
        const missing = await send({ type: "workspace-push", workspaceId: id, branch: "fix", existing: false, message: "Change", buildProfile: "missing" });
        expect((missing as { message: string }).message).to.contain("no build profile named missing");
        expect(git(origin, "branch", "--list", "fix")).to.equal("");
    });

    it("checks out an existing branch, but not over uncommitted changes", async () => {
        checkout.git("checkout", "-q", "-b", "feature");
        await writeFile(join(checkout.workspace, "feature.txt"), "feature\n");
        checkout.git("add", "feature.txt");
        checkout.git("commit", "-qm", "feature");
        checkout.git("push", "-q", "origin", "feature");
        const id = randomUUID();
        await open(id);
        const path = worktrees.path(id)!;
        await writeFile(join(path, "dirty.txt"), "x\n");
        expect((await send({ type: "workspace-checkout", workspaceId: id, branch: "feature" })).type).to.equal("workspace-failed");
        await rm(join(path, "dirty.txt"));
        const checkedOut = await send({ type: "workspace-checkout", workspaceId: id, branch: "feature" });
        expect(checkedOut).to.include({ type: "workspace-checked-out", branch: "feature", commit: git(origin, "rev-parse", "feature") });
        expect(existsSync(join(path, "feature.txt"))).to.equal(true);
        expect((await send({ type: "workspace-checkout", workspaceId: id, branch: "missing" })).type).to.equal("workspace-failed");
    });

    it("removes a worktree, keeping unpushed work on a local branch", async () => {
        const clean = randomUUID();
        await open(clean);
        expect(await send({ type: "workspace-close", workspaceId: clean })).to.deep.include({ type: "workspace-closed" });
        expect(events.at(-1)).to.not.have.property("keptBranch");
        expect(existsSync(join(dir, "worktrees", clean))).to.equal(false);

        const dirty = randomUUID();
        await open(dirty);
        await writeFile(join(worktrees.path(dirty)!, "unpushed.txt"), "keep me\n");
        const closed = await send({ type: "workspace-close", workspaceId: dirty });
        expect(closed).to.include({ type: "workspace-closed", keptBranch: `workforce/${dirty}` });
        expect(git(checkout.workspace, "show", `workforce/${dirty}:unpushed.txt`)).to.equal("keep me");
        expect(worktrees.held()).to.deep.equal([]);
        expect(git(checkout.workspace, "worktree", "list")).to.not.contain(dirty);

        // Closing what isn't there is fine.
        expect((await send({ type: "workspace-close", workspaceId: randomUUID() })).type).to.equal("workspace-closed");
    });
});
