import { randomUUID } from "crypto";
import { Optional, TEXT, UUID } from "sequelize";
import { BelongsTo, Column, ForeignKey, Model, Table } from "sequelize-typescript";
import { OrgDb } from "../identity/db.org.js";
import { TaskExecutionDb } from "../objects/task/db.task_execution.js";
import { CodingAgentDb } from "./db.coding_agent.js";
import { TaskWorkspace, TaskWorkspaceStatus } from "./model.js";

interface TaskWorkspaceAttributes {
    id: string;
    orgId: string;
    taskExecutionId: string;
    toolId?: string | null;
    agentId: string;
    repository: string;
    baseBranch: string;
    status: string;
    path?: string | null;
    branch?: string | null;
    commit?: string | null;
    keptBranch?: string | null;
    error?: string | null;
}

type TaskWorkspaceCreationAttributes = Optional<TaskWorkspaceAttributes, "id">

// A task's worktree on a machine. The machine names it by this id.
@Table({
    tableName: "task_workspaces",
    indexes: [
        {
            fields: ["taskExecutionId"],
        },
        {
            fields: ["agentId", "status"],
        },
    ],
})
export class TaskWorkspaceDb extends Model<TaskWorkspaceAttributes, TaskWorkspaceCreationAttributes> {
    @Column({
        type: UUID,
        defaultValue: randomUUID,
        primaryKey: true,
    })
    declare id: string;

    @ForeignKey(() => OrgDb)
    @Column({
        type: UUID,
        allowNull: false,
    })
    declare orgId: string;

    @BelongsTo(() => OrgDb, { foreignKey: "orgId", onDelete: "CASCADE" })
    declare org: Awaited<OrgDb>;

    @ForeignKey(() => TaskExecutionDb)
    @Column({
        type: UUID,
        allowNull: false,
    })
    declare taskExecutionId: string;

    @BelongsTo(() => TaskExecutionDb, { foreignKey: "taskExecutionId", onDelete: "CASCADE" })
    declare taskExecution: Awaited<TaskExecutionDb>;

    // The coding tool the workspace is for.
    @Column({
        type: UUID,
        allowNull: true,
    })
    declare toolId?: string | null;

    @ForeignKey(() => CodingAgentDb)
    @Column({
        type: UUID,
        allowNull: false,
    })
    declare agentId: string;

    @BelongsTo(() => CodingAgentDb, { foreignKey: "agentId", onDelete: "CASCADE" })
    declare agent: Awaited<CodingAgentDb>;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare repository: string;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare baseBranch: string;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare status: string;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare path?: string | null;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare branch?: string | null;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare commit?: string | null;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare keptBranch?: string | null;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare error?: string | null;

    public toModel(): TaskWorkspace {
        const model: TaskWorkspace = {
            id: this.id,
            orgId: this.orgId,
            taskExecutionId: this.taskExecutionId,
            agentId: this.agentId,
            repository: this.repository,
            baseBranch: this.baseBranch,
            status: this.status as TaskWorkspaceStatus,
        };
        if (this.toolId) {
            model.toolId = this.toolId;
        }
        if (this.path) {
            model.path = this.path;
        }
        if (this.branch) {
            model.branch = this.branch;
        }
        if (this.commit) {
            model.commit = this.commit;
        }
        if (this.keptBranch) {
            model.keptBranch = this.keptBranch;
        }
        if (this.error) {
            model.error = this.error;
        }
        return model;
    }

    public loadModel(model: TaskWorkspace): TaskWorkspaceDb {
        this.orgId = model.orgId;
        this.taskExecutionId = model.taskExecutionId;
        this.toolId = model.toolId ?? null;
        this.agentId = model.agentId;
        this.repository = model.repository;
        this.baseBranch = model.baseBranch;
        this.status = model.status;
        this.path = model.path ?? null;
        this.branch = model.branch ?? null;
        this.commit = model.commit ?? null;
        this.keptBranch = model.keptBranch ?? null;
        this.error = model.error ?? null;
        return this;
    }
}
