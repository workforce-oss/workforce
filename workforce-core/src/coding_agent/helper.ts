import { createHash, randomBytes } from "crypto";
import { isUuid } from "../util/util.js";
import { BuildReceipt, CodingAgentSessionEvent, CodingProvider, codingProviders } from "./model.js";

export class CodingAgentHelper {
    // A machine counts as connected while its relay connection reports within this window. The relay
    // reports every 10 seconds; a new connection takes over once the old one has missed two reports,
    // which is also how long a machine waits to reconnect after the server restarts.
    static readonly heartbeatWindowMs = 25_000;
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

    /**
     * A session event from a machine, or undefined when the message is not a
     * well-formed one.
     */
    static sessionEvent(value: Record<string, unknown>): CodingAgentSessionEvent | undefined {
        const text = (field: unknown, max: number) => typeof field === "string" && field.length > 0 && field.length <= max;
        const optional = (field: unknown, max: number) => field === undefined || text(field, max);
        if (!isUuid(value.sessionId)) {
            return undefined;
        }
        switch (value.type) {
            case "session-opened":
                return text(value.harnessSessionId, 512) ? value as CodingAgentSessionEvent : undefined;
            case "session-text":
                return optional(value.promptId, 64) && typeof value.text === "string" && value.text.length <= 100_000 ? value as CodingAgentSessionEvent : undefined;
            case "session-tool":
                return optional(value.promptId, 64) && text(value.toolCallId, 512) && typeof value.title === "string" && value.title.length <= 2000 && text(value.status, 64)
                    ? value as CodingAgentSessionEvent
                    : undefined;
            case "session-turn-ended":
                return text(value.promptId, 64) && text(value.stopReason, 64) ? value as CodingAgentSessionEvent : undefined;
            case "session-failed":
                return typeof value.message === "string" && value.message.length <= 12_000 ? value as CodingAgentSessionEvent : undefined;
            default:
                return undefined;
        }
    }
}
