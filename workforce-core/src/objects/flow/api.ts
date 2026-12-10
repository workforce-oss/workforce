import bodyParser from "body-parser";
import express, { RequestHandler, Router } from "express";
import { UniqueConstraintError, WhereOptions } from "sequelize";
import { AuthorizationHelper } from "../../identity/authorization_helper.js";
import { Logger } from "../../logging/logger.js";
import { reviver } from "../../util/json.js";
import { CrudRouter } from "../base/api.js";
import { DocumentRelationDb } from "../documentation/db.document_relation.js";
import { DocumentationDb } from "../documentation/db.js";
import { BaseModelAttributes, FlowDb } from "./db.js";
import { FlowDeletion } from "./deletion.js";
import { FlowConfig } from "./model.js";
import { validateFlowSchema } from "./validation.js";

const validateFlow: RequestHandler = (req: express.Request, res: express.Response, next: express.NextFunction) => {
    try {
        const flow = req.body as FlowConfig;
        const errors = validateFlowSchema(flow);
        Logger.getInstance("flow-api").debug(`validateFlow() ${JSON.stringify(errors, null, 2)}`);
        if (errors.length > 0) {
            res.status(400).send(JSON.stringify(errors, null, 2));
            return;
        }
    } catch (e) {
        Logger.getInstance("flow-api").error(`${req.originalUrl} ${(e as Error).message}`, e)
        res.status(400).send([{ message: "Bad Request" }]);
        return;
    }
    next();
}

