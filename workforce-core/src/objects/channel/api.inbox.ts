import bodyParser from "body-parser";
import { randomUUID } from "crypto";
import { Request, Response, Router } from "express";
import { col, fn, Op, WhereOptions } from "sequelize";
import { AuthorizationHelper } from "../../identity/authorization_helper.js";
import { Logger } from "../../logging/logger.js";
import { reviver } from "../../util/json.js";
import { boundedText, isUuid } from "../../util/util.js";
import { FlowDb } from "../flow/db.js";
import { ChannelAuthorizationHelper } from "./authorization_helper.js";
import { ChannelBroker } from "./broker.js";
import { ChannelDb } from "./db.js";
import { InboxMessageDb } from "./db.inbox_message.js";
import { ChannelHistoryFactory } from "./factory/history_factory.js";
import { InboxCard, InboxMessage, InboxThread } from "./model.js";

const PAGE_SIZE = 50;
const MAX_THREADS = 200;
const MAX_TEXT_LENGTH = 12000;
const roles = ["admin", "maintainer"];

/**
 * The channel inbox: the timeline Excelsior renders and writes to.
 * Mounted at /orgs/:orgId/flows/:flowId/channels/:channelId/inbox
 */
export const InboxRouter: Router = (() => {
    const router = Router({ mergeParams: true });

    router.get("/threads", [
        AuthorizationHelper.withSpaceRole(roles),
        ChannelAuthorizationHelper.withChannelAccess(),
        async (req: Request, res: Response) => {
            try {
                const channel = res.locals.channel as ChannelDb;
                res.send(await listThreads(channel.id));
            } catch (e) {
                Logger.getInstance("inbox-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error listing threads" }]);
            }
        },
    ]);

    router.get("/history", [
        AuthorizationHelper.withSpaceRole(roles),
        ChannelAuthorizationHelper.withChannelAccess(),
        async (req: Request, res: Response) => {
            const channel = res.locals.channel as ChannelDb;
            if (!ChannelHistoryFactory.supports(channel.toModel().type)) {
                res.status(400).send([{ message: "This channel type has no provider history" }]);
                return;
            }
            const threadId = req.query.threadId ? boundedText(req.query.threadId, 255) : undefined;
            const cursor = req.query.cursor ? boundedText(req.query.cursor, 1024) : undefined;
            if ((req.query.threadId && !threadId) || (req.query.cursor && !cursor)) {
                res.status(400).send([{ message: "Invalid thread or cursor" }]);
                return;
            }
            let page;
            try {
                const history = await ChannelHistoryFactory.create(channel.toModel());
                page = await history.list({ threadId, cursor });
            } catch (e) {
                Logger.getInstance("inbox-api").error(`${req.originalUrl} ${(e as Error).message}`);
                res.status(502).send([{ message: "Provider history unavailable. Check channel membership, history permissions and rate limits." }]);
                return;
            }
            try {
                const messages: InboxMessage[] = [];
                for (const remote of page.messages) {
                    const sourceKey = `provider/${remote.remoteId}`;
                    const [db] = await InboxMessageDb.findOrCreate({
                        where: {
                            channelId: channel.id,
                            sourceKey,
                        },
                        defaults: {
                            channelId: channel.id,
                            sourceKey,
                            remoteId: remote.remoteId,
                            threadId: remote.threadId,
                            senderId: remote.senderId,
                            text: remote.text,
                            status: "received",
                            createdAt: new Date(remote.timestamp),
                            updatedAt: new Date(remote.timestamp),
                        },
                    });
                    messages.push(db.toModel());
                }
                res.send({
                    messages,
                    next: page.next,
                });
            } catch (e) {
                Logger.getInstance("inbox-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error importing history" }]);
            }
        },
    ]);

    router.get("/", [
        AuthorizationHelper.withSpaceRole(roles),
        ChannelAuthorizationHelper.withChannelAccess(),
        async (req: Request, res: Response) => {
            try {
                const channel = res.locals.channel as ChannelDb;
                const where: WhereOptions = {
                    channelId: channel.id,
                };
                if (typeof req.query.threadId === "string") {
                    where.threadId = req.query.threadId;
                }
                if (req.query.before) {
                    const before = await InboxMessageDb.findOne({
                        where: {
                            id: isUuid(req.query.before) ? req.query.before : "",
                            channelId: channel.id,
                        },
                    });
                    if (!before) {
                        res.status(400).send([{ message: "Invalid cursor" }]);
                        return;
                    }
                    Object.assign(where, {
                        [Op.or]: [
                            {
                                createdAt: { [Op.lt]: before.createdAt as Date },
                            },
                            {
                                createdAt: before.createdAt as Date,
                                id: { [Op.lt]: before.id },
                            },
                        ],
                    });
                }
                const limit = Math.min(Number(req.query.limit) || PAGE_SIZE, PAGE_SIZE);
                const found = await InboxMessageDb.findAll({
                    where,
                    order: [["createdAt", "DESC"], ["id", "DESC"]],
                    limit,
                });
                res.send(found.reverse().map((db) => db.toModel()));
            } catch (e) {
                Logger.getInstance("inbox-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error listing messages" }]);
            }
        },
    ]);

    router.post("/", [
        bodyParser.json({
            reviver: reviver,
            limit: "128kb",
        }),
        AuthorizationHelper.withSpaceRole(roles),
        ChannelAuthorizationHelper.withChannelAccess(),
        async (req: Request, res: Response) => {
            try {
                const channel = res.locals.channel as ChannelDb;
                const userId = req.auth!.payload.sub!;
                const body = (req.body ?? {}) as Partial<InboxMessage>;

                const flow = await FlowDb.findByPk(channel.flowId);
                if (flow?.status !== "active") {
                    res.status(409).send([{ message: "Activate this workflow before sending" }]);
                    return;
                }
                if (body.id !== undefined && !isUuid(body.id)) {
                    res.status(400).send([{ message: "Invalid message id" }]);
                    return;
                }

                let card: InboxCard | undefined;
                if (body.card) {
                    if (body.card.type !== "workflow" || !isUuid(body.card.flowId) ||
                        !(await FlowDb.count({ where: { id: body.card.flowId, orgId: channel.orgId } }))) {
                        res.status(400).send([{ message: "Only workflows in this organization can be shared" }]);
                        return;
                    }
                    card = { type: "workflow", flowId: body.card.flowId };
                }
                const text = card ? "" : boundedText(body.text, MAX_TEXT_LENGTH);
                if (text === undefined) {
                    res.status(400).send([{ message: `Enter a message of up to ${MAX_TEXT_LENGTH} characters` }]);
                    return;
                }

                let threadId = body.threadId ? boundedText(body.threadId, 1024) ?? "" : "";
                const replyTo = body.replyTo ?? null;
                if (replyTo !== null) {
                    const previous = isUuid(replyTo) ? await InboxMessageDb.findOne({
                        where: {
                            id: replyTo,
                            channelId: channel.id,
                        },
                    }) : null;
                    if (!previous || previous.card) {
                        res.status(400).send([{ message: "Select a message to reply to" }]);
                        return;
                    }
                    if (!previous.threadId) {
                        res.status(409).send([{ message: "This message has no reply thread yet" }]);
                        return;
                    }
                    threadId = previous.threadId;
                }

                const id = body.id ?? randomUUID();
                const sourceKey = `send/${userId}/${id}`;
                const [db, created] = await InboxMessageDb.findOrCreate({
                    where: {
                        channelId: channel.id,
                        sourceKey,
                    },
                    defaults: {
                        id,
                        channelId: channel.id,
                        sourceKey,
                        threadId,
                        replyTo,
                        senderId: userId,
                        text,
                        status: card ? "sent" : "queued",
                        card: card ? JSON.stringify(card) : null,
                    },
                });
                if (!created) {
                    // Retrying a send is safe. Reusing its id for different content is not.
                    if (db.text !== text || (db.replyTo ?? null) !== replyTo) {
                        res.status(409).send([{ message: "Message id already used" }]);
                        return;
                    }
                    res.status(200).send(db.toModel());
                    return;
                }
                if (!card) {
                    await ChannelBroker.publishInboxEvent({
                        type: "deliver",
                        channelId: channel.id,
                        messageId: db.id,
                    });
                }
                res.status(201).send(db.toModel());
            } catch (e) {
                Logger.getInstance("inbox-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error sending message" }]);
            }
        },
    ]);

    router.get("/:id", [
        AuthorizationHelper.withSpaceRole(roles),
        ChannelAuthorizationHelper.withChannelAccess(),
        async (req: Request, res: Response) => {
            try {
                const channel = res.locals.channel as ChannelDb;
                const found = isUuid(req.params.id) ? await InboxMessageDb.findOne({
                    where: {
                        id: req.params.id,
                        channelId: channel.id,
                    },
                }) : null;
                if (!found) {
                    res.status(404).send([{ message: "Not Found" }]);
                    return;
                }
                res.send(found.toModel());
            } catch (e) {
                Logger.getInstance("inbox-api").error(`${req.originalUrl} ${(e as Error).message}`, e);
                res.status(500).send([{ message: "Unknown Error reading message" }]);
            }
        },
    ]);

    return router;
})();

