import { expect } from "chai";
import { randomUUID } from "crypto";
import { Subscription } from "rxjs";
import { Sequelize } from "sequelize-typescript";
import { CodingAgentBroker } from "../../src/coding_agent/broker.js";
import { CodingAgentDb } from "../../src/coding_agent/db.coding_agent.js";
import { TaskWorkspaceDb } from "../../src/coding_agent/db.task_workspace.js";
import { CodingAgentSessionCommand, CodingAgentWorkspaceCommand, CodingAgentWorkspaceEvent } from "../../src/coding_agent/model.js";
import { CodingAgentRelay } from "../../src/coding_agent/relay.js";
import { WorkspaceManager } from "../../src/coding_agent/workspace_manager.js";
import { WorkerSessionDb } from "../../src/objects/worker/db.worker_session.js";
import { WorkerSessionManager } from "../../src/objects/worker/session_manager.js";
import { createBasicFlow, createBasicTask, createBasicWorker, createOrg, createTaskExecution, createUser, newDb } from "../helpers/db.js";

const commit = "a".repeat(40);
const pushed = "b".repeat(40);

describe("Task workspaces on machines", () => {
    let sequelize: Sequelize;
    let orgId: string;
    let machine: CodingAgentDb;
    let other: CodingAgentDb;
    let taskExecutionId: string;
    let commands: CodingAgentWorkspaceCommand[];
    // What the stand-in machine answers; undefined stays silent.
    let answer: (command: CodingAgentWorkspaceCommand) => CodingAgentWorkspaceEvent | undefined;
    const subscriptions: Subscription[] = [];
    const waits = { ...WorkspaceManager.waits };

    const open = () => WorkspaceManager.open({ orgId, taskExecutionId, agentId: machine.id, repository: "github.com/acme/app", baseBranch: "main" });

    before(() => {
        sequelize = newDb();
        Object.assign(WorkspaceManager.waits, { open: 200, push: 200, checkout: 200, close: 200 });
    });

    beforeEach(async () => {
        await sequelize.sync({ force: true });
        orgId = randomUUID();
        const userId = randomUUID();
        await createOrg(orgId);
        await createUser(userId, orgId);
        // Online: the relay has a connection for it.
        machine = await CodingAgentDb.create({ orgId, userId, name: "Laptop", secretDigest: randomUUID(), connectionId: randomUUID(), lastSeenAt: new Date() });
        other = await CodingAgentDb.create({ orgId, userId, name: "Desktop", secretDigest: randomUUID() });
        const flow = await createBasicFlow(orgId);
        const task = await createBasicTask(orgId, flow.id);
        taskExecutionId = (await createTaskExecution(orgId, task.id)).id;
        commands = [];
        answer = (command) => {
            switch (command.type) {
                case "workspace-open":
                    return { type: "workspace-opened", workspaceId: command.workspaceId, requestId: command.requestId, path: `/agent/worktrees/${command.workspaceId}`, commit };
                case "workspace-push":
                    return { type: "workspace-pushed", workspaceId: command.workspaceId, requestId: command.requestId, branch: command.branch, commit: pushed };
                case "workspace-checkout":
                    return { type: "workspace-checked-out", workspaceId: command.workspaceId, requestId: command.requestId, branch: command.branch, commit };
                case "workspace-close":
                    return { type: "workspace-closed", workspaceId: command.workspaceId, requestId: command.requestId };
            }
        };
        subscriptions.push((await CodingAgentBroker.workspaceCommands("in-memory")).subscribe((command) => {
            commands.push(command);
            const event = answer(command);
            if (event) {
                const agent = command.agentId === machine.id ? machine : other;
                setTimeout(() => {
                    CodingAgentRelay.handleWorkspaceEvent(agent, event as unknown as Record<string, unknown>).catch(() => undefined);
                }, 5);
            }
        }));
    });

    afterEach(() => {
        subscriptions.splice(0).forEach((subscription) => subscription.unsubscribe());
    });

    after(async () => {
        Object.assign(WorkspaceManager.waits, waits);
        await sequelize.close();
    });

    it("asks the machine for a worktree and records where it is", async () => {
        const workspace = await open();
        expect(workspace.toModel()).to.deep.include({ status: "open", path: `/agent/worktrees/${workspace.id}`, commit, repository: "github.com/acme/app", baseBranch: "main" });
        expect(commands[0]).to.deep.include({ type: "workspace-open", agentId: machine.id, workspaceId: workspace.id, repository: "github.com/acme/app", baseBranch: "main" });
        // Opening again returns the same worktree without asking.
        expect((await open()).id).to.equal(workspace.id);
        expect(commands).to.have.length(1);
    });

    it("leaves the workspace opening while the machine doesn't answer, and records a failed open", async () => {
        answer = () => undefined;
        expect((await open()).status).to.equal("opening");
        await TaskWorkspaceDb.destroy({ where: {} });
        answer = (command) => ({ type: "workspace-failed", workspaceId: command.workspaceId, requestId: command.requestId, message: "This machine has no checkout of github.com/acme/app" });
        const failed = await open();
        expect(failed.toModel()).to.deep.include({ status: "failed", error: "This machine has no checkout of github.com/acme/app" });
        const error = await WorkspaceManager.push(failed, { branch: "x", message: "m" }).then(() => undefined, (e: Error) => e);
        expect(error?.message).to.contain("no checkout");
    });

    it("pushes to a safe new branch first, then to the same branch", async () => {
        const workspace = await open();
        await WorkspaceManager.push(workspace, { branch: "Fix the login page!", message: "Fix login", buildProfile: "test" });
        expect(commands[1]).to.deep.include({ type: "workspace-push", branch: "Fix-the-login-page", existing: false, message: "Fix login", buildProfile: "test" });
        expect(workspace.toModel()).to.deep.include({ branch: "Fix-the-login-page", commit: pushed });
        await WorkspaceManager.push(workspace, { branch: "something else", message: "More" });
        expect(commands[2]).to.deep.include({ branch: "Fix-the-login-page", existing: true });
    });

    it("reports a failed push without ending the workspace", async () => {
        const workspace = await open();
        answer = (command) => command.type === "workspace-push" ? { type: "workspace-failed", workspaceId: command.workspaceId, requestId: command.requestId, message: "Build failed: npm test" } : undefined;
        const error = await WorkspaceManager.push(workspace, { branch: "fix", message: "m" }).then(() => undefined, (e: Error) => e);
        expect(error?.message).to.equal("Build failed: npm test");
        expect((await workspace.reload()).status).to.equal("open");
        expect(workspace.branch).to.equal(null);
    });

    it("won't push through an offline machine", async () => {
        const workspace = await open();
        await machine.update({ connectionId: null });
        const error = await WorkspaceManager.push(workspace, { branch: "fix", message: "m" }).then(() => undefined, (e: Error) => e);
        expect(error?.message).to.contain("offline");
    });

    it("checks out a branch that later pushes go to", async () => {
        const workspace = await open();
        await WorkspaceManager.checkout(workspace, "feature/login");
        expect(workspace.branch).to.equal("feature/login");
        await WorkspaceManager.push(workspace, { branch: "ignored", message: "m" });
        expect(commands.at(-1)).to.deep.include({ branch: "feature/login", existing: true });
    });

    it("makes branch names safe and never the base branch", () => {
        expect(WorkspaceManager.branchName("  feature/../x  ", "main")).to.equal("feature/x");
        expect(WorkspaceManager.branchName("fix: login @{now}", "main")).to.equal("fix-login-now");
        expect(WorkspaceManager.branchName("main", "main")).to.equal("main-change");
        expect(WorkspaceManager.branchName("///", "main")).to.equal("workforce-change");
        expect(WorkspaceManager.branchName("x.lock", "main")).to.equal("x");
        expect(WorkspaceManager.branchName("a".repeat(150), "main")).to.have.length(100);
    });

    it("closes the worktree, recording a branch the machine kept unpushed work on", async () => {
        const workspace = await open();
        answer = (command) => command.type === "workspace-close"
            ? { type: "workspace-closed", workspaceId: command.workspaceId, requestId: command.requestId, keptBranch: `workforce/${command.workspaceId}` }
            : undefined;
        await WorkspaceManager.closeForTask(taskExecutionId);
        expect((await workspace.reload()).toModel()).to.deep.include({ status: "closed", keptBranch: `workforce/${workspace.id}` });
    });

    it("on reconnect, opens the worktrees the machine lacks and removes the ones that ended", async () => {
        const kept = await open();
        const lost = await open().then(async (first) => {
            await first.update({ toolId: randomUUID() });
            return WorkspaceManager.open({ orgId, taskExecutionId, agentId: machine.id, repository: "github.com/acme/app", baseBranch: "main" });
        });
        answer = () => undefined;
        await WorkspaceManager.close(lost);
        expect(lost.status).to.equal("closing");
        const opening = await TaskWorkspaceDb.create({ orgId, taskExecutionId, agentId: machine.id, repository: "github.com/acme/web", baseBranch: "main", status: "opening" });
        commands = [];
        const unknown = randomUUID();
        await WorkspaceManager.resume(machine, [kept.id, unknown]);
        // The commands go out without waiting for the machine's answers.
        await new Promise((resolve) => setTimeout(resolve, 50));
        const sent = commands.map((command) => [command.type, command.workspaceId]);
        expect(sent).to.deep.include.members([
            ["workspace-close", lost.id],
            ["workspace-open", opening.id],
            ["workspace-close", unknown],
        ]);
        expect(sent).to.not.deep.include(["workspace-open", kept.id]);
    });

    it("drops another machine's reports and rejects malformed ones", async () => {
        const workspace = await open();
        expect(await CodingAgentRelay.handleWorkspaceEvent(other, { type: "workspace-closed", workspaceId: workspace.id, requestId: randomUUID() })).to.equal(true);
        expect((await workspace.reload()).status).to.equal("open");
        expect(await CodingAgentRelay.handleWorkspaceEvent(machine, { type: "workspace-pushed", workspaceId: workspace.id, requestId: randomUUID(), branch: "x", commit: "nope" })).to.equal(false);
        expect(await CodingAgentRelay.handleWorkspaceEvent(machine, { type: "workspace-opened", workspaceId: "x", requestId: randomUUID(), path: "/p", commit })).to.equal(false);
    });

    it("opens the task's harness session in its worktree", async () => {
        const workspace = await open();
        const worker = await createBasicWorker(orgId);
        const session = await WorkerSessionDb.create({ orgId, workerId: worker.id, taskExecutionId, agentId: machine.id, harness: "codex", status: "active", tokenDigest: "x", functions: "[]" });
        const sessionCommands: CodingAgentSessionCommand[] = [];
        subscriptions.push((await CodingAgentBroker.sessionCommands("in-memory")).subscribe((command) => sessionCommands.push(command)));
        await WorkerSessionManager.start(session);
        expect(sessionCommands[0]).to.deep.include({ type: "session-open", workspaceId: workspace.id });
    });
});
