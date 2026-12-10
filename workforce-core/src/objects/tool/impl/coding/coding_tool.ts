import { CodingAgentDb } from "../../../../coding_agent/db.coding_agent.js";
import { TaskWorkspaceDb } from "../../../../coding_agent/db.task_workspace.js";
import { CodingAgentHelper } from "../../../../coding_agent/helper.js";
import { WorkspaceManager } from "../../../../coding_agent/workspace_manager.js";
import { Logger } from "../../../../logging/logger.js";
import { FunctionDocument, FunctionDocuments } from "../../../../util/openapi.js";
import { VariablesSchema } from "../../../base/variables_schema.js";
import { WorkerDb } from "../../../worker/db.js";
import { MachineHelper } from "../../../worker/impl/ai/machine_helper.js";
import { Tool } from "../../base.js";
import { ToolConfig, ToolRequest, ToolResponse } from "../../model.js";
import { CodingToolMetadata } from "./coding_tool_metadata.js";

const MAX_MESSAGE_LENGTH = 2000;
// Hosts whose branches have a web page at https://<host>/<owner>/<repo>/tree/<branch>.
const browsableHosts = ["github.com", "gitlab.com", "codeberg.org"];

/**
 * Gives each task a worktree of the flow's repository on its worker's
 * machine, made when the task starts and removed when it ends, and pushes
 * the task's branch. The worker edits the worktree itself: a harness
 * session works in it.
 */
export class CodingTool extends Tool<ToolConfig> {
    logger: Logger = Logger.getInstance("CodingTool");

    constructor(config: ToolConfig) {
        super(config, () => undefined);
    }

    public static defaultConfig(orgId: string): ToolConfig {
        return CodingToolMetadata.defaultConfig(orgId);
    }

    static variablesSchema(): VariablesSchema {
        return CodingToolMetadata.variablesSchema();
    }

    private get repository(): string | undefined {
        return CodingAgentHelper.normalizeRepository(this.config.variables?.repository);
    }

    private get baseBranch(): string {
        const branch = this.config.variables?.base_branch;
        return typeof branch === "string" && branch ? branch : "main";
    }

    private get readOnly(): boolean {
        return this.config.variables?.read_only === true;
    }

    /**
     * Asks the worker's machine for the task's worktree before the worker's
     * first turn, so its harness session starts there.
     */
    public async initSession(taskExecutionId?: string, workerId?: string): Promise<void> {
        if (!taskExecutionId || !workerId) {
            return;
        }
        const repository = this.repository;
        if (!repository) {
            throw new Error(`CodingTool.initSession() toolId=${this.config.id} has no valid repository`);
        }
        const worker = await WorkerDb.findByPk(workerId);
        if (!worker) {
            throw new Error(`CodingTool.initSession() workerId=${workerId} not found`);
        }
        const machine = await MachineHelper.forTask(worker.toModel(), taskExecutionId);
        const workspace = await WorkspaceManager.open({
            orgId: this.config.orgId,
            taskExecutionId,
            toolId: this.config.id!,
            agentId: machine.id,
            repository,
            baseBranch: this.baseBranch,
        });
        this.logger.debug(`initSession() taskExecutionId=${taskExecutionId} workspaceId=${workspace.id} status=${workspace.status}`);
    }

    public async execute(request: ToolRequest): Promise<ToolResponse> {
        try {
            const workspace = await WorkspaceManager.forTool(request.taskExecutionId, this.config.id!);
            if (!workspace) {
                return this.failure(request, "This task has no worktree. Its worker needs a registered machine with a checkout of the repository, and the task must be its owner's alone.");
            }
            switch (request.toolCall.name) {
                case "commit_and_push":
                    return await this.commitAndPush(request, workspace);
                case "check_out_branch":
                    return await this.checkOutBranch(request, workspace);
                case "get_collaboration_link":
                    return await this.collaborationLink(request, workspace);
                default:
                    return this.failure(request, `Unknown function ${request.toolCall.name}.`);
            }
        } catch (error) {
            this.logger.error(`execute() toolId=${this.config.id} function=${request.toolCall.name} error=${(error as Error).message}`);
            return this.failure(request, (error as Error).message);
        }
    }

