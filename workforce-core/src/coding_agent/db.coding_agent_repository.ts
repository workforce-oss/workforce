import { randomUUID } from "crypto";
import { JSON, Optional, TEXT, UUID } from "sequelize";
import { BelongsTo, Column, ForeignKey, Model, Table } from "sequelize-typescript";
import { jsonParse, jsonStringify } from "../util/json.js";
import { CodingAgentDb } from "./db.coding_agent.js";
import { CodingAgentRepository } from "./model.js";

interface CodingAgentRepositoryAttributes {
    id: string;
    agentId: string;
    repository: string;
    buildProfiles: string;
}

type CodingAgentRepositoryCreationAttributes = Optional<CodingAgentRepositoryAttributes, "id">

// A repository a machine reported a checkout of. Replaced whole each time the machine reports.
@Table({
    tableName: "coding_agent_repositories",
})
export class CodingAgentRepositoryDb extends Model<CodingAgentRepositoryAttributes, CodingAgentRepositoryCreationAttributes> {
    @Column({
        type: UUID,
        defaultValue: randomUUID,
        primaryKey: true,
    })
    declare id: string;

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
        type: JSON,
        allowNull: false,
    })
    declare buildProfiles: string;

    public toModel(): CodingAgentRepository {
        return {
            repository: this.repository,
            buildProfiles: jsonParse<string[]>(this.buildProfiles) ?? [],
        };
    }

    public loadModel(model: CodingAgentRepository): CodingAgentRepositoryDb {
        this.repository = model.repository;
        this.buildProfiles = jsonStringify(model.buildProfiles);
        return this;
    }
}
