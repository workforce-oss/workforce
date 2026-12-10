import { randomUUID } from "crypto";
import { INTEGER, Optional, TEXT, UUID } from "sequelize";
import { BelongsTo, Column, ForeignKey, Model, Table } from "sequelize-typescript";
import { OrgDb } from "../identity/db.org.js";
import { UserDb } from "../identity/db.user.js";
import { WorkerDb } from "../objects/worker/db.js";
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
    authorId?: string | null;
    authorWorkerId?: string | null;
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

    // A person, or the worker whose task wrote it (authorWorkerId).
    @ForeignKey(() => UserDb)
    @Column({
        type: UUID,
        allowNull: true,
    })
    declare authorId?: string | null;

    @BelongsTo(() => UserDb, { foreignKey: "authorId", onDelete: "SET NULL" })
    declare author?: Awaited<UserDb>;

    @ForeignKey(() => WorkerDb)
    @Column({
        type: UUID,
        allowNull: true,
    })
    declare authorWorkerId?: string | null;

    @BelongsTo(() => WorkerDb, { foreignKey: "authorWorkerId", onDelete: "SET NULL" })
    declare authorWorker?: Awaited<WorkerDb>;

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
        if (this.authorId) {
            model.authorId = this.authorId;
        }
        if (this.authorWorkerId) {
            model.authorWorkerId = this.authorWorkerId;
        }
        const name = this.author?.username ?? this.authorWorker?.name;
        if (name) {
            model.authorName = name;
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
        this.authorId = model.authorId ?? null;
        this.authorWorkerId = model.authorWorkerId ?? null;
        this.status = model.status;
        this.mergeCommit = model.mergeCommit ?? null;
        return this;
    }
}
