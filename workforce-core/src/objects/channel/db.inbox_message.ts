import { randomUUID } from "crypto";
import { JSON, Optional, TEXT, UUID } from "sequelize";
import { BelongsTo, Column, ForeignKey, Model, Table } from "sequelize-typescript";
import { jsonParse, jsonStringify } from "../../util/json.js";
import { ChannelDb } from "./db.js";
import { InboxCard, InboxMessage, InboxMessageStatus } from "./model.js";

interface InboxMessageAttributes {
    id: string;
    channelId: string;
    threadId: string;
    senderId: string;
    text: string;
    status: string;
    sourceKey: string;
    replyTo?: string | null;
    remoteId?: string | null;
    taskExecutionId?: string | null;
    card?: string | null;
    createdAt?: Date;
    updatedAt?: Date;
}

export type InboxMessageCreationAttributes = Optional<InboxMessageAttributes, "id">

@Table({
    tableName: "channel_inbox_messages",
    indexes: [
        {
            unique: true,
            fields: ["channelId", "sourceKey"],
        },
        {
            fields: ["channelId", "threadId", "createdAt"],
        },
        {
            fields: ["channelId", "status"],
        },
    ],
})
export class InboxMessageDb extends Model<InboxMessageAttributes, InboxMessageCreationAttributes> {
    @Column({
        type: UUID,
        defaultValue: randomUUID,
        primaryKey: true
    })
    declare id: string;

    @ForeignKey(() => ChannelDb)
    @Column({
        type: UUID,
        allowNull: false,
    })
    declare channelId: string;

    @BelongsTo(() => ChannelDb, { foreignKey: "channelId", onDelete: "CASCADE" })
    declare channel: Awaited<ChannelDb>;

    // The provider thread (Slack thread_ts, Discord thread id, native threadId). Empty until delivered.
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
    declare senderId: string;

    @Column({
        type: TEXT,
        allowNull: false,
        defaultValue: "",
    })
    declare text: string;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare status: string;

    /*
     * Identifies the origin of the message so that it is recorded once:
     * send/<userId>/<id>, incoming/<senderId>/<messageId>, worker/<taskExecutionId>/<messageId>,
     * provider/<remoteId> or card/<taskExecutionId>/<requestId>.
     */
    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare sourceKey: string;

    @Column({
        type: UUID,
        allowNull: true,
    })
    declare replyTo?: string | null;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare remoteId?: string | null;

    @Column({
        type: UUID,
        allowNull: true,
    })
    declare taskExecutionId?: string | null;

    @Column({
        type: JSON,
        allowNull: true,
    })
    declare card?: string | null;

    public toModel(): InboxMessage {
        const model: InboxMessage = {
            id: this.id,
            channelId: this.channelId,
            threadId: this.threadId,
            senderId: this.senderId,
            text: this.text,
            status: this.status as InboxMessageStatus,
            timestamp: new Date(this.createdAt as Date).getTime(),
        };
        if (this.replyTo) {
            model.replyTo = this.replyTo;
        }
        if (this.remoteId) {
            model.remoteId = this.remoteId;
        }
        if (this.taskExecutionId) {
            model.taskExecutionId = this.taskExecutionId;
        }
        if (this.card) {
            model.card = jsonParse<InboxCard>(this.card);
        }
        return model;
    }

    public loadModel(model: InboxMessage): InboxMessageDb {
        this.id = model.id ?? this.id;
        this.channelId = model.channelId;
        this.threadId = model.threadId;
        this.senderId = model.senderId;
        this.text = model.text;
        this.status = model.status;
        this.replyTo = model.replyTo ?? null;
        this.remoteId = model.remoteId ?? null;
        this.taskExecutionId = model.taskExecutionId ?? null;
        this.card = model.card ? jsonStringify(model.card) : null;
        return this;
    }
}
