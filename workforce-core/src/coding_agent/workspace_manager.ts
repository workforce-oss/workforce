import { randomUUID } from "crypto";
import { Op } from "sequelize";
import { Logger } from "../logging/logger.js";
import { CodingAgentBroker } from "./broker.js";
import { CodingAgentDb } from "./db.coding_agent.js";
import { TaskWorkspaceDb } from "./db.task_workspace.js";
import { CodingAgentWorkspaceCommand, CodingAgentWorkspaceEventEnvelope } from "./model.js";

const MAX_BRANCH_LENGTH = 100;

type WorkspaceRequest = CodingAgentWorkspaceCommand extends infer C ? C extends CodingAgentWorkspaceCommand ? Omit<C, "agentId" | "workspaceId" | "requestId"> : never : never;

/**
 * Tasks' worktrees on machines. Sends a machine what to do with a task's
 * worktree and waits for its answer; the relay records the answers on the
 * workspace as they arrive.
 */
export class WorkspaceManager {
    private static logger = Logger.getInstance("WorkspaceManager");

    // How long to wait for a machine's answer. An open is long enough to fetch and add a worktree (an offline
    // machine gets it when it reconnects); a push may run a build profile.
    static readonly waits = {
        open: 2 * 60_000,
        push: 35 * 60_000,
        checkout: 5 * 60_000,
        close: 2 * 60_000,
    };

    /**
     * Records a workspace for a task and asks the machine to make it. Returns
     * once the machine has answered, or with the workspace still opening when
     * the machine is offline: it gets the open when it reconnects.
     */
    static async open(args: { orgId: string, taskExecutionId: string, toolId?: string, agentId: string, repository: string, baseBranch: string }): Promise<TaskWorkspaceDb> {
        const existing = await TaskWorkspaceDb.findOne({
            where: {
                taskExecutionId: args.taskExecutionId,
                toolId: args.toolId ?? null,
                status: {
                    [Op.in]: ["opening", "open"],
                },
            },
        });
        const workspace = existing ?? await TaskWorkspaceDb.create({
            orgId: args.orgId,
            taskExecutionId: args.taskExecutionId,
            toolId: args.toolId ?? null,
            agentId: args.agentId,
            repository: args.repository,
            baseBranch: args.baseBranch,
            status: "opening",
        });
        if (workspace.status === "open") {
            return workspace;
        }
        await this.request(workspace, { type: "workspace-open", repository: workspace.repository, baseBranch: workspace.baseBranch }, this.waits.open);
        return workspace.reload();
    }

    /**
     * Commits the worktree and pushes it. The first push names the branch;
     * later pushes, or pushes after checking a branch out, go to the
     * workspace's branch.
     */
    static async push(workspace: TaskWorkspaceDb, args: { branch: string, message: string, buildProfile?: string }): Promise<TaskWorkspaceDb> {
        const branch = workspace.branch ?? this.branchName(args.branch, workspace.baseBranch);
        const answer = await this.requireAnswer(workspace, {
            type: "workspace-push",
            branch,
            existing: !!workspace.branch,
            message: args.message,
            ...(args.buildProfile ? { buildProfile: args.buildProfile } : {}),
        }, this.waits.push);
        if (answer.type === "workspace-failed") {
            throw new Error(answer.message);
        }
        return workspace.reload();
    }

    // Moves the worktree to an existing branch, which later pushes go to.
    static async checkout(workspace: TaskWorkspaceDb, branch: string): Promise<TaskWorkspaceDb> {
        const answer = await this.requireAnswer(workspace, { type: "workspace-checkout", branch }, this.waits.checkout);
        if (answer.type === "workspace-failed") {
            throw new Error(answer.message);
        }
        return workspace.reload();
    }

    /**
     * Asks the machine to remove the worktree. A machine that is offline
     * removes it when it reconnects.
     */
    static async close(workspace: TaskWorkspaceDb): Promise<TaskWorkspaceDb> {
        if (workspace.status === "closed" || workspace.status === "failed") {
            return workspace;
        }
        workspace.status = "closing";
        await workspace.save();
        await this.request(workspace, { type: "workspace-close" }, this.waits.close);
        return workspace.reload();
    }

    static async closeForTask(taskExecutionId: string, toolId?: string): Promise<void> {
        const workspaces = await TaskWorkspaceDb.findAll({
            where: {
                taskExecutionId,
                ...(toolId ? { toolId } : {}),
                status: {
                    [Op.in]: ["opening", "open"],
                },
            },
        });
        for (const workspace of workspaces) {
            await this.close(workspace);
        }
    }

