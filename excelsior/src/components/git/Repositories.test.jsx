import { act } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { WorkforceAPIClient } from "workforce-api-client";
import { RepositoriesComponent } from "./Repositories";

jest.mock("workforce-api-client", () => ({ WorkforceAPIClient: {
    init: jest.fn(),
    UserAPI: { get: jest.fn() },
    GitRepositoryAPI: { list: jest.fn(), create: jest.fn(), update: jest.fn(), delete: jest.fn(), listPullRequests: jest.fn(), listCheckRuns: jest.fn(), getCheckRun: jest.fn() },
    AccessTokenAPI: { list: jest.fn(), createToken: jest.fn(), delete: jest.fn() },
} }));
jest.mock("react-markdown", () => ({ children }) => children);
jest.mock("workforce-ui-core", () => ({
    Auth: { init() {}, session: async () => ({ auth: { accessToken: "test" } }), getUserId: () => "owner" },
}));

const api = WorkforceAPIClient;
let host, root, repositories, role;

beforeAll(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
    repositories = [];
    role = "admin";
    api.UserAPI.get.mockImplementation(async () => ({ id: "owner", relations: [{ orgId: "org", userId: "owner", role }] }));
    api.GitRepositoryAPI.list.mockImplementation(async () => repositories);
    api.GitRepositoryAPI.create.mockImplementation(async (repository) => {
        const saved = { ...repository, id: "r1", orgId: "org", cloneUrl: `http://localhost/workforce-api/git/org/${repository.name}.git` };
        repositories = [...repositories, saved];
        return saved;
    });
    api.AccessTokenAPI.list.mockResolvedValue([]);
    api.GitRepositoryAPI.listPullRequests.mockResolvedValue([]);
    api.GitRepositoryAPI.listCheckRuns.mockResolvedValue([]);
    api.AccessTokenAPI.createToken.mockImplementation(async (request) => ({ id: "t1", orgId: "org", userId: "owner", name: request.name, expiresAt: Date.now() + 86_400_000, token: "wfpat_secret" }));
    host = document.createElement("div");
    root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

const render = async () => {
    await act(async () => root.render(<RepositoriesComponent />));
};
const type = (input, value) => {
    act(() => {
        input.value = value;
        Simulate.change(input);
    });
};

test("an admin creates a repository and sees how to clone it", async () => {
    await render();
    const form = host.querySelector("form");
    expect(form.textContent).toContain("New repository");
    type(form.querySelector("input[placeholder=app]"), "app");
    await act(async () => Simulate.submit(form));
    expect(api.GitRepositoryAPI.create).toHaveBeenCalledWith({ name: "app", description: undefined, defaultBranch: "main" }, { orgId: "org" });
    expect(host.querySelector("nav[aria-label=Repositories]").textContent).toContain("app");
    expect(host.textContent).toContain("http://localhost/workforce-api/git/org/app.git");
    expect(host.textContent).toContain("workforce-agent repo add http://localhost/workforce-api/git/org/app.git");
});

test("members who aren't admins can read but not create or change repositories", async () => {
    role = "developer";
    repositories = [{ id: "r1", orgId: "org", name: "app", defaultBranch: "main", cloneUrl: "http://localhost/workforce-api/git/org/app.git" }];
    await render();
    expect(host.textContent).not.toContain("New repository");
    expect(host.textContent).not.toContain("Delete repository");
    expect(host.textContent).toContain("http://localhost/workforce-api/git/org/app.git");
});

test("a new access token is shown once and not kept in the list", async () => {
    await render();
    const form = [...host.querySelectorAll("form")].find((f) => f.textContent.includes("Create token"));
    type(form.querySelector("input[placeholder='laptop git']"), "laptop git");
    await act(async () => Simulate.submit(form));
    expect(api.AccessTokenAPI.createToken).toHaveBeenCalledWith({ name: "laptop git", expiresInDays: 90 }, { orgId: "org" });
    expect(host.textContent).toContain("wfpat_secret");
    expect(host.textContent).toContain("won't be shown again");
});
