import { expect } from "chai";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { addRepository, listRepositories, removeRepository } from "../src/commands/repo.js";
import { RegistrationFile } from "../src/registration.js";
import { Repositories } from "../src/repositories.js";
import { createCheckout } from "./helpers/fixtures.js";

async function rejects(promise: Promise<unknown>, message: string): Promise<void> {
    const error = await promise.then(() => undefined, (e: Error) => e);
    expect(error?.message).to.contain(message);
}

describe("Repositories", () => {
    describe("normalize", () => {
        const cases: [string, string | undefined][] = [
            ["https://github.com/acme/app.git", "github.com/acme/app"],
            ["https://user:token@GitHub.com/acme/app/", "github.com/acme/app"],
            ["git@github.com:acme/app.git", "github.com/acme/app"],
            ["ssh://git@github.com:22/acme/app", "github.com/acme/app"],
            ["github.com/acme/app", "github.com/acme/app"],
            ["https://gitlab.com/group/sub/app.git", "gitlab.com/group/sub/app"],
            ["https://github.com/acme", undefined],
            ["file:///tmp/app", undefined],
            ["/tmp/app", undefined],
            ["https://github.com/acme/../app", undefined],
            ["https://github.com/acme/app?x=1", undefined],
            ["", undefined],
        ];
        for (const [url, expected] of cases) {
            it(`reads ${url || "an empty URL"} as ${expected ?? "nothing"}`, () => {
                expect(Repositories.normalize(url)).to.equal(expected);
            });
        }
    });

    describe("checkouts", () => {
        let checkout: Awaited<ReturnType<typeof createCheckout>>;

        beforeEach(async () => {
            checkout = await createCheckout();
        });

        afterEach(async () => {
            await checkout.remove();
        });

        it("names a checkout by its origin", async () => {
            checkout.git("remote", "add", "origin", "git@github.com:acme/app.git");
            expect(await Repositories.identify(checkout.workspace)).to.equal("github.com/acme/app");
        });

        it("refuses a directory inside a checkout and a checkout without an origin", async () => {
            await rejects(Repositories.identify(checkout.workspace), "no origin remote");
            checkout.git("remote", "add", "origin", "https://github.com/acme/app");
            const inner = join(checkout.workspace, "src");
            await mkdir(inner);
            await rejects(Repositories.identify(inner), "not the root");
        });

        it("skips missing checkouts and second checkouts of a repository, and reports names without paths", async () => {
            checkout.git("remote", "add", "origin", "https://github.com/acme/app");
            const warnings: string[] = [];
            const identified = await Repositories.identifyAll([
                { path: checkout.workspace },
                { path: join(checkout.workspace, "missing") },
                { path: checkout.workspace },
            ], (message) => warnings.push(message));
            expect(identified.map((item) => item.repository)).to.deep.equal(["github.com/acme/app"]);
            expect(warnings).to.have.length(2);
            expect(Repositories.report(identified)).to.deep.equal([{ repository: "github.com/acme/app" }]);
        });
    });

    describe("registration file", () => {
        let dir: string;
        let config: string;
        let checkout: Awaited<ReturnType<typeof createCheckout>>;
        const log = console.log;

        beforeEach(async () => {
            dir = await mkdtemp(join(tmpdir(), "workforce-agent-registration-"));
            config = join(dir, "config.json");
            checkout = await createCheckout();
            checkout.git("remote", "add", "origin", "https://github.com/acme/app");
            console.log = () => undefined;
        });

        afterEach(async () => {
            console.log = log;
            delete process.env.GIT_CONFIG_COUNT;
            delete process.env.GIT_CONFIG_KEY_0;
            delete process.env.GIT_CONFIG_VALUE_0;
            await checkout.remove();
            await rm(dir, { recursive: true, force: true });
        });

        const writeRegistration = async (registration: Record<string, unknown>) => {
            await writeFile(config, JSON.stringify({ server: "http://localhost:8084/workforce-api", workspace: dir, id: "agent", token: "device-token", ...registration }), { mode: 0o600 });
        };

        it("reads a registration from before repositories as its workspace's checkout", async () => {
            await writeRegistration({ workspace: checkout.workspace, buildProfiles: { test: { command: ["npm", "test"] } } });
            const registration = await RegistrationFile.read(config);
            expect(registration.repositories).to.deep.equal([{ path: checkout.workspace }]);
        });

        it("ignores the build profiles of older registrations, and drops them when it next writes", async () => {
            await writeRegistration({ repositories: [{ path: checkout.workspace, buildProfiles: { test: { command: ["npm", "test"] } } }] });
            expect((await RegistrationFile.read(config)).repositories).to.deep.equal([{ path: checkout.workspace }]);
            await RegistrationFile.updateRepositories(config, (repositories) => repositories);
            expect(JSON.parse(await readFile(config, "utf8")).repositories).to.deep.equal([{ path: checkout.workspace }]);
        });

        it("adds, lists and removes checkouts, keeping the credential private", async () => {
            await writeRegistration({ buildProfiles: {} });
            await addRepository(checkout.workspace, { config });
            const path = await realpath(checkout.workspace);
            let registration = await RegistrationFile.read(config);
            expect(registration.repositories).to.deep.equal([{ path }]);
            expect(registration.token).to.equal("device-token");
            expect((await stat(config)).mode & 0o777).to.equal(0o600);
            expect(JSON.parse(await readFile(config, "utf8"))).to.not.have.property("buildProfiles");

            await rejects(addRepository(checkout.workspace, { config }), "already registered");
            await listRepositories({ config });

            await removeRepository("https://github.com/acme/app.git", { config });
            registration = await RegistrationFile.read(config);
            expect(registration.repositories).to.deep.equal([]);
            await rejects(removeRepository("github.com/acme/app", { config }), "not a registered repository");
        });

        it("clones a repository URL into the agent's data directory", async () => {
            await writeRegistration({ repositories: [] });
            // Point the URL at the local checkout so the clone needs no network.
            process.env.GIT_CONFIG_COUNT = "1";
            process.env.GIT_CONFIG_KEY_0 = `url.${checkout.workspace}.insteadOf`;
            process.env.GIT_CONFIG_VALUE_0 = "https://example.invalid/acme/app.git";
            await addRepository("https://example.invalid/acme/app.git", { config });
            const registration = await RegistrationFile.read(config);
            const path = join(await realpath(dir), "repositories", "example.invalid", "acme", "app");
            expect(registration.repositories).to.deep.equal([{ path }]);
            expect(await Repositories.identify(path)).to.equal("example.invalid/acme/app");
        });
    });
});
