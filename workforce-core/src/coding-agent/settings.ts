import { INTEGER, TEXT, UUID } from "sequelize";
import { Column, Model, Table } from "sequelize-typescript";

@Table({tableName: "coding_preferences"})
export class CodingPreferenceDb extends Model {
    @Column({type: UUID, primaryKey: true}) declare orgId: string;
    @Column({type: UUID, primaryKey: true}) declare ownerId: string;
    @Column(UUID) declare agentId: string | null;
    @Column(TEXT) declare provider: "codex" | "claude" | null;
}

// Separate table so existing installations keep their machine/provider preferences on sync.
@Table({tableName: "coding_model_preferences"})
export class CodingModelPreferenceDb extends Model {
    @Column({type: UUID, primaryKey: true}) declare orgId: string;
    @Column({type: UUID, primaryKey: true}) declare ownerId: string;
    @Column(TEXT) declare codex: string | null;
    @Column(TEXT) declare claude: string | null;
}

export function validCodingModel(value: unknown): value is string {
    return typeof value === "string" && value.length <= 200 && /^[a-zA-Z0-9][a-zA-Z0-9._:/+\[\]-]*$/.test(value);
}

@Table({tableName: "coding_runners"})
export class CodingRunnerDb extends Model {
    @Column({type: UUID, primaryKey: true, references: {model: "coding_agents", key: "id"}, onDelete: "CASCADE"}) declare agentId: string;
    @Column(UUID) declare flowId: string;
    @Column(UUID) declare connection: string;
    @Column(TEXT) declare workspace: string;
    @Column(TEXT) declare provider: string;
}

// Keep machine output separate from collaboration cards returned to workers and channel readers.
@Table({tableName: "coding_activity"})
export class CodingActivityDb extends Model {
    @Column({type: UUID, primaryKey: true, references: {model: "inbox_entries", key: "id"}, onDelete: "CASCADE"}) declare cardId: string;
    @Column(INTEGER) declare sequence: number;
    @Column(TEXT) declare output: string;
    @Column(TEXT) declare workspace: string;
    @Column(TEXT) declare agentName: string;
}
