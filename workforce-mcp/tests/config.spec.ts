import { expect } from "chai";
import { randomUUID } from "crypto";
import { mkdtemp, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { loadConfiguration, readAccessToken } from "../src/config.js";

describe("MCP configuration", () => {
    const orgId = randomUUID();

    it("should accept HTTPS and loopback HTTP API URLs", () => {
        const remote = loadConfiguration({
            WORKFORCE_API_URL: "https://workforce.example/workforce-api",
            WORKFORCE_ORG_ID: orgId,
            WORKFORCE_ACCESS_TOKEN: "token",
        });
        expect(remote.apiUrl.href).to.equal("https://workforce.example/workforce-api");
        expect(remote.excelsiorUrl.href).to.equal("https://workforce.example/excelsior/");

        const local = loadConfiguration({
            WORKFORCE_API_URL: "http://127.0.0.1:8084/workforce-api/",
            WORKFORCE_ORG_ID: orgId,
            WORKFORCE_ACCESS_TOKEN: "token",
        });
        expect(local.orgId).to.equal(orgId);
    });

    it("should reject plain HTTP to a remote host", () => {
        expect(() => loadConfiguration({
            WORKFORCE_API_URL: "http://workforce.example/workforce-api",
            WORKFORCE_ORG_ID: orgId,
            WORKFORCE_ACCESS_TOKEN: "token",
        })).to.throw("Use HTTPS or a loopback Workforce API URL.");
    });

    it("should require an organization and a token", () => {
        expect(() => loadConfiguration({
            WORKFORCE_ORG_ID: "not-a-uuid",
            WORKFORCE_ACCESS_TOKEN: "token",
        })).to.throw();
        expect(() => loadConfiguration({
            WORKFORCE_ORG_ID: orgId,
        })).to.throw("Configure the Workforce access token or token file.");
    });

    it("should re-read the token file on every call", async () => {
        const file = join(await mkdtemp(join(tmpdir(), "workforce-mcp-")), "token");
        const env = { WORKFORCE_TOKEN_FILE: file };
        await writeFile(file, "first\n");
        expect(await readAccessToken(env)).to.equal("first");
        await writeFile(file, "second\n");
        expect(await readAccessToken(env)).to.equal("second");
    });
});
