import { Optional, TEXT, UUID } from "sequelize";
import { BelongsTo, Column, ForeignKey, Model, Table } from "sequelize-typescript";
import { OrgDb } from "../identity/db.org.js";
import { UserDb } from "../identity/db.user.js";
import { CodingAgentDb } from "./db.coding_agent.js";
import { CodingPreferences, CodingProvider } from "./model.js";

interface CodingPreferenceAttributes {
    orgId: string;
    userId: string;
    agentId?: string | null;
    provider?: string | null;
    codexModel?: string | null;
    claudeModel?: string | null;
}

type CodingPreferenceCreationAttributes = Optional<CodingPreferenceAttributes, never>

// A user's defaults for automatic coding runs in an organization.
@Table({
    tableName: "coding_preferences",
})
export class CodingPreferenceDb extends Model<CodingPreferenceAttributes, CodingPreferenceCreationAttributes> {
    @ForeignKey(() => OrgDb)
    @Column({
        type: UUID,
        primaryKey: true,
    })
    declare orgId: string;

    @BelongsTo(() => OrgDb, { foreignKey: "orgId", onDelete: "CASCADE" })
    declare org: Awaited<OrgDb>;

    @ForeignKey(() => UserDb)
    @Column({
        type: UUID,
        primaryKey: true,
    })
    declare userId: string;

    @BelongsTo(() => UserDb, { foreignKey: "userId", onDelete: "CASCADE" })
    declare user: Awaited<UserDb>;

    // Only this machine claims the user's runs, when it is set.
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
    declare provider?: string | null;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare codexModel?: string | null;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare claudeModel?: string | null;

    public toModel(): CodingPreferences {
        const model: CodingPreferences = {
            models: {},
        };
        if (this.agentId) {
            model.agentId = this.agentId;
        }
        if (this.provider) {
            model.provider = this.provider as CodingProvider;
        }
        if (this.codexModel) {
            model.models.codex = this.codexModel;
        }
        if (this.claudeModel) {
            model.models.claude = this.claudeModel;
        }
        return model;
    }

    public loadModel(model: CodingPreferences): CodingPreferenceDb {
        this.agentId = model.agentId ?? null;
        this.provider = model.provider ?? null;
        this.codexModel = model.models.codex ?? null;
        this.claudeModel = model.models.claude ?? null;
        return this;
    }

    public modelFor(provider: CodingProvider): string | undefined {
        return (provider === "codex" ? this.codexModel : this.claudeModel) ?? undefined;
    }
}
