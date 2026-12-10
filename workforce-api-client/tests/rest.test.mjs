import test from "node:test";
import assert from "node:assert/strict";
import { RestApi } from "../dist/api/base/rest_api.js";

test("handles successful deletion with an empty response", async t => {
    const request = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 204 }));
    const api = new RestApi({ baseUrl: "https://workforce.example", basePath: "/api/", resource: "flows", objectType: "flow", validate: () => [] });
    await api.delete("sample", { rootResources: [{ name: "orgs", id: "owner" }] });
    const [url, options] = request.mock.calls[0].arguments;
    assert.equal(url.pathname, "/api/orgs/owner/flows/sample");
    assert.equal(options.method, "DELETE");
});

test("addresses a channel's inbox under its flow", async t => {
    const request = t.mock.method(globalThis, "fetch", async () => Response.json([]));
    const { InboxAPI } = await import("../dist/api/inbox_api.js");
    const api = InboxAPI.getInstance({ baseUrl: "https://workforce.example", accessToken: "token" });
    await api.threads({ orgId: "org", flowId: "flow", channelId: "channel" });
    const [url, options] = request.mock.calls[0].arguments;
    assert.equal(url.pathname, "/workforce-api/orgs/org/flows/flow/channels/channel/inbox/threads");
    assert.equal(options.headers.Authorization, "Bearer token");
});

test("reports no coding run when the server has none for the machine", async t => {
    const request = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 204 }));
    const { CodingAgentDeviceAPI } = await import("../dist/api/coding_agent_device_api.js");
    const api = CodingAgentDeviceAPI.getInstance({ baseUrl: "https://workforce.example", accessToken: "device-token" });
    assert.equal(await api.claim({ connectionId: "c", attemptId: "a", provider: "codex", workspace: "/w", buildProfiles: [] }), undefined);
    const [url, options] = request.mock.calls[0].arguments;
    assert.equal(url.pathname, "/workforce-api/coding-agent/runs/claim");
    assert.equal(options.method, "POST");
});

test("reports no turn when no worker is waiting on the machine", async t => {
    const request = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 204 }));
    const { CodingAgentDeviceAPI } = await import("../dist/api/coding_agent_device_api.js");
    const api = CodingAgentDeviceAPI.getInstance({ baseUrl: "https://workforce.example", accessToken: "device-token" });
    assert.equal(await api.claimTurn({ connectionId: "c", providers: ["openai"] }), undefined);
    await api.finishTurn("turn", { connectionId: "c", failed: false, output: "{}" });
    const [claimUrl] = request.mock.calls[0].arguments;
    const [finishUrl, finishOptions] = request.mock.calls[1].arguments;
    assert.equal(claimUrl.pathname, "/workforce-api/coding-agent/turns/claim");
    assert.equal(finishUrl.pathname, "/workforce-api/coding-agent/turns/turn/finish");
    assert.equal(finishOptions.method, "POST");
});
