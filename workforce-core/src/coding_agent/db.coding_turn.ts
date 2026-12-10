import { randomUUID } from "crypto";
import { DATE, Optional, TEXT, UUID } from "sequelize";
import { BelongsTo, Column, ForeignKey, Model, Table } from "sequelize-typescript";
import { OrgDb } from "../identity/db.org.js";
import { TaskExecutionDb } from "../objects/task/db.task_execution.js";
import { SubscriptionProvider } from "../objects/worker/impl/ai/ai_models.js";
import { CodingAgentDb } from "./db.coding_agent.js";
import { CodingTurnClaim } from "./model.js";

interface CodingTurnAttributes {
    id: string;
    orgId: string;
    agentId: string;
    taskExecutionId: string;
    status: string;
    provider: string;
    prompt: string;
    connectionId?: string | null;
    claimedAt?: Date | null;
}

type CodingTurnCreationAttributes = Optional<CodingTurnAttributes, "id">

// A turn waiting for, or running on, a worker's machine. Deleted once the machine answers.
@Table({
    tableName: "coding_turns",
    indexes: [
        {
            fields: ["agentId", "status", "createdAt"],
        },
    ],
})
export class CodingTurnDb extends Model<CodingTurnAttributes, CodingTurnCreationAttributes> {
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

    @ForeignKey(() => CodingAgentDb)
    @Column({
        type: UUID,
        allowNull: false,
    })
    declare agentId: string;

    @BelongsTo(() => CodingAgentDb, { foreignKey: "agentId", onDelete: "CASCADE" })
    declare agent: Awaited<CodingAgentDb>;

    @ForeignKey(() => TaskExecutionDb)
    @Column({
        type: UUID,
        allowNull: false,
    })
    declare taskExecutionId: string;

    @BelongsTo(() => TaskExecutionDb, { foreignKey: "taskExecutionId", onDelete: "CASCADE" })
    declare taskExecution: Awaited<TaskExecutionDb>;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare status: string;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare provider: string;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare prompt: string;

    // The relay connection that claimed the turn. A new connection takes the turn back.
    @Column({
        type: UUID,
        allowNull: true,
    })
    declare connectionId?: string | null;

    @Column({
        type: DATE,
        allowNull: true,
    })
    declare claimedAt?: Date | null;

    public toClaim(): CodingTurnClaim {
        return {
            id: this.id,
            provider: this.provider as SubscriptionProvider,
            prompt: this.prompt,
        };
    }
}
