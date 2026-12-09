import { expect } from "chai";
import { CodingProvider } from "workforce-core/model";
import { CodingTask } from "../src/coding_task.js";
import { installFakeProviders } from "./helpers/fixtures.js";

async function rejection(promise: Promise<unknown>): Promise<Error> {
    try {
        await promise;
    } catch (error) {
        return error as Error;
    }
    throw new Error("Expected a rejection");
}

describe("CodingTask", () => {
    let fake: Awaited<ReturnType<typeof installFakeProviders>>;

    before(async function () {
        if (process.platform === "win32") {
            this.skip();
        }
        fake = await installFakeProviders();
    });

    after(async () => {
        await fake?.restore();
    });

    const providers: CodingProvider[] = ["codex", "claude"];
    for (const provider of providers) {
        it(`runs ${provider} unattended with the prompt on stdin and reports its activity`, async () => {
            const output: string[] = [];
            process.env.WORKFORCE_FAKE_CWD = fake.dir;
            const summary = await CodingTask.run({
                provider,
                workspace: fake.dir,
                prompt: "--a prompt with spaces",
                report: (line) => {
                    if (line) {
                        output.push(line);
                    }
                },
            }).finally(() => {
                delete process.env.WORKFORCE_FAKE_CWD;
            });
            expect(summary).to.equal("--a prompt with spaces");
            expect(output).to.deep.equal(["$ pwd"]);
        });

        it(`passes a valid model to ${provider} and rejects an invalid one`, async () => {
            expect(await CodingTask.run({ provider, workspace: fake.dir, prompt: "select", model: "test-model" })).to.equal("select");
            expect((await rejection(CodingTask.run({ provider, workspace: fake.dir, prompt: "bad", model: "--another-flag" }))).message).to.match(/valid model/);
        });

        it(`reports ${provider} failures and blocked outcomes as errors`, async () => {
            expect((await rejection(CodingTask.run({ provider, workspace: fake.dir, prompt: "fail" }))).message).to.match(/exited/);
            expect((await rejection(CodingTask.run({ provider, workspace: fake.dir, prompt: "blocked" }))).message).to.match(/blocked/);
        });
    }

    it("treats a Claude Code permission denial as a failure", async () => {
        expect((await rejection(CodingTask.run({ provider: "claude", workspace: fake.dir, prompt: "denied" }))).message).to.match(/permission/);
    });
});
