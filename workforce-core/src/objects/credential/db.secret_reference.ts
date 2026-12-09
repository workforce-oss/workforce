import { randomUUID } from "crypto";
import { Optional, TEXT, UUID } from "sequelize";
import { BelongsTo, Column, ForeignKey, Model, Table } from "sequelize-typescript";
import { OrgDb } from "../../identity/db.org.js";
import { FlowDb } from "../flow/db.js";
import { SecretReference } from "./model.js";

interface SecretReferenceAttributes {
    id: string;
    orgId: string;
    flowId: string;
    secretId: string;
    label: string;
    formId?: string | null;
}

type SecretReferenceCreationAttributes = Optional<SecretReferenceAttributes, "id">

@Table({
    tableName: "secret_references",
})
export class SecretReferenceDb extends Model<SecretReferenceAttributes, SecretReferenceCreationAttributes> {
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

    @BelongsTo(() => OrgDb, { foreignKey: "orgId", onDelete: "CASCADE" })
    declare org: Awaited<OrgDb>;

    // Only objects in this flow may resolve the reference.
    @ForeignKey(() => FlowDb)
    @Column({
        type: UUID,
        allowNull: false,
    })
    declare flowId: string;

    @BelongsTo(() => FlowDb, { foreignKey: "flowId", onDelete: "CASCADE" })
    declare flow: Awaited<FlowDb>;

    // The id of the value in the secret manager.
    @Column({
        type: UUID,
        allowNull: false,
    })
    declare secretId: string;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare label: string;

    // The form the value was collected with, when it came from one.
    @Column({
        type: UUID,
        allowNull: true,
    })
    declare formId?: string | null;

    public toModel(): SecretReference {
        const model: SecretReference = {
            id: this.id,
            orgId: this.orgId,
            flowId: this.flowId,
            label: this.label,
        };
        if (this.formId) {
            model.formId = this.formId;
        }
        return model;
    }
}
