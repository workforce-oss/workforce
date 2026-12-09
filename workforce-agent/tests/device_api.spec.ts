import { expect } from "chai";
import { randomUUID } from "crypto";
import { createServer, IncomingMessage, Server, ServerResponse } from "http";
import { AddressInfo } from "net";
import { DeviceAPI, DeviceAPIError } from "../src/device_api.js";

describe("DeviceAPI", () => {
    let server: Server;
    let url: string;
    let requests: { method?: string; url?: string; authorization?: string; body: string }[];
    let respond: (req: IncomingMessage, res: ServerResponse) => void;

    beforeEach(async () => {
        requests = [];
        server = createServer((req, res) => {
            let body = "";
            req.on("data", (chunk: Buffer) => {
                body += chunk.toString();
            });
            req.on("end", () => {
                requests.push({ method: req.method, url: req.url, authorization: req.headers.authorization, body });
                respond(req, res);
            });
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/workforce-api`;
    });

    afterEach(async () => {
        await new Promise((resolve) => server.close(resolve));
    });

    it("registers with the pairing code under the server's API path", async () => {
        const id = randomUUID();
        respond = (_, res) => {
            res.writeHead(201, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ id, token: "device-token" }));
        };
        expect(await DeviceAPI.forServer(url, "pairing-code").register()).to.deep.equal({ id, token: "device-token" });
        expect(requests[0]).to.deep.include({
            method: "POST",
            url: "/workforce-api/coding-agent/register",
            authorization: "Bearer pairing-code",
        });
    });

    it("returns no claim when the server has no run", async () => {
        respond = (_, res) => {
            res.writeHead(204);
            res.end();
        };
        const request = {
            connectionId: randomUUID(),
            attemptId: randomUUID(),
            provider: "codex" as const,
            workspace: "/work",
            buildProfiles: [],
        };
        expect(await DeviceAPI.forServer(url, "device-token").claim(request)).to.equal(undefined);
        expect(requests[0].url).to.equal("/workforce-api/coding-agent/runs/claim");
        expect(JSON.parse(requests[0].body)).to.deep.equal(request);
    });

    it("raises the status and the server's message", async () => {
        respond = (_, res) => {
            res.writeHead(409, { "Content-Type": "application/json" });
            res.end(JSON.stringify([{ message: "This run has already finished" }]));
        };
        const runId = randomUUID();
        const error = await DeviceAPI.forServer(url, "device-token")
            .finish(runId, { attemptId: randomUUID(), failed: false, result: "done" })
            .then(() => undefined, (e: Error) => e);
        expect(error).to.be.instanceOf(DeviceAPIError);
        expect((error as DeviceAPIError).status).to.equal(409);
        expect(error?.message).to.equal("This run has already finished");
        expect(requests[0].url).to.equal(`/workforce-api/coding-agent/runs/${runId}/finish`);
    });
});
