import { CodingModelPreferenceDb, validCodingModel, CodingPreferenceDb, CodingActivityDb, CodingRunnerDb } from "./settings.js";
import type { BuildReceipt } from "../collaboration/model.js";
import { Transaction } from "sequelize";
import { Router, json, type Request, type Response } from "express";
import { CodingAgentDb, agentRoles, tokenDigest } from "./api.js";
import { InboxEntryDb } from "../collaboration/db.js";
import { InboxError, shortText } from "../collaboration/state.js";
import { ChannelDb } from "../objects/channel/db.js";
import { TaskExecutionDb } from "../objects/task/db.task_execution.js";
import { FlowDb } from "../objects/flow/db.js";
import { OrgUserRelationDb } from "../identity/db.org_user.js";

export async function finishCodingCard(row: InboxEntryDb, result: string, failed: boolean, sender: string, transaction: Transaction, verification?: BuildReceipt) {
    const state = row.state;
    if (state?.kind !== "coding") throw new InboxError(404, "Coding task unavailable.");
    const status = failed ? "failed" : "completed";
    if (row.status === status && state.result === result) {
        if ((state.verification?.commit ?? null) !== (verification?.commit ?? null)) throw new InboxError(409, "Conflicting commit receipt.");
        return row.publicItem();
    }
    if (!["running", "open"].includes(row.status)) throw new InboxError(409, "This coding task has already finished.");
    if (state.buildProfile && !failed && !verification) throw new InboxError(400, "A verified build and commit receipt is required.");
    await row.update({ state: { ...state, result, ...(verification && {verification}) }, status }, { transaction });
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

async function handle(req: Request, res: Response, action: string) {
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
        if (action !== "claim") {
            const row = uuid.test(req.body.id) && await InboxEntryDb.findByPk(req.body.id, { transaction, lock: transaction.LOCK.UPDATE });
            if (!row || row.state?.kind !== "coding" || row.state.agentId !== agent.id || row.state.runId !== runId)
                throw new InboxError(404, "Coding task unavailable.");
            if (action === "progress" || req.body.activity) {
                const {sequence, output} = req.body.activity ?? {};
                if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > 2147483647 || typeof output !== "string" || output.length > 12000)
                    throw new InboxError(400, "Invalid run output.");
                const activity = await CodingActivityDb.findByPk(row.id, {transaction});
                if (!activity) throw new InboxError(409, "This run does not have a console.");
                if (row.status === "running" && sequence > activity.sequence) {
                    await activity.update({sequence, output}, {transaction});
                    if (row.state.buildProfile && ["coding","building","committing"].includes(req.body.stage))
                        await row.update({state: {...row.state, stage: req.body.stage}}, {transaction});
                }
                if (action === "progress") return {};
            }
            if (typeof req.body.failed !== "boolean") throw new InboxError(400, "Missing outcome.");
            const v = req.body.verification;
            if (v && (typeof v.branch !== "string" || !v.branch || v.branch.length > 255 || typeof v.build !== "string" || !v.build || v.build.length > 1024 ||
                ![v.base, v.commit].every(s => typeof s === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s)) || v.base === v.commit ||
                !Array.isArray(v.files) || !v.files.length || v.files.length > 2000 || !v.files.every((f: unknown) => typeof f === "string" && f.length > 0)))
                throw new InboxError(400, "Invalid build receipt.");
            await finishCodingCard(row, shortText(req.body.result, 12000), req.body.failed, agent.ownerId, transaction,
                v && {branch: v.branch, build: v.build, base: v.base, commit: v.commit, files: v.files});
            return {};
        }
        const consoleEnabled = req.body.consoleVersion === 1;
        const workspace = consoleEnabled ? shortText(req.body.workspace, 2048) : "";
        if (consoleEnabled) {
            const runner = await CodingRunnerDb.findByPk(agent.id, {transaction});
            if (!runner || runner.connection !== connection || runner.flowId !== flowId || runner.workspace !== workspace || runner.provider !== provider)
                await CodingRunnerDb.upsert({agentId: agent.id, connection, flowId, workspace, provider}, {transaction});
        }
        const running = await InboxEntryDb.findOne({ where: { status: "running", "state.agentId": agent.id }, transaction, lock: transaction.LOCK.UPDATE });
        if (running?.state?.kind === "coding") {
            if (running.state.runId === runId) return { id: running.id, prompt: running.state.prompt, provider: running.state.provider, model: running.state.model, buildProfile: running.state.buildProfile };
            await finishCodingCard(running, "The agent restarted before it reported a result. Review the checkout before retrying.", true, agent.ownerId, transaction);
        }
        const preference = await CodingPreferenceDb.findOne({where: {orgId: agent.orgId, ownerId: agent.ownerId}, transaction});
        if (preference?.agentId && preference.agentId !== agent.id) return {};
        const flow = await FlowDb.findOne({ where: { id: flowId, orgId: agent.orgId, status: "active" }, transaction });
        if (!flow) return {};
        const channels = await ChannelDb.findAll({ where: { flowId, orgId: agent.orgId, type: "native-channel" }, transaction });
        const channelIds = channels.filter(c => !c.toModel().variables?.anonymous_access).map(c => c.id);
        if (!channelIds.length) return {};
        const row = await InboxEntryDb.findOne({ where: { channelId: channelIds, status: "waiting-for-agent", "state.ownerId": agent.ownerId },
            order: [["createdAt","ASC"],["id","ASC"]], lock: transaction.LOCK.UPDATE, transaction });
        if (row?.state?.kind !== "coding") return {};
        if (row.state.buildProfile && !(consoleEnabled && Array.isArray(req.body.buildProfiles) && req.body.buildProfiles.includes(row.state.buildProfile))) return {};
        const selectedProvider: "codex" | "claude" = row.state.provider ?? preference?.provider ?? provider;
        if (!consoleEnabled && selectedProvider !== provider) return {};
        const models = await CodingModelPreferenceDb.findOne({where: {orgId: agent.orgId, ownerId: agent.ownerId}, transaction});
        const model = row.state.model ?? models?.[selectedProvider] ??
            (provider === selectedProvider && validCodingModel(req.body.defaultModel) ? req.body.defaultModel : undefined);
        if (model && req.body.modelSelection !== true) return {};
        const execution = await TaskExecutionDb.findOne({ where: { id: row.state.taskExecutionId, orgId: agent.orgId }, transaction });
        if (!execution || ["completed","failed","cancelled","error"].includes(execution.status)) {
            await row.update({ status: "failed", state: { ...row.state, result: "The originating task is no longer active." } }, { transaction });
            return {};
        }
        const [claimed] = await InboxEntryDb.update({ status: "running", state: { ...row.state, agentId: agent.id, runId, provider: selectedProvider, model } },
            { where: { id: row.id, status: "waiting-for-agent" }, transaction });
        if (!claimed) return {};
        if (consoleEnabled) await CodingActivityDb.create({cardId: row.id, sequence: 0, output: "", workspace, agentName: agent.name}, {transaction});
        return {id: row.id, prompt: row.state.prompt, provider: selectedProvider, model, buildProfile: row.state.buildProfile};
    });
    res.set("Cache-Control", "no-store").json(reply);
}
for (const action of ["claim","progress","finish"]) CodingJobsRouter.post("/" + action, (req, res, next) =>
    handle(req, res, action).catch(e => e instanceof InboxError ? res.status(e.status).json({ message: e.message }) : next(e)));