    private async commitAndPush(request: ToolRequest, workspace: TaskWorkspaceDb): Promise<ToolResponse> {
        if (this.readOnly) {
            return this.failure(request, "This coding tool is read-only.");
        }
        const { branch_name, message } = request.toolCall.arguments;
        if (typeof message !== "string" || !message.trim() || message.length > MAX_MESSAGE_LENGTH) {
            return this.failure(request, `Pass a commit message of up to ${MAX_MESSAGE_LENGTH} characters.`);
        }
        if (!workspace.branch && (typeof branch_name !== "string" || !branch_name.trim())) {
            return this.failure(request, "Pass a short branch name describing the change.");
        }
        const buildProfile = this.config.variables?.build_profile;
        const pushed = await WorkspaceManager.push(workspace, {
            branch: typeof branch_name === "string" ? branch_name : "",
            message: message.trim(),
            buildProfile: typeof buildProfile === "string" && buildProfile ? buildProfile : undefined,
        });
        const link = this.branchUrl(pushed.repository, pushed.branch!);
        return this.success(request, [
            `Pushed commit ${pushed.commit} to branch ${pushed.branch} of ${pushed.repository}.`,
            link ? `Branch: ${link}` : "",
            "Pushing again adds commits to the same branch.",
        ].filter(Boolean).join("\n"));
    }

    private async checkOutBranch(request: ToolRequest, workspace: TaskWorkspaceDb): Promise<ToolResponse> {
        const { branch_name } = request.toolCall.arguments;
        if (typeof branch_name !== "string" || !branch_name.trim()) {
            return this.failure(request, "Pass the name of a branch on origin.");
        }
        const checkedOut = await WorkspaceManager.checkout(workspace, branch_name.trim());
        return this.success(request, `The worktree is at ${checkedOut.commit} of ${checkedOut.branch}. commit_and_push adds commits to this branch.`);
    }

    private async collaborationLink(request: ToolRequest, workspace: TaskWorkspaceDb): Promise<ToolResponse> {
        if (workspace.status !== "open" || !workspace.path) {
            return this.failure(request, `The task's worktree is ${workspace.status}${workspace.error ? `: ${workspace.error}` : ""}.`);
        }
        const machine = await CodingAgentDb.findByPk(workspace.agentId);
        return this.success(request, [
            `The task's worktree of ${workspace.repository} is ${workspace.path} on ${machine?.name ?? "the worker's machine"}.`,
            `Open it in VS Code there: vscode://file${encodeURI(workspace.path)}`,
            workspace.branch ? `Its branch is ${workspace.branch}.` : `It's on ${workspace.baseBranch}; nothing has been pushed yet.`,
        ].join("\n"));
    }

    private branchUrl(repository: string, branch: string): string | undefined {
        const host = repository.split("/")[0];
        return browsableHosts.includes(host) ? `https://${repository}/tree/${encodeURI(branch)}` : undefined;
    }

    public schema(): Promise<FunctionDocuments> {
        const functions: FunctionDocument[] = [];
        if (!this.readOnly) {
            functions.push({
                name: "commit_and_push",
                description: "Commit everything in the task's worktree and push it. The first push creates the task's branch, named from branch_name; later pushes add to it. Use this instead of git push." +
                    (this.config.variables?.build_profile ? " The configured build runs first, and nothing is pushed if it fails." : ""),
                parameters: {
                    type: "object",
                    required: ["message"],
                    properties: {
                        branch_name: {
                            type: "string",
                            description: "A short name for the change, such as fix-login-timeout. Ignored once the task has a branch.",
                        },
                        message: {
                            type: "string",
                            description: "The commit message.",
                        },
                    },
                },
            });
        }
        functions.push({
            name: "check_out_branch",
            description: "Move the task's worktree to an existing branch on origin, to continue work started there. Later pushes go to that branch. Refused when the worktree has uncommitted changes.",
            parameters: {
                type: "object",
                required: ["branch_name"],
                properties: {
                    branch_name: {
                        type: "string",
                    },
                },
            },
        }, {
            name: "get_collaboration_link",
            description: "Where the task's worktree is, and a link that opens it in VS Code on the worker's machine, so a person can work in it too.",
            parameters: {
                type: "object",
                properties: {},
            },
        });
        return Promise.resolve({ functions });
    }

    public getTaskOutput(): Promise<string | undefined> {
        return Promise.resolve(undefined);
    }

    // Removes the task's worktree, keeping any work that wasn't pushed on a local branch.
    public async workCompleteCallback(taskExecutionId: string): Promise<void> {
        await WorkspaceManager.closeForTask(taskExecutionId, this.config.id);
    }

    public destroy(): Promise<void> {
        return Promise.resolve();
    }

    public validateObject(): Promise<boolean> {
        return Promise.resolve(!!this.repository);
    }

    private success(request: ToolRequest, message: string): ToolResponse {
        return {
            toolId: this.config.id!,
            requestId: request.requestId,
            taskExecutionId: request.taskExecutionId,
            timestamp: Date.now(),
            success: true,
            machine_message: message,
        };
    }

    private failure(request: ToolRequest, message: string): ToolResponse {
        return {
            toolId: this.config.id!,
            requestId: request.requestId,
            taskExecutionId: request.taskExecutionId,
            timestamp: Date.now(),
            success: false,
            machine_message: message,
        };
    }
}
