import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Router, json, Request, Response, RequestHandler } from "express";
import { DATE, Op, STRING, UUID } from "sequelize";
import { Column, Model, Table } from "sequelize-typescript";
import { CodingModelPreferenceDb, validCodingModel, CodingPreferenceDb, CodingRunnerDb } from "./settings.js";
import { AuthorizationHelper } from "../identity/authorization_helper.js";

export const agentRoles = ["admin", "maintainer", "developer"];
export const heartbeatWindow = 45_000;

@Table({ tableName: "coding_agents", indexes: [{ fields: ["orgId", "ownerId"] }] })
export class CodingAgentDb extends Model {
    @Column({ type: UUID, primaryKey: true, defaultValue: randomUUID }) declare id: string;
    @Column({ type: UUID, allowNull: false, references: { model: "orgs", key: "id" }, onDelete: "CASCADE" }) declare orgId: string;
    @Column({ type: UUID, allowNull: false, references: { model: "users", key: "id" }, onDelete: "CASCADE" }) declare ownerId: string;
    @Column({ type: STRING, allowNull: false }) declare name: string;
    @Column({ type: STRING, allowNull: false, unique: true }) declare digest: string;
    @Column(DATE) declare pairingExpires: Date | null;
    @Column(UUID) declare connection: string | null;
    @Column(DATE) declare lastSeen: Date | null;
}

export function tokenDigest(value: string) {
    return createHash("sha256").update(value).digest("hex");
}
function secret() { return randomBytes(32).toString("base64url"); }

export const CodingAgentsRouter: Router = Router({ mergeParams: true });
CodingAgentsRouter.use(AuthorizationHelper.withOrgRole(agentRoles));
CodingAgentsRouter.use(json({ limit: "4kb" }));
CodingAgentsRouter.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });

CodingAgentsRouter.get("/", (req: Request, res, next) => {
    CodingAgentDb.findAll({ where: { orgId: req.params.orgId, ownerId: req.auth!.payload.sub },
        attributes: ["id", "name", "lastSeen", "pairingExpires", "connection"], order: [["createdAt", "ASC"]] })
        .then(async rows => {
            const runners = await CodingRunnerDb.findAll({where: {agentId: rows.map(r => r.id)}});
            res.json(rows.map(row => {
                const runner = runners.find(r => r.agentId === row.id);
                return {id: row.id, name: row.name, status: row.pairingExpires ? (row.pairingExpires > new Date() ? "pairing" : "expired")
                    : row.connection && Number(row.lastSeen) > Date.now() - heartbeatWindow ? "online" : "offline",
                    runner: runner && {flowId: runner.flowId, workspace: runner.workspace, provider: runner.provider, connected: runner.connection === row.connection}};
            }));
        }).catch(next);
});

async function codingDefaults(orgId: string, ownerId: string) {
    const where = {orgId, ownerId};
    const [preference, models] = await Promise.all([
        CodingPreferenceDb.findOne({where}), CodingModelPreferenceDb.findOne({where}),
    ]);
    return {agentId: preference?.agentId ?? null, provider: preference?.provider ?? null,
        ...(models && {models: {codex: models.codex, claude: models.claude}})};
}

CodingAgentsRouter.get("/defaults", (req: Request, res: Response, next) => {
    codingDefaults(req.params.orgId, req.auth!.payload.sub!).then(value => res.json(value)).catch(next);
});
CodingAgentsRouter.post("/defaults", async (req: Request, res, next) => {
    try {
        const orgId = req.params.orgId, ownerId = req.auth!.payload.sub!;
        const {agentId, provider, models} = req.body ?? {};
        if (!(provider === null || provider === "codex" || provider === "claude") ||
            !(agentId === null || typeof agentId === "string" && /^[0-9a-f-]{36}$/i.test(agentId))) {
            res.status(400).json({message: "Choose a registered machine and provider."}); return;
        }
        if (agentId && !await CodingAgentDb.count({where: {id: agentId, orgId, ownerId, pairingExpires: null}})) {
            res.status(404).json({message: "Machine unavailable."}); return;
        }
        if (models !== undefined && (!models || typeof models !== "object" || Array.isArray(models) ||
            !Object.keys(models).every(k => k === "codex" || k === "claude") ||
            !Object.values(models).every(v => v === null || validCodingModel(v)))) {
            res.status(400).json({message: "Enter a model ID or alias for the selected provider."}); return;
        }
        await CodingPreferenceDb.sequelize!.transaction(async transaction => {
            await CodingPreferenceDb.upsert({orgId, ownerId, agentId, provider}, {transaction});
            if (models !== undefined) await CodingModelPreferenceDb.upsert({orgId, ownerId, codex: models.codex ?? null,
                claude: models.claude ?? null}, {transaction});
        });
        res.json(await codingDefaults(orgId, ownerId));
    } catch (e) {next(e);}
});
CodingAgentsRouter.post("/", (req: Request, res, next) => {
    const name = req.body?.name;
    if (typeof name !== "string" || !name.trim() || name.trim().length > 80) {
        res.status(400).json({ message: "Enter a machine name of up to 80 characters." }); return;
    }
    const code = secret();
    CodingAgentDb.create({ name: name.trim(), orgId: req.params.orgId, ownerId: req.auth!.payload.sub,
        digest: tokenDigest(code), pairingExpires: new Date(Date.now() + 600_000) })
        .then(row => res.status(201).json({ id: row.id, code })).catch(next);
});
CodingAgentsRouter.post("/:id/revoke", (req: Request, res, next) => {
    CodingAgentDb.destroy({ where: { id: req.params.id, orgId: req.params.orgId, ownerId: req.auth!.payload.sub } })
        .then(count => res.status(count ? 200 : 404).json({ revoked: !!count })).catch(next);
});

// Exchange a one-use pairing code for a credential scoped to this device.
export const registerCodingAgent: RequestHandler = (req: Request, res, next) => {
    const code = req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1];
    res.set("Cache-Control", "no-store");
    if (!code) { res.sendStatus(401); return; }
    const token = secret();
    CodingAgentDb.sequelize!.transaction(async transaction => {
        const where = { digest: tokenDigest(code), pairingExpires: { [Op.gt]: new Date() } };
        const row = await CodingAgentDb.findOne({ where, transaction });
        if (!row) return null;
        const [updated] = await CodingAgentDb.update({ digest: tokenDigest(token), pairingExpires: null }, { where, transaction });
        return updated ? { id: row.id, token } : null;
    }).then(device => {
        if (device) res.status(201).json(device);
        else res.status(401).json({ message: "Pairing code expired or already used." });
    }).catch(next);
};
