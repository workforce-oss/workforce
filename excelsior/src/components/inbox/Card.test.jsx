import { act } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { Card } from "./Card";
import { call } from "./api";

jest.mock("./api", () => ({ call: jest.fn() }));

test("submits private fields only to the form endpoint and renders a receipt", async () => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    const rootElement = document.createElement("div");
    const root = createRoot(rootElement);
    const item = { id: "form", status: "open", state: { kind: "form", title: "Account", fields: [
        { key: "project", label: "Project", type: "text" }, { key: "token", label: "Token", type: "secret", required: true }] } };
    const submitted = { ...item, status: "submitted", state: { ...item.state, privateFields: ["token"], answers: { project: "Example" } } };
    const render = entry => root.render(<Card path="/channels/channel" item={entry} update={render} />);
    try {
        act(() => render(item));
        rootElement.querySelector("input[type=password]").value = "canary-private";
        rootElement.querySelector("input[type=text]").value = "Example";
        call.mockResolvedValue(submitted);
        await act(async () => { Simulate.submit(rootElement.querySelector("form")); });
        expect(call).toHaveBeenCalledTimes(1);
        expect(call).toHaveBeenCalledWith("/channels/channel/cards/form/submit", { body: {
            values: { project: "Example", token: "canary-private" }, privateFields: ["token"] } });
        expect(rootElement.textContent).toContain("Received privately");
        expect(rootElement.innerHTML).not.toContain("canary-private");
    } finally { act(() => root.unmount()); }
});
