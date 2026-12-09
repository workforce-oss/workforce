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
