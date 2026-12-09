import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { EncryptionService } from "../crypto/encryption_service.js";
import { FlowDb } from "../objects/flow/db.js";
import { TaskDb } from "../objects/task/db.js";
import { ResourceDb } from "../objects/resource/db.js";
import { ToolDb } from "../objects/tool/db.js";
import { TrackerDb } from "../objects/tracker/db.js";
import { DocumentationDb } from "../objects/documentation/db.js";
import { ChannelDb } from "../objects/channel/db.js";
import { FormSecretDb, InboxEntryDb } from "./db.js";
import type { FormField, CollaborationState, WorkflowView } from "./model.js";

export class InboxError extends Error {
    constructor(public status: number, message: string) { super(message); }
}
export function shortText(value: unknown, max = 160): string {
    if (typeof value !== "string" || !value.trim() || value.length > max) throw new InboxError(400, "Invalid text or length.");
    return value.trim();
}
export function formState(title: unknown, fields: unknown): CollaborationState {
    if (!Array.isArray(fields) || !fields.length || fields.length > 32) throw new InboxError(400, "Use 1 to 32 form fields.");
    const keys = new Set<string>();
    const schema = fields.map((field): FormField => {
        if (!field || typeof field !== "object") throw new InboxError(400, "Invalid field.");
        const key = shortText(field.key, 48);
        if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(key) || key in Object.prototype || keys.has(key)) throw new InboxError(400, "Invalid or repeated field key.");
        keys.add(key);
        if (!["text", "number", "select", "secret"].includes(field.type)) throw new InboxError(400, "Invalid field type.");
        const result: FormField = { key, label: shortText(field.label), type: field.type, required: field.required === true };
        if (field.type === "select") {
            if (!Array.isArray(field.options) || !field.options.length || field.options.length > 50) throw new InboxError(400, "Invalid choices.");
            result.options = field.options.map((option: unknown) => shortText(option));
        }
        return result;
    });
    return { kind: "form", title: shortText(title), fields: schema };
}

export async function workflowView(orgId: string, flowId: string): Promise<WorkflowView> {
    const db = await FlowDb.findOne({ where: { id: flowId, orgId }, include: [ChannelDb, TaskDb, ResourceDb, ToolDb, TrackerDb, DocumentationDb] });
    if (!db) throw new InboxError(404, "Workflow unavailable.");
    return { id: db.id, name: db.name, status: db.status,
        channels: (db.channels ?? []).map(c => ({ id: c.id, name: c.name, type: c.type })),
        objects: [...db.resources ?? [], ...db.tools ?? [], ...db.trackers ?? [], ...db.documentation ?? []]
            .map(object => ({ id: object.id, name: object.name, type: object.type })),
        tasks: (db.tasks ?? []).map(t => {
            const task = t.toModel();
            const uses = [task.defaultChannel, task.tracker, ...task.documentation ?? [], ...(task.tools ?? []).map(tool => tool.id || tool.name)]
                .filter((id): id is string => !!id);
            return { id: t.id, name: t.name, inputs: task.inputs, uses, triggers: task.triggers ?? [], outputs: task.outputs ?? [],
                subtasks: (task.subtasks ?? []).map(s => s.id ?? s.name) };
        }) };
}

function seal(values: Record<string, string>, scope: string): string {
    const key = randomBytes(32);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(scope));
    const data = Buffer.concat([cipher.update(JSON.stringify(values), "utf8"), cipher.final()]);
    return JSON.stringify({ key: EncryptionService.getInstance().encrypt(key.toString("base64"), "workforce-api"),
        iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") });
}

// For trusted server-side consumers with the API private key. Never register this as a tool or HTTP route.
export async function readPrivateFormValues(orgId: string, formId: string): Promise<Record<string, string> | undefined> {
    const row = await FormSecretDb.findOne({ where: { orgId, formId } });
    if (!row) return undefined;
    const e = JSON.parse(row.envelope);
    const key = Buffer.from(EncryptionService.getInstance().decrypt(e.key), "base64");
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(e.iv, "base64"));
    decipher.setAAD(Buffer.from(orgId + "/" + formId));
    decipher.setAuthTag(Buffer.from(e.tag, "base64"));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(e.data, "base64")), decipher.final()]).toString());
}

export async function submitForm(orgId: string, channelId: string, formId: string, input: unknown, privateKeys: unknown, respondent: string) {
    return InboxEntryDb.sequelize!.transaction(async transaction => {
        const row = await InboxEntryDb.findOne({ where: { id: formId, channelId }, transaction, lock: transaction.LOCK.UPDATE });
        if (!row || row.state?.kind !== "form") throw new InboxError(404, "Form unavailable.");
        if (row.status !== "open") throw new InboxError(409, "This form has already been submitted.");
        if (!input || typeof input !== "object" || Array.isArray(input) || !Array.isArray(privateKeys)) throw new InboxError(400, "Invalid submission.");
        const { fields } = row.state;
        const allowed = new Set(fields.map(f => f.key));
        if ([...Object.keys(input), ...privateKeys].some(k => !allowed.has(k))) throw new InboxError(400, "Unknown form field.");
        const answers: Record<string, string> = {};
        const secrets: Record<string, string> = {};
        for (const f of fields) {
            const value = (input as Record<string, unknown>)[f.key] ?? "";
            if (typeof value !== "string" || value.length > 16384 || (f.required && !value.trim())) throw new InboxError(400, "Check required fields and value lengths.");
            if (!value) continue;
            if ((f.type === "select" && !f.options!.includes(value)) || (f.type === "number" && !Number.isFinite(Number(value)))) throw new InboxError(400, "Invalid field value.");
            (f.type === "secret" || privateKeys.includes(f.key) ? secrets : answers)[f.key] = value;
        }
        // Also protect a private value accidentally repeated in a public answer.
        const privateValues = Object.values(secrets);
        for (const [key, answer] of Object.entries(answers)) {
            if (privateValues.some(value => answer.includes(value))) {
                secrets[key] = answer;
                delete answers[key];
            }
        }
        if (Object.keys(secrets).length) {
            await FormSecretDb.create({ orgId, formId, envelope: seal(secrets, orgId + "/" + formId) }, { transaction });
        }
        row.state = { ...row.state, answers, privateFields: Object.keys(secrets) };
        row.status = "submitted";
        await row.save({ transaction });
        if (row.sourceKey?.startsWith("task/")) {
            await InboxEntryDb.create({ channelId, sender: respondent, threadId: row.threadId,
                sourceKey: "receipt/" + row.sourceKey.split("/")[1] + "/" + formId, status: "pending-receipt",
                text: JSON.stringify({ formId, answers, privateFields: Object.keys(secrets) }) }, { transaction });
        }
        return row.publicItem();
    });
}
