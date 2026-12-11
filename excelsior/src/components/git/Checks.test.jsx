import { act } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { WorkforceAPIClient } from "workforce-api-client";
import { ChecksComponent } from "./Checks";

jest.mock("workforce-api-client", () => ({ WorkforceAPIClient: {
    GitRepositoryAPI: {
        listCheckRuns: jest.fn(),
        getCheckRun: jest.fn(),
        rerunCheckRun: jest.fn(),
        cancelCheckRun: jest.fn(),
    },
} }));

const api = WorkforceAPIClient.GitRepositoryAPI;
const repository = { id: "r1", orgId: "org", name: "app", defaultBranch: "main", cloneUrl: "http://localhost/git/org/app.git" };
const commit = "a".repeat(40);
let host, root, runs;

const run = (fields) => ({
    id: "c1", orgId: "org", repositoryId: "r1", job: "build", profile: "app", trigger: "pull_request", branch: "feature",
    commit, pullRequestId: "p1", pullRequestNumber: 1, status: "passed", timeoutMinutes: 30, exitCode: 0,
    queuedAt: 1_000, startedAt: 2_000, finishedAt: 193_000, ...fields,
});

beforeAll(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
    runs = [run(), run({ id: "c2", job: "lint", status: "failed", exitCode: 1 }), run({ id: "c3", job: "old", commit: "b".repeat(40) })];
    api.listCheckRuns.mockImplementation(async () => runs);
    api.getCheckRun.mockImplementation(async (_repositoryId, id) => ({ ...runs.find((found) => found.id === id), output: "built\nall good" }));
    api.rerunCheckRun.mockImplementation(async () => {
        const again = run({ id: "c4", job: "lint", status: "queued", exitCode: undefined, startedAt: undefined, finishedAt: undefined });
        runs = [again, ...runs];
        return again;
    });
    api.cancelCheckRun.mockImplementation(async (_repositoryId, id) => {
        runs = runs.map((found) => found.id === id ? { ...found, status: "cancelled", error: "Cancelled." } : found);
        return runs.find((found) => found.id === id);
    });
    host = document.createElement("div");
    root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

const render = async (props) => {
    await act(async () => root.render(<ChecksComponent orgId="org" repository={repository} title="Checks" query={{ pullRequest: 1 }} commit={commit} canWrite empty="No checks." {...props} />));
};
const button = (text) => [...host.querySelectorAll("button")].find((b) => b.textContent.includes(text));
const click = async (element) => {
    await act(async () => Simulate.click(element));
};

test("lists the runs of the pull request's current commit, with how they went", async () => {
    await render();
    expect(api.listCheckRuns).toHaveBeenCalledWith("r1", { pullRequest: 1 }, { orgId: "org" });
    expect(host.textContent).toContain("Passedbuild#1 · aaaaaaaaaa");
    expect(host.textContent).toContain("in 3m 11s");
    expect(host.textContent).toContain("Failedlint");
    expect(host.textContent).not.toContain("old");
});

test("opens a run with its output and runs it again", async () => {
    await render();
    await click(button("Failedlint"));
    expect(api.getCheckRun).toHaveBeenCalledWith("r1", "c2", { orgId: "org" });
    expect(host.querySelector("pre").textContent).toBe("built\nall good");
    expect(host.textContent).toContain("exit code 1");
    await click(button("Run again"));
    expect(api.rerunCheckRun).toHaveBeenCalledWith("r1", "c2", { orgId: "org" });
    expect(host.textContent).toContain("Waiting for a machine that has this repository and the app build profile.");
    expect(button("Cancel run")).toBeTruthy();
});

test("cancels a queued run", async () => {
    runs = [run({ status: "queued", exitCode: undefined, startedAt: undefined, finishedAt: undefined })];
    await render();
    await click(button("Queuedbuild"));
    await click(button("Cancel run"));
    expect(api.cancelCheckRun).toHaveBeenCalledWith("r1", "c1", { orgId: "org" });
    expect(host.textContent).toContain("Cancelled.");
    expect(button("Run again")).toBeTruthy();
});

test("shows readers runs without the buttons, and says when there are none", async () => {
    await render({ canWrite: false });
    await click(button("Passedbuild"));
    expect(button("Run again")).toBeUndefined();
    runs = [];
    await render({ query: { limit: 20 }, commit: undefined });
    expect(host.textContent).toContain("No checks.");
});
