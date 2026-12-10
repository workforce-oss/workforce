import { expect } from "chai";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { HarnessHelper } from "../src/harness.js";

describe("HarnessHelper", () => {
    describe("subscriptionStatus", () => {
        it("says how each subscription runs here, or what to install", async function () {
            if (process.platform === "win32") {
                this.skip();
            }
            const dir = await mkdtemp(join(tmpdir(), "workforce-harness-path-"));
            const path = process.env.PATH;
            try {
                for (const program of ["codex-acp", "agy"]) {
                    await writeFile(join(dir, program), "#!/bin/sh\n", { mode: 0o700 });
                }
                process.env.PATH = dir;
                expect(HarnessHelper.subscriptionStatus()).to.deep.equal([
                    "Claude subscription: not available, install @agentclientprotocol/claude-agent-acp",
                    "ChatGPT subscription: Codex sessions (codex-acp)",
                    "Google subscription: answered turn by turn (agy)",
                ]);
            } finally {
                process.env.PATH = path;
                await rm(dir, { recursive: true, force: true });
            }
        });
    });
});
