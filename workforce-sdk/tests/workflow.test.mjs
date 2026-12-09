import test from "node:test";
import assert from "node:assert/strict";
import { WorkforceAPIClient, buildWorkflow } from "workforce-sdk";
import { validateFlowSchema } from "workforce-sdk/model";

test("SDK exports a valid workflow and the API client", () => {
    const flow = buildWorkflow({ name: "Review", description: "Review the request", steps: [{ name: "Draft", instruction: "Write a draft" }] });
    assert.deepEqual(validateFlowSchema(flow), []);
    assert.equal(typeof WorkforceAPIClient, "function");
});
