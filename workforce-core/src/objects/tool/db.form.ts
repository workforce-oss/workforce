import { randomUUID } from "crypto";
import { JSON, Optional, TEXT, UUID } from "sequelize";
import { BelongsTo, Column, ForeignKey, Model, Table } from "sequelize-typescript";
import { OrgDb } from "../../identity/db.org.js";
import { jsonParse, jsonStringify } from "../../util/json.js";
import { ChannelDb } from "../channel/db.js";
import { FlowDb } from "../flow/db.js";
import { TaskExecutionDb } from "../task/db.task_execution.js";
import { ToolDb } from "./db.js";
import { Form, FormField, FormStatus } from "./model.js";

interface FormAttributes {
    id: string;
    orgId: string;
    flowId: string;
    toolId: string;
    taskExecutionId: string;
    channelId: string;
    threadId: string;
    title: string;
    fields: string;
    status: string;
    answers?: string | null;
    secretFields?: string | null;
    submittedBy?: string | null;
}

type FormCreationAttributes = Optional<FormAttributes, "id">

@Table({
    tableName: "tool_forms",
})
export class FormDb extends Model<FormAttributes, FormCreationAttributes> {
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

    @ForeignKey(() => FlowDb)
    @Column({
        type: UUID,
        allowNull: false,
    })
    declare flowId: string;

    @ForeignKey(() => ToolDb)
    @Column({
        type: UUID,
        allowNull: false,
    })
    declare toolId: string;

    @BelongsTo(() => ToolDb, { foreignKey: "toolId", onDelete: "CASCADE" })
    declare tool: Awaited<ToolDb>;

    @ForeignKey(() => TaskExecutionDb)
    @Column({
        type: UUID,
        allowNull: false,
    })
    declare taskExecutionId: string;

    @BelongsTo(() => TaskExecutionDb, { foreignKey: "taskExecutionId", onDelete: "CASCADE" })
    declare taskExecution: Awaited<TaskExecutionDb>;

    @ForeignKey(() => ChannelDb)
    @Column({
        type: UUID,
        allowNull: false,
    })
    declare channelId: string;

    @BelongsTo(() => ChannelDb, { foreignKey: "channelId", onDelete: "CASCADE" })
    declare channel: Awaited<ChannelDb>;

    @Column({
        type: TEXT,
        allowNull: false,
        defaultValue: "",
    })
    declare threadId: string;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare title: string;

    @Column({
        type: JSON,
        allowNull: false,
    })
    declare fields: string;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare status: string;

    @Column({
        type: JSON,
        allowNull: true,
    })
    declare answers?: string | null;

    @Column({
        type: JSON,
        allowNull: true,
    })
    declare secretFields?: string | null;

    // A user id, or the sender a channel reports for anonymous chat.
    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare submittedBy?: string | null;

    public toModel(): Form {
        const model: Form = {
            id: this.id,
            orgId: this.orgId,
            flowId: this.flowId,
            toolId: this.toolId,
            taskExecutionId: this.taskExecutionId,
            channelId: this.channelId,
            threadId: this.threadId,
            title: this.title,
            fields: jsonParse<FormField[]>(this.fields) ?? [],
            status: this.status as FormStatus,
        };
        if (this.answers) {
            model.answers = jsonParse<Record<string, string>>(this.answers);
        }
        if (this.secretFields) {
            model.secretFields = jsonParse<string[]>(this.secretFields);
        }
        if (this.submittedBy) {
            model.submittedBy = this.submittedBy;
        }
        return model;
    }

    public loadModel(model: Form): FormDb {
        this.id = model.id ?? this.id;
        this.orgId = model.orgId;
        this.flowId = model.flowId;
        this.toolId = model.toolId;
        this.taskExecutionId = model.taskExecutionId;
        this.channelId = model.channelId;
        this.threadId = model.threadId;
        this.title = model.title;
        this.fields = jsonStringify(model.fields);
        this.status = model.status;
        this.answers = model.answers ? jsonStringify(model.answers) : null;
        this.secretFields = model.secretFields ? jsonStringify(model.secretFields) : null;
        this.submittedBy = model.submittedBy ?? null;
        return this;
    }
}
