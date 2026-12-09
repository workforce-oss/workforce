import { CodingActivityDb } from "../coding-agent/settings.js";
import { workflowPanel } from "./workflow_panel.js";
import { channelThreads } from "./threads.js";
import { finishCodingCard } from "../coding-agent/jobs.js";
import { providerHistory } from "./history.js";
import { randomUUID } from "node:crypto";
import { Router, json, Request, Response, NextFunction } from "express";
import { Op, WhereOptions } from "sequelize";
import { AuthorizationHelper } from "../identity/authorization_helper.js";
import { ChannelDb } from "../objects/channel/db.js";
import { ChannelMessageDb } from "../objects/channel/db.message.js";
import { FlowDb } from "../objects/flow/db.js";
import { InboxEntryDb } from "./db.js";
import { formState, InboxError, shortText, submitForm, workflowView } from "./state.js";
import type { InboxItem } from "./model.js";

export const InboxRouter: Router = Router({ mergeParams: true });
InboxRouter.use(AuthorizationHelper.withOrgRole(["admin", "maintainer"]));
InboxRouter.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
InboxRouter.use(json({ limit: "128kb" }));

function endpoint(run: (req: Request, res: Response) => Promise<void>) {
    return (req: Request, res: Response, next: NextFunction) => { run(req, res).catch(next); };
}
function permitted(channel: ChannelDb, req: Request) {
    if (channel.type !== "native-channel" && channel.type !== "custom-channel") return true;
    const claims = req.auth!.payload;
    if (channel.type === "native-channel" && process.env.WORKFORCE_PERSONAL_WORKER_ID && claims.sub !== process.env.WORKFORCE_PERSONAL_USER_ID) return false;
    const vars = channel.toModel().variables ?? {};
    if (vars.oauth2_issuer_uri && vars.oauth2_issuer_uri !== claims.iss) return false;
    if (vars.oauth2_audience && ![claims.aud].flat().includes(String(vars.oauth2_audience))) return false;
    if (!vars.oauth2_claims) return true;
    try {
        const rules = typeof vars.oauth2_claims === "string" ? JSON.parse(vars.oauth2_claims) : vars.oauth2_claims;
        return Object.entries(rules).every(([key, rule]) => {
            const r = rule as { exact?: string; contains?: string; notContains?: string };
            const value = claims[key];
            const has = (s: string) => typeof value === "string" ? value.includes(s) : Array.isArray(value) && value.includes(s);
            return (!r.exact || value === r.exact) && (!r.contains || has(r.contains)) && (!r.notContains || !has(r.notContains));
        });
    } catch { return false; }
}

InboxRouter.get("/channels", endpoint(async (req, res) => {
    const rows = await ChannelDb.findAll({ where: { orgId: req.params.orgId }, include: [FlowDb], order: [["name", "ASC"]] });
    res.json(rows.filter(c => permitted(c, req)).map(c => ({ id: c.id, name: c.name, type: c.type, flowId: c.flowId,
        flowName: c.flow.name, management: c.flowId === process.env.WORKFORCE_MANAGEMENT_FLOW_ID,
        toolOutput: c.flowId === process.env.WORKFORCE_MANAGEMENT_FLOW_ID ? workflowPanel(c.orgId, c.id) : undefined, active: c.flow.status === "active" })));
}));
InboxRouter.get("/workflows", endpoint(async (req, res) => {
    res.json(await FlowDb.findAll({ where: { orgId: req.params.orgId }, attributes: ["id", "name", "status"], order: [["name", "ASC"]] }));
}));
InboxRouter.get("/workflows/:flowId", endpoint(async (req, res) => {
    res.json(await workflowView(req.params.orgId, req.params.flowId));
}));
InboxRouter.use("/channels/:channelId", (req: Request, res: Response, next: NextFunction) => {
    ChannelDb.findOne({ where: { id: req.params.channelId, orgId: req.params.orgId }, include: [FlowDb] })
        .then(c => {
            if (!c || !permitted(c, req)) { res.sendStatus(404); return; }
            res.locals.channel = c;
            next();
        }).catch(next);
});

InboxRouter.get("/channels/:channelId/threads", endpoint(async (req, res) => {
    res.json(await channelThreads(res.locals.channel, req.auth!.payload.sub!));
}));

