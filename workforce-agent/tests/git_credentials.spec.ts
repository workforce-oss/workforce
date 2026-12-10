import { expect } from "chai";
import { execFileSync } from "child_process";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { addRepository } from "../src/commands/repo.js";
import { GitCredentials } from "../src/git_credentials.js";
import { createCheckout } from "./helpers/fixtures.js";

const server = "http://127.0.0.1:8085/workforce-api";

describe("GitCredentials", () => {
    it("gives the device token only to the Workforce server", () => {
        expect(GitCredentials.answer("protocol=http\nhost=127.0.0.1:8085\npath=git/org/app.git\n", server, "device-token"))
            .to.equal("username=workforce-agent\npassword=device-token\n");
        expect(GitCredentials.answer("protocol=https\nhost=github.com\n", server, "device-token")).to.equal("");
        expect(GitCredentials.answer("protocol=http\nhost=127.0.0.1:9999\n", server, "device-token")).to.equal("");
        expect(GitCredentials.answer("protocol=https\nhost=127.0.0.1:8085\n", server, "device-token")).to.equal("");
    });

    it("recognizes the server's repositories by origin", () => {
        expect(GitCredentials.isWorkforceUrl(`${server}/git/org/app.git`, server)).to.equal(true);
        expect(GitCredentials.isWorkforceUrl("http://127.0.0.1:8086/workforce-api/git/org/app.git", server)).to.equal(false);
        expect(GitCredentials.isWorkforceUrl("git@github.com:acme/app.git", server)).to.equal(false);
    });

    it("makes itself the only helper for the server when a Workforce checkout is added", async () => {
        const checkout = await createCheckout();
        const dir = await mkdtemp(join(tmpdir(), "workforce-agent-credentials-"));
        const config = join(dir, "config.json");
        const log = console.log;
        console.log = () => undefined;
        try {
            await writeFile(config, JSON.stringify({ server, workspace: dir, id: "agent", token: "device-token", repositories: [] }), { mode: 0o600 });
            checkout.git("remote", "add", "origin", `${server}/git/0b7d5b1e-1c2d-4e5f-8a9b-0c1d2e3f4a5b/app.git`);
            await addRepository(checkout.workspace, { config });
            const helpers = execFileSync("git", ["-C", checkout.workspace, "config", "--get-all", "credential.http://127.0.0.1:8085.helper"], { encoding: "utf8" }).split("\n");
            expect(helpers[0]).to.equal("");
            expect(helpers[1]).to.contain("credential").and.contain(config);
            expect(execFileSync("git", ["-C", checkout.workspace, "config", "--list"], { encoding: "utf8" })).to.not.contain("device-token");
        } finally {
            console.log = log;
            await checkout.remove();
            await rm(dir, { recursive: true, force: true });
        }
    });
});
