import { act } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { WorkforceAPIClient } from "workforce-api-client";
import { CardComponent } from "./Card";

jest.mock("workforce-api-client", () => ({
    WorkforceAPIClient: {
        FormAPI: { get: jest.fn(), submit: jest.fn() },
    },
}));
jest.mock("workforce-ui-core", () => jest.requireActual("workforce-ui-core/dist/components/ChatForm.js"));

const type = (input, value) => {
    input.value = value;
    Simulate.change(input);
};

test("submits private fields only to the form endpoint and renders a receipt", async () => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    const rootElement = document.createElement("div");
    const root = createRoot(rootElement);
    const form = {
        id: "form",
        orgId: "org",
        status: "open",
        title: "Account",
        fields: [
            { key: "project", label: "Project", type: "text" },
            { key: "token", label: "Token", type: "secret", required: true },
        ],
    };
    const submitted = { ...form, status: "submitted", secretFields: ["token"], answers: { project: "Example", token: "{{secret:token-ref}}" } };
    const message = { id: "message", channelId: "channel", threadId: "thread", card: { type: "form", formId: "form" } };
    WorkforceAPIClient.FormAPI.get.mockResolvedValue(form);
    WorkforceAPIClient.FormAPI.submit.mockResolvedValue(submitted);
    try {
        await act(async () => root.render(<CardComponent orgId="org" flowId="flow" message={message} />));
        expect(WorkforceAPIClient.FormAPI.get).toHaveBeenCalledWith("form", { orgId: "org" });
        act(() => type(rootElement.querySelector("input[type=password]"), "canary-private"));
        act(() => type(rootElement.querySelector("input[type=text]"), "Example"));
        await act(async () => { Simulate.submit(rootElement.querySelector("form")); });
        expect(WorkforceAPIClient.FormAPI.submit).toHaveBeenCalledTimes(1);
        expect(WorkforceAPIClient.FormAPI.submit).toHaveBeenCalledWith("form",
            { project: "Example", token: "canary-private" }, ["token"], { orgId: "org" });
        expect(rootElement.textContent).toContain("Stored as a secret");
        expect(rootElement.textContent).toContain("Example");
        expect(rootElement.innerHTML).not.toContain("canary-private");
        expect(rootElement.innerHTML).not.toContain("{{secret:");
    } finally {
        act(() => root.unmount());
    }
});
