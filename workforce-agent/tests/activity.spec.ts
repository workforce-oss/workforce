import { expect } from "chai";
import { ActivityBuffer, ActivityFormatter } from "../src/activity.js";

describe("Activity", () => {
    it("renders provider tool activity but not internal model events", () => {
        expect(ActivityFormatter.format("codex", { type: "item.completed", item: { type: "reasoning", text: "hidden" } })).to.equal(undefined);
        expect(ActivityFormatter.format("claude", { type: "assistant", message: { content: [{ type: "thinking", thinking: "hidden" }] } })).to.equal("");
        expect(ActivityFormatter.format("codex", { type: "item.started", item: { type: "command_execution", command: "pwd" } })).to.equal("$ pwd");
        expect(ActivityFormatter.format("claude", { type: "user", message: { content: [{ type: "tool_result", content: "/checkout" }] } })).to.equal("/checkout");
        expect(ActivityFormatter.format("codex", { type: "item.completed", item: { type: "agent_message", text: "{\"outcome\":\"completed\"}" } })).to.equal(undefined);
    });

    it("retains a bounded, numbered terminal tail", () => {
        const buffer = new ActivityBuffer();
        buffer.append("$ pwd");
        buffer.append(undefined);
        buffer.append("\x1b[31mred\x1b[0m\x07");
        expect(buffer.snapshot().output).to.match(/\$ pwd\n.*  red\n$/);
        buffer.append("x".repeat(15000));
        expect(buffer.snapshot().output.length).to.equal(12000);
        expect(buffer.snapshot().sequence).to.equal(3);
    });
});
