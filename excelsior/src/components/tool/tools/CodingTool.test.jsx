import { act } from "react";
import { createRoot } from "react-dom/client";
import { WorkforceAPIClient } from "workforce-api-client";
import { ToolOutputComponent } from "../ToolOutputComponent";

jest.mock("workforce-api-client", () => ({
    WorkforceAPIClient: {
        CodingRunAPI: { get: jest.fn(), output: jest.fn() },
        FormAPI: { get: jest.fn() },
    },
}));
jest.mock("workforce-ui-core", () => ({
    ...jest.requireActual("workforce-ui-core/dist/components/ChatForm.js"),
    Auth: { getUserId: () => "owner" },
}));
jest.mock("react-markdown", () => ({ children }) => children);

test("routes a coding run to its console and a form to the form card", async () => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    const [orgId, flowId, channelId, runId, formId] = ["org", "flow", "channel", "run", "form"];
    const runUrl = "/excelsior/?" + new URLSearchParams({ orgId, flowId, channelId, runId });
    const formUrl = "/excelsior/?" + new URLSearchParams({ orgId, flowId, channelId, formId });
    WorkforceAPIClient.CodingRunAPI.get.mockResolvedValue({ id: runId, orgId, userId: "owner", mode: "automatic",
        status: "completed", prompt: "Fix the build", result: "Fixed the build" });
    WorkforceAPIClient.CodingRunAPI.output.mockResolvedValue({ output: "Tests passed", agentName: "Local agent",
        workspace: "/workspace", sequence: 1, updatedAt: Date.now() });
    WorkforceAPIClient.FormAPI.get.mockResolvedValue({ id: formId, status: "open", title: "Account", fields: [] });
    const host = document.createElement("div");
    const root = createRoot(host);
    async function render(output) {
        await act(async () => root.render(<ToolOutputComponent orgId={orgId} hidden={false} onToggle={() => {}} output={output} />));
    }
    try {
        await render({ type: "workforce-coding-run", name: "Coding task", directUrl: runUrl });
        expect(WorkforceAPIClient.CodingRunAPI.get).toHaveBeenCalledWith(runId, { orgId });
        expect(WorkforceAPIClient.CodingRunAPI.output).toHaveBeenCalledWith(runId, { orgId });
        expect(host.querySelector('[role="log"]').textContent).toBe("Tests passed");
        expect(host.textContent).toContain("Fixed the build");
        await render({ type: "workforce-form", name: "Data entry", directUrl: formUrl });
        expect(WorkforceAPIClient.FormAPI.get).toHaveBeenCalledWith(formId, { orgId });
        expect([...host.querySelectorAll("#task-panel h3")].map(h => h.textContent)).toContain("Account");
        expect(WorkforceAPIClient.CodingRunAPI.get).toHaveBeenCalledTimes(1);
    } finally {
        act(() => root.unmount());
    }
});
