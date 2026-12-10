import { expect } from "chai";
import { execFileSync } from "child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { RegistrationFile } from "../src/registration.js";
import { AgentService } from "../src/service.js";

const environment = { node: "/opt/node/bin/node", script: "/opt/node/bin/workforce-agent", path: "/opt/node/bin:/usr/bin", home: "/Users/me" };

describe("AgentService", () => {
    it("runs the default registration as dev.workforce.agent under launchd", () => {
        const service = AgentService.define("launchd", RegistrationFile.path(), environment);
        expect(service.name).to.equal("dev.workforce.agent");
        expect(service.file).to.equal("/Users/me/Library/LaunchAgents/dev.workforce.agent.plist");
        expect(service.contents).to.contain(`<string>${RegistrationFile.path()}</string>`);
        expect(service.contents).to.contain("<string>/opt/node/bin:/usr/bin</string>");
        expect(service.contents).to.contain("<key>KeepAlive</key>\n    <true/>");
        expect(service.log).to.match(/logs\/agent\.log$/);
        if (process.platform === "darwin") {
            execFileSync("plutil", ["-lint", "-"], { input: service.contents });
        }
    });

    it("names another registration's service after its path, and escapes it", () => {
        const one = AgentService.define("launchd", "/tmp/a & b/agent.json", environment);
        const two = AgentService.define("launchd", "/tmp/other/agent.json", environment);
        expect(one.name).to.match(/^dev\.workforce\.agent-[0-9a-f]{8}$/);
        expect(one.name).to.not.equal(two.name);
        expect(one.contents).to.contain("/tmp/a &amp; b/agent.json");
        expect(one.log).to.equal(`/tmp/a & b/logs/agent${one.name.slice("dev.workforce.agent".length)}.log`);
    });

    it("writes a systemd user unit that restarts the agent", () => {
        const service = AgentService.define("systemd", RegistrationFile.path(), environment);
        expect(service.file).to.equal("/Users/me/.config/systemd/user/workforce-agent.service");
        expect(service.contents).to.contain(`ExecStart="/opt/node/bin/node" "/opt/node/bin/workforce-agent" "start" "--config" "${RegistrationFile.path()}"`);
        expect(service.contents).to.contain("Restart=always");
        expect(service.contents).to.contain("WantedBy=default.target");
    });

    describe("lifecycle", () => {
        let home: string;
        let config: string;
        let calls: string[][];

        beforeEach(async () => {
            home = await mkdtemp(join(tmpdir(), "workforce-agent-service-"));
            config = join(home, "agent.json");
            calls = [];
            await writeFile(config, JSON.stringify({ server: "http://127.0.0.1:8085/workforce-api", workspace: home, id: "agent", token: "device-token", repositories: [] }), { mode: 0o600 });
        });

        afterEach(async () => {
            await rm(home, { recursive: true, force: true });
        });

        const service = (output = "") => new AgentService({
            platform: "launchd",
            home,
            execute: async (file, args) => {
                calls.push([file, ...args]);
                return output;
            },
        });

        it("installs, restarts and removes a launchd agent", async () => {
            const installed = await service().install(config);
            expect((await stat(installed.file)).isFile()).to.equal(true);
            expect(await readFile(installed.file, "utf8")).to.not.contain("device-token");
            expect(calls).to.deep.equal([["launchctl", "bootstrap", `gui/${process.getuid!()}`, installed.file]]);

            calls = [];
            await service().restart(config);
            expect(calls).to.deep.equal([["launchctl", "kickstart", "-k", `gui/${process.getuid!()}/${installed.name}`]]);

            expect(await service("\tstate = running\n\tpid = 4242\n").status(config)).to.equal("running (pid 4242)");

            calls = [];
            await service().uninstall(config);
            expect(calls[0]).to.deep.equal(["launchctl", "bootout", `gui/${process.getuid!()}/${installed.name}`]);
            expect(await service().status(config)).to.equal("not installed");
        });

        it("reinstalls over an installed service, and won't restart one that isn't", async () => {
            const error = await service().restart(config).then(() => undefined, (e: Error) => e);
            expect(error?.message).to.contain("service install");
            await service().install(config);
            calls = [];
            await service().install(config);
            expect(calls.map((call) => call[1])).to.deep.equal(["bootout", "bootstrap"]);
        });

        it("refuses to install without a registration", async () => {
            const error = await service().install(join(home, "missing.json")).then(() => undefined, (e: Error) => e);
            expect(error).to.not.equal(undefined);
            expect(calls).to.deep.equal([]);
        });
    });
});
