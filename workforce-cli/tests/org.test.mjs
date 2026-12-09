import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const execute = promisify(execFile);
const cli = resolve("dist/index.js");
const selectedOrg = "11111111-1111-4111-8111-111111111111";
const loggedInOrg = "22222222-2222-4222-8222-222222222222";

// Answers every request with an empty list and records the paths it was asked for.
async function fakeApi(t) {
    const paths = [];
    const server = createServer((request, response) => {
        paths.push(new URL(request.url, "http://localhost").pathname);
        response.setHeader("Content-Type", "application/json");
        response.end(request.method === "DELETE" ? "{}" : "[]");
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    t.after(() => server.close());
    return { url: `http://127.0.0.1:${server.address().port}/workforce-api`, paths };
}

// A HOME with a logged-in CLI configuration for loggedInOrg.
async function loggedInHome(t, apiUrl) {
    const home = await mkdtemp(join(tmpdir(), "workforce-cli-org-"));
    t.after(() => rm(home, { recursive: true, force: true }));
    await mkdir(join(home, "workforce"));
    const config = { apiUrl, orgId: loggedInOrg, auth: { accessToken: "token", refreshToken: "refresh" } };
    await writeFile(join(home, "workforce", ".config.json"), JSON.stringify(config));
    return home;
}

for (const command of [["list", "workers"], ["get", "workers", "33333333-3333-4333-8333-333333333333"]]) {
    test(`${command[0]} uses the organization given with --org`, async (t) => {
        const api = await fakeApi(t);
        const home = await loggedInHome(t, api.url);
        await execute(process.execPath, [cli, ...command, "--org", selectedOrg, "--api", api.url], { env: { ...process.env, HOME: home } });
        assert(api.paths.some((path) => path.startsWith(`/workforce-api/orgs/${selectedOrg}/workers`)), api.paths.join(", "));
        assert(!api.paths.some((path) => path.includes(loggedInOrg)), api.paths.join(", "));
    });
}

test("list falls back to the logged-in organization", async (t) => {
    const api = await fakeApi(t);
    const home = await loggedInHome(t, api.url);
    const env = { ...process.env, HOME: home };
    delete env.WORKFORCE_ORG_ID;
    await execute(process.execPath, [cli, "list", "workers", "--api", api.url], { env });
    assert(api.paths.some((path) => path.startsWith(`/workforce-api/orgs/${loggedInOrg}/workers`)), api.paths.join(", "));
});
