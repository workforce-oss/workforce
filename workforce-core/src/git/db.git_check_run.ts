import { randomUUID } from "crypto";
import { DATE, INTEGER, JSON, Optional, TEXT, UUID } from "sequelize";
import { BelongsTo, Column, ForeignKey, Model, Table } from "sequelize-typescript";
import { CodingAgentDb } from "../coding_agent/db.coding_agent.js";
import { OrgDb } from "../identity/db.org.js";
import { jsonParse, jsonStringify } from "../util/json.js";
import { GitPullRequestDb } from "./db.git_pull_request.js";
import { GitRepositoryDb } from "./db.git_repository.js";
import { GitCheckRun, GitCheckRunStatus, GitCheckRunTrigger } from "./model.js";

interface GitCheckRunAttributes {
    id: string;
    orgId: string;
    repositoryId: string;
    job: string;
    tags?: string | null;
    trigger: string;
    branch: string;
    commit: string;
    pullRequestId?: string | null;
    agentId?: string | null;
    status: string;
    timeoutMinutes: number;
    exitCode?: number | null;
    output?: string | null;
    error?: string | null;
    startedAt?: Date | null;
    finishedAt?: Date | null;
}

type GitCheckRunCreationAttributes = Optional<GitCheckRunAttributes, "id">

// One run of a repository's job on one commit. A machine names it by this id.
@Table({
    tableName: "git_check_runs",
    indexes: [
        {
            fields: ["repositoryId", "commit"],
        },
        {
            fields: ["pullRequestId"],
        },
        {
            fields: ["agentId", "status"],
        },
        {
            fields: ["orgId", "status"],
        },
    ],
})
export class GitCheckRunDb extends Model<GitCheckRunAttributes, GitCheckRunCreationAttributes> {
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
        type: TEXT,
        allowNull: false,
    })
    declare job: string;

    // The job's tags, as a list. Missing for the run that reports a ci.yaml Workforce couldn't read.
    @Column({
        type: JSON,
        allowNull: true,
    })
    declare tags?: string | null;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare trigger: string;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare branch: string;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare commit: string;

    @ForeignKey(() => GitPullRequestDb)
    @Column({
        type: UUID,
        allowNull: true,
    })
    declare pullRequestId?: string | null;

    @BelongsTo(() => GitPullRequestDb, { foreignKey: "pullRequestId", onDelete: "CASCADE" })
    declare pullRequest?: Awaited<GitPullRequestDb> | null;

    // A run keeps its result when its machine is removed.
    @ForeignKey(() => CodingAgentDb)
    @Column({
        type: UUID,
        allowNull: true,
    })
    declare agentId?: string | null;

    @BelongsTo(() => CodingAgentDb, { foreignKey: "agentId", onDelete: "SET NULL" })
    declare agent?: Awaited<CodingAgentDb> | null;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare status: string;

    @Column({
        type: INTEGER,
        allowNull: false,
    })
    declare timeoutMinutes: number;

    @Column({
        type: INTEGER,
        allowNull: true,
    })
    declare exitCode?: number | null;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare output?: string | null;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare error?: string | null;

    @Column({
        type: DATE,
        allowNull: true,
    })
    declare startedAt?: Date | null;

    @Column({
        type: DATE,
        allowNull: true,
    })
    declare finishedAt?: Date | null;

    // Without the output unless asked, since lists show many runs.
    public toModel(options: { output?: boolean } = {}): GitCheckRun {
        const model: GitCheckRun = {
            id: this.id,
            orgId: this.orgId,
            repositoryId: this.repositoryId,
            job: this.job,
            trigger: this.trigger as GitCheckRunTrigger,
            branch: this.branch,
            commit: this.commit,
            status: this.status as GitCheckRunStatus,
            timeoutMinutes: this.timeoutMinutes,
        };
        const tags = this.tagList();
        if (tags) {
            model.tags = tags;
        }
        if (this.pullRequestId) {
            model.pullRequestId = this.pullRequestId;
        }
        if (this.pullRequest?.number) {
            model.pullRequestNumber = this.pullRequest.number;
        }
        if (this.agentId) {
            model.agentId = this.agentId;
        }
        if (typeof this.exitCode === "number") {
            model.exitCode = this.exitCode;
        }
        if (options.output && this.output) {
            model.output = this.output;
        }
        if (this.error) {
            model.error = this.error;
        }
        if (this.createdAt) {
            model.queuedAt = new Date(this.createdAt as Date).getTime();
        }
        if (this.startedAt) {
            model.startedAt = new Date(this.startedAt).getTime();
        }
        if (this.finishedAt) {
            model.finishedAt = new Date(this.finishedAt).getTime();
        }
        return model;
    }

    // The tags a machine needs to run it; undefined for a run of no job.
    public tagList(): string[] | undefined {
        return this.tags ? jsonParse<string[]>(this.tags) : undefined;
    }

    public loadModel(model: GitCheckRun): GitCheckRunDb {
        this.orgId = model.orgId;
        this.repositoryId = model.repositoryId;
        this.job = model.job;
        this.tags = model.tags ? jsonStringify(model.tags) : null;
        this.trigger = model.trigger;
        this.branch = model.branch;
        this.commit = model.commit;
        this.pullRequestId = model.pullRequestId ?? null;
        this.agentId = model.agentId ?? null;
        this.status = model.status;
        this.timeoutMinutes = model.timeoutMinutes;
        this.exitCode = model.exitCode ?? null;
        this.output = model.output ?? null;
        this.error = model.error ?? null;
        return this;
    }
}
