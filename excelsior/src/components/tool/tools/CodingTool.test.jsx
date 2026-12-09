import { act } from "react";
import { createRoot } from "react-dom/client";
import { call } from "../../inbox/api";
import { ToolOutputComponent } from "../ToolOutputComponent";

jest.mock("../../inbox/api", () => ({ call: jest.fn() }));
jest.mock("workforce-ui-core", () => ({ Auth: { getUserId: () => "owner" } }));
jest.mock("react-markdown", () => ({ children }) => children);

test("routes a coding card to its console and other Workforce cards to the inbox", async () => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    const [orgId, channelId, card] = [1, 2, 3].map(i => "00000000-0000-4000-8000-00000000000" + i);
    const directUrl = "/excelsior/?" + new URLSearchParams({ orgId, channelId, card });
    const path = `/orgs/${orgId}/inbox/channels/${channelId}/cards/${card}`;
    call.mockResolvedValueOnce({ status: "completed", state: { kind: "coding", ownerId: "owner", result: "Fixed the build" } })
        .mockResolvedValueOnce({ output: "Tests passed", agentName: "Local agent", workspace: "/workspace" });
    const host = document.createElement("div");
    const root = createRoot(host);
    async function render(name) {
        await act(async () => root.render(<ToolOutputComponent orgId={orgId} hidden={false} onToggle={() => {}}
            output={{ type: "workforce-card", name, directUrl }} />));
    }
    try {
        await render("Coding task");
        expect(call.mock.calls.map(([url]) => url)).toEqual([path, path + "/activity"]);
        expect(host.querySelector('[role="log"]').textContent).toBe("Tests passed");
        expect(host.textContent).toContain("Fixed the build");
        await render("Data entry");
        const link = host.querySelector("#task-panel a");
        expect(link.textContent).toBe("View Data entry");
        expect(new URL(link.href).searchParams.get("view")).toBe("inbox");
        expect(call).toHaveBeenCalledTimes(2);
    } finally {
        act(() => root.unmount());
    }
});
