import { act } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { WorkforceAPIClient } from "workforce-api-client";
import WorkspaceHome from "./WorkspaceHome";
import { call } from "./components/inbox/api";

jest.mock("./components/inbox/api", () => ({ call: jest.fn() }));
jest.mock("react-markdown", () => () => null);
jest.mock("remark-gfm", () => () => {});
jest.mock("workforce-api-client", () => ({ WorkforceAPIClient: {
    init: jest.fn(), NativeChatSocketAPI: jest.fn(),
    TaskExecutionAPI: { list: async () => [] },
    TaskExecutionWatchAPI: () => ({ setTaskExecutionWatchCallback() {}, close() {} }),
} }));
jest.mock("workforce-ui-core", () => ({
    uuidv4: () => "test-id",
    Auth: { init() {}, session: async () => ({ auth: { accessToken: "test" } }), getUserId: () => "owner" },
    chatStore: select => select({ selectedMessages: [], addMessage() {}, selectSession() {} }),
    taskExecutionDataStore: select => select({ taskExecutionTree: [], taskExecutions: [], addTaskExecutions() {} }),
    toolStore: select => select({addToolCalls() {}, selectToolSession() {}}),
}));

test("opens both views from the default management chat and sends the preserved draft in that thread", async () => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    const socket = { close() {}, setChatMessageCallback: jest.fn(), sendChatMessage: jest.fn() };
    WorkforceAPIClient.NativeChatSocketAPI.mockReturnValue(socket);
    const channel = { type: "native-channel", active: true, name: "Operations", id: "manager", flowId: "manager-flow", management: true,
        toolOutput: {name: "Inspect workflow", type: "workforce-workflow", directUrl: "/excelsior/?orgId=org&channelId=manager&tool=workflows"} };
    const spec = { id: "release", name: "Release", orgId: "org", description: "Stored release", status: "inactive", tasks: [{ id: "draft", name: "Draft notes" }] };
    call.mockImplementation(async path => {
        switch (path) {
            case "/orgs": return [{ orgId: "org", role: "maintainer" }];
            case "/orgs/org/inbox/channels": return [{ ...channel, id: "other", management: false, toolOutput: undefined }, channel];
            case "/orgs/org/inbox/workflows": return [{ id: spec.id, name: spec.name, status: spec.status }];
            case "/orgs/org/flows/release": return spec;
            default: return [];
        }
    });
    const host = document.createElement("div");
    const root = createRoot(host);
    const click = async label => act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === label).click());
    try {
        await act(async () => root.render(<WorkspaceHome />));
        const composer = host.querySelector("textarea");
        expect(composer.placeholder).toContain("workflow to build or manage");
        expect(WorkforceAPIClient.NativeChatSocketAPI).toHaveBeenCalledWith("org/manager/chat");
        act(() => { composer.value = "List workflows"; Simulate.change(composer); });
        const handle = host.querySelector('button[aria-controls="task-panel"]');
        expect(handle.getAttribute("aria-expanded")).toBe("false");
        expect(call.mock.calls.some(([path]) => path.endsWith("/inbox/workflows"))).toBe(false);
        await act(async () => handle.click());
        expect(handle.getAttribute("aria-expanded")).toBe("true");
        expect(host.querySelector("#task-panel svg[role=img]").textContent).toContain("Draft notes");
        await click("Stored spec");
        expect(JSON.parse(host.querySelector("pre").textContent)).toEqual(spec);
        await act(async () => handle.click());
        expect(host.querySelector("#task-panel").hidden).toBe(true);
        await act(async () => handle.click());
        expect(JSON.parse(host.querySelector("#task-panel pre").textContent)).toEqual(spec);
        await act(async () => handle.click());
        expect(host.querySelector("dialog")).toBeNull();
        expect(composer.value).toBe("List workflows");
        act(() => Simulate.keyDown(composer, { key: "Enter" }));
        const threadId = socket.sendChatMessage.mock.calls[0][0].threadId;
        expect(socket.sendChatMessage).toHaveBeenLastCalledWith(expect.objectContaining({ text: "List workflows", threadId }));
        const receive = socket.setChatMessageCallback.mock.calls.at(-1)[0];
        await act(async () => receive({messageId: "inspect-result", threadId, toolCalls: [{name: "inspect_workflow",
            sessionId: threadId, humanState: {...channel.toolOutput, directUrl: channel.toolOutput.directUrl + "&workflowId=release"}}]}));
        expect(handle.getAttribute("aria-expanded")).toBe("true");
        expect(host.querySelector("#task-panel select").value).toBe("release");
        expect(host.querySelector("#task-panel svg[role=img]").getAttribute("aria-label")).toBe("Release workflow graph");
        expect(new URLSearchParams(location.search).get("channelId")).toBe("manager");
    } finally {
        act(() => root.unmount());
        history.replaceState({}, "", "/");
    }
});
