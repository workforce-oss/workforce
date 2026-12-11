import { randomUUID } from "crypto";
import { Request } from "express";
import { AuthOptions, auth } from "express-oauth2-jwt-bearer";
import { WebsocketRequestHandler } from "express-ws";
import { Subscription } from "rxjs";
import { Op } from "sequelize";
import { WebSocket } from "ws";
import { Logger } from "../logging/logger.js";
import { jsonParse, jsonStringify } from "../util/json.js";
import { isUuid } from "../util/util.js";
import { CodingAgentAuthorizationHelper } from "./authorization_helper.js";
import { CodingAgentBroker } from "./broker.js";
import { CodingAgentDb } from "./db.coding_agent.js";
import { TaskWorkspaceDb } from "./db.task_workspace.js";
import { WorkspaceManager } from "./workspace_manager.js";
import { CodingAgentRepositoryDb } from "./db.coding_agent_repository.js";
import { CodingAgentHelper } from "./helper.js";
import { WorkerSessionDb } from "../objects/worker/db.worker_session.js";
import { WorkerSessionManager } from "../objects/worker/session_manager.js";
import { CodingAgentCheckCommand, CodingAgentRelayEnvelope, CodingAgentSessionCommand, CodingAgentWorkspaceCommand, CodingTurnEvent } from "./model.js";

const AUTH_TIMEOUT_MS = 10_000;
const HEARTBEAT_MS = 10_000;
const MAX_AUTH_MESSAGE_BYTES = 32_768;
const MAX_BROWSER_MESSAGE_BYTES = 131_072;
const MAX_AGENT_MESSAGE_BYTES = 524_288;
const MAX_BUFFERED_BYTES = 2_000_000;
// Sent to every browser watching a machine.
const ALL_PEERS = "*";

type RelaySide = "agent" | "browser";

interface RelaySession {
    agent: CodingAgentDb;
    expiresAt: number;
}

/**
 * Relays terminal traffic between a user's browser and their registered
 * machine, and tells the machine when a run or a turn is waiting for it.
 *
 * Both sides follow the websocket handshake used across Workforce: the first
 * message is { token } and the server answers { success, message }.
 * Machines then send and receive { peerId, payload }; browsers send and
 * receive payloads.
 */
export class CodingAgentRelay {
    private static logger: Logger = Logger.getInstance("CodingAgentRelay");

    /**
     * Mounted at /coding-agent/connect. Authenticates with the device token.
     */
    static agentSocketHandler(): WebsocketRequestHandler {
        return (ws) => {
            this.handle(ws, "agent", async (token) => {
                const agent = await CodingAgentAuthorizationHelper.findDevice(token);
                return agent ? { agent, expiresAt: Infinity } : undefined;
            });
        };
    }

    /**
     * Mounted at /coding-agent/terminal/:orgId/:agentId. Authenticates with
     * the user's JWT; users reach only their own machines.
     */
    static terminalSocketHandler(authOptions?: AuthOptions): WebsocketRequestHandler {
        return (ws, req) => {
            this.handle(ws, "browser", async (token) => {
                if (!authOptions) {
                    return undefined;
                }
                const payload = await this.validateJwt(req, token, authOptions);
                if (!payload?.sub || !payload.exp || !isUuid(req.params.agentId)) {
                    return undefined;
                }
                const agent = await CodingAgentDb.findOne({
                    where: {
                        id: req.params.agentId,
                        orgId: req.params.orgId,
                        userId: payload.sub,
                        pairingExpiresAt: null,
                    },
                });
                if (!agent || !(await CodingAgentAuthorizationHelper.ownerMayUse(agent))) {
                    return undefined;
                }
                return { agent, expiresAt: payload.exp * 1000 };
            });
        };
    }

