import { Transaction } from "sequelize";
import { EncryptionService } from "../../crypto/encryption_service.js";
import { Logger } from "../../logging/logger.js";
import { SecretServiceClient } from "../../secrets/client.js";
import { SecretReferenceDb } from "./db.secret_reference.js";

// Shorter values are not masked in tool output: replacing every occurrence of a
// one- or two-character string would corrupt unrelated text.
const MIN_MASKED_LENGTH = 4;

export interface SecretScope {
    orgId: string;
    flowId?: string;
}

/**
 * Values collected from people (for example secret form fields) are kept in
 * the secret manager. Workers only ever see a reference, {{secret:<id>}},
 * which the engine resolves where the value is needed: tool call arguments,
 * object variables and saved credentials. A reference resolves only for
 * objects in the flow where the value was collected.
 */
export class SecretReferenceHelper {
    private logger = Logger.getInstance("SecretReferenceHelper");

    private static _instance: SecretReferenceHelper;
    private _client: SecretServiceClient;

    private constructor() {
        this._client = new SecretServiceClient();
    }

    public static get instance(): SecretReferenceHelper {
        if (!SecretReferenceHelper._instance) {
            SecretReferenceHelper._instance = new SecretReferenceHelper();
        }
        return SecretReferenceHelper._instance;
    }

    public static format(id: string): string {
        return `{{secret:${id}}}`;
    }

    public static references(text: string): string[] {
        const ids = new Set<string>();
        for (const match of text.matchAll(/\{\{secret:([0-9a-fA-F-]{36})\}\}/g)) {
            ids.add(match[1].toLowerCase());
        }
        return [...ids];
    }

    /**
     * Stores a value in the secret manager and returns its reference.
     */
    public async store(args: { orgId: string; flowId: string; label: string; value: string; formId?: string; transaction?: Transaction }): Promise<string> {
        const { orgId, flowId, label, value, formId, transaction } = args;
        const encrypted = EncryptionService.getInstance().encrypt(value, "secret-service");
        const secretId = await this._client.storeSecret(encrypted, orgId);
        if (!secretId) {
            throw new Error(`SecretReferenceHelper.store() the secret manager did not store ${label}`);
        }
        const db = await SecretReferenceDb.create({
            orgId,
            flowId,
            secretId,
            label,
            formId: formId ?? null,
        }, { transaction });
        return SecretReferenceHelper.format(db.id);
    }

    /**
     * Replaces every reference in the strings of a value (deeply) with the
     * secret it stands for. Returns the resolved values so that they can be
     * masked in anything shown to a worker afterwards.
     * Throws when a reference does not exist or belongs to another flow.
     */
    public async resolve<T>(value: T, scope: SecretScope): Promise<{ value: T; resolved: Map<string, string> }> {
        const ids = new Set<string>();
        this.walk(value, (text) => {
            SecretReferenceHelper.references(text).forEach((id) => ids.add(id));
            return text;
        });
        const resolved = new Map<string, string>();
        if (ids.size === 0) {
            return { value, resolved };
        }
        for (const id of ids) {
            resolved.set(SecretReferenceHelper.format(id), await this.read(id, scope));
        }
        const replaced = this.walk(value, (text) => {
            let result = text;
            for (const [reference, secret] of resolved) {
                result = result.split(reference).join(secret);
            }
            return result;
        });
        return { value: replaced, resolved };
    }

    /**
     * Replaces resolved secret values in a value (deeply) with their references.
     */
    public mask<T>(value: T, resolved: Map<string, string>): T {
        if (resolved.size === 0) {
            return value;
        }
        return this.walk(value, (text) => {
            let result = text;
            for (const [reference, secret] of resolved) {
                if (secret.length >= MIN_MASKED_LENGTH) {
                    result = result.split(secret).join(reference);
                }
            }
            return result;
        });
    }

    private async read(id: string, scope: SecretScope): Promise<string> {
        const unavailable = `Secret reference ${SecretReferenceHelper.format(id)} is not available in this workflow.`;
        if (!scope.flowId) {
            throw new Error(unavailable);
        }
        const db = await SecretReferenceDb.findOne({
            where: {
                id,
                orgId: scope.orgId,
                flowId: scope.flowId,
            },
        });
        if (!db) {
            this.logger.debug(`read() reference=${id} not found for orgId=${scope.orgId} flowId=${scope.flowId}`);
            throw new Error(unavailable);
        }
        const encrypted = await this._client.getSecret(db.secretId);
        if (!encrypted) {
            this.logger.error(`read() reference=${id} secretId=${db.secretId} missing from the secret manager`);
            throw new Error(unavailable);
        }
        return EncryptionService.getInstance().decrypt(encrypted);
    }

    // Applies a transformation to every string in a JSON-like value.
    private walk<T>(value: T, transform: (text: string) => string): T {
        if (typeof value === "string") {
            return transform(value) as T;
        }
        if (Array.isArray(value)) {
            return value.map((item: unknown) => this.walk(item, transform)) as T;
        }
        if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
            const result: Record<string, unknown> = {};
            for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
                result[key] = this.walk(item, transform);
            }
            return result as T;
        }
        return value;
    }
}
