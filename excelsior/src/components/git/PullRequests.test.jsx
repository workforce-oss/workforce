import { act } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { WorkforceAPIClient } from "workforce-api-client";
import { PullRequestsComponent } from "./PullRequests";

jest.mock("workforce-api-client", () => ({ WorkforceAPIClient: {
    GitRepositoryAPI: {
        branches: jest.fn(),
        listPullRequests: jest.fn(),
        getPullRequest: jest.fn(),
        pullRequestDiff: jest.fn(),
        openPullRequest: jest.fn(),
        commentOnPullRequest: jest.fn(),
        reviewPullRequest: jest.fn(),
        changePullRequest: jest.fn(),
        listCheckRuns: jest.fn(),
        getCheckRun: jest.fn(),
        rerunCheckRun: jest.fn(),
        cancelCheckRun: jest.fn(),
    },
} }));
jest.mock("react-markdown", () => ({ children }) => children);

const api = WorkforceAPIClient.GitRepositoryAPI;
const repository = { id: "r1", orgId: "org", name: "app", defaultBranch: "main", cloneUrl: "http://localhost/git/org/app.git" };
let host, root, pullRequest, selected;

beforeAll(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
    jest.clearAllMocks();
    selected = [];
    pullRequest = {
        id: "p1", orgId: "org", repositoryId: "r1", number: 1, title: "Add greeting", body: "Says hi.",
        sourceBranch: "feature", targetBranch: "main", sourceCommit: "abc", authorId: "author", authorName: "author",
        status: "open", comments: [], reviews: [], mergeability: { mergeable: true },
    };
    api.listPullRequests.mockResolvedValue([pullRequest]);
    api.listCheckRuns.mockResolvedValue([]);
    api.branches.mockResolvedValue([{ name: "feature", commit: "abc" }, { name: "main", commit: "def" }]);
    api.getPullRequest.mockImplementation(async () => pullRequest);
    api.pullRequestDiff.mockResolvedValue({ base: "def", head: "abc", truncated: false, files: [
        { path: "greeting.txt", status: "added", additions: 1, deletions: 0, binary: false, patch: "@@ -0,0 +1 @@\n+hi there" },
    ] });
    api.commentOnPullRequest.mockImplementation(async (_repo, _number, comment) => ({ id: "c1", pullRequestId: "p1", authorId: "me", authorName: "me", commit: "abc", ...comment }));
    api.changePullRequest.mockImplementation(async () => {
        pullRequest = { ...pullRequest, status: "merged", mergeCommit: "1234567890ab", mergeability: undefined };
        return pullRequest;
    });
    host = document.createElement("div");
    root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

const render = async (props) => {
    await act(async () => root.render(<PullRequestsComponent orgId="org" repository={repository} userId="me" canWrite onSelect={(n) => selected.push(n)} {...props} />));
};
const button = (text) => [...host.querySelectorAll("button")].find((b) => b.textContent === text);

test("lists open pull requests and opens one", async () => {
    await render();
    expect(api.listPullRequests).toHaveBeenCalledWith("r1", "open", { orgId: "org" });
    expect(host.textContent).toContain("Add greeting");
    await act(async () => Simulate.click(host.querySelector("li button")));
    expect(selected).toEqual([1]);
});

test("opens a pull request from one branch into the default branch", async () => {
    api.openPullRequest.mockResolvedValue({ ...pullRequest, number: 2 });
    await render();
    await act(async () => Simulate.click(button("New pull request")));
    expect(host.querySelector("select[aria-label='Source branch']").value).toBe("feature");
    expect(host.querySelector("select[aria-label='Target branch']").value).toBe("main");
    const title = host.querySelector("form input");
    act(() => {
        title.value = "Add greeting";
        Simulate.change(title);
    });
    await act(async () => Simulate.submit(host.querySelector("form")));
    expect(api.openPullRequest).toHaveBeenCalledWith("r1", { title: "Add greeting", body: undefined, sourceBranch: "feature", targetBranch: "main" }, { orgId: "org" });
    expect(selected).toEqual([2]);
});

test("shows the diff, takes a line comment and merges", async () => {
    await render({ number: 1 });
    expect(host.textContent).toContain("feature");
    expect(host.textContent).toContain("hi there");
    expect(host.textContent).toContain("These branches merge cleanly.");

    await act(async () => Simulate.click(host.querySelector("button[aria-label='Comment on line 1 of greeting.txt']")));
    const textarea = host.querySelector("textarea[aria-label='Comment on line']");
    act(() => {
        textarea.value = "Say hello?";
        Simulate.change(textarea);
    });
    await act(async () => Simulate.submit(textarea.closest("form")));
    expect(api.commentOnPullRequest).toHaveBeenCalledWith("r1", 1, { body: "Say hello?", path: "greeting.txt", line: 1 }, { orgId: "org" });
    expect(host.textContent).toContain("Say hello?");

    await act(async () => Simulate.click(button("Merge pull request")));
    expect(api.changePullRequest).toHaveBeenCalledWith("r1", 1, "merge", { orgId: "org" });
    expect(host.textContent).toContain("Merged as 1234567890");
});

test("the author can't review, and conflicts block merging", async () => {
    pullRequest = { ...pullRequest, authorId: "me", mergeability: { mergeable: false, conflicts: ["README.md"] } };
    await render({ number: 1 });
    expect(host.textContent).not.toContain("Submit review");
    expect(host.textContent).toContain("Conflicts in README.md");
    expect(button("Merge pull request").disabled).toBe(true);
});

test("shows the checks of the pull request's current version", async () => {
    api.listCheckRuns.mockResolvedValue([
        { id: "c1", orgId: "org", repositoryId: "r1", job: "build", profile: "app", trigger: "pull_request", branch: "feature", commit: "abc", pullRequestNumber: 1, status: "passed", timeoutMinutes: 30, exitCode: 0 },
        { id: "c0", orgId: "org", repositoryId: "r1", job: "build", profile: "app", trigger: "pull_request", branch: "feature", commit: "older", pullRequestNumber: 1, status: "failed", timeoutMinutes: 30, exitCode: 1 },
    ]);
    await render({ number: 1 });
    expect(api.listCheckRuns).toHaveBeenCalledWith("r1", { pullRequest: 1 }, { orgId: "org" });
    expect(host.textContent).toContain("Passedbuild");
    expect(host.textContent).not.toContain("Failedbuild");
});

test("waits for required checks to merge, and refreshes the pull request with its checks", async () => {
    const run = { id: "c1", orgId: "org", repositoryId: "r1", job: "build", profile: "app", trigger: "pull_request", branch: "feature", commit: "abc", pullRequestNumber: 1, status: "running", timeoutMinutes: 30 };
    api.listCheckRuns.mockResolvedValue([run]);
    pullRequest = { ...pullRequest, mergeability: { mergeable: false, reason: "Required checks haven't passed: build is running", requiredChecks: [{ job: "build", status: "running", checkRunId: "c1" }] } };
    await render({ number: 1 });
    expect(host.textContent).toContain("Required checks haven't passed: build is running.");
    expect(host.textContent).toContain("Runningbuildrequired");
    expect(button("Merge pull request").disabled).toBe(true);

    api.listCheckRuns.mockResolvedValue([{ ...run, status: "passed", exitCode: 0 }]);
    pullRequest = { ...pullRequest, mergeability: { mergeable: true, requiredChecks: [{ job: "build", status: "passed", checkRunId: "c1" }] } };
    await act(async () => Simulate.click(button("Refresh")));
    expect(host.textContent).toContain("Passedbuildrequired");
    expect(button("Merge pull request").disabled).toBe(false);
});
