import { act } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { WorkforceAPIClient } from "workforce-api-client";
import { WorkflowToolComponent } from "./WorkflowTool";

jest.mock("workforce-api-client", () => ({
    WorkforceAPIClient: {
        FlowAPI: { list: jest.fn(), get: jest.fn() },
    },
}));

const draft = { orgId: "org", id: "draft", name: "Release review", status: "inactive",
    description: "Check a release", channels: [{ id: "ch", name: "Inbox" }],
    tasks: [
        { id: "review", name: "Review", triggers: ["Inbox"], inputs: { message: "Inbox" },
            subtasks: [{ name: "Publish" }, { name: "Revise" }] },
        { id: "publish", name: "Publish", inputs: { notes: ["Review", "Revise"] }, outputs: ["Inbox"] },
        { id: "fix", name: "Revise", variables: { prompt_template: "Preserve this stored instruction." } },
    ] };
const empty = { orgId: "org", id: "empty", name: "Empty flow", status: "inactive", tasks: [] };
const { list, get } = WorkforceAPIClient.FlowAPI;
// Loading the picker reads each listed flow in full; the inspector's own reads ask for names.
const spec = jest.fn();
let host, root;
beforeAll(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
    list.mockReset();
    get.mockReset();
    spec.mockReset();
    get.mockImplementation((id, options) => {
        if (options.queryParams) {
            return spec(id, options);
        }
        return Promise.resolve([draft, empty].find((flow) => flow.id === id));
    });
    host = document.createElement("div");
    root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

async function render() {
    await act(async () => root.render(<WorkflowToolComponent orgId="org"
        output={{ type: "workforce-workflow", directUrl: "/excelsior/?orgId=org&flowId=manager&channelId=ch" }} />));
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
    list.mockResolvedValueOnce([draft, empty]);
    spec.mockResolvedValueOnce(draft).mockResolvedValueOnce(empty);
    await render();
    await select("draft");
    expect(list).toHaveBeenCalledWith({ orgId: "org" });
    expect(spec).toHaveBeenCalledWith("draft", { orgId: "org", queryParams: { replaceIdsWithNames: "true" } });
    const connections = [...host.querySelectorAll("polyline title")].map(n => n.textContent);
    expect(connections).toEqual(expect.arrayContaining(["Inbox → Review (Trigger, Input · message)",
        "Review → Revise (Subtask)", "Review → Publish (Subtask, Input · notes)", "Revise → Publish (Input · notes)", "Publish → Inbox (Output)"]));
    await click("Stored spec");
    expect(JSON.parse(host.querySelector("pre").textContent)).toEqual(draft);
    await click("Graph");
    expect(spec).toHaveBeenCalledTimes(1);
    await select("empty");
    expect(host.textContent).toContain("No steps or objects");
    await click("Stored spec");
    expect(JSON.parse(host.querySelector("pre").textContent)).toEqual(empty);
});

test("shows loading and discards a late response after switching workflows", async () => {
    let finish;
    list.mockResolvedValueOnce([draft, empty]);
    spec.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
        .mockResolvedValueOnce(empty);
    await render();
    await select("draft");
    expect(host.querySelector('[role="status"]').textContent).toContain("Loading workflow spec");
    await select("empty");
    await act(async () => finish(draft));
    await click("Stored spec");
    expect(JSON.parse(host.querySelector("pre").textContent)).toEqual(empty);
});

test("retries list failures and reports an empty workflow list", async () => {
    list.mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce([]);
    await render();
    expect(host.querySelector('[role="alert"]').textContent).toContain("Could not load workflows. Offline");
    await click("Retry");
    expect(host.textContent).toContain("No workflows available");
});

test("a missing or mismatched spec cannot be shown under the selected workflow", async () => {
    list.mockResolvedValueOnce([draft]);
    spec.mockRejectedValueOnce(new Error("Not Found")).mockResolvedValueOnce(empty).mockResolvedValueOnce(draft);
    await render();
    expect(host.querySelector('[role="alert"]').textContent).toContain("Could not load the stored workflow spec. Not Found");
    await click("Retry");
    expect(host.querySelector('[role="alert"]').textContent).toContain("requested workflow spec is unavailable");
    await click("Retry");
    expect(host.querySelector("svg").getAttribute("aria-label")).toBe("Release review workflow graph");
});
