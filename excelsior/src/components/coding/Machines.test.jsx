import { act } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { WorkforceAPIClient } from "workforce-api-client";
import { MachinesComponent } from "./Machines";

jest.mock("workforce-api-client", () => ({ WorkforceAPIClient: {
    CodingAgentAPI: { list: jest.fn(), setTags: jest.fn() },
} }));
// The terminal needs a real browser; an offline machine doesn't show it.
jest.mock("./TerminalPanel", () => ({ TerminalPanelComponent: () => null }));

const api = WorkforceAPIClient;
let host, root, machines;

beforeAll(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
    machines = [{ id: "m1", orgId: "org", userId: "owner", name: "Laptop", status: "offline", repositories: [{ repository: "github.com/acme/app" }], tags: ["macos"] }];
    api.CodingAgentAPI.list.mockImplementation(async () => machines);
    api.CodingAgentAPI.setTags.mockImplementation(async (id, tags) => ({ ...machines[0], tags }));
    host = document.createElement("div");
    root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

const render = async () => {
    await act(async () => root.render(<MachinesComponent orgId="org" />));
};
const tagsInput = () => host.querySelector("input[placeholder='macos, personal-engine']");

test("shows a machine's repositories and lets its owner change its tags", async () => {
    await render();
    expect(host.textContent).toContain("github.com/acme/app");
    expect(tagsInput().value).toBe("macos");
    act(() => {
        tagsInput().value = "macos, personal-engine, ";
        Simulate.change(tagsInput());
    });
    await act(async () => Simulate.submit(tagsInput().closest("form")));
    expect(api.CodingAgentAPI.setTags).toHaveBeenCalledWith("m1", ["macos", "personal-engine"], { orgId: "org" });
    expect(tagsInput().value).toBe("macos, personal-engine");
});

test("shows why tags weren't saved", async () => {
    api.CodingAgentAPI.setTags.mockRejectedValue(new Error("Enter up to 20 tags of letters, digits, '.', '_' and '-'"));
    await render();
    act(() => {
        tagsInput().value = "no spaces";
        Simulate.change(tagsInput());
    });
    await act(async () => Simulate.submit(tagsInput().closest("form")));
    expect(host.querySelector("[role=alert]").textContent).toContain("Enter up to 20 tags");
});
