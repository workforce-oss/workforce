import { createHash } from "crypto";
import { Op } from "sequelize";
import { Logger } from "../logging/logger.js";
import { UserAccessTokenDb } from "./db.user_access_token.js";

// Recording use more often than this would write on every Git request.
const LAST_USED_RESOLUTION_MS = 60_000;

/**
 * Personal access tokens for clients that can't sign in, such as Git.
 */
export class UserAccessTokenHelper {
    // Marks a token as a personal access token, so other kinds aren't looked up as one.
    static readonly prefix = "wfpat_";

    static digest(token: string): string {
        return createHash("sha256").update(token).digest("hex");
    }

    /**
     * The user a token belongs to in an organization, while it is unexpired.
     */
    static async findUser(token: string, orgId: string): Promise<string | undefined> {
        if (!token.startsWith(this.prefix)) {
            return undefined;
        }
        const db = await UserAccessTokenDb.findOne({
            where: {
                tokenDigest: this.digest(token),
                orgId,
                expiresAt: {
                    [Op.gt]: new Date(),
                },
            },
        });
        if (!db) {
            return undefined;
        }
        if (!db.lastUsedAt || db.lastUsedAt.getTime() < Date.now() - LAST_USED_RESOLUTION_MS) {
            db.lastUsedAt = new Date();
            db.save().catch((err: Error) => {
                Logger.getInstance("UserAccessTokenHelper").error(`findUser() tokenId=${db.id} error=${err.message}`);
            });
        }
        return db.userId;
    }
}
