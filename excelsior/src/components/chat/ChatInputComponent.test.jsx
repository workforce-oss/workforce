import { act } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { ChatInputComponent } from "./ChatInputComponent";

test("keeps multiline drafts and submits a trimmed nonempty message on Enter", () => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement("div");
    const root = createRoot(host);
    const send = jest.fn();
    try {
        act(() => root.render(<ChatInputComponent messagesLength={1} onMessageInput={send} />));
        const input = host.querySelector("textarea");
        const enter = shiftKey => act(() => Simulate.keyDown(input, { key: "Enter", shiftKey }));
        enter(false);
        act(() => { input.value = "  Release notes  "; Simulate.change(input); });
        enter(true);
        expect(send).not.toHaveBeenCalled();
        enter(false);
        expect(send).toHaveBeenCalledWith("Release notes");
        expect(input.value).toBe("");
    } finally {
        act(() => root.unmount());
    }
});
