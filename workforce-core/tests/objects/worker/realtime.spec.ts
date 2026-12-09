import assert from "node:assert/strict";
import nock from "nock";
import { OpenAIRealtimeService } from "../../../src/objects/worker/impl/ai/openai_realtime_service.js";

describe("Realtime audio worker", () => {
    it("creates a scoped client secret for the WebRTC calls endpoint", async () => {
        const service = new OpenAIRealtimeService({ name: "Voice", description: "", orgId: "org", id: "worker", type: "ai-worker",
            variables: { api_token: "test-only", model: "gpt-realtime-mini" } });
        const endpoint = nock("https://api.openai.com").post("/v1/realtime/client_secrets", body =>
            body.session?.type === "realtime" && body.session?.model === "gpt-realtime-mini" &&
            body.session?.audio?.input?.turn_detection?.type === "server_vad" && body.session?.instructions === "Answer briefly."
        ).reply(200, { value: "ephemeral-test-only" });
        const session = await service.realtimeSession({ taskExecutionId: "task", systemMessage: "Answer briefly." });
        assert.equal(session.token, "ephemeral-test-only");
        assert.equal(session.baseUrl, "https://api.openai.com/v1/realtime/calls");
        endpoint.done();
    });
});
