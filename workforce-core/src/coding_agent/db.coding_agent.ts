import { randomUUID } from "crypto";
import { DATE, JSON, Optional, TEXT, UUID } from "sequelize";
import { BelongsTo, Column, ForeignKey, HasMany, Model, Table } from "sequelize-typescript";
import { OrgDb } from "../identity/db.org.js";
import { UserDb } from "../identity/db.user.js";
import { jsonParse } from "../util/json.js";
import { CodingAgentRepositoryDb } from "./db.coding_agent_repository.js";
import { CodingAgentHelper } from "./helper.js";
import { CodingAgent, CodingAgentStatus, CodingProvider } from "./model.js";

interface CodingAgentAttributes {
    id: string;
    orgId: string;
    userId: string;
    name: string;
    secretDigest: string;
    pairingExpiresAt?: Date | null;
    connectionId?: string | null;
    lastSeenAt?: Date | null;
    workspace?: string | null;
    provider?: string | null;
    flowId?: string | null;
    tags?: string | null;
}

type CodingAgentCreationAttributes = Optional<CodingAgentAttributes, "id">

@Table({
    tableName: "coding_agents",
    indexes: [
        {
            fields: ["orgId", "userId"],
        },
    ],
})
export class CodingAgentDb extends Model<CodingAgentAttributes, CodingAgentCreationAttributes> {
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

    @ForeignKey(() => UserDb)
    @Column({
        type: UUID,
        allowNull: false,
    })
    declare userId: string;

    @BelongsTo(() => UserDb, { foreignKey: "userId", onDelete: "CASCADE" })
    declare user: Awaited<UserDb>;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare name: string;

    // The digest of the one-use pairing code until the machine registers, then of its device token.
    @Column({
        type: TEXT,
        allowNull: false,
        unique: true,
    })
    declare secretDigest: string;

    @Column({
        type: DATE,
        allowNull: true,
    })
    declare pairingExpiresAt?: Date | null;

    // The relay connection that currently speaks for this machine.
    @Column({
        type: UUID,
        allowNull: true,
    })
    declare connectionId?: string | null;

    @Column({
        type: DATE,
        allowNull: true,
    })
    declare lastSeenAt?: Date | null;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare workspace?: string | null;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare provider?: string | null;

    // The only workflow whose runs this machine accepts, when it is set.
    @Column({
        type: UUID,
        allowNull: true,
    })
    declare flowId?: string | null;

    // Its owner's tags for it, as a list. Check jobs go to machines that have all of theirs.
    @Column({
        type: JSON,
        allowNull: true,
    })
    declare tags?: string | null;

    // Loaded only when a query includes them.
    @HasMany(() => CodingAgentRepositoryDb, { foreignKey: "agentId", onDelete: "CASCADE", hooks: true })
    declare repositories?: CodingAgentRepositoryDb[];

    public status(): CodingAgentStatus {
        if (this.pairingExpiresAt) {
            return this.pairingExpiresAt > new Date() ? "pairing" : "expired";
        }
        const recentlySeen = !!this.lastSeenAt && this.lastSeenAt.getTime() > Date.now() - CodingAgentHelper.heartbeatWindowMs;
        return this.connectionId && recentlySeen ? "online" : "offline";
    }

    public toModel(): CodingAgent {
        const model: CodingAgent = {
            id: this.id,
            orgId: this.orgId,
            userId: this.userId,
            name: this.name,
            status: this.status(),
        };
        if (this.workspace) {
            model.workspace = this.workspace;
        }
        if (this.provider) {
            model.provider = this.provider as CodingProvider;
        }
        if (this.flowId) {
            model.flowId = this.flowId;
        }
        if (this.lastSeenAt) {
            model.lastSeen = this.lastSeenAt.getTime();
        }
        const tags = this.tags ? jsonParse<string[]>(this.tags) : undefined;
        if (tags?.length) {
            model.tags = tags;
        }
        if (this.repositories) {
            model.repositories = this.repositories
                .map((repository) => repository.toModel())
                .sort((a, b) => a.repository.localeCompare(b.repository));
        }
        return model;
    }
}
