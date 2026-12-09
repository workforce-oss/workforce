import { act } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { WorkflowToolComponent } from "./WorkflowTool";
import { call } from "../../inbox/api";

jest.mock("../../inbox/api", () => ({ call: jest.fn() }));

const draft = { orgId: "org", id: "draft", name: "Release review", status: "inactive",
    description: "Check a release", channels: [{ id: "ch", name: "Inbox" }],
    tasks: [
        { id: "review", name: "Review", triggers: ["ch"], inputs: { message: "ch" },
            subtasks: [{ name: "Publish" }, { id: "fix", name: "Revise" }] },
        { id: "publish", name: "Publish", inputs: { notes: ["review", "fix"] }, outputs: ["ch"] },
        { id: "fix", name: "Revise", variables: { prompt_template: "Preserve this stored instruction." } },
    ] };
const empty = { orgId: "org", id: "empty", name: "Empty flow", status: "inactive", tasks: [] };
let host, root;
beforeAll(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
    call.mockReset();
    host = document.createElement("div");
    root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

async function render() {
    await act(async () => root.render(<WorkflowToolComponent orgId="org" output={{type: "workforce-workflow", directUrl: "/excelsior/?orgId=org&tool=workflows"}} />));
}
async function click(label) {
    const button = [...host.querySelectorAll("button")].find(b => b.textContent === label);
    await act(async () => { button.click(); });
}
async function select(id) {
    const picker = host.querySelector("select");
    await act(async () => { picker.value = id; Simulate.change(picker); });
}

test("reads one stored flow by ID for both the branched graph and the complete JSON", async () => {
    call.mockResolvedValueOnce([draft, empty]).mockResolvedValueOnce(draft).mockResolvedValueOnce(empty);
    await render();
    await select("draft");
    expect(call.mock.calls.map(([path]) => path)).toEqual(["/orgs/org/inbox/workflows", "/orgs/org/flows/draft"]);
    const connections = [...host.querySelectorAll("polyline title")].map(n => n.textContent);
    expect(connections).toEqual(expect.arrayContaining(["Inbox → Review (Trigger, Input · message)",
        "Review → Revise (Subtask)", "Review → Publish (Subtask, Input · notes)", "Revise → Publish (Input · notes)", "Publish → Inbox (Output)"]));
    await click("Stored spec");
    expect(JSON.parse(host.querySelector("pre").textContent)).toEqual(draft);
    await click("Graph");
    expect(call).toHaveBeenCalledTimes(2);
    await select("empty");
    expect(host.textContent).toContain("No steps or objects");
    await click("Stored spec");
    expect(JSON.parse(host.querySelector("pre").textContent)).toEqual(empty);
});

test("shows loading and discards a late response after switching workflows", async () => {
    let finish;
    call.mockResolvedValueOnce([draft, empty])
        .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
        .mockResolvedValueOnce(empty);
    await render();
    await select("draft");
    expect(host.querySelector('[role="status"]').textContent).toContain("Loading workflow spec");
    await select("empty");
    expect(call.mock.calls[1][1].signal.aborted).toBe(true);
    await act(async () => finish(draft));
    await click("Stored spec");
    expect(JSON.parse(host.querySelector("pre").textContent)).toEqual(empty);
});

test("retries list failures and reports an empty workflow list", async () => {
    call.mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce([]);
    await render();
    expect(host.querySelector('[role="alert"]').textContent).toContain("Could not load workflows. Offline");
    await click("Retry");
    expect(host.textContent).toContain("No workflows available");
});

test("a missing or mismatched spec cannot be shown under the selected workflow", async () => {
    call.mockResolvedValueOnce([draft]).mockRejectedValueOnce(new Error("Not Found")).mockResolvedValueOnce(empty).mockResolvedValueOnce(draft);
    await render();
    expect(host.querySelector('[role="alert"]').textContent).toContain("Could not load the stored workflow spec. Not Found");
    await click("Retry");
    expect(host.querySelector('[role="alert"]').textContent).toContain("requested workflow spec is unavailable");
    await click("Retry");
    expect(host.querySelector("svg").getAttribute("aria-label")).toBe("Release review workflow graph");
});