    private static handle(ws: WebSocket, side: RelaySide, authenticate: (token: string) => Promise<RelaySession | undefined>): void {
        const peerId = randomUUID();
        let cleanup: (() => void) | undefined;
        const authTimeout = setTimeout(() => {
            this.reject(ws, "Authentication timeout");
        }, AUTH_TIMEOUT_MS);

        ws.once("close", () => {
            clearTimeout(authTimeout);
            cleanup?.();
        });
        ws.on("error", (err) => {
            this.logger.error(`handle() side=${side} peerId=${peerId} error=${err.message}`);
            ws.terminate();
        });

        ws.once("message", (raw, isBinary) => {
            const message = (raw as Buffer).toString();
            const token = !isBinary && Buffer.byteLength(message) <= MAX_AUTH_MESSAGE_BYTES
                ? jsonParse<{ token?: unknown }>(message)?.token
                : undefined;
            if (typeof token !== "string" || !token) {
                this.reject(ws, "No auth token");
                return;
            }
            this.open(ws, side, peerId, token, authenticate).then((close) => {
                clearTimeout(authTimeout);
                cleanup = close;
                if (cleanup && ws.readyState !== WebSocket.OPEN) {
                    cleanup();
                }
            }).catch((err: Error) => {
                this.logger.error(`handle() side=${side} peerId=${peerId} error=${err.message}`);
                this.reject(ws, "Relay temporarily unavailable", 1011);
            });
        });
    }