    // A coding tool's workspace for a task: the latest, whatever its status.
    static async forTool(taskExecutionId: string, toolId: string): Promise<TaskWorkspaceDb | null> {
        return TaskWorkspaceDb.findOne({
            where: {
                taskExecutionId,
                toolId,
            },
            order: [["createdAt", "DESC"]],
        });
    }

    // The worktree a task's harness session on a machine works in: its first open one.
    static async forSession(taskExecutionId: string, agentId: string): Promise<TaskWorkspaceDb | null> {
        return TaskWorkspaceDb.findOne({
            where: {
                taskExecutionId,
                agentId,
                status: {
                    [Op.in]: ["opening", "open"],
                },
            },
            order: [["createdAt", "ASC"]],
        });
    }

    /**
     * A branch name made safe: letters, digits, '.', '_', '-' and '/' only,
     * never the base branch. The machine adds a suffix if the branch exists.
     */
    static branchName(requested: string, baseBranch: string): string {
        const cleaned = requested
            .trim()
            .replace(/[^A-Za-z0-9._/-]+/g, "-")
            .replace(/\/{2,}/g, "/")
            .replace(/\.{2,}/g, ".")
            // Git refuses a path part that starts with a dot.
            .replace(/(^|\/)\.+/g, "$1")
            .replace(/\/{2,}/g, "/")
            .replace(/(^[-./]+)|([-./]+$)/g, "")
            .replace(/\.lock$/, "")
            .slice(0, MAX_BRANCH_LENGTH)
            .replace(/[-./]+$/, "");
        const name = cleaned || "workforce-change";
        return name === baseBranch ? `${name}-change` : name;
    }

    // Sends a command and waits for its answer, failing when the machine is offline or doesn't answer.
    private static async requireAnswer(workspace: TaskWorkspaceDb, command: WorkspaceRequest, waitMs: number): Promise<CodingAgentWorkspaceEventEnvelope> {
        if (workspace.status !== "open") {
            throw new Error(workspace.status === "failed" ? `The task's worktree couldn't be made: ${workspace.error ?? "unknown error"}` : `The task's worktree is ${workspace.status}`);
        }
        const agent = await CodingAgentDb.findByPk(workspace.agentId);
        if (agent?.status() !== "online") {
            throw new Error("The worker's machine is offline. Start workforce-agent there and try again.");
        }
        const answer = await this.request(workspace, command, waitMs);
        if (!answer) {
            throw new Error("The worker's machine didn't answer in time.");
        }
        return answer;
    }

    private static async request(workspace: TaskWorkspaceDb, command: WorkspaceRequest, waitMs: number): Promise<CodingAgentWorkspaceEventEnvelope | undefined> {
        const requestId = randomUUID();
        const events = await CodingAgentBroker.workspaceEvents();
        const commands = await CodingAgentBroker.workspaceCommands();
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                subscription.unsubscribe();
                resolve(undefined);
            }, waitMs);
            const subscription = events.subscribe((event) => {
                if (event.requestId === requestId && event.workspaceId === workspace.id && event.agentId === workspace.agentId) {
                    clearTimeout(timer);
                    subscription.unsubscribe();
                    resolve(event);
                }
            });
            commands.next({
                ...command,
                agentId: workspace.agentId,
                workspaceId: workspace.id,
                requestId,
            } as CodingAgentWorkspaceCommand);
            this.logger.debug(`request() workspaceId=${workspace.id} type=${command.type} requestId=${requestId}`);
        });
    }

    /**
     * A machine reports the task worktrees it holds when it connects. It is
     * asked to make the open ones it lacks and to remove the rest.
     */
    static async resume(agent: CodingAgentDb, held: string[]): Promise<void> {
        const active = await TaskWorkspaceDb.findAll({
            where: {
                agentId: agent.id,
                status: {
                    [Op.in]: ["opening", "open", "closing"],
                },
            },
        });
        const send = (workspace: TaskWorkspaceDb, command: WorkspaceRequest) => {
            this.request(workspace, command, this.waits.open).catch((err: Error) => {
                this.logger.error(`resume() workspaceId=${workspace.id} error=${err.message}`);
            });
        };
        for (const workspace of active) {
            if (workspace.status === "closing") {
                send(workspace, { type: "workspace-close" });
            } else if (!held.includes(workspace.id)) {
                if (workspace.status === "open") {
                    workspace.status = "opening";
                    await workspace.save();
                }
                send(workspace, { type: "workspace-open", repository: workspace.repository, baseBranch: workspace.baseBranch });
            }
        }
        // Worktrees of workspaces that have ended, or that Workforce doesn't know.
        const commands = await CodingAgentBroker.workspaceCommands();
        for (const workspaceId of held.filter((id) => !active.some((workspace) => workspace.id === id))) {
            commands.next({ type: "workspace-close", agentId: agent.id, workspaceId, requestId: randomUUID() });
        }
    }
}
