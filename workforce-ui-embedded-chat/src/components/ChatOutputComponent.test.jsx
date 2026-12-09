import { act } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { chatFormStore } from "workforce-ui-core";
import { ChatOutputComponent } from "./ChatOutputComponent";

jest.mock("workforce-ui-core", () => ({
    ...jest.requireActual("workforce-ui-core/dist/components/ChatForm.js"),
    ...jest.requireActual("workforce-ui-core/dist/model/form.js"),
    ...jest.requireActual("workforce-ui-core/dist/state/store.forms.js"),
}));
jest.mock("react-markdown", () => ({ children }) => children);
jest.mock("remark-gfm", () => () => {});

const form = {
    id: "form-1",
    title: "Account",
    status: "open",
    fields: [
        { key: "project", label: "Project", type: "text", required: true },
        { key: "token", label: "Token", type: "secret", required: true },
    ],
};

const formMessage = {
    messageId: "tool-message",
    senderId: "worker",
    sessionId: "thread",
    timestamp: 1,
    message: "",
    toolCalls: [{ name: "request_form", arguments: {}, humanState: { type: "workforce-form", data: { form } } }],
};

const type = (input, value) => {
    act(() => {
        input.value = value;
        Simulate.change(input);
    });
};

test("renders a requested form inline and shows the submitted receipt without secret references", async () => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    window.HTMLElement.prototype.scrollIntoView = jest.fn();
    const submit = jest.fn((formId) => chatFormStore.getState().startSubmit(formId));
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
        await act(async () => root.render(
            <ChatOutputComponent messages={[formMessage]} localSenderId="user" innerWidth={600} innerHeight={400}
                mode="default" onSubmitForm={submit} />
        ));
        expect(host.querySelector("h3").textContent).toBe("Account");
        type(host.querySelector('input[name="value-project"]'), "Example");
        type(host.querySelector("input[type=password]"), "canary-secret");
        await act(async () => Simulate.submit(host.querySelector("form")));
        expect(submit).toHaveBeenCalledWith("form-1", { project: "Example", token: "canary-secret" }, ["token"]);

        await act(async () => chatFormStore.getState().applyFormEvent({
            type: "form-submitted",
            formId: "form-1",
            form: { ...form, status: "submitted", answers: { project: "Example", token: "{{secret:ref}}" }, secretFields: ["token"] },
        }));
        expect(host.querySelector("form")).toBeNull();
        expect(host.textContent).toContain("Example");
        expect(host.textContent).toContain("Stored as a secret");
        expect(host.innerHTML).not.toContain("{{secret:");
        expect(host.innerHTML).not.toContain("canary-secret");
    } finally {
        act(() => root.unmount());
        chatFormStore.getState().clearForms();
    }
});
