import bodyParser from "body-parser";
import { Router, Request, Response } from "express";
import { reviver } from "../../util/json.js";
import {  CrudRouter } from "../base/api.js";
import { TagDb } from "./db.tag.js";
import { AuthorizationHelper } from "../../identity/authorization_helper.js";
import { Logger } from "../../logging/logger.js";
import { Tag } from "./model.js";

export const TagRouter: Router = CrudRouter({
    create: [
        bodyParser.json({
            reviver: reviver,
        }),
        AuthorizationHelper.withSpaceRole(["admin", "maintainer", "developer"]),
        async (req: Request, res: Response) => {
            const orgId = req.params.orgId;
            const { name } = req.body as { name: string };
            try {
                const found = await TagDb.findOne({
                    where: {
                        orgId: orgId,
                        name: name,
                    },
                });
                if (found) {
                    res.status(200).send(found.toModel());
                } else {

                    const model = req.body as Tag;
                    model.orgId = orgId;
                    const db = await TagDb.create(model);
                    await db.save();
                    const result = db.toModel();
                    res.status(201).send(result);
                }
            } catch (e) {
                Logger.getInstance("tag-api").error(`Error creating tag: `, e);
                res.status(500).send({ message: "Unknown Error creating tag" });
            }
        }
    ],
    read: [
        AuthorizationHelper.withSpaceRole(["admin", "maintainer", "developer"]),
        async (req: Request, res: Response) => {
            const orgId = req.params.orgId;

            try {
                const db = await TagDb.findOne({
                    where: {
                        id: req.params.id,
                        orgId
                    },
                });
                if (!db) {
                    res.status(404).send({ message: `Tag ${req.params.id} not found` });
                    return;
                }

                const result = db.toModel();
                res.status(200).send(result);
            } catch (e) {
                Logger.getInstance("tag-api").error(`Error reading tag: `, e);
                res.status(500).send({ message: "Unknown Error reading tag" });
            }
        }
    ],
    list: [
        AuthorizationHelper.withSpaceRole(["admin", "maintainer", "developer"]),
        async (req: Request, res: Response) => {
            try {
                const orgId = req.params.orgId;
                const db = await TagDb.findAll({
                    where: {
                        orgId
                    },
                });
                const result = db.map((db) => db.toModel());
                res.status(200).send(result);
            } catch (e) {
                Logger.getInstance("tag-api").error(`Error listing tags: `, e);
                res.status(500).send({ message: "Unknown Error listing tags" });
            }
        }
    ],
    update: [
        bodyParser.json({
            reviver: reviver,
        }),
        AuthorizationHelper.withSpaceRole(["admin", "maintainer", "developer"]),
        async (req: Request, res: Response) => {
            const orgId = req.params.orgId;
            try {
                const db = await TagDb.findOne({
                    where: {
                        id: req.params.id,
                        orgId,
                    },
                });
                if (!db) {
                    res.status(404).send({ message: `Tag ${req.params.id} not found` });
                    return;
                }
                const model = req.body as Tag;
                model.orgId = orgId;
                
                db.loadModel(model);
                await db.save();
                const result = db.toModel();
                res.status(200).send(result);
            } catch (e) {
                Logger.getInstance("tag-api").error(`Error updating tag: `, e);
                res.status(500).send({ message: "Unknown Error updating tag" });
            }
        }
    ],
    delete: [
        AuthorizationHelper.withSpaceRole(["admin", "maintainer", "developer"]),
        async (req: Request, res: Response) => {
            try {
                const orgId = req.params.orgId;
                const db = await TagDb.findOne({
                    where: {
                        id: req.params.id,
                        orgId,
                    },
                });
                if (!db) {
                    res.status(404).send({ message: `Tag ${req.params.id} not found` });
                    return;
                }

                await db.destroy();
                res.status(204).send({ message: "Deleted" });
            } catch (e) {
                Logger.getInstance("tag-api").error(`Error deleting tag: `, e);
                res.status(500).send({ message: "Unknown Error deleting tag" });
            }
        }
    ]
});