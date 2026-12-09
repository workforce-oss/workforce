import bodyParser from "body-parser";
import { Request, RequestHandler, Response, Router } from "express";
import { WhereOptions } from "sequelize";
import { AuthorizationHelper } from "../identity/authorization_helper.js";
import { Logger } from "../logging/logger.js";
import { ChannelAuthorizationHelper } from "../objects/channel/authorization_helper.js";
import { ChannelDb } from "../objects/channel/db.js";
import { reviver } from "../util/json.js";
import { isUuid } from "../util/util.js";
import { CodingRunDb } from "./db.coding_run.js";
import { CodingAgentHelper } from "./helper.js";
import { CodingRunManager } from "./run_manager.js";

const MAX_RUNS = 100;
const roles = ["admin", "maintainer"];

/**
 * Coding runs requested by workers, as shown in Excelsior.
 * Mounted at /orgs/:orgId/coding-runs
 */
export const CodingRunRouter: Router = (() => {
    const router = Router({ mergeParams: true });

    router.get("/", [
        AuthorizationHelper.withOrgRole(roles),
        async (req: Request, res: Response) => {
            try {
                const where: WhereOptions = {
                    orgId: req.params.orgId,
                };
                if (isUuid(req.query.channelId)) {
                    where.channelId = req.query.channelId;
                }
                if (isUuid(req.query.taskExecutionId)) {
                    where.taskExecutionId = req.query.taskExecutionId;
                }
                const found = await CodingRunDb.findAll({
                    where,
                    include: [ChannelDb],
                    order: [["createdAt", "DESC"]],
                    limit: MAX_RUNS,
                });
                res.send(found
                    .filter((run) => ChannelAuthorizationHelper.canAccess(run.channel.toModel(), req.auth!.payload))
                    .map((run) => run.toModel()));
            } catch (e) {
                Logger.getInstance("coding-run-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error listing coding runs" }]);
            }
        },
    ]);

    router.get("/:id", [
        AuthorizationHelper.withOrgRole(roles),
        withRunAccess(),
        (req: Request, res: Response) => {
            res.send((res.locals.run as CodingRunDb).toModel());
        },
    ]);

    // The machine's console output may include private repository content, so only the run's owner sees it.
    router.get("/:id/output", [
        AuthorizationHelper.withOrgRole(CodingAgentHelper.roles),
        withRunAccess(),
        (req: Request, res: Response) => {
            const run = res.locals.run as CodingRunDb;
            if (run.userId !== req.auth!.payload.sub) {
                res.status(404).send([{ message: "Not Found" }]);
                return;
            }
            res.send(run.toOutput());
        },
    ]);

    router.post("/:id/result", [
        bodyParser.json({
            reviver: reviver,
            limit: "64kb",
        }),
        AuthorizationHelper.withOrgRole(roles),
        withRunAccess(),
        async (req: Request, res: Response) => {
            try {
                const result = await CodingRunManager.completeManual({
                    orgId: req.params.orgId,
                    runId: req.params.id,
                    userId: req.auth!.payload.sub!,
                    result: (req.body as { result?: unknown } | undefined)?.result,
                });
                if ("status" in result) {
                    res.status(result.status).send([{ message: result.message }]);
                    return;
                }
                res.send(result.run.toModel());
            } catch (e) {
                Logger.getInstance("coding-run-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error completing coding run" }]);
            }
        },
    ]);

    return router;
})();

/**
 * Loads :id into res.locals.run. A run is visible to whoever may use the
 * channel it was requested in.
 */
function withRunAccess(): RequestHandler {
    return (req, res, next) => {
        if (!isUuid(req.params.id)) {
            res.status(404).send([{ message: "Not Found" }]);
            return;
        }
        CodingRunDb.findOne({
            where: {
                id: req.params.id,
                orgId: req.params.orgId,
            },
            include: [ChannelDb],
        }).then((run) => {
            if (!run || !ChannelAuthorizationHelper.canAccess(run.channel.toModel(), req.auth!.payload)) {
                res.status(404).send([{ message: "Not Found" }]);
                return;
            }
            res.locals.run = run;
            next();
        }).catch((err: Error) => {
            Logger.getInstance("coding-run-api").error(`${req.originalUrl} ${err.message}`, err);
            res.status(500).send([{ message: "Unknown Error reading coding run" }]);
        });
    };
}
