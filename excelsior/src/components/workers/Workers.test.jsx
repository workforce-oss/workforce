import { act } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { WorkforceAPIClient } from "workforce-api-client";
import { WorkersComponent } from "./Workers";

jest.mock("workforce-api-client", () => ({ WorkforceAPIClient: {
    init: jest.fn(),
    UserAPI: { get: jest.fn() },
    WorkerAPI: { list: jest.fn(), create: jest.fn(), update: jest.fn(), delete: jest.fn() },
    CredentialAPI: { list: jest.fn(), create: jest.fn() },
    SkillAPI: { list: jest.fn() },
    CodingAgentAPI: { list: jest.fn() },
} }));
// Jest here can't resolve the package's "./model" export, so the test brings its own model lists.
jest.mock("workforce-core/model", () => ({
    anthropicModels: ["claude-sonnet-4-6"],
    openAIModels: ["gpt-4.1"],
    openAIRealtimeModels: [],
    googleModels: ["gemini-2.5-pro"],
    groqModels: [],
    subscriptionModels: { "subscription-google": "google", "subscription-openai": "openai", "subscription-anthropic": "anthropic" },
}), { virtual: true });
jest.mock("workforce-ui-core", () => ({
    Auth: { init() {}, session: async () => ({ auth: { accessToken: "test" } }), getUserId: () => "owner" },
}));

const api = WorkforceAPIClient;
let host, root, workers, machines;

beforeAll(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
    workers = [];
    machines = [];
    api.UserAPI.get.mockResolvedValue({ id: "owner", relations: [{ orgId: "org", userId: "owner", role: "admin" }] });
    api.WorkerAPI.list.mockImplementation(async () => workers);
    api.WorkerAPI.create.mockImplementation(async (worker) => {
        const saved = { ...worker, id: "w" + (workers.length + 1) };
        workers = [...workers, saved];
        return saved;
    });
    api.CredentialAPI.list.mockResolvedValue([]);
    api.CredentialAPI.create.mockImplementation(async (credential) => ({ ...credential, id: "c1" }));
    api.SkillAPI.list.mockResolvedValue([{ orgId: "org", name: "research" }]);
    api.CodingAgentAPI.list.mockImplementation(async () => machines);
    host = document.createElement("div");
    root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

const render = async () => {
    await act(async () => root.render(<WorkersComponent />));
};
const type = (selector, value) => {
    const input = host.querySelector(selector);
    act(() => {
        input.value = value;
        Simulate.change(input);
    });
};
const choose = (value, select = host.querySelector("select")) => {
    act(() => {
        select.value = value;
        Simulate.change(select);
    });
};
const submit = async () => {
    await act(async () => Simulate.submit(host.querySelector("form")));
};

test("a first worker with an API key stores the key as a credential and refers to it by name", async () => {
    await render();
    expect(host.textContent).toContain("Add your first worker");
    type("input[placeholder='Research assistant']", "Writer");
    choose("claude-sonnet-4-6");
    expect(host.textContent).toContain("Anthropic API key");
    type("input[type=password]", " sk-test ");
    type("input[placeholder='writing, research']", "writing, research,");
    await submit();
    expect(api.CredentialAPI.create).toHaveBeenCalledWith(
        { orgId: "org", name: "Writer Anthropic key", description: "Anthropic API key for Writer", type: "ai-worker", variables: { api_token: "sk-test" } },
        { orgId: "org" },
    );
    const [worker] = api.WorkerAPI.create.mock.calls[0];
    expect(worker).toMatchObject({ orgId: "org", name: "Writer", type: "ai-worker", credential: "Writer Anthropic key", skills: ["writing", "research"] });
    expect(worker.variables).toEqual({ model: "claude-sonnet-4-6" });
    expect(host.querySelector("nav[aria-label=Workers]").textContent).toContain("Writer");
});

test("a subscription worker runs on one of the user's machines, without a credential", async () => {
    machines = [
        { id: "laptop", orgId: "org", userId: "owner", name: "Laptop", status: "online" },
        { id: "desktop", orgId: "org", userId: "owner", name: "Desktop", status: "offline" },
        { id: "pending", orgId: "org", userId: "owner", name: "New", status: "pairing" },
    ];
    await render();
    type("input[placeholder='Research assistant']", "Coordinator");
    expect(host.querySelector("input[type=password]")).toBeNull();
    const runsOn = host.querySelectorAll("select")[1];
    expect([...runsOn.options].map((option) => option.textContent)).toEqual(["Laptop", "Desktop (offline)"]);
    choose("desktop", runsOn);
    await submit();
    expect(api.CredentialAPI.create).not.toHaveBeenCalled();
    const [worker] = api.WorkerAPI.create.mock.calls[0];
    expect(worker.credential).toBeUndefined();
    expect(worker.variables).toEqual({ model: "subscription-openai", machine: "desktop" });
});

test("without a registered machine a subscription points to registering one", async () => {
    await render();
    // The default is an API-key model then.
    expect(host.querySelector("select").value).toBe("claude-sonnet-4-6");
    type("input[placeholder='Research assistant']", "Coordinator");
    choose("subscription-openai");
    const register = [...host.querySelectorAll("a")].find((link) => link.textContent === "Register a machine");
    expect(register.getAttribute("href")).toBe("?view=coding&orgId=org");
    expect(host.querySelector("form button:not([type=button])").disabled).toBe(true);
});

test("a person worker sends tasks to the signed-in user", async () => {
    await render();
    type("input[placeholder='Research assistant']", "Reviewer");
    const person = [...host.querySelectorAll("input[type=radio]")].find((radio) => radio.parentElement.textContent.includes("A person"));
    act(() => Simulate.change(person, { target: { checked: true } }));
    await submit();
    const [worker] = api.WorkerAPI.create.mock.calls[0];
    expect(worker).toMatchObject({ type: "human-worker", variables: { user_id: "owner" } });
    expect(worker.credential).toBeUndefined();
});
