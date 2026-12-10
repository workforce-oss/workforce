import { randomUUID } from "crypto";
import { Optional, TEXT, UUID } from "sequelize";
import { BelongsTo, Column, ForeignKey, Model, Table } from "sequelize-typescript";
import { UserDb } from "../identity/db.user.js";
import { WorkerDb } from "../objects/worker/db.js";
import { GitPullRequestDb } from "./db.git_pull_request.js";
import { GitPullRequestReview, GitReviewState } from "./model.js";

interface GitPullRequestReviewAttributes {
    id: string;
    pullRequestId: string;
    authorId?: string | null;
    authorWorkerId?: string | null;
    state: string;
    body?: string | null;
    commit?: string | null;
}

type GitPullRequestReviewCreationAttributes = Optional<GitPullRequestReviewAttributes, "id">

@Table({
    tableName: "git_pull_request_reviews",
})
export class GitPullRequestReviewDb extends Model<GitPullRequestReviewAttributes, GitPullRequestReviewCreationAttributes> {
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
    declare state: string;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare body?: string | null;

    // The source commit the review applies to.
    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare commit?: string | null;

    public toModel(): GitPullRequestReview {
        const model: GitPullRequestReview = {
            id: this.id,
            pullRequestId: this.pullRequestId,
            state: this.state as GitReviewState,
        };
        if (this.body) {
            model.body = this.body;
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

    public loadModel(model: GitPullRequestReview): GitPullRequestReviewDb {
        this.pullRequestId = model.pullRequestId;
        this.authorId = model.authorId ?? null;
        this.authorWorkerId = model.authorWorkerId ?? null;
        this.state = model.state;
        this.body = model.body ?? null;
        this.commit = model.commit ?? null;
        return this;
    }
}
