import { randomUUID } from "crypto";
import { JSON, Optional, TEXT, UUID } from "sequelize";
import { BelongsTo, Column, ForeignKey, Model, Table } from "sequelize-typescript";
import { CodingAgentDb } from "../../coding_agent/db.coding_agent.js";
import { OrgDb } from "../../identity/db.org.js";
import { jsonParse, jsonStringify } from "../../util/json.js";
import { FunctionDocument } from "../../util/openapi.js";
import { TaskExecutionDb } from "../task/db.task_execution.js";
import { WorkerDb } from "./db.js";
import { WorkerSession, WorkerSessionPrompt, WorkerSessionStatus } from "./model.js";

interface WorkerSessionAttributes {
    id: string;
    orgId: string;
    workerId: string;
    taskExecutionId: string;
    agentId?: string | null;
    harness?: string | null;
    status: string;
    tokenDigest: string;
    functions: string;
    harnessSessionId?: string | null;
    pendingPrompt?: string | null;
}

type WorkerSessionCreationAttributes = Optional<WorkerSessionAttributes, "id">

@Table({
    tableName: "worker_sessions",
    indexes: [
        {
            unique: true,
            fields: ["tokenDigest"],
        },
    ],
})
export class WorkerSessionDb extends Model<WorkerSessionAttributes, WorkerSessionCreationAttributes> {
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

    @BelongsTo(() => OrgDb, { foreignKey: "orgId", onDelete: "CASCADE" })
    declare org: Awaited<OrgDb>;

    @ForeignKey(() => WorkerDb)
    @Column({
        type: UUID,
        allowNull: false,
    })
    declare workerId: string;

    @BelongsTo(() => WorkerDb, { foreignKey: "workerId", onDelete: "CASCADE" })
    declare worker: Awaited<WorkerDb>;

    @ForeignKey(() => TaskExecutionDb)
    @Column({
        type: UUID,
        allowNull: false,
        unique: true,
    })
    declare taskExecutionId: string;

    @BelongsTo(() => TaskExecutionDb, { foreignKey: "taskExecutionId", onDelete: "CASCADE" })
    declare taskExecution: Awaited<TaskExecutionDb>;

    // The machine whose harness runs the session.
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
    declare harness?: string | null;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare status: string;

    // The session token is stored only as a digest.
    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare tokenDigest: string;

    @Column({
        type: JSON,
        allowNull: false,
    })
    declare functions: string;

    // The harness's own id for the session, to resume it after a restart.
    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare harnessSessionId?: string | null;

    @Column({
        type: JSON,
        allowNull: true,
    })
    declare pendingPrompt?: string | null;

    public toModel(): WorkerSession {
        const model: WorkerSession = {
            id: this.id,
            orgId: this.orgId,
            workerId: this.workerId,
            taskExecutionId: this.taskExecutionId,
            status: this.status as WorkerSessionStatus,
            functions: jsonParse<FunctionDocument[]>(this.functions) ?? [],
        };
        if (this.agentId) {
            model.agentId = this.agentId;
        }
        if (this.harness) {
            model.harness = this.harness;
        }
        if (this.harnessSessionId) {
            model.harnessSessionId = this.harnessSessionId;
        }
        const pendingPrompt = this.pendingPrompt ? jsonParse<WorkerSessionPrompt>(this.pendingPrompt) : undefined;
        if (pendingPrompt) {
            model.pendingPrompt = pendingPrompt;
        }
        return model;
    }

    public loadModel(model: WorkerSession): WorkerSessionDb {
        this.id = model.id;
        this.orgId = model.orgId;
        this.workerId = model.workerId;
        this.taskExecutionId = model.taskExecutionId;
        this.agentId = model.agentId ?? null;
        this.harness = model.harness ?? null;
        this.status = model.status;
        this.functions = jsonStringify(model.functions);
        this.harnessSessionId = model.harnessSessionId ?? null;
        this.pendingPrompt = model.pendingPrompt ? jsonStringify(model.pendingPrompt) : null;
        return this;
    }
}