async function listThreads(channelId: string): Promise<InboxThread[]> {
    const groups = await InboxMessageDb.findAll({
        where: {
            channelId,
            threadId: { [Op.ne]: "" },
        },
        attributes: [
            "threadId",
            [fn("MIN", col("createdAt")), "first"],
            [fn("MAX", col("createdAt")), "last"],
        ],
        group: ["threadId"],
        order: [[fn("MAX", col("createdAt")), "DESC"]],
        limit: MAX_THREADS,
    });
    if (groups.length === 0) {
        return [];
    }
    const threadIds = groups.map((group) => group.threadId);
    const [openers, executions] = await Promise.all([
        InboxMessageDb.findAll({
            where: {
                channelId,
                threadId: threadIds,
                createdAt: groups.map((group) => new Date(group.get("first") as string | Date)),
            },
            attributes: ["threadId", "text"],
            order: [["createdAt", "ASC"], ["id", "ASC"]],
        }),
        InboxMessageDb.findAll({
            where: {
                channelId,
                threadId: threadIds,
                taskExecutionId: { [Op.ne]: null },
            },
            attributes: ["threadId", "taskExecutionId"],
            group: ["threadId", "taskExecutionId"],
        }),
    ]);

    const titles = new Map<string, string>();
    for (const opener of openers) {
        if (opener.text && !titles.has(opener.threadId)) {
            titles.set(opener.threadId, opener.text.slice(0, 100));
        }
    }
    return groups.map((group) => ({
        id: group.threadId,
        title: titles.get(group.threadId) ?? "",
        updated: new Date(group.get("last") as string | Date).getTime(),
        taskExecutionIds: executions
            .filter((execution) => execution.threadId === group.threadId)
            .map((execution) => execution.taskExecutionId!),
    }));
}
