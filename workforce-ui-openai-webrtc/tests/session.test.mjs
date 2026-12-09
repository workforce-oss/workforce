import test from "node:test";
import assert from "node:assert/strict";
import { OpenAIService } from "../dist/service/openai_service.js";
import { WebRtcService } from "../dist/service/webrtc_service.js";

test("forwards the completed Realtime transcription to the native thread", () => {
    const messages = [];
    const api = { subscribe() {}, sendChatMessage(message) { messages.push(message); } };
    const service = new OpenAIService(api, {}, { userId: "owner", threadId: "thread", taskExecutionId: "task" });
    service.handleEvent({ type: "conversation.item.input_audio_transcription.completed", transcript: "Voice request" });
    assert.equal(messages[0].text, "Voice request");
    assert.equal(messages[0].threadId, "thread");
});

test("sends the thread when starting voice and rejects a text-only worker", async () => {
    const api = { async send(message, response) {
        assert.equal(message.threadId, "thread");
        assert.equal(message.senderId, "owner");
        response.callback({ threadId: "thread" });
    }};
    await assert.rejects(WebRtcService.newWebRtcSession(api, { threadId: "thread", userId: "owner" }), /realtime audio worker/);
});