InboxRouter.get("/channels/:channelId/coding-tasks", endpoint(async (req, res) => {
    const rows = await InboxEntryDb.findAll({ where: { channelId: req.params.channelId, "state.kind": "coding" },
        order: [["createdAt", "DESC"]], limit: 100 });
    res.json(rows.map(row => ({ ...row.publicItem(), taskExecutionId: row.sourceKey?.split("/")[1] })));
}));

InboxRouter.get("/channels/:channelId/provider-history", endpoint(async (req, res) => {
    res.json(await providerHistory(res.locals.channel, req.query.cursor ? shortText(req.query.cursor, 1024) : undefined,
        req.query.parent ? shortText(req.query.parent, 36) : undefined));
}));

InboxRouter.get("/channels/:channelId/messages", endpoint(async (req, res) => {
    const limit = 50;
    const where: WhereOptions = { channelId: req.params.channelId };
    if (req.query.before) {
        const [date, id] = String(req.query.before).split("|");
        if (!date || !Number.isFinite(Date.parse(date)) || !/^[0-9a-f-]{36}$/i.test(id)) throw new InboxError(400, "Invalid cursor.");
        Object.assign(where, { [Op.or]: [{ createdAt: { [Op.lt]: new Date(date) } },
            { createdAt: new Date(date), id: { [Op.lt]: id } }] });
    }
    const query = { where, order: [["createdAt", "DESC"], ["id", "DESC"]] as [string, string][], limit: limit + 1 };
    const threadId = req.query.threadId ? shortText(req.query.threadId, 1024) : undefined;
    const thread = threadId ? (await channelThreads(res.locals.channel, req.auth!.payload.sub!)).find(t => t.id === threadId) : undefined;
    const [current, legacy] = await Promise.all([
        InboxEntryDb.findAll(threadId ? {...query, where: {...where, threadId}} : query),
        ChannelMessageDb.findAll(threadId ? {...query, where: {...where, taskExecutionId: thread?.executionIds ?? []}} : query)
    ]);
    const items: InboxItem[] = current.filter(r => !r.sourceKey?.startsWith("receipt/")).map(r => r.publicItem());
    const incoming = legacy.filter(r => r.id === r.toModel().request?.messageId);
    const recorded = incoming.length ? await InboxEntryDb.findAll({ attributes: ["id", "sourceKey"], where: {
        channelId: req.params.channelId, [Op.or]: [{ id: incoming.map(r => r.id) }, { sourceKey: incoming.map(r =>
            JSON.stringify([r.toModel().request?.senderId, r.id])) }] } }) : [];
    const known = new Set(recorded.flatMap(r => [r.id, r.sourceKey]));
    for (const row of legacy) {
        const m = row.toModel().request;
        const d = m?.channelMessageData;
        if (m && row.id === m.messageId && (known.has(row.id) || known.has(JSON.stringify([m.senderId, m.messageId])) || d?.inboxReceipt)) continue;
        items.push({ id: row.id, channelId: row.channelId, sender: m?.username || m?.senderId || "Worker",
            threadId: String(d?.threadId || d?.thread_id || d?.thread_ts || threadId || ""),
            text: m?.message || (m?.image ? "[Image]" : ""), status: row.status === "error" ? "failed" : row.id === m?.messageId ? "received" : "worker",
            stream: m && row.id !== m.messageId ? { key: row.taskExecutionId + "/" + m.messageId, final: !!m.final } : undefined,
            timestamp: new Date(row.createdAt).toISOString() });
    }
    items.sort((a, b) => b.timestamp.localeCompare(a.timestamp) || b.id.localeCompare(a.id));
    const boundaries = [...current, ...legacy].map(r => new Date(r.createdAt).toISOString() + "|" + r.id).sort().reverse();
    const cursor = boundaries.length > limit ? boundaries[limit - 1] : null;
    const page = items.filter(i => (!cursor || i.timestamp + "|" + i.id >= cursor) && (i.text || i.state));
    res.json({ items: page.reverse(), before: cursor });
}));

