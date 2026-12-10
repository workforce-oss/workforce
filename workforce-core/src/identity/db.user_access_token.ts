import { randomUUID } from "crypto";
import { DATE, Optional, TEXT, UUID } from "sequelize";
import { BelongsTo, Column, ForeignKey, Model, Table } from "sequelize-typescript";
import { OrgDb } from "./db.org.js";
import { UserDb } from "./db.user.js";
import { UserAccessToken } from "./model.js";

interface UserAccessTokenAttributes {
    id: string;
    orgId: string;
    userId: string;
    name: string;
    tokenDigest: string;
    expiresAt: Date;
    lastUsedAt?: Date | null;
}

type UserAccessTokenCreationAttributes = Optional<UserAccessTokenAttributes, "id">

@Table({
    tableName: "user_access_tokens",
    indexes: [
        {
            unique: true,
            fields: ["tokenDigest"],
        },
    ],
})
export class UserAccessTokenDb extends Model<UserAccessTokenAttributes, UserAccessTokenCreationAttributes> {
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

    @ForeignKey(() => UserDb)
    @Column({
        type: UUID,
        allowNull: false,
    })
    declare userId: string;

    @BelongsTo(() => UserDb, { foreignKey: "userId", onDelete: "CASCADE" })
    declare user: Awaited<UserDb>;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare name: string;

    @Column({
        type: TEXT,
        allowNull: false,
    })
    declare tokenDigest: string;

    @Column({
        type: DATE,
        allowNull: false,
    })
    declare expiresAt: Date;

    @Column({
        type: DATE,
        allowNull: true,
    })
    declare lastUsedAt?: Date | null;

    public toModel(): UserAccessToken {
        const model: UserAccessToken = {
            id: this.id,
            orgId: this.orgId,
            userId: this.userId,
            name: this.name,
            expiresAt: this.expiresAt.getTime(),
        };
        if (this.lastUsedAt) {
            model.lastUsedAt = this.lastUsedAt.getTime();
        }
        if (this.createdAt) {
            model.createdAt = new Date(this.createdAt as Date).getTime();
        }
        return model;
    }

    public loadModel(model: UserAccessToken): UserAccessTokenDb {
        this.orgId = model.orgId;
        this.userId = model.userId;
        this.name = model.name;
        this.expiresAt = new Date(model.expiresAt);
        return this;
    }
}
