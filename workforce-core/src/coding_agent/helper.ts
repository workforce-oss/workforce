import { createHash, randomBytes } from "crypto";
import { isUuid } from "../util/util.js";
import { CodingAgentCheckEvent, CodingAgentRepository, CodingAgentSessionEvent, CodingAgentWorkspaceEvent, CodingProvider, codingProviders } from "./model.js";

const MAX_REPOSITORY_URL_LENGTH = 2048;
const MAX_REPOSITORIES = 100;
const MAX_BUILD_PROFILES = 50;
const repositorySegment = /^[A-Za-z0-9._~-]+$/;
const repositoryHost = /^[A-Za-z0-9.-]+$/;
// git@host:owner/repo, without a scheme.
const scpLikeUrl = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/)(.+)$/;
const repositorySchemes = ["https:", "http:", "ssh:", "git:"];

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

    /**
     * A workspace event from a machine, or undefined when the message is not
     * a well-formed one.
     */
    static workspaceEvent(value: Record<string, unknown>): CodingAgentWorkspaceEvent | undefined {
        const text = (field: unknown, max: number) => typeof field === "string" && field.length > 0 && field.length <= max;
        const commit = (field: unknown) => typeof field === "string" && /^[0-9a-f]{40,64}$/.test(field);
        if (!isUuid(value.workspaceId) || !isUuid(value.requestId)) {
            return undefined;
        }
        switch (value.type) {
            case "workspace-opened":
                return text(value.path, 4096) && commit(value.commit) ? value as CodingAgentWorkspaceEvent : undefined;
            case "workspace-pushed":
                return text(value.branch, 255) && commit(value.commit) && (value.build === undefined || text(value.build, 2000)) ? value as CodingAgentWorkspaceEvent : undefined;
            case "workspace-checked-out":
                return text(value.branch, 255) && commit(value.commit) ? value as CodingAgentWorkspaceEvent : undefined;
            case "workspace-closed":
                return value.keptBranch === undefined || text(value.keptBranch, 255) ? value as CodingAgentWorkspaceEvent : undefined;
            case "workspace-failed":
                return text(value.message, 12_000) ? value as CodingAgentWorkspaceEvent : undefined;
            default:
                return undefined;
        }
    }

    /**
     * A check event from a machine, or undefined when the message is not a
     * well-formed one.
     */
    static checkEvent(value: Record<string, unknown>): CodingAgentCheckEvent | undefined {
        if (value.type === "checks-held") {
            const ids = value.checkRunIds;
            return Array.isArray(ids) && ids.length <= 100 && ids.every(isUuid) ? value as CodingAgentCheckEvent : undefined;
        }
        if (!isUuid(value.checkRunId)) {
            return undefined;
        }
        switch (value.type) {
            case "check-started":
                return value as CodingAgentCheckEvent;
            case "check-finished": {
                const exitCode = value.exitCode === undefined || (typeof value.exitCode === "number" && Number.isInteger(value.exitCode));
                const output = typeof value.output === "string" && value.output.length <= 262_144;
                const error = value.error === undefined || (typeof value.error === "string" && value.error.length > 0 && value.error.length <= 12_000);
                return exitCode && output && error ? value as CodingAgentCheckEvent : undefined;
            }
            default:
                return undefined;
        }
    }

    /**
     * Names a repository host/owner/repo from any of the URLs Git accepts for
     * it, so a coding tool's repository matches a machine's checkout however
     * either was written. workforce-agent's Repositories.normalize does the
     * same on the machine.
     */
    static normalizeRepository(url: unknown): string | undefined {
        if (typeof url !== "string") {
            return undefined;
        }
        const text = url.trim();
        if (!text || text.length > MAX_REPOSITORY_URL_LENGTH) {
            return undefined;
        }
        let hostname: string;
        let path: string;
        const scp = scpLikeUrl.exec(text);
        if (text.includes("://")) {
            let parsed: URL;
            try {
                parsed = new URL(text);
            } catch {
                return undefined;
            }
            if (!repositorySchemes.includes(parsed.protocol) || parsed.search || parsed.hash) {
                return undefined;
            }
            hostname = parsed.hostname;
            path = decodeURIComponent(parsed.pathname);
        } else if (scp) {
            hostname = scp[1];
            path = scp[2];
        } else {
            const slash = text.indexOf("/");
            if (slash < 0) {
                return undefined;
            }
            hostname = text.slice(0, slash);
            path = text.slice(slash + 1);
        }
        const segments = path.replace(/\/+$/, "").replace(/\.git$/, "").split("/").filter((part) => part !== "");
        if (!repositoryHost.test(hostname) || segments.length < 2 || segments.some((part) => !repositorySegment.test(part) || part === "." || part === "..")) {
            return undefined;
        }
        return [hostname.toLowerCase(), ...segments].join("/");
    }

    /**
     * The repositories a machine reports, or undefined when the report is not
     * a well-formed one. Each name must already be normalized.
     */
    static repositories(value: unknown): CodingAgentRepository[] | undefined {
        if (!Array.isArray(value) || value.length > MAX_REPOSITORIES) {
            return undefined;
        }
        const repositories: CodingAgentRepository[] = [];
        for (const item of value as Record<string, unknown>[]) {
            if (!item || typeof item !== "object") {
                return undefined;
            }
            const { repository, buildProfiles } = item;
            if (typeof repository !== "string" || this.normalizeRepository(repository) !== repository || repositories.some((other) => other.repository === repository)) {
                return undefined;
            }
            if (!Array.isArray(buildProfiles) || buildProfiles.length > MAX_BUILD_PROFILES ||
                buildProfiles.some((profile) => typeof profile !== "string" || !profile || profile.length > 128)) {
                return undefined;
            }
            repositories.push({
                repository,
                buildProfiles: buildProfiles as string[],
            });
        }
        return repositories;
    }
}