    /*
     * Authenticates the socket and wires it to the relay. Returns the
     * function that disconnects it.
     */
    private static async open(
        ws: WebSocket,
        side: RelaySide,
        peerId: string,
        token: string,
        authenticate: (token: string) => Promise<RelaySession | undefined>
    ): Promise<(() => void) | undefined> {
        const session = await authenticate(token).catch((err: Error) => {
            this.logger.debug(`open() side=${side} authentication failed error=${err.message}`);
            return undefined;
        });
        if (!session) {
            this.reject(ws, "Invalid auth token");
            return undefined;
        }
        const { agent, expiresAt } = session;
        if (side === "agent" && !(await this.claimConnection(agent, peerId))) {
            this.reject(ws, "Machine already connected", 1013);
            return undefined;
        }

        const relay = await CodingAgentBroker.relay();
        const subscriptions: Subscription[] = [];
        const publish = (payload: Record<string, unknown>, targetPeerId = peerId) => {
            const envelope: CodingAgentRelayEnvelope = {
                agentId: agent.id,
                peerId: targetPeerId,
                to: side === "agent" ? "browser" : "agent",
                payload,
            };
            relay.next(envelope);
        };

        subscriptions.push(relay.subscribe((envelope: CodingAgentRelayEnvelope) => {
            if (envelope.agentId !== agent.id || envelope.to !== side) {
                return;
            }
            if (side === "agent") {
                this.send(ws, { peerId: envelope.peerId, payload: envelope.payload });
            } else if (envelope.peerId === peerId || envelope.peerId === ALL_PEERS) {
                this.send(ws, envelope.payload);
            }
        }));
        if (side === "agent") {
            const turnEvents = await CodingAgentBroker.turnEvents();
            subscriptions.push(turnEvents.subscribe((event: CodingTurnEvent) => {
                if (event.type === "available" && event.agentId === agent.id) {
                    this.send(ws, { type: "turn-available" });
                } else if (event.type === "cancelled" && event.agentId === agent.id) {
                    this.send(ws, { type: "turn-cancelled", turnId: event.turnId });
                }
            }));
            const workspaceCommands = await CodingAgentBroker.workspaceCommands();
            subscriptions.push(workspaceCommands.subscribe((command: CodingAgentWorkspaceCommand) => {
                if (command.agentId !== agent.id) {
                    return;
                }
                const message: Record<string, unknown> = { ...command };
                delete message.agentId;
                this.send(ws, message);
            }));
            const checkCommands = await CodingAgentBroker.checkCommands();
            subscriptions.push(checkCommands.subscribe((command: CodingAgentCheckCommand) => {
                if (command.agentId !== agent.id) {
                    return;
                }
                const message: Record<string, unknown> = { ...command };
                delete message.agentId;
                this.send(ws, message);
            }));
            const sessionCommands = await CodingAgentBroker.sessionCommands();
            subscriptions.push(sessionCommands.subscribe((command: CodingAgentSessionCommand) => {
                if (command.agentId !== agent.id) {
                    return;
                }
                // The machine knows who it is.
                const message: Record<string, unknown> = { ...command };
                delete message.agentId;
                this.send(ws, message);
            }));
        }

        let alive = true;
        ws.on("pong", () => {
            alive = true;
        });
        const heartbeat = setInterval(() => {
            if (!alive || Date.now() >= expiresAt) {
                ws.terminate();
                return;
            }
            alive = false;
            ws.ping();
            this.stillRegistered(agent, side, peerId).then((registered) => {
                if (!registered) {
                    ws.close(1008, "Registration revoked");
                }
            }).catch((err: Error) => {
                this.logger.error(`open() heartbeat agentId=${agent.id} error=${err.message}`);
                ws.terminate();
            });
        }, HEARTBEAT_MS);

        let sessionEvents = Promise.resolve();
        let repositoryReports = Promise.resolve();
        ws.on("message", (raw, isBinary) => {
            const message = (raw as Buffer).toString();
            const limit = side === "browser" ? MAX_BROWSER_MESSAGE_BYTES : MAX_AGENT_MESSAGE_BYTES;
            const parsed = !isBinary && Buffer.byteLength(message) <= limit ? jsonParse<Record<string, unknown>>(message) : undefined;
            if (!parsed || typeof parsed !== "object") {
                ws.close(1008, "Invalid terminal message");
                return;
            }
            if (side === "browser") {
                if (Date.now() >= expiresAt) {
                    ws.close(1008, "Sign in again");
                    return;
                }
                publish(parsed);
                return;
            }
            if (parsed.type === "repositories") {
                // One at a time, so the last report wins.
                repositoryReports = repositoryReports.then(() => this.updateRepositories(agent, parsed.repositories)).then((accepted) => {
                    if (!accepted) {
                        ws.close(1008, "Invalid repositories message");
                    }
                }).catch((err: Error) => {
                    this.logger.error(`open() agentId=${agent.id} error updating repositories error=${err.message}`);
                });
                return;
            }
            if (parsed.type === "checks-held" || (typeof parsed.type === "string" && parsed.type.startsWith("check-"))) {
                // After the repositories it reported, so the Git component sees what the machine can run.
                repositoryReports = repositoryReports.then(() => this.handleCheckEvent(agent, parsed)).then((accepted) => {
                    if (!accepted) {
                        ws.close(1008, "Invalid check message");
                    }
                }).catch((err: Error) => {
                    this.logger.error(`open() agentId=${agent.id} check event error=${err.message}`);
                });
                return;
            }
            if (parsed.type === "workspaces-held") {
                const held = Array.isArray(parsed.workspaceIds) ? parsed.workspaceIds.filter(isUuid) : [];
                WorkspaceManager.resume(agent, held).catch((err: Error) => {
                    this.logger.error(`open() agentId=${agent.id} error resuming workspaces error=${err.message}`);
                });
                return;
            }
            if (typeof parsed.type === "string" && parsed.type.startsWith("workspace-")) {
                // In order, with session events: a session opens in a worktree the machine has reported.
                sessionEvents = sessionEvents.then(() => this.handleWorkspaceEvent(agent, parsed)).then((accepted) => {
                    if (!accepted) {
                        ws.close(1008, "Invalid workspace message");
                    }
                }).catch((err: Error) => {
                    this.logger.error(`open() agentId=${agent.id} workspace event error=${err.message}`);
                });
                return;
            }
            if (parsed.type === "sessions-held") {
                const held = Array.isArray(parsed.sessionIds) ? parsed.sessionIds.filter(isUuid) : [];
                this.resumeSessions(agent, held).catch((err: Error) => {
                    this.logger.error(`open() agentId=${agent.id} error resuming sessions error=${err.message}`);
                });
                return;
            }
            if (typeof parsed.type === "string" && parsed.type.startsWith("session-")) {
                // One at a time, so a turn's text is published before its end.
                sessionEvents = sessionEvents.then(() => this.handleSessionEvent(agent, parsed)).then((accepted) => {
                    if (!accepted) {
                        ws.close(1008, "Invalid session message");
                    }
                }).catch((err: Error) => {
                    this.logger.error(`open() agentId=${agent.id} session event error=${err.message}`);
                });
                return;
            }
            // Machines address one browser, or all of them.
            const target = parsed.peerId;
            const payload = parsed.payload;
            if ((target !== ALL_PEERS && !isUuid(target)) || !payload || typeof payload !== "object") {
                ws.close(1008, "Invalid terminal message");
                return;
            }
            publish(payload as Record<string, unknown>, target);
        });

        this.send(ws, side === "agent"
            ? { success: true, message: "Auth successful", connectionId: peerId }
            : { success: true, message: "Auth successful" });

        return () => {
            clearInterval(heartbeat);
            subscriptions.forEach((subscription) => subscription.unsubscribe());
            if (side === "browser") {
                publish({ type: "detach" });
                return;
            }
            this.releaseConnection(agent, peerId).then((released) => {
                if (released) {
                    publish({ type: "offline" }, ALL_PEERS);
                }
            }).catch((err: Error) => {
                this.logger.error(`open() releasing agentId=${agent.id} error=${err.message}`);
            });
        };
    }

