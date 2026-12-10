import { randomUUID } from "crypto";
import { INTEGER, Optional, TEXT, UUID } from "sequelize";
import { BelongsTo, Column, ForeignKey, Model, Table } from "sequelize-typescript";
import { UserDb } from "../identity/db.user.js";
import { WorkerDb } from "../objects/worker/db.js";
import { GitPullRequestDb } from "./db.git_pull_request.js";
import { GitPullRequestComment } from "./model.js";

interface GitPullRequestCommentAttributes {
    id: string;
    pullRequestId: string;
    authorId?: string | null;
    authorWorkerId?: string | null;
    body: string;
    path?: string | null;
    line?: number | null;
    commit?: string | null;
}

type GitPullRequestCommentCreationAttributes = Optional<GitPullRequestCommentAttributes, "id">

@Table({
    tableName: "git_pull_request_comments",
})
export class GitPullRequestCommentDb extends Model<GitPullRequestCommentAttributes, GitPullRequestCommentCreationAttributes> {
    @Column({
        type: UUID,
        defaultValue: randomUUID,
        primaryKey: true,
    })
    declare id: string;

    @ForeignKey(() => GitPullRequestDb)
    @Column({
        type: UUID,
        allowNull: false,
    })
    declare pullRequestId: string;

    @BelongsTo(() => GitPullRequestDb, { foreignKey: "pullRequestId", onDelete: "CASCADE" })
    declare pullRequest: Awaited<GitPullRequestDb>;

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
    declare body: string;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare path?: string | null;

    @Column({
        type: INTEGER,
        allowNull: true,
    })
    declare line?: number | null;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare commit?: string | null;

    public toModel(): GitPullRequestComment {
        const model: GitPullRequestComment = {
            id: this.id,
            pullRequestId: this.pullRequestId,
            body: this.body,
        };
        if (this.path) {
            model.path = this.path;
        }
        if (this.line) {
            model.line = this.line;
        }
        if (this.commit) {
            model.commit = this.commit;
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
        return model;
    }

    public loadModel(model: GitPullRequestComment): GitPullRequestCommentDb {
        this.pullRequestId = model.pullRequestId;
        this.authorId = model.authorId ?? null;
        this.authorWorkerId = model.authorWorkerId ?? null;
        this.body = model.body;
        this.path = model.path ?? null;
        this.line = model.line ?? null;
        this.commit = model.commit ?? null;
        return this;
    }
}
