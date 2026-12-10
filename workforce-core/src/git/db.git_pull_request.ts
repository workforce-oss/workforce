import { randomUUID } from "crypto";
import { INTEGER, Optional, TEXT, UUID } from "sequelize";
import { BelongsTo, Column, ForeignKey, Model, Table } from "sequelize-typescript";
import { OrgDb } from "../identity/db.org.js";
import { UserDb } from "../identity/db.user.js";
import { GitRepositoryDb } from "./db.git_repository.js";
import { GitPullRequest, GitPullRequestStatus } from "./model.js";

interface GitPullRequestAttributes {
    id: string;
    orgId: string;
    repositoryId: string;
    number: number;
    title: string;
    body?: string | null;
    sourceBranch: string;
    targetBranch: string;
    sourceCommit?: string | null;
    authorId: string;
    status: string;
    mergeCommit?: string | null;
}

type GitPullRequestCreationAttributes = Optional<GitPullRequestAttributes, "id">

@Table({
    tableName: "git_pull_requests",
    indexes: [
        {
            unique: true,
            fields: ["repositoryId", "number"],
        },
    ],
})
export class GitPullRequestDb extends Model<GitPullRequestAttributes, GitPullRequestCreationAttributes> {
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

    @ForeignKey(() => GitRepositoryDb)
    @Column({
        type: UUID,
        allowNull: false,
    })
    declare repositoryId: string;

    @BelongsTo(() => GitRepositoryDb, { foreignKey: "repositoryId", onDelete: "CASCADE" })
    declare repository: Awaited<GitRepositoryDb>;

    @Column({
        type: INTEGER,
        allowNull: false,
    })
    declare number: number;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare title: string;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare body?: string | null;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare sourceBranch: string;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare targetBranch: string;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare sourceCommit?: string | null;

    @ForeignKey(() => UserDb)
    @Column({
        type: UUID,
        allowNull: false,
    })
    declare authorId: string;

    @BelongsTo(() => UserDb, { foreignKey: "authorId", onDelete: "CASCADE" })
    declare author?: Awaited<UserDb>;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare status: string;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare mergeCommit?: string | null;

    public toModel(): GitPullRequest {
        const model: GitPullRequest = {
            id: this.id,
            orgId: this.orgId,
            repositoryId: this.repositoryId,
            number: this.number,
            title: this.title,
            sourceBranch: this.sourceBranch,
            targetBranch: this.targetBranch,
            authorId: this.authorId,
            status: this.status as GitPullRequestStatus,
        };
        if (this.body) {
            model.body = this.body;
        }
        if (this.sourceCommit) {
            model.sourceCommit = this.sourceCommit;
        }
        if (this.mergeCommit) {
            model.mergeCommit = this.mergeCommit;
        }
        if (this.author) {
            model.authorName = this.author.username;
        }
        if (this.createdAt) {
            model.createdAt = new Date(this.createdAt as Date).getTime();
        }
        if (this.updatedAt) {
            model.updatedAt = new Date(this.updatedAt as Date).getTime();
        }
        return model;
    }

    public loadModel(model: GitPullRequest): GitPullRequestDb {
        this.orgId = model.orgId;
        this.repositoryId = model.repositoryId;
        this.number = model.number;
        this.title = model.title;
        this.body = model.body ?? null;
        this.sourceBranch = model.sourceBranch;
        this.targetBranch = model.targetBranch;
        this.sourceCommit = model.sourceCommit ?? null;
        this.authorId = model.authorId;
        this.status = model.status;
        this.mergeCommit = model.mergeCommit ?? null;
        return this;
    }
}