InboxRouter.post("/channels/:channelId/messages", endpoint(async (req, res) => {
    const channel = res.locals.channel as ChannelDb;
    if (channel.flow.status !== "active") throw new InboxError(409, "Activate this workflow before sending.");
    const sender = req.auth!.payload.sub!;
    const text = shortText(req.body?.text, 12000);
    const id = req.body?.requestId ?? randomUUID();
    if (typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new InboxError(400, "Invalid request ID.");
    let threadId = "";
    const replyTo = req.body?.replyTo ?? null;
    if (replyTo !== null) {
        if (typeof replyTo !== "string" || !/^[0-9a-f-]{36}$/i.test(replyTo)) throw new InboxError(400, "Invalid reply target.");
        const previous = await InboxEntryDb.findOne({ where: { channelId: channel.id, id: replyTo } });
        if (previous?.state || previous?.sourceKey?.startsWith("receipt/")) throw new InboxError(400, "Select a message to reply to.");
        if (previous) threadId = previous.threadId;
        else {
            const legacy = await ChannelMessageDb.findOne({ where: { channelId: channel.id, id: replyTo } });
            const data = legacy?.toModel().request?.channelMessageData;
            threadId = String(data?.threadId || data?.thread_id || data?.thread_ts || "");
        }
        if (!threadId) throw new InboxError(409, "This message has no available reply thread.");
    }
    const sourceKey = "send/" + sender + "/" + id;
    const [row, created] = await InboxEntryDb.findOrCreate({ where: { channelId: channel.id, sourceKey },
        defaults: { channelId: channel.id, sourceKey, threadId, replyTo, sender, text, status: "queued" } });
    if (!created && (row.text !== text || row.replyTo !== replyTo)) throw new InboxError(409, "Request ID already used.");
    res.status(created ? 202 : 200).json(row.publicItem());
}));

InboxRouter.post("/channels/:channelId/cards", endpoint(async (req, res) => {
    const body = req.body ?? {};
    if (!["form", "workflow"].includes(body.kind)) throw new InboxError(400, "Unknown card type.");
    const state = body.kind === "form" ? formState(body.title, body.fields) :
        { kind: "workflow", workflow: await workflowView(req.params.orgId, shortText(body.flowId)) };
    const row = await InboxEntryDb.create({ channelId: req.params.channelId, sender: req.auth!.payload.sub!,
        threadId: body.threadId ? shortText(body.threadId) : "", status: body.kind === "form" ? "open" : "shared", state });
    res.status(201).json(row.publicItem());
}));
InboxRouter.get("/channels/:channelId/cards/:id/activity", endpoint(async (req, res) => {
    const card = await InboxEntryDb.findOne({where: {channelId: req.params.channelId, id: req.params.id}});
    if (card?.state?.kind !== "coding" || card.state.ownerId !== req.auth!.payload.sub) throw new InboxError(404, "Run activity unavailable.");
    const activity = await CodingActivityDb.findByPk(card.id, {attributes: ["sequence","output","workspace","agentName","updatedAt"]});
    res.json(activity ?? null);
}));
InboxRouter.get("/channels/:channelId/cards/:id", endpoint(async (req, res) => {
    const row = await InboxEntryDb.findOne({ where: { channelId: req.params.channelId, id: req.params.id } });
    if (!row?.state) throw new InboxError(404, "Card unavailable.");
    res.json(row.publicItem());
}));
InboxRouter.post("/channels/:channelId/cards/:id/submit", endpoint(async (req, res) => {
    res.json(await submitForm(req.params.orgId, req.params.channelId, req.params.id, req.body?.values, req.body?.privateFields ?? [], req.auth!.payload.sub!));
}));
InboxRouter.post("/channels/:channelId/cards/:id/result", endpoint(async (req, res) => {
    const result = shortText(req.body?.result, 12000);
    const where = { id: req.params.id, channelId: req.params.channelId };
    const item = await InboxEntryDb.sequelize!.transaction(async transaction => {
        const row = await InboxEntryDb.findOne({ where, transaction, lock: transaction.LOCK.UPDATE });
        if (row?.state?.kind !== "coding") throw new InboxError(404, "Coding task unavailable.");
        if (row.state.automatic || row.state.agentId) throw new InboxError(409, "The registered machine reports this result.");
        return finishCodingCard(row, result, false, req.auth!.payload.sub!, transaction);
    });
    res.json(item);
}));

// Never serialize request bodies, parser exceptions, SQL parameters or form values into diagnostics.
InboxRouter.use((error: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
    const status = error instanceof InboxError ? error.status : error.status === 413 ? 413 : error instanceof SyntaxError ? 400 : 500;
    res.status(status).json({ message: error instanceof InboxError ? error.message : "Could not complete the inbox request." });
});
