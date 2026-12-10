import { expect } from "chai";
import { randomUUID } from "crypto";
import { Subscription } from "rxjs";
import { Sequelize } from "sequelize-typescript";
import { CodingAgentBroker } from "../../../src/coding_agent/broker.js";
import { CodingAgentDb } from "../../../src/coding_agent/db.coding_agent.js";
import { TaskWorkspaceDb } from "../../../src/coding_agent/db.task_workspace.js";
import { CodingAgentWorkspaceCommand, CodingAgentWorkspaceEvent } from "../../../src/coding_agent/model.js";
import { CodingAgentRelay } from "../../../src/coding_agent/relay.js";
import { WorkspaceManager } from "../../../src/coding_agent/workspace_manager.js";
import { UserDb } from "../../../src/identity/db.user.js";
import { TaskExecutionUserDb } from "../../../src/objects/task/db.task_execution_users.js";
import { CodingTool } from "../../../src/objects/tool/impl/coding/coding_tool.js";
import { ToolRequest } from "../../../src/objects/tool/model.js";
import { createBasicFlow, createBasicTask, createBasicWorker, createOrg, createTaskExecution, createUser, newDb } from "../../helpers/db.js";

const commit = "c".repeat(40);

describe("Coding tool", () => {
    let sequelize: Sequelize;
    let orgId: string;
    let ownerId: string;
    let machine: CodingAgentDb;
    let workerId: string;
    let taskExecutionId: string;
    let commands: CodingAgentWorkspaceCommand[];
    let answer: (command: CodingAgentWorkspaceCommand) => CodingAgentWorkspaceEvent | undefined;
    const subscriptions: Subscription[] = [];
    const waits = { ...WorkspaceManager.waits };

    const tool = (variables: Record<string, unknown> = {}) => new CodingTool({
        id: randomUUID(),
        orgId,
        name: "Coding",
        description: "",
        type: "coding-tool",
        variables: { repository: "https://github.com/Acme/app.git", base_branch: "develop", ...variables },
    });

    const request = (coding: CodingTool, name: string, args: Record<string, unknown> = {}): ToolRequest => ({
        toolId: coding.config.id!,
        requestId: randomUUID(),
        taskExecutionId,
        workerId,
        timestamp: Date.now(),
        toolCall: {
            name,
            arguments: args,
            call_id: randomUUID(),
        },
    });

    before(() => {
        sequelize = newDb();
        Object.assign(WorkspaceManager.waits, { open: 200, push: 200, checkout: 200, close: 200 });
    });

    beforeEach(async () => {
        await sequelize.sync({ force: true });
        orgId = randomUUID();
        ownerId = randomUUID();
        await createOrg(orgId);
        await createUser(ownerId, orgId, ["developer"]);
        machine = await CodingAgentDb.create({ orgId, userId: ownerId, name: "Laptop", secretDigest: randomUUID(), connectionId: randomUUID(), lastSeenAt: new Date() });
        workerId = (await createBasicWorker(orgId, { machine: machine.id })).id;
        const flow = await createBasicFlow(orgId);
        const task = await createBasicTask(orgId, flow.id);
        taskExecutionId = (await createTaskExecution(orgId, task.id)).id;
        await TaskExecutionUserDb.create({ taskExecutionId, userId: ownerId });
        commands = [];
        answer = (command) => {
            const reply = { workspaceId: command.workspaceId, requestId: command.requestId };
            switch (command.type) {
                case "workspace-open":
                    return { type: "workspace-opened", ...reply, path: `/Users/me/.workforce-agent/worktrees/${command.workspaceId}`, commit };
                case "workspace-push":
                    return { type: "workspace-pushed", ...reply, branch: command.branch, commit };
                case "workspace-checkout":
                    return { type: "workspace-checked-out", ...reply, branch: command.branch, commit };
                case "workspace-close":
                    return { type: "workspace-closed", ...reply };
            }
        };
        subscriptions.push((await CodingAgentBroker.workspaceCommands("in-memory")).subscribe((command) => {
            commands.push(command);
            const event = answer(command);
            if (event) {
                setTimeout(() => {
                    CodingAgentRelay.handleWorkspaceEvent(machine, event as unknown as Record<string, unknown>).catch(() => undefined);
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

    it("opens the task's worktree on its worker's machine when the task starts", async () => {
        const coding = tool();
        await coding.initSession(taskExecutionId, workerId);
        expect(commands[0]).to.deep.include({ type: "workspace-open", agentId: machine.id, repository: "github.com/Acme/app", baseBranch: "develop" });
        const workspace = await WorkspaceManager.forTool(taskExecutionId, coding.config.id!);
        expect(workspace?.status).to.equal("open");
    });

    it("makes no worktree for a task its machine's owner doesn't have alone", async () => {
        const teammate = randomUUID();
        await UserDb.create({ id: teammate, username: "teammate", email: "t@example.com", firstName: "t", lastName: "m" });
        await TaskExecutionUserDb.create({ taskExecutionId, userId: teammate });
        const coding = tool();
        const error = await coding.initSession(taskExecutionId, workerId).then(() => undefined, (e: Error) => e);
        expect(error?.message).to.contain("owner of its machine");
        const response = await coding.execute(request(coding, "commit_and_push", { branch_name: "fix", message: "Fix" }));
        expect(response.success).to.equal(false);
        expect(response.machine_message).to.contain("no worktree");
    });

    it("offers pushing only when it isn't read-only", async () => {
        expect((await tool().schema()).functions.map((f) => f.name)).to.deep.equal(["commit_and_push", "check_out_branch", "get_collaboration_link"]);
        expect((await tool({ read_only: true }).schema()).functions.map((f) => f.name)).to.deep.equal(["check_out_branch", "get_collaboration_link"]);
        expect(await tool({ repository: "not a repository" }).validateObject()).to.equal(false);
    });

    it("pushes the task's branch, then adds to it", async () => {
        const coding = tool({ build_profile: "test" });
        await coding.initSession(taskExecutionId, workerId);
        const first = await coding.execute(request(coding, "commit_and_push", { branch_name: "Fix login timeout", message: "Fix the login timeout" }));
        expect(first.success).to.equal(true);
        expect(commands[1]).to.deep.include({ type: "workspace-push", branch: "Fix-login-timeout", existing: false, message: "Fix the login timeout", buildProfile: "test" });
        expect(first.machine_message).to.contain(`Pushed commit ${commit} to branch Fix-login-timeout of github.com/Acme/app`);
        expect(first.machine_message).to.contain("https://github.com/Acme/app/tree/Fix-login-timeout");

        const second = await coding.execute(request(coding, "commit_and_push", { message: "Add a test" }));
        expect(second.success).to.equal(true);
        expect(commands[2]).to.deep.include({ branch: "Fix-login-timeout", existing: true });
    });

    it("explains a push it couldn't make", async () => {
        const coding = tool();
        await coding.initSession(taskExecutionId, workerId);
        expect((await coding.execute(request(coding, "commit_and_push", { branch_name: "fix" }))).machine_message).to.contain("commit message");
        expect((await coding.execute(request(coding, "commit_and_push", { message: "Fix" }))).machine_message).to.contain("branch name");
        answer = (command) => command.type === "workspace-push" ? { type: "workspace-failed", workspaceId: command.workspaceId, requestId: command.requestId, message: "The build failed (npm test)" } : undefined;
        const failed = await coding.execute(request(coding, "commit_and_push", { branch_name: "fix", message: "Fix" }));
        expect(failed).to.include({ success: false, machine_message: "The build failed (npm test)" });
        const readOnly = tool({ read_only: true });
        expect((await readOnly.execute(request(readOnly, "commit_and_push", { branch_name: "fix", message: "Fix" }))).success).to.equal(false);
    });

    it("checks out a branch and shares where the worktree is", async () => {
        const coding = tool();
        await coding.initSession(taskExecutionId, workerId);
        const checkedOut = await coding.execute(request(coding, "check_out_branch", { branch_name: "feature/login" }));
        expect(checkedOut.machine_message).to.contain("feature/login");
        const link = await coding.execute(request(coding, "get_collaboration_link"));
        const workspace = await WorkspaceManager.forTool(taskExecutionId, coding.config.id!);
        expect(link.machine_message).to.contain(`vscode://file/Users/me/.workforce-agent/worktrees/${workspace!.id}`);
        expect(link.machine_message).to.contain("on Laptop");
        expect(link.machine_message).to.contain("Its branch is feature/login");
    });

    it("removes only its own worktree when the task ends", async () => {
        const coding = tool();
        const other = tool();
        await coding.initSession(taskExecutionId, workerId);
        await other.initSession(taskExecutionId, workerId);
        await coding.workCompleteCallback(taskExecutionId);
        const statuses = (await TaskWorkspaceDb.findAll()).map((workspace) => [workspace.toolId, workspace.status]);
        expect(statuses).to.deep.include.members([[coding.config.id, "closed"], [other.config.id, "open"]]);
    });
});
