import { expect } from "chai";
import { readFile, writeFile } from "fs/promises";
import { join } from "path";
import { CodingRunStage } from "workforce-core/model";
import { VerifiedJob, VerifiedJobOptions, VerifiedOutcome } from "../src/verified_job.js";
import { createCheckout } from "./helpers/fixtures.js";

async function rejection(promise: Promise<unknown>): Promise<Error> {
    try {
        await promise;
    } catch (error) {
        return error as Error;
    }
    throw new Error("Expected a rejection");
}

describe("VerifiedJob", () => {
    let checkout: Awaited<ReturnType<typeof createCheckout>>;
    let options: VerifiedJobOptions;

    beforeEach(async () => {
        checkout = await createCheckout();
        options = {
            workspace: checkout.workspace,
            id: "test-task",
            profile: {
                branch: "v2",
                command: [process.execPath, "-e", "if(require('fs').readFileSync('change','utf8')!=='task') process.exit(1)"],
            },
            report: () => undefined,
            phase: () => undefined,
            prepare: () => undefined,
            code: async (cwd) => {
                await writeFile(join(cwd, "change"), "task");
                return "Implement change";
            },
        };
    });

    afterEach(async () => {
        await checkout.remove();
    });

    it("builds in the registered checkout and advances the branch to the verified tree once", async () => {
        const { git } = checkout;
        const base = git("rev-parse", "HEAD");
        const phases: CodingRunStage[] = [];
        let prepared: VerifiedOutcome | undefined;
        const { receipt } = await VerifiedJob.run({
            ...options,
            phase: (stage) => phases.push(stage),
            prepare: (outcome) => {
                prepared = outcome;
            },
        });
        expect(phases).to.deep.equal(["building", "committing"]);
        expect(receipt.base).to.equal(base);
        expect(receipt.files).to.deep.equal(["change"]);
        expect(receipt.commit).to.equal(git("rev-parse", "HEAD"));
        expect(prepared?.receipt).to.deep.equal(receipt);
        expect(await VerifiedJob.containsCommit(checkout.workspace, receipt)).to.equal(true);
        expect(git("log", "-1", "--format=%B")).to.match(/Workforce-Task: test-task/);
        expect(git("status", "--porcelain")).to.equal("");
    });

    it("keeps failed build edits staged for repair without advancing the branch", async () => {
        const { git } = checkout;
        const base = git("rev-parse", "HEAD");
        options.profile.command = [process.execPath, "-e", "process.exit(12)"];
        expect((await rejection(VerifiedJob.run(options))).message).to.match(/failed \(12\)/);
        expect(git("rev-parse", "HEAD")).to.equal(base);
        expect(git("diff", "--cached", "--name-only")).to.equal("change");
        expect((await rejection(VerifiedJob.run(options))).message).to.match(/uncommitted changes/);
    });

    it("refuses overlapping jobs and retains concurrent IDE edits", async () => {
        const { git, workspace } = checkout;
        const base = git("rev-parse", "HEAD");
        let candidate = "";
        const error = await rejection(VerifiedJob.run({
            ...options,
            code: async (cwd) => {
                candidate = cwd;
                expect((await rejection(VerifiedJob.run(options))).message).to.match(/checkout lock/);
                await writeFile(join(workspace, "change"), "IDE");
                return options.code(cwd);
            },
        }));
        expect(error.message).to.match(/uncommitted changes/);
        expect(error.message).to.contain(candidate);
        expect(await readFile(join(workspace, "change"), "utf8")).to.equal("IDE");
        expect(await readFile(join(candidate, "change"), "utf8")).to.equal("task");
        expect(git("rev-parse", "HEAD")).to.equal(base);
        git("worktree", "remove", "--force", candidate);
    });

    it("excludes build-time source edits from commits", async () => {
        const { git } = checkout;
        const base = git("rev-parse", "HEAD");
        options.profile.command = [process.execPath, "-e", "require('fs').appendFileSync('change','manual edit')"];
        expect((await rejection(VerifiedJob.run(options))).message).to.match(/changed during verification/);
        expect(git("rev-parse", "HEAD")).to.equal(base);
    });

    it("refuses a run that produced no changes", async () => {
        const error = await rejection(VerifiedJob.run({
            ...options,
            code: async () => "Nothing to do",
        }));
        expect(error.message).to.match(/no source changes/);
    });

    it("rejects a local command that is not an argument array", async () => {
        const error = await rejection(VerifiedJob.localCommand("npm run build", checkout.workspace, undefined, undefined, () => undefined));
        expect(error.message).to.match(/array of arguments/);
    });
});
