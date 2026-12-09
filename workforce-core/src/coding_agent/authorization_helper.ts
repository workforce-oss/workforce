import { RequestHandler } from "express";
import { OrgUserRelationDb } from "../identity/db.org_user.js";
import { Logger } from "../logging/logger.js";
import { CodingAgentDb } from "./db.coding_agent.js";
import { CodingAgentHelper } from "./helper.js";

export class CodingAgentAuthorizationHelper {
    /**
     * Authenticates a registered machine by its device token and loads it into
     * res.locals.agent. The machine acts for its owner, so the owner must
     * still hold a role that may run coding agents.
     */
    static withDeviceToken(): RequestHandler {
        return (req, res, next) => {
            const token = CodingAgentHelper.bearerSecret(req.headers.authorization);
            if (!token) {
                res.status(401).send([{ message: "Unauthorized" }]);
                return;
            }
            this.findDevice(token).then((agent) => {
                if (!agent) {
                    res.status(401).send([{ message: "Unauthorized" }]);
                    return;
                }
                res.locals.agent = agent;
                next();
            }).catch((err: Error) => {
                Logger.getInstance("CodingAgentAuthorizationHelper").error(`withDeviceToken() error=${err.message}`);
                res.status(401).send([{ message: "Unauthorized" }]);
            });
        };
    }

    static async findDevice(token: string): Promise<CodingAgentDb | null> {
        const agent = await CodingAgentDb.findOne({
            where: {
                secretDigest: CodingAgentHelper.digest(token),
                pairingExpiresAt: null,
            },
        });
        if (!agent || !(await this.ownerMayUse(agent))) {
            return null;
        }
        return agent;
    }

    static async ownerMayUse(agent: CodingAgentDb): Promise<boolean> {
        const roles = await OrgUserRelationDb.count({
            where: {
                orgId: agent.orgId,
                userId: agent.userId,
                role: CodingAgentHelper.roles,
            },
        });
        return roles > 0;
    }
}
