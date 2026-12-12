import { randomUUID } from "crypto";
import { Optional, TEXT, UUID } from "sequelize";
import { BelongsTo, Column, ForeignKey, Model, Table } from "sequelize-typescript";
import { Tag } from "./model.js";
import { OrgDb } from "../../identity/db.org.js";

interface TagAttributes {
    id: string;
    orgId: string;
    name: string;
    description?: string;
}

type TagCreationAttributes = Optional<TagAttributes, "id">

@Table({
    tableName: "tags",
})
export class TagDb extends Model<TagAttributes, TagCreationAttributes> {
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
        unique: "org_tag_name", 
    })
    declare orgId: string;

    @BelongsTo(() => OrgDb)
    declare org: Awaited<OrgDb>;

    @Column({
        type: TEXT,
        allowNull: false,
        unique: "org_tag_name",
    })
    declare name: string;

    @Column({
        type: TEXT,
        allowNull: true,
    })
    declare description?: string | null;

    toModel(): Tag {
        const model: Tag = {
            id: this.id,
            orgId: this.orgId,
            name: this.name,
           
        };
        if (this.description) {
            model.description = this.description;
        }
        return model;
    }

    loadModel(model: Tag): void {
        this.id = model.id ?? this.id;
        this.orgId = model.orgId;
        this.name = model.name;
        this.description = model.description ?? null;
    }
}