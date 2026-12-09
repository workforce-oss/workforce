import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { Request } from "express";
import { auth, AuthOptions } from "express-oauth2-jwt-bearer";
import { Op } from "sequelize";
import WebSocket from "ws";
import { agentRoles, CodingAgentDb, Configuration, heartbeatWindow, OrgUserRelationDb, SubjectFactory, tokenDigest } from "workforce-core";

export const agentPackage = fileURLToPath(new URL("../dist/workforce-agent.tgz", import.meta.url));

type Envelope = { agent: string; peer: string; to: "agent" | "browser"; payload: Record<string, unknown> };
const openBus = () => SubjectFactory.createSubject<Envelope>({
    channel: "coding-agent.relay", mode: Configuration.BrokerMode === "in-memory" ? "in-memory" : "redis",
});
let busPromise: ReturnType<typeof openBus> | undefined;
function relayBus() {
    busPromise ??= openBus().catch(error => { busPromise = undefined; throw error; });
    return busPromise;
}
function send(ws: WebSocket, message: unknown) {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > 2_000_000) ws.close(1013, "Connection too slow");
    else ws.send(JSON.stringify(message));
}
class AccessDenied extends Error {}

function member(agent: CodingAgentDb) {
    return OrgUserRelationDb.count({ where: { orgId: agent.orgId, userId: agent.ownerId, role: agentRoles } });
}

async function browserAgent(req: Request, token: string, options: AuthOptions) {
    const request = Object.create(req, { headers: { value: { ...req.headers, authorization: "Bearer " + token } } }) as Request;
    await new Promise<void>((resolve, reject) => auth(options)(request, req.res!, error => error ? reject(new AccessDenied()) : resolve()));
    const claims = request.auth!.payload;
    const agent = await CodingAgentDb.findOne({ where: { id: req.params.agentId, orgId: req.params.orgId, ownerId: claims.sub, pairingExpires: null } });
    if (!agent || !await member(agent) || !claims.exp) throw new AccessDenied();
    return { agent, expires: claims.exp * 1000 };
}

export function codingAgentSocket(ws: WebSocket, req: Request, side: "agent" | "browser", options?: AuthOptions) {
    const peer = randomUUID();
    let cleanup: (() => void) | undefined;
    const timeout = setTimeout(() => ws.close(1013, "Authentication timeout"), 10_000);
    ws.once("close", () => { clearTimeout(timeout); cleanup?.(); });
    ws.on("error", () => ws.terminate());
    ws.once("message", async (raw, binary) => {
        let device: CodingAgentDb | null = null;
        try {
            if (binary || Buffer.byteLength(raw.toString()) > 32_768) throw new AccessDenied();
            let token: unknown;
            try { token = JSON.parse(raw.toString()).token; } catch { throw new AccessDenied(); }
            if (typeof token !== "string" || !token) throw new AccessDenied();
            let expires = Infinity;
            if (side === "browser") {
                if (!options) throw new AccessDenied();
                const result = await browserAgent(req, token, options);
                device = result.agent; expires = result.expires;
            } else {
                device = await CodingAgentDb.findOne({ where: { digest: tokenDigest(token), pairingExpires: null } });
                if (!device || !await member(device)) throw new AccessDenied();
            }
            const agent = device;
            const bus = await relayBus();
            if (ws.readyState !== WebSocket.OPEN) return;
            if (side === "agent") {
                const [claimed] = await CodingAgentDb.update({ connection: peer, lastSeen: new Date() }, { where: {
                    id: agent.id, [Op.or]: [{ connection: null }, { lastSeen: { [Op.lt]: new Date(Date.now() - heartbeatWindow) } }],
                } });
                if (!claimed) { ws.close(1013, "Machine already connected"); return; }
            }
            const publish = (payload: Envelope["payload"], target: string = peer) => bus.next({
                agent: agent.id, peer: target, to: side === "agent" ? "browser" : "agent", payload,
            });
            const subscription = bus.subscribe(event => {
                if (event.agent !== agent.id || event.to !== side) return;
                if (side === "agent") send(ws, { peer: event.peer, payload: event.payload });
                else if (event.peer === peer || event.peer === "*") send(ws, event.payload);
            });
            let alive = true;
            ws.on("pong", () => { alive = true; });
            const heartbeat = setInterval(async () => {
                try {
                    if (!alive || Date.now() >= expires) { ws.terminate(); return; }
                    alive = false; ws.ping();
                    const exists = side === "agent" ? (await CodingAgentDb.update({ lastSeen: new Date() },
                        { where: { id: agent.id, connection: peer } }))[0] : await CodingAgentDb.count({ where: { id: agent.id } });
                    if (!exists || !await member(agent)) ws.close(1008, "Registration revoked");
                } catch { ws.terminate(); }
            }, 10_000);
            cleanup = () => {
                clearInterval(heartbeat);
                subscription.unsubscribe();
                if (side === "agent") {
                    CodingAgentDb.update({ connection: null }, { where: { id: agent.id, connection: peer } })
                        .then(([released]) => { if (released) publish({ type: "offline" }, "*"); }).catch(() => {});
                } else publish({ type: "detach" });
            };
            if (ws.readyState !== WebSocket.OPEN) { cleanup(); return; }
            clearTimeout(timeout);
            ws.on("message", (data, isBinary) => {
                try {
                    if (isBinary || Buffer.byteLength(data.toString()) > (side === "browser" ? 131072 : 524288)) throw new AccessDenied();
                    const msg = JSON.parse(data.toString());
                    if (side === "browser") {
                        if (Date.now() >= expires) { ws.close(1008, "Sign in again"); return; }
                        publish(msg);
                    } else {
                        if (typeof msg.peer !== "string" || msg.peer.length !== 36 || !msg.payload) throw new AccessDenied();
                        publish(msg.payload, msg.peer);
                    }
                } catch { ws.close(1008, "Invalid terminal message"); }
            });
            send(ws, side === "agent" ? { type: "ready", connection: peer } : { type: "ready" });
        } catch (error) {
            if (error instanceof AccessDenied) ws.close(1008, "Unable to authorize connection");
            else ws.close(1011, "Relay temporarily unavailable");
        }
    });
}
