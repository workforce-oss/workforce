import { randomUUID } from "crypto";
import { DATE, INTEGER, JSON, Optional, TEXT, UUID } from "sequelize";
import { BelongsTo, Column, ForeignKey, Model, Table } from "sequelize-typescript";
import { OrgDb } from "../identity/db.org.js";
import { ChannelDb } from "../objects/channel/db.js";
import { TaskExecutionDb } from "../objects/task/db.task_execution.js";
import { jsonParse, jsonStringify } from "../util/json.js";
import { CodingAgentDb } from "./db.coding_agent.js";
import { BuildReceipt, CodingProvider, CodingRun, CodingRunMode, CodingRunOutput, CodingRunStage, CodingRunStatus } from "./model.js";

interface CodingRunAttributes {
    id: string;
    orgId: string;
    userId: string;
    channelId: string;
    threadId: string;
    taskExecutionId: string;
    sourceKey: string;
    mode: string;
    status: string;
    prompt: string;
    provider?: string | null;
    model?: string | null;
    buildProfile?: string | null;
    stage?: string | null;
    agentId?: string | null;
    agentName?: string | null;
    attemptId?: string | null;
    claimedAt?: Date | null;
    result?: string | null;
    receipt?: string | null;
    output?: string;
    outputSequence?: number;
    workspace?: string | null;
}

type CodingRunCreationAttributes = Optional<CodingRunAttributes, "id">

@Table({
    tableName: "coding_runs",
    indexes: [
        {
            unique: true,
            fields: ["taskExecutionId", "sourceKey"],
        },
        {
            fields: ["orgId", "userId", "status"],
        },
        {
            fields: ["channelId", "createdAt"],
        },
    ],
})
export class CodingRunDb extends Model<CodingRunAttributes, CodingRunCreationAttributes> {
    @Column({
        type: UUID,
        defaultValue: randomUUID,
        primaryKey: true
    })
    declare id: string;

    @ForeignKey(() => OrgDb)
    @Column({
        type: UUID,
        allowNull: false,
    })
    declare orgId: string;

    // The task's owner. Only this user's machines run it and only this user sees its output.
    @Column({
        type: UUID,
        allowNull: false,
    })
    declare userId: string;

    @ForeignKey(() => ChannelDb)
    @Column({
        type: UUID,
        allowNull: false,
    })
    declare channelId: string;

    @BelongsTo(() => ChannelDb, { foreignKey: "channelId", onDelete: "CASCADE" })
    declare channel: Awaited<ChannelDb>;

    @Column({
        type: TEXT,
        allowNull: false,
        defaultValue: "",
    })
    declare threadId: string;

    @ForeignKey(() => TaskExecutionDb)
    @Column({
        type: UUID,
        allowNull: false,
    })
    declare taskExecutionId: string;

    @BelongsTo(() => TaskExecutionDb, { foreignKey: "taskExecutionId", onDelete: "CASCADE" })
    declare taskExecution: Awaited<TaskExecutionDb>;

    // The tool call that created the run, so that a repeated call waits for the same run.
    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare sourceKey: string;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare mode: string;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare status: string;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare prompt: string;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare provider?: string | null;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare model?: string | null;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare buildProfile?: string | null;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare stage?: string | null;

    @ForeignKey(() => CodingAgentDb)
    @Column({
        type: UUID,
        allowNull: true,
    })
    declare agentId?: string | null;

    @BelongsTo(() => CodingAgentDb, { foreignKey: "agentId", onDelete: "SET NULL" })
    declare agent?: Awaited<CodingAgentDb>;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare agentName?: string | null;

    // Chosen by the machine when it claims the run. Progress and results must repeat it.
    @Column({
        type: UUID,
        allowNull: true,
    })
    declare attemptId?: string | null;

    @Column({
        type: DATE,
        allowNull: true,
    })
    declare claimedAt?: Date | null;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare result?: string | null;

    @Column({
        type: JSON,
        allowNull: true,
    })
    declare receipt?: string | null;

    @Column({
        type: TEXT,
        allowNull: false,
        defaultValue: "",
    })
    declare output: string;

    @Column({
        type: INTEGER,
        allowNull: false,
        defaultValue: 0,
    })
    declare outputSequence: number;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare workspace?: string | null;

    public isFinished(): boolean {
        return this.status === "completed" || this.status === "failed";
    }

    public toModel(): CodingRun {
        const model: CodingRun = {
            id: this.id,
            orgId: this.orgId,
            userId: this.userId,
            channelId: this.channelId,
            threadId: this.threadId,
            taskExecutionId: this.taskExecutionId,
            mode: this.mode as CodingRunMode,
            status: this.status as CodingRunStatus,
            prompt: this.prompt,
            createdAt: new Date(this.createdAt as Date).getTime(),
            updatedAt: new Date(this.updatedAt as Date).getTime(),
        };
        if (this.provider) {
            model.provider = this.provider as CodingProvider;
        }
        if (this.model) {
            model.model = this.model;
        }
        if (this.buildProfile) {
            model.buildProfile = this.buildProfile;
        }
        if (this.stage) {
            model.stage = this.stage as CodingRunStage;
        }
        if (this.agentId) {
            model.agentId = this.agentId;
        }
        if (this.result) {
            model.result = this.result;
        }
        if (this.receipt) {
            model.receipt = jsonParse<BuildReceipt>(this.receipt);
        }
        return model;
    }

    public toOutput(): CodingRunOutput {
        const output: CodingRunOutput = {
            output: this.output,
            sequence: this.outputSequence,
            updatedAt: new Date(this.updatedAt as Date).getTime(),
        };
        if (this.workspace) {
            output.workspace = this.workspace;
        }
        if (this.agentName) {
            output.agentName = this.agentName;
        }
        return output;
    }

    public setReceipt(receipt?: BuildReceipt): void {
        this.receipt = receipt ? jsonStringify(receipt) : null;
    }
}
