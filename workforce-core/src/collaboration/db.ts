import { randomUUID } from "node:crypto";
import { JSON as JsonColumn, TEXT, UUID } from "sequelize";
import { Column, ForeignKey, Model, Table } from "sequelize-typescript";
import { ChannelDb } from "../objects/channel/db.js";
import type { CollaborationState, InboxItem } from "./model.js";

@Table({ tableName: "inbox_entries", indexes: [
    { fields: ["channelId", "createdAt", "id"] },
    { fields: ["channelId", "status"] },
    { unique: true, fields: ["channelId", "sourceKey"] },
] })
export class InboxEntryDb extends Model {
    @Column({ type: UUID, primaryKey: true, defaultValue: randomUUID }) declare id: string;
    @ForeignKey(() => ChannelDb)
    @Column({ type: UUID, allowNull: false, references: { model: "channels", key: "id" }, onDelete: "CASCADE" }) declare channelId: string;
    @Column(JsonColumn) declare stream: InboxItem["stream"];
    @Column(UUID) declare replyTo: string | null;
    @Column(TEXT) declare remoteId: string | null;
    @Column(TEXT) declare sourceKey: string | null;
    @Column({ type: TEXT, allowNull: false }) declare threadId: string;
    @Column({ type: TEXT, allowNull: false }) declare sender: string;
    @Column({ type: TEXT, allowNull: false, defaultValue: "" }) declare text: string;
    @Column({ type: TEXT, allowNull: false }) declare status: string;
    @Column(JsonColumn) declare state: CollaborationState | null;

    publicItem(): InboxItem {
        return { id: this.id, channelId: this.channelId, threadId: this.threadId, sender: this.sender,
            text: this.text, status: this.status, stream: this.stream ?? undefined, timestamp: new Date(this.createdAt).toISOString(), state: this.state ?? undefined };
    }
}

// This table is deliberately absent from every chat, credential and MCP read path.
@Table({ tableName: "inbox_form_secrets" })
export class FormSecretDb extends Model {
    @ForeignKey(() => InboxEntryDb)
    @Column({ type: UUID, primaryKey: true, references: { model: "inbox_entries", key: "id" }, onDelete: "CASCADE" }) declare formId: string;
    @Column({ type: UUID, allowNull: false }) declare orgId: string;
    @Column({ type: TEXT, allowNull: false }) declare envelope: string;
}