export const FlowRouter: Router = CrudRouter({
    create: [bodyParser.json({
        reviver: reviver,
    }),
    AuthorizationHelper.withSpaceRole(["admin", "maintainer", "developer"]),
        validateFlow,
    async (req: express.Request, res: express.Response) => {
        try {
            const orgId = req.params.orgId;
            const model = req.body as FlowConfig;
            model.orgId = orgId;
            const createOnly = req.query.createOnly === "true";
            if (createOnly && model.id) {
                res.status(400).send({ message: "A new workflow draft must omit its ID." });
                return;
            }

            // Handle updates to existing models
            if (model.id) {
                const found = await FlowDb.findOne({
                    where: {
                        id: model.id,
                        orgId,
                    },
                    include: [{
                        all: true,
                    }, {
                        model: DocumentationDb,
                        include: [DocumentRelationDb]
                    }]
                });
                if (found) {
                    Logger.getInstance("flow-api").info(`post() Updating existing model ${model.id}`);
                    await found.loadModel(model);
                    await found.save();
                    const updated = await FlowDb.findByPk(model.id, { include: { all: true } });
                    res.status(201).send(await updated!.toModel({ replaceIdsWithNames: req.query.replaceIdsWithNames === "true" }));
                    return;
                }
            }

            const where: WhereOptions<BaseModelAttributes> = {
                orgId: orgId,
                name: model.name,
            }
            const existing = createOnly ? null : await FlowDb.findOne({
                where: where,
                include: {
                    all: true,
                }
            });
            const db = existing ?? new FlowDb(model);

            await db.loadModel(model);
            await db.save();
            const updated = await FlowDb.findByPk(db.id, { include: { all: true } });
            const updatedModel = await updated!.toModel({ replaceIdsWithNames: req.query.replaceIdsWithNames === "true" });
            res.status(201).send(updatedModel);
        } catch (e) {
            if (req.query.createOnly === "true" && e instanceof UniqueConstraintError) {
                res.status(409).send({ message: "A workflow with this name already exists." });
                return;
            }
            Logger.getInstance("flow-api").error(`${req.originalUrl} ${(e as Error).message}`, e)
            res.status(500).send({ message: "Unknown Error creating flow" });
        }
    }],
    read: [bodyParser.json({
        reviver: reviver,
    }),
    AuthorizationHelper.withSpaceRole(["admin", "maintainer", "developer"]),
    async (req: express.Request, res: express.Response) => {
        try {
            const orgId = req.params.orgId;

            const found = await FlowDb.findOne({
                where: {
                    id: req.params.id,
                    orgId,
                },
                include: [{ all: true }]
            });
            if (!found) {
                res.status(404).send({ message: "Not Found" });
                return;
            }

            const model = await found.toModel({ replaceIdsWithNames: req.query.replaceIdsWithNames === "true" });
            res.send(model);
        } catch (e) {
            Logger.getInstance("flow-api").error(`${req.originalUrl} ${(e as Error).message}`, e)
            res.status(500).send({ message: "Unknown Error reading flow" });
        }
    }],
    list: [bodyParser.json({
        reviver: reviver,
    }),
    AuthorizationHelper.withSpaceRole(["admin", "maintainer", "developer"]),
    async (req: express.Request, res: express.Response) => {
        try {
            const orgId = req.params.orgId;

            const found = await FlowDb.findAll({
                where: req.query.name ? { name: req.query.name as string, orgId } : { orgId }
            })
            // page through models sequentially
            const models: FlowConfig[] = [];
            for (const f of found) {
                const model = await f.toModel();
                models.push(model);
            }
            res.send(models);
        } catch (e) {
            Logger.getInstance("flow-api").error(`${req.originalUrl} ${(e as Error).message}`, e)
            res.status(500).send({ message: "Unknown Error listing flows" });
        }
    }],
    update: [bodyParser.json({
        reviver: reviver,
    }),
    AuthorizationHelper.withSpaceRole(["admin", "maintainer", "developer"]),
        validateFlow,
    async (req: express.Request, res: express.Response) => {
        try {
            const orgId = req.params.orgId;
            const model = req.body as FlowConfig;
            model.orgId = orgId;

            const db = await FlowDb.findOne({
                where: {
                    id: req.params.id,
                    orgId,
                },
                include: [{
                    all: true,
                }, {
                    model: DocumentationDb,
                    include: [DocumentRelationDb]
                }]
            }) ?? new FlowDb(model);

            await db.loadModel(model);
            await db.save();
            const updated = await FlowDb.findByPk(db.id, { include: { all: true } });
            res.send(await updated!.toModel({ replaceIdsWithNames: req.query.replaceIdsWithNames === "true" }));
        } catch (e) {
            Logger.getInstance("flow-api").error(`${req.originalUrl} ${(e as Error).message}`, e)
            res.status(500).send({ message: "Unknown Error updating flow" });
        }
    }],
    delete: [bodyParser.json({
        reviver: reviver,
    }),
    AuthorizationHelper.withSpaceRole(["admin", "maintainer"]),
    async (req: express.Request, res: express.Response) => {
        try {
            const orgId = req.params.orgId;
            const found = await FlowDb.findOne({
                where: {
                    id: req.params.id,
                    orgId,
                },
            });
            if (!found) {
                res.status(404).send({ message: "Not Found" });
                return;
            }

            // With its objects and their history; running tasks are cancelled.
            await FlowDeletion.delete(found);
            res.send({ id: found.id, deleted: true });
        } catch (e) {
            Logger.getInstance("flow-api").error(`${req.originalUrl} ${(e as Error).message}`, e)
            res.status(500).send({ message: "Unknown Error deleting flow" });
        }
    }]
}, [
    (router) => router.get("/:id/deletion", [
        AuthorizationHelper.withSpaceRole(["admin", "maintainer"]),
        async (req: express.Request, res: express.Response) => {
            try {
                const found = await FlowDb.findOne({
                    where: {
                        id: req.params.id,
                        orgId: req.params.orgId,
                    },
                });
                if (!found) {
                    res.status(404).send({ message: "Not Found" });
                    return;
                }
                res.send(await FlowDeletion.preview(found));
            } catch (e) {
                Logger.getInstance("flow-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send({ message: "Unknown Error previewing flow deletion" });
            }
        },
    ]),
]);