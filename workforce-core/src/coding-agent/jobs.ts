import { Transaction } from "sequelize";
import { Router, json, type Request, type Response } from "express";
import { CodingAgentDb, agentRoles, tokenDigest } from "./api.js";
import { InboxEntryDb } from "../collaboration/db.js";
import { InboxError, shortText } from "../collaboration/state.js";
import { ChannelDb } from "../objects/channel/db.js";
import { TaskExecutionDb } from "../objects/task/db.task_execution.js";
import { FlowDb } from "../objects/flow/db.js";
import { OrgUserRelationDb } from "../identity/db.org_user.js";

export async function finishCodingCard(row: InboxEntryDb, result: string, failed: boolean, sender: string, transaction: Transaction) {
    const state = row.state;
    if (state?.kind !== "coding") throw new InboxError(404, "Coding task unavailable.");
    const status = failed ? "failed" : "completed";
    if (row.status === status && state.result === result) return row.publicItem();
    if (!["running", "open"].includes(row.status)) throw new InboxError(409, "This coding task has already finished.");
    await row.update({ state: { ...state, result }, status }, { transaction });
    // A blocking tool call returns its own result. Older handoffs resume via a channel receipt.
    if (!state.automatic && row.sourceKey?.startsWith("task/")) {
        await InboxEntryDb.create({ channelId: row.channelId, sender, threadId: row.threadId,
            sourceKey: "receipt/" + row.sourceKey.split("/")[1] + "/" + row.id, status: "pending-receipt",
            text: JSON.stringify({ codingTaskId: row.id, result, status }) }, { transaction });
    }
    return row.publicItem();
}

export const CodingJobsRouter: Router = Router();
CodingJobsRouter.use(json({ limit: "96kb" }));
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function handle(req: Request, res: Response, finish: boolean) {
    const token = req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1];
    const { flowId, provider, runId, connection } = req.body ?? {};
    if (!token) throw new InboxError(401, "Machine authentication required.");
    if (![flowId, runId, connection].every(v => typeof v === "string" && uuid.test(v)) || !["codex", "claude"].includes(provider))
        throw new InboxError(400, "Invalid machine request.");
    const reply = await CodingAgentDb.sequelize!.transaction(async transaction => {
        const agent = await CodingAgentDb.findOne({ where: { digest: tokenDigest(token), pairingExpires: null, connection },
            lock: transaction.LOCK.UPDATE, transaction });
        if (!agent || !await OrgUserRelationDb.count({ where: { orgId: agent.orgId, userId: agent.ownerId, role: agentRoles }, transaction }))
            throw new InboxError(403, "Machine connection unavailable.");
        if (finish) {
            const row = uuid.test(req.body.id) && await InboxEntryDb.findByPk(req.body.id, { transaction, lock: transaction.LOCK.UPDATE });
            if (!row || row.state?.kind !== "coding" || row.state.agentId !== agent.id || row.state.runId !== runId)
                throw new InboxError(404, "Coding task unavailable.");
            if (typeof req.body.failed !== "boolean") throw new InboxError(400, "Missing outcome.");
            await finishCodingCard(row, shortText(req.body.result, 12000), req.body.failed, agent.ownerId, transaction);
            return {};
        }
        const running = await InboxEntryDb.findOne({ where: { status: "running", "state.agentId": agent.id }, transaction, lock: transaction.LOCK.UPDATE });
        if (running?.state?.kind === "coding") {
            if (running.state.runId === runId) return { id: running.id, prompt: running.state.prompt };
            await finishCodingCard(running, "The agent restarted before it reported a result. Review the checkout before retrying.", true, agent.ownerId, transaction);
        }
        const flow = await FlowDb.findOne({ where: { id: flowId, orgId: agent.orgId, status: "active" }, transaction });
        if (!flow) return {};
        const channels = await ChannelDb.findAll({ where: { flowId, orgId: agent.orgId, type: "native-channel" }, transaction });
        const channelIds = channels.filter(c => !c.toModel().variables?.anonymous_access).map(c => c.id);
        if (!channelIds.length) return {};
        const row = await InboxEntryDb.findOne({ where: { channelId: channelIds, status: "waiting-for-agent", "state.ownerId": agent.ownerId },
            order: [["createdAt","ASC"],["id","ASC"]], lock: transaction.LOCK.UPDATE, transaction });
        if (row?.state?.kind !== "coding") return {};
        const execution = await TaskExecutionDb.findOne({ where: { id: row.state.taskExecutionId, orgId: agent.orgId }, transaction });
        if (!execution || ["completed","failed","cancelled","error"].includes(execution.status)) {
            await row.update({ status: "failed", state: { ...row.state, result: "The originating task is no longer active." } }, { transaction });
            return {};
        }
        const [claimed] = await InboxEntryDb.update({ status: "running", state: { ...row.state, agentId: agent.id, runId, provider } },
            { where: { id: row.id, status: "waiting-for-agent" }, transaction });
        return claimed ? { id: row.id, prompt: row.state.prompt } : {};
    });
    res.set("Cache-Control", "no-store").json(reply);
}
for (const action of ["claim","finish"]) CodingJobsRouter.post("/" + action, (req, res, next) =>
    handle(req, res, action === "finish").catch(e => e instanceof InboxError ? res.status(e.status).json({ message: e.message }) : next(e)));