    /**
     * Publishes what a machine reports about one of its own active sessions.
     * Returns false for a malformed message. Events for sessions that ended
     * or belong to another machine are dropped.
     */
    static async handleSessionEvent(agent: CodingAgentDb, message: Record<string, unknown>): Promise<boolean> {
        const event = CodingAgentHelper.sessionEvent(message);
        if (!event) {
            return false;
        }
        const session = await WorkerSessionDb.findOne({
            where: {
                id: event.sessionId,
                agentId: agent.id,
                status: "active",
            },
        });
        if (!session) {
            this.logger.debug(`handleSessionEvent() agentId=${agent.id} sessionId=${event.sessionId} not active on this machine`);
            return true;
        }
        if (event.type === "session-opened") {
            session.harnessSessionId = event.harnessSessionId;
            await session.save();
        } else if (event.type === "session-turn-ended") {
            await WorkerSessionManager.turnEnded(session, event.promptId);
        }
        const events = await CodingAgentBroker.sessionEvents();
        events.next({
            ...event,
            agentId: agent.id,
        });
        return true;
    }

    /**
     * Publishes what a machine reports about its check runs, for the Git
     * component, which records it. Returns false for a malformed message.
     */
    static async handleCheckEvent(agent: CodingAgentDb, message: Record<string, unknown>): Promise<boolean> {
        const event = CodingAgentHelper.checkEvent(message);
        if (!event) {
            return false;
        }
        const events = await CodingAgentBroker.checkEvents();
        events.next({
            ...event,
            agentId: agent.id,
        });
        return true;
    }

    /**
     * Records what a machine reports about one of its own task worktrees and
     * publishes it. Returns false for a malformed message. Reports about
     * another machine's or an unknown workspace are dropped.
     */
    static async handleWorkspaceEvent(agent: CodingAgentDb, message: Record<string, unknown>): Promise<boolean> {
        const event = CodingAgentHelper.workspaceEvent(message);
        if (!event) {
            return false;
        }
        const workspace = await TaskWorkspaceDb.findOne({
            where: {
                id: event.workspaceId,
                agentId: agent.id,
            },
        });
        if (!workspace) {
            this.logger.debug(`handleWorkspaceEvent() agentId=${agent.id} workspaceId=${event.workspaceId} not this machine's`);
            return true;
        }
        if (event.type === "workspace-opened" && workspace.status === "opening") {
            workspace.status = "open";
            workspace.path = event.path;
            workspace.commit = event.commit;
            workspace.error = null;
        } else if (event.type === "workspace-pushed" || event.type === "workspace-checked-out") {
            workspace.branch = event.branch;
            workspace.commit = event.commit;
        } else if (event.type === "workspace-closed") {
            workspace.status = "closed";
            workspace.keptBranch = event.keptBranch ?? null;
        } else if (event.type === "workspace-failed" && workspace.status === "opening") {
            // Only a failed open ends the workspace; a failed push or checkout leaves it as it was.
            workspace.status = "failed";
            workspace.error = event.message;
        }
        await workspace.save();
        const events = await CodingAgentBroker.workspaceEvents();
        events.next({
            ...event,
            agentId: agent.id,
        });
        return true;
    }

