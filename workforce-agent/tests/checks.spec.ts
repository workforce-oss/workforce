import { expect } from "chai";
import { execFileSync } from "child_process";
import { randomUUID } from "crypto";
import { existsSync, readdirSync } from "fs";
import { mkdir, mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { setTimeout as delay } from "timers/promises";
import { CodingAgentCheckEvent } from "workforce-core/model";
import { CheckCommand, Checks } from "../src/checks.js";
import { IdentifiedCheckout } from "../src/repositories.js";
import { createCheckout } from "./helpers/fixtures.js";

const repository = "example.invalid/acme/app";

type Finished = Extract<CodingAgentCheckEvent, { type: "check-finished" }>;

describe("Checks", function () {
    // Each test runs real Git commands.
    this.timeout(20_000);
    let dir: string;
    let origin: string;
    let commit: string;
    let checkout: Awaited<ReturnType<typeof createCheckout>>;
    let checkouts: IdentifiedCheckout[];
    let events: CodingAgentCheckEvent[];
    let checks: Checks;

    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
    const run = (profile: string, fields: Record<string, unknown> = {}): string => {
        const checkRunId = randomUUID();
        checks.handle({ type: "check-run", checkRunId, repository, branch: "v2", commit, trigger: "push", profile, timeoutMs: 60_000, ...fields } as CheckCommand);
        return checkRunId;
    };
    // Waits for a run's result.
    const finished = async (checkRunId: string): Promise<Finished> => {
        for (let i = 0; i < 400; i++) {
            const event = events.find((candidate) => candidate.type === "check-finished" && candidate.checkRunId === checkRunId);
            if (event) {
                return event as Finished;
            }
            await delay(25);
        }
        throw new Error(`Check ${checkRunId} didn't finish`);
    };

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), "workforce-agent-checks-"));
        origin = join(dir, "origin.git");
        execFileSync("git", ["init", "-q", "--bare", origin]);
        checkout = await createCheckout();
        checkout.git("remote", "add", "origin", origin);
        checkout.git("push", "-q", "origin", "v2");
        commit = git(origin, "rev-parse", "v2");
        checkouts = [{ path: checkout.workspace, repository, buildProfiles: {
            pass: { command: ["node", "-e", "console.log(process.env.WORKFORCE_COMMIT, process.env.WORKFORCE_BRANCH, process.env.WORKFORCE_EVENT, process.env.GREETING, require('path').basename(process.cwd()))"], env: { GREETING: "hi" } },
            fail: { command: ["node", "-e", "console.log('tests failed'); process.exit(3)"] },
            loud: { command: ["node", "-e", "for (let i = 0; i < 20000; i++) console.log('line ' + i)"] },
            slow: { command: ["node", "-e", "setTimeout(() => undefined, 30000)"] },
        } }];
        events = [];
        checks = new Checks({ root: join(dir, "checks"), checkouts: () => checkouts, send: (event) => events.push(event), log: () => undefined });
    });

    afterEach(async () => {
        await checkout.remove();
        await rm(dir, { recursive: true, force: true });
    });

    it("runs a profile on the commit in its own worktree, with the run's details, and removes the worktree", async () => {
        const id = run("pass");
        const result = await finished(id);
        expect(events[0]).to.deep.equal({ type: "check-started", checkRunId: id });
        expect(result).to.deep.include({ exitCode: 0 });
        expect(result.error).to.equal(undefined);
        expect(result.output).to.equal(`${commit} v2 push hi ${id}`);
        expect(existsSync(join(dir, "checks", id))).to.equal(false);
        expect(git(checkout.workspace, "worktree", "list")).to.not.contain(id);
        expect(checks.held()).to.deep.equal([]);
    });

    it("reports the exit code of a command that fails", async () => {
        const result = await finished(run("fail"));
        expect(result).to.deep.include({ exitCode: 3, output: "tests failed" });
    });

    it("runs a commit that's no longer the branch's tip", async () => {
        const first = commit;
        checkout.git("commit", "-q", "--allow-empty", "-m", "later");
        checkout.git("push", "-q", "origin", "v2");
        const result = await finished(run("pass", { commit: first }));
        expect(result.output.startsWith(first)).to.equal(true);
    });

    it("keeps only the end of a long output", async () => {
        const result = await finished(run("loud"));
        expect(Buffer.byteLength(result.output)).to.be.at.most(64 * 1024);
        expect(result.output.endsWith("line 19999")).to.equal(true);
    });

    it("says why a run couldn't run", async () => {
        expect((await finished(run("missing"))).error).to.equal(`This machine's checkout of ${repository} has no build profile named missing.`);
        expect((await finished(run("pass", { repository: "example.invalid/acme/other" }))).error).to.equal("This machine has no checkout of example.invalid/acme/other.");
        expect((await finished(run("pass", { commit: "f".repeat(40) }))).error).to.contain("Couldn't fetch");
        expect((await finished(run("slow", { timeoutMs: 200 }))).error).to.contain("ran longer than");
    });

    it("runs one at a time, stops a run it's told to cancel, and drops one cancelled before it started", async () => {
        const slow = run("slow");
        const next = run("pass");
        const dropped = run("pass");
        checks.handle({ type: "check-cancel", checkRunId: dropped });
        expect(checks.held()).to.include.members([slow, next]);
        for (let i = 0; i < 200 && !events.some((event) => event.type === "check-started"); i++) {
            await delay(25);
        }
        // The second waits for the first.
        expect(events.filter((event) => event.type === "check-started")).to.have.length(1);
        checks.handle({ type: "check-cancel", checkRunId: slow });
        expect((await finished(slow)).error).to.equal("Cancelled.");
        expect((await finished(next)).exitCode).to.equal(0);
        await delay(100);
        expect(events.some((event) => "checkRunId" in event && event.checkRunId === dropped)).to.equal(false);
        expect(checks.held()).to.deep.equal([]);
    });

    it("takes a run once", async () => {
        const id = run("pass");
        checks.handle({ type: "check-run", checkRunId: id, repository, branch: "v2", commit, trigger: "push", profile: "pass", timeoutMs: 60_000 });
        await finished(id);
        await delay(100);
        expect(events.filter((event) => event.type === "check-started")).to.have.length(1);
    });

    it("removes worktrees a previous agent left", async () => {
        const left = join(dir, "checks", randomUUID());
        git(checkout.workspace, "worktree", "add", "--quiet", "--detach", left, "v2");
        await mkdir(join(dir, "checks", "not-a-run"), { recursive: true });
        await checks.cleanup();
        expect(readdirSync(join(dir, "checks"))).to.deep.equal(["not-a-run"]);
        expect(git(checkout.workspace, "worktree", "list")).to.not.contain(left);
    });
});
