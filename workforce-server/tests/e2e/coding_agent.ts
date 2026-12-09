import { expect } from "chai";
import { ChildProcess, spawn } from "child_process";
import { randomUUID } from "crypto";
import { once } from "events";
import { mkdtemp, rm, stat, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { delimiter, join } from "path";
import { fileURLToPath } from "url";
import WebSocket from "ws";
import { Configuration, OrgUserRelationDb } from "workforce-core";
import { CodingAgent, CodingAgentPairing } from "workforce-core/model";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Stands in for the Codex CLI in an interactive terminal session.
const fakeCodex = `#!/usr/bin/env node
console.log("fixture ready");
process.stdin.on("data", (data) => {
    if (data.toString().trim() === "continue") {
        console.log("turn completed");
    }
});
`;

/**
 * Pairs a machine with the built workforce-agent CLI, then drives a terminal
 * on it through the relay and revokes it.
 */
export async function testCodingAgent(orgId: string, jwt: string, otherJwt: string): Promise<void> {
    const api = Configuration.BaseUrl;
    const agents = `${api}/orgs/${orgId}/coding-agents`;
    const terminalUrl = (agentId: string) => `${api.replace(/^http/, "ws")}/coding-agent/terminal/${orgId}/${agentId}`;
    const request = (url: string, token: string, init: { method?: string; body?: unknown } = {}) => fetch(url, {
        method: init.method ?? (init.body ? "POST" : "GET"),
        headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
        },
        body: init.body ? JSON.stringify(init.body) : undefined,
    });

    const download = await fetch(`${api}/coding-agent/workforce-agent.tgz`);
    expect(download.status).to.equal(200);
    // A gzip archive.
    expect(Buffer.from(await download.arrayBuffer()).subarray(0, 2).equals(Buffer.from([0x1f, 0x8b]))).to.equal(true);

    const paired = await request(agents, jwt, { body: { name: "Test laptop" } });
    expect(paired.status).to.equal(201);
    const { code, id } = await paired.json() as CodingAgentPairing;

    const dir = await mkdtemp(join(tmpdir(), "workforce-agent-test-"));
    const config = join(dir, "registration.json");
    const cli = fileURLToPath(new URL("../../../workforce-agent/dist/index.js", import.meta.url));
    const children: ChildProcess[] = [];
    const sockets: WebSocket[] = [];
    // A developer in the same organization must not reach someone else's machine.
    const otherUser = JSON.parse(Buffer.from(otherJwt.split(".")[1], "base64url").toString()).sub as string;
    const [membership, addedMembership] = await OrgUserRelationDb.findOrCreate({ where: { userId: otherUser, orgId, role: "developer" } });

    try {
        const register = spawn(process.execPath, [cli, "register", "--server", api, "--workspace", dir, "--config", config]);
        children.push(register);
        const registered = once(register, "exit");
        register.stdin.end(`${code}\n`);
        expect((await registered)[0]).to.equal(0);
        expect((await stat(config)).mode & 0o777).to.equal(0o600);
        expect((await request(`${api}/coding-agent/register`, code, { method: "POST" })).status).to.equal(401);

        expect(await (await request(agents, otherJwt)).json()).to.deep.equal([]);
        expect((await request(`${agents}/${id}`, otherJwt, { method: "DELETE" })).status).to.equal(404);
        const denied = new WebSocket(terminalUrl(id));
        sockets.push(denied);
        const rejected = once(denied, "close", { signal: AbortSignal.timeout(5000) });
        denied.on("open", () => denied.send(JSON.stringify({ token: otherJwt })));
        expect((await rejected)[0]).to.equal(1008);

        await writeFile(join(dir, "codex"), fakeCodex, { mode: 0o700 });
        const agent = spawn(process.execPath, [cli, "start", "--config", config], {
            env: {
                ...process.env,
                PATH: dir + delimiter + process.env.PATH,
            },
        });
        children.push(agent);
        let online = false;
        for (let i = 0; i < 60 && !online; i++) {
            const list = await (await request(agents, jwt)).json() as CodingAgent[];
            online = list.some((machine) => machine.id === id && machine.status === "online");
            if (!online) {
                await delay(100);
            }
        }
        expect(online, "the registered machine connects").to.equal(true);

        const terminal = new WebSocket(terminalUrl(id));
        sockets.push(terminal);
        const messages: { success?: boolean; type?: string; data?: string; workspace?: string }[] = [];
        terminal.on("message", (raw: Buffer) => messages.push(JSON.parse(raw.toString())));
        const send = (message: unknown) => terminal.send(JSON.stringify(message));
        const waitFor = async (check: () => boolean) => {
            for (let i = 0; i < 100; i++) {
                if (check()) {
                    return;
                }
                await delay(50);
            }
            expect.fail(`Missing terminal event. Received ${messages.map((m) => m.type ?? JSON.stringify(m)).join(", ")}`);
        };

        await once(terminal, "open");
        send({ token: jwt });
        await waitFor(() => messages.some((m) => m.success === true));
        send({ type: "list" });
        await waitFor(() => messages.some((m) => m.type === "sessions" && !!m.workspace?.endsWith(dir.split("/").pop()!)));
        const session = { id: randomUUID(), cols: 80, rows: 24 };
        send({ type: "start", provider: "codex", ...session });
        await waitFor(() => messages.some((m) => !!m.data?.includes("fixture ready")));
        send({ type: "input", id: session.id, data: "continue\r" });
        await waitFor(() => messages.some((m) => !!m.data?.includes("turn completed")));
        send({ type: "stop", id: session.id });
        await waitFor(() => messages.some((m) => m.type === "exit"));

        // Revoking the machine disconnects it and the agent exits.
        const revoked = once(agent, "exit", { signal: AbortSignal.timeout(15000) });
        expect((await request(`${agents}/${id}`, jwt, { method: "DELETE" })).status).to.equal(200);
        expect((await revoked)[0]).to.equal(1);
    } finally {
        sockets.forEach((socket) => socket.terminate());
        for (const child of children) {
            if (child.exitCode === null) {
                child.kill();
            }
        }
        await request(`${agents}/${id}`, jwt, { method: "DELETE" });
        if (addedMembership) {
            await membership.destroy();
        }
        await rm(dir, { recursive: true, force: true });
    }
}
