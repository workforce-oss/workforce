import { act } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { ChatComponent } from "./ChatComponent";

jest.mock("workforce-api-client", () => ({}));
jest.mock("workforce-ui-core", () => ({
    ...jest.requireActual("workforce-ui-core/dist/components/ChatForm.js"),
    ...jest.requireActual("workforce-ui-core/dist/model/form.js"),
    ...jest.requireActual("workforce-ui-core/dist/state/store.forms.js"),
    taskExecutionDataStore: (selector) => selector({ taskExecutions: [] }),
}));
jest.mock("react-markdown", () => ({ children }) => children);
jest.mock("remark-gfm", () => () => {});

const form = {
    id: "form-1",
    title: "Deploy settings",
    status: "open",
    fields: [
        { key: "region", label: "Region", type: "select", required: true, options: ["eu", "us"] },
        { key: "account", label: "Account", type: "text", required: false },
        { key: "token", label: "Token", type: "secret", required: true },
    ],
};

const formMessage = {
    messageId: "tool-message",
    senderId: "worker",
    senderName: "Worker",
    sessionId: "thread-1",
    timestamp: 2,
    message: "",
    final: true,
    toolCalls: [{
        name: "request_form",
        arguments: {},
        humanState: {
            type: "workforce-form",
            name: form.title,
            directUrl: "/excelsior/?formId=form-1",
            data: { form },
        },
    }],
};

const greeting = {
    messageId: "greeting",
    senderId: "worker",
    senderName: "Worker",
    sessionId: "thread-1",
    timestamp: 1,
    message: "I need a few details.",
    final: true,
};

const type = (input, value) => {
    act(() => {
        input.value = value;
        Simulate.change(input);
    });
};

test("renders a requested form inline, submits it over the chat socket and shows the receipt", async () => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    window.HTMLElement.prototype.scrollIntoView = jest.fn();
    let listener;
    const socket = {
        subscribe: jest.fn((callback) => {
            listener = callback;
            return { unsubscribe: jest.fn() };
        }),
        submitForm: jest.fn(),
    };
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
        await act(async () => root.render(
            <ChatComponent
                sessionId="thread-1"
                localSenderId="user-1"
                messages={[greeting, formMessage]}
                chatSocketApi={socket}
                onMessageInput={() => {}}
            />
        ));
        const log = host.querySelector('[role="log"]');
        expect(log.textContent).toContain("I need a few details.");
        expect(log.querySelector("h3").textContent).toBe("Deploy settings");
        expect(log.textContent.indexOf("I need a few details.")).toBeLessThan(log.textContent.indexOf("Deploy settings"));

        // Required fields are checked before anything is sent.
        await act(async () => Simulate.submit(log.querySelector("form")));
        expect(socket.submitForm).not.toHaveBeenCalled();
        expect(log.textContent).toContain("Required");

        const select = log.querySelector("select");
        act(() => {
            select.value = "eu";
            Simulate.change(select);
        });
        type(log.querySelector('input[name="value-account"]'), "acme");
        type(log.querySelector("input[type=password]"), "canary-secret");
        const keepPrivate = log.querySelector('input[name="private-account"]');
        act(() => {
            keepPrivate.checked = true;
            Simulate.change(keepPrivate);
        });
        await act(async () => Simulate.submit(log.querySelector("form")));

        expect(socket.submitForm).toHaveBeenCalledTimes(1);
        const { senderId, threadId, submission } = socket.submitForm.mock.calls[0][0];
        expect(senderId).toBe("user-1");
        expect(threadId).toBe("thread-1");
        expect(submission.formId).toBe("form-1");
        expect(submission.values).toEqual({ region: "eu", account: "acme", token: "canary-secret" });
        expect([...submission.privateFields].sort()).toEqual(["account", "token"]);
        expect(log.textContent).toContain("Submitting");

        await act(async () => listener({
            type: "form-submitted",
            formId: "form-1",
            form: {
                ...form,
                status: "submitted",
                answers: { region: "eu", account: "{{secret:ref-account}}", token: "{{secret:ref-token}}" },
                secretFields: ["account", "token"],
            },
        }));
        expect(log.querySelector("form")).toBeNull();
        expect(log.textContent).toContain("Form submitted");
        expect(log.textContent).toContain("eu");
        expect(log.textContent).toContain("Stored as a secret");
        expect(host.innerHTML).not.toContain("{{secret:");
        expect(host.innerHTML).not.toContain("canary-secret");
    } finally {
        act(() => root.unmount());
    }
});

test("shows a form error from the server and lets the person try again", async () => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    window.HTMLElement.prototype.scrollIntoView = jest.fn();
    let listener;
    const socket = {
        subscribe: jest.fn((callback) => {
            listener = callback;
            return { unsubscribe: jest.fn() };
        }),
        submitForm: jest.fn(),
    };
    const other = { ...form, id: "form-2", fields: [{ key: "name", label: "Name", type: "text", required: true }] };
    const message = { ...formMessage, toolCalls: [{ ...formMessage.toolCalls[0], humanState: { type: "workforce-form", data: { form: other } } }] };
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
        await act(async () => root.render(
            <ChatComponent sessionId="thread-1" localSenderId="user-1" messages={[message]} chatSocketApi={socket} onMessageInput={() => {}} />
        ));
        type(host.querySelector('input[name="value-name"]'), "Ada");
        await act(async () => Simulate.submit(host.querySelector("form")));
        expect(socket.submitForm.mock.calls[0][0].submission.privateFields).toEqual([]);
        await act(async () => listener({ type: "form-error", formId: "form-2", message: "This form has already been submitted" }));
        expect(host.querySelector('[role="alert"]').textContent).toContain("already been submitted");
        expect(host.querySelector('button[type="submit"]').disabled).toBe(false);
    } finally {
        act(() => root.unmount());
    }
});
