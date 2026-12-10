import { randomUUID } from "crypto";
import { Optional, TEXT, UUID } from "sequelize";
import { BelongsTo, Column, ForeignKey, Model, Table } from "sequelize-typescript";
import { Configuration } from "../config/configuration.js";
import { OrgDb } from "../identity/db.org.js";
import { GitRepository, GitRepositoryRequest } from "./model.js";

interface GitRepositoryAttributes {
    id: string;
    orgId: string;
    name: string;
    description?: string | null;
    defaultBranch: string;
}

type GitRepositoryCreationAttributes = Optional<GitRepositoryAttributes, "id">

// A repository's data lives at <GitRepositoriesPath>/<orgId>/<id>.git, so renaming it moves nothing.
@Table({
    tableName: "git_repositories",
    indexes: [
        {
            unique: true,
            fields: ["orgId", "name"],
        },
    ],
})
export class GitRepositoryDb extends Model<GitRepositoryAttributes, GitRepositoryCreationAttributes> {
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

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare name: string;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare description?: string | null;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare defaultBranch: string;

    public toModel(): GitRepository {
        const model: GitRepository = {
            id: this.id,
            orgId: this.orgId,
            name: this.name,
            defaultBranch: this.defaultBranch,
            cloneUrl: `${Configuration.BaseUrl}/git/${this.orgId}/${this.name}.git`,
        };
        if (this.description) {
            model.description = this.description;
        }
        if (this.createdAt) {
            model.createdAt = new Date(this.createdAt as Date).getTime();
        }
        return model;
    }

    public loadModel(model: GitRepositoryRequest): GitRepositoryDb {
        this.name = model.name;
        this.description = model.description ?? null;
        if (model.defaultBranch) {
            this.defaultBranch = model.defaultBranch;
        }
        return this;
    }
}
