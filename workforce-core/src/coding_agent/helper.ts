import { createHash, randomBytes } from "crypto";
import { BuildReceipt, CodingProvider, codingProviders } from "./model.js";

export class CodingAgentHelper {
    // A machine counts as connected while its relay connection reports within this window.
    static readonly heartbeatWindowMs = 45_000;
    static readonly pairingWindowMs = 600_000;
    static readonly roles = ["admin", "maintainer", "developer"];

    /**
     * Device secrets (pairing codes and tokens) are stored only as digests.
     */
    static digest(secret: string): string {
        return createHash("sha256").update(secret).digest("hex");
    }

    static newSecret(): string {
        return randomBytes(32).toString("base64url");
    }

    // A base64url secret from newSecret(), as sent in an Authorization header.
    static bearerSecret(authorization?: string): string | undefined {
        return authorization?.match(/^Bearer ([\w-]{43})$/)?.[1];
    }

    static isProvider(value: unknown): value is CodingProvider {
        return codingProviders.includes(value as CodingProvider);
    }

    // A model id or alias accepted by the provider's CLI, passed as a single argument.
    static isModel(value: unknown): value is string {
        return typeof value === "string" && value.length <= 200 && /^[a-zA-Z0-9][a-zA-Z0-9._:/+[\]-]*$/.test(value);
    }

    static isReceipt(value: unknown): value is BuildReceipt {
        if (!value || typeof value !== "object") {
            return false;
        }
        const receipt = value as Partial<BuildReceipt>;
        const isCommit = (sha: unknown) => typeof sha === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha);
        return typeof receipt.branch === "string" && receipt.branch.length > 0 && receipt.branch.length <= 255 &&
            typeof receipt.build === "string" && receipt.build.length > 0 && receipt.build.length <= 1024 &&
            isCommit(receipt.base) && isCommit(receipt.commit) && receipt.base !== receipt.commit &&
            Array.isArray(receipt.files) && receipt.files.length > 0 && receipt.files.length <= 2000 &&
            receipt.files.every((file) => typeof file === "string" && file.length > 0);
    }
}