    /**
     * Replaces the repositories a machine has checkouts of with the ones it
     * reports, on connecting and whenever its list changes. Returns false for
     * a malformed report.
     */
    static async updateRepositories(agent: CodingAgentDb, report: unknown): Promise<boolean> {
        const repositories = CodingAgentHelper.repositories(report);
        if (!repositories) {
            return false;
        }
        await CodingAgentDb.sequelize!.transaction(async (transaction) => {
            await CodingAgentRepositoryDb.destroy({
                where: {
                    agentId: agent.id,
                },
                transaction,
            });
            await CodingAgentRepositoryDb.bulkCreate(repositories.map((repository) => ({
                agentId: agent.id,
                repository: repository.repository,
                buildProfiles: jsonStringify(repository.buildProfiles),
            })), { transaction });
        });
        return true;
    }

    /**
     * A machine reports the sessions it still runs when it connects, after
     * sending the events it held while disconnected. Its other active sessions
     * are opened again, with new tokens, resuming the harness's own session
     * where it has one. Any message a harness has not answered is sent again;
     * the machine ignores one it already has.
     */
    static async resumeSessions(agent: CodingAgentDb, held: string[]): Promise<void> {
        const sessions = await WorkerSessionDb.findAll({
            where: {
                agentId: agent.id,
                status: "active",
            },
        });
        for (const session of sessions) {
            if (!session.harness) {
                continue;
            }
            if (!held.includes(session.id)) {
                await WorkerSessionManager.start(session);
            }
            await WorkerSessionManager.resendPrompt(session);
        }
    }

    /*
     * A machine has one relay connection. A new connection takes over only
     * once the previous one has stopped reporting.
     */
    private static async claimConnection(agent: CodingAgentDb, peerId: string): Promise<boolean> {
        const [claimed] = await CodingAgentDb.update(
            {
                connectionId: peerId,
                lastSeenAt: new Date(),
            },
            {
                where: {
                    id: agent.id,
                    [Op.or]: [
                        { connectionId: null },
                        { lastSeenAt: { [Op.lt]: new Date(Date.now() - CodingAgentHelper.heartbeatWindowMs) } },
                    ],
                },
            }
        );
        return claimed > 0;
    }

    private static async releaseConnection(agent: CodingAgentDb, peerId: string): Promise<boolean> {
        const [released] = await CodingAgentDb.update(
            {
                connectionId: null,
            },
            {
                where: {
                    id: agent.id,
                    connectionId: peerId,
                },
            }
        );
        return released > 0;
    }

    private static async stillRegistered(agent: CodingAgentDb, side: RelaySide, peerId: string): Promise<boolean> {
        let registered: boolean;
        if (side === "agent") {
            const [seen] = await CodingAgentDb.update(
                {
                    lastSeenAt: new Date(),
                },
                {
                    where: {
                        id: agent.id,
                        connectionId: peerId,
                    },
                }
            );
            registered = seen > 0;
        } else {
            registered = (await CodingAgentDb.count({ where: { id: agent.id } })) > 0;
        }
        return registered && (await CodingAgentAuthorizationHelper.ownerMayUse(agent));
    }

    private static async validateJwt(req: Parameters<WebsocketRequestHandler>[1], token: string, authOptions: AuthOptions) {
        const request = Object.create(req, {
            headers: {
                value: {
                    ...req.headers,
                    authorization: `Bearer ${token}`,
                },
            },
        }) as Request;
        await new Promise<void>((resolve, reject) => {
            auth(authOptions)(request, request.res!, (err) => {
                if (err) {
                    reject(err as Error);
                    return;
                }
                resolve();
            });
        });
        return request.auth?.payload;
    }

    private static send(ws: WebSocket, message: unknown): void {
        if (ws.readyState !== WebSocket.OPEN) {
            return;
        }
        // A client that cannot keep up would otherwise grow the server's memory without bound.
        if (ws.bufferedAmount > MAX_BUFFERED_BYTES) {
            ws.close(1013, "Connection too slow");
            return;
        }
        ws.send(JSON.stringify(message));
    }

    private static reject(ws: WebSocket, message: string, code = 1008): void {
        this.send(ws, { success: false, message });
        ws.close(code, message);
    }
}
