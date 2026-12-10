import { RequestHandler } from "express";
import { CodingAgentHelper } from "../../coding_agent/helper.js";
import { Logger } from "../../logging/logger.js";
import { WorkerSessionManager } from "./session_manager.js";

export class WorkerSessionAuthorizationHelper {
    /**
     * Authenticates a harness by its session token and loads the active
     * session into res.locals.session. The token is not a user's JWT.
     */
    static withSessionToken(): RequestHandler {
        return (req, res, next) => {
            const token = CodingAgentHelper.bearerSecret(req.headers.authorization);
            if (!token) {
                res.status(401).send([{ message: "Unauthorized" }]);
                return;
            }
            WorkerSessionManager.findByToken(token).then((session) => {
                if (!session) {
                    res.status(401).send([{ message: "Unauthorized" }]);
                    return;
                }
                res.locals.session = session;
                next();
            }).catch((err: Error) => {
                Logger.getInstance("WorkerSessionAuthorizationHelper").error(`withSessionToken() error=${err.message}`);
                res.status(401).send([{ message: "Unauthorized" }]);
            });
        };
    }
}
