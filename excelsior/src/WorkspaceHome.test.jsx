import { act } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { WorkforceAPIClient } from "workforce-api-client";
import { WorkspaceHomeComponent } from "./WorkspaceHome";

jest.mock("react-markdown", () => () => null);
jest.mock("remark-gfm", () => () => {});
jest.mock("workforce-api-client", () => ({ WorkforceAPIClient: {
    init: jest.fn(),
    setAccessToken: jest.fn(),
    NativeChatSocketAPI: jest.fn(),
    TaskExecutionAPI: { list: async () => [] },
    TaskExecutionWatchAPI: () => ({ setTaskExecutionWatchCallback() {}, close() {} }),
    UserAPI: { get: jest.fn() },
    FlowAPI: { list: jest.fn(), get: jest.fn() },
    WorkerAPI: { list: jest.fn() },
    CodingAgentAPI: { list: jest.fn() },
    CredentialAPI: { list: jest.fn() },
    SkillAPI: { list: jest.fn() },
    InboxAPI: { list: jest.fn(async () => []), threads: jest.fn(async () => []) },
} }));
jest.mock("workforce-ui-core", () => ({
    uuidv4: () => "test-id",
    Auth: { init() {}, session: async () => ({ auth: { accessToken: "test" } }), getUserId: () => "owner" },
    chatStore: select => select({ selectedMessages: [], addMessage() {}, selectSession() {} }),
    taskExecutionDataStore: select => select({ taskExecutionTree: [], taskExecutions: [], addTaskExecutions() {} }),
    toolStore: select => select({ addToolCalls() {}, selectToolSession() {} }),
    chatFormStore: select => select({ forms: {}, startSubmit() {}, applyFormEvent() {} }),
    chatFormFromToolCalls: () => undefined,
    isFormEvent: () => false,
    FORM_HUMAN_STATE_TYPE: "workforce-form",
}));

test("opens both views from the default management chat and sends the preserved draft in that thread", async () => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    const socket = { close() {}, setChatMessageCallback: jest.fn(), sendChatMessage: jest.fn(), subscribe: () => ({ unsubscribe() {} }) };
    WorkforceAPIClient.NativeChatSocketAPI.mockReturnValue(socket);
    WorkforceAPIClient.UserAPI.get.mockResolvedValue({ id: "owner", relations: [{ orgId: "org", userId: "owner", role: "maintainer" }] });
    const managerFlow = { id: "manager-flow", orgId: "org", name: "Operations", status: "active",
        tools: [{ name: "Manager", type: "workflow-management-tool" }],
        channels: [{ id: "manager", name: "Operations", type: "native-channel" }, { id: "other", name: "Team", type: "slack-channel" }] };
    const managerSpec = { id: "manager-flow", orgId: "org", name: "Operations", status: "active", tasks: [{ id: "draft", name: "Draft notes" }] };
    const releaseSpec = { id: "release", orgId: "org", name: "Release", status: "inactive", tasks: [{ id: "notes", name: "Release notes" }] };
    // The list carries no channels or tools, as the server sends it; the plain read has them.
    WorkforceAPIClient.WorkerAPI.list.mockResolvedValue([{ id: "worker", orgId: "org", name: "Assistant", type: "ai-worker" }]);
    WorkforceAPIClient.CodingAgentAPI.list.mockResolvedValue([]);
    WorkforceAPIClient.InboxAPI.list.mockResolvedValue([]);
    WorkforceAPIClient.InboxAPI.threads.mockResolvedValue([]);
    WorkforceAPIClient.CredentialAPI.list.mockResolvedValue([]);
    WorkforceAPIClient.SkillAPI.list.mockResolvedValue([]);
    WorkforceAPIClient.FlowAPI.list.mockResolvedValue([{ id: "manager-flow", orgId: "org", name: "Operations", status: "active" }]);
    WorkforceAPIClient.FlowAPI.get.mockImplementation(async (id, options) => {
        if (!options.queryParams) {
            return managerFlow;
        }
        return id === "release" ? releaseSpec : managerSpec;
    });
    const specRead = ["manager-flow", { orgId: "org", queryParams: { replaceIdsWithNames: "true" } }];
    const host = document.createElement("div");
    const root = createRoot(host);
    const click = async label => act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === label).click());
    try {
        await act(async () => root.render(<WorkspaceHomeComponent />));
        const composer = host.querySelector("textarea");
        expect(composer.placeholder).toContain("workflow to build or manage");
        expect(WorkforceAPIClient.NativeChatSocketAPI).toHaveBeenCalledWith("org/manager/chat");
        act(() => { composer.value = "List workflows"; Simulate.change(composer); });
        const handle = host.querySelector('button[aria-controls="task-panel"]');
        expect(handle.getAttribute("aria-expanded")).toBe("false");
        expect(WorkforceAPIClient.FlowAPI.get).not.toHaveBeenCalledWith(...specRead);
        await act(async () => handle.click());
        expect(handle.getAttribute("aria-expanded")).toBe("true");
        expect(WorkforceAPIClient.FlowAPI.get).toHaveBeenCalledWith(...specRead);
        expect(host.querySelector("#task-panel svg[role=img]").textContent).toContain("Draft notes");
        await click("Stored spec");
        expect(JSON.parse(host.querySelector("pre").textContent)).toEqual(managerSpec);
        await act(async () => handle.click());
        expect(host.querySelector("#task-panel").hidden).toBe(true);
        await act(async () => handle.click());
        expect(JSON.parse(host.querySelector("#task-panel pre").textContent)).toEqual(managerSpec);
        await act(async () => handle.click());
        expect(composer.value).toBe("List workflows");
        act(() => Simulate.keyDown(composer, { key: "Enter" }));
        const threadId = socket.sendChatMessage.mock.calls[0][0].threadId;
        expect(socket.sendChatMessage).toHaveBeenLastCalledWith(expect.objectContaining({ text: "List workflows", threadId }));
        const receive = socket.setChatMessageCallback.mock.calls.at(-1)[0];
        await act(async () => receive({ messageId: "inspect-result", threadId, toolCalls: [{ name: "inspect_workflow", sessionId: threadId,
            humanState: { name: "Workflow", type: "workforce-workflow",
                directUrl: "/excelsior/?orgId=org&flowId=manager-flow&channelId=manager&workflowId=release" } }] }));
        expect(handle.getAttribute("aria-expanded")).toBe("true");
        expect(host.querySelector("#task-panel select").value).toBe("release");
        expect(host.querySelector("#task-panel svg[role=img]").getAttribute("aria-label")).toBe("Release workflow graph");
        expect(new URLSearchParams(location.search).get("channelId")).toBe("manager");
    } finally {
        act(() => root.unmount());
        history.replaceState({}, "", "/");
    }
});
