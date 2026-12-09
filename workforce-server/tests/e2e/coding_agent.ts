import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { Configuration, OrgUserRelationDb } from "workforce-core";

export async function testCodingAgent(org: string, jwt: string, otherJwt: string) {
    const api = Configuration.BaseUrl;
    const route = "/orgs/" + org + "/coding-agents";
    const wsUrl = api.replace(/^http/, "ws") + "/coding-agent/terminal/" + org + "/";
    const request = (path: string, token: string, body?: object) => fetch(api + path, {
        method: body ? "POST" : "GET", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: body && JSON.stringify(body),
    });
    const download = await fetch(api + "/coding-agent/workforce-agent.tgz");
    assert.equal(download.status, 200);
    assert(Buffer.from(await download.arrayBuffer()).subarray(0, 2).equals(Buffer.from([0x1f, 0x8b])));
    const registered = await request(route, jwt, { name: "Test laptop" });
    assert.equal(registered.status, 201);
    const { code, id } = await registered.json();
    const dir = await mkdtemp(join(tmpdir(), "workforce-agent-test-"));
    const config = join(dir, "registration.json");
    const cli = fileURLToPath(new URL("../../../workforce-agent/src/cli.js", import.meta.url));
    const children: ReturnType<typeof spawn>[] = [];
    const sockets: WebSocket[] = [];
    const otherUser = JSON.parse(Buffer.from(otherJwt.split(".")[1], "base64url").toString()).sub;
    const [membership, created] = await OrgUserRelationDb.findOrCreate({ where: { userId: otherUser, orgId: org, role: "developer" } });
    try {
        const reg = spawn(process.execPath, [cli, "register", "--server", api, "--workspace", dir, "--config", config]);
        children.push(reg);
        const done = once(reg, "exit");
        reg.stdin.end(code + "\n");
        assert.equal((await done)[0], 0);
        assert.equal((await stat(config)).mode & 0o777, 0o600);
        assert.equal((await request("/coding-agent/register", code, {})).status, 401);
        assert.deepEqual(await (await request(route, otherJwt)).json(), []);
        assert.equal((await request(route + "/" + id + "/revoke", otherJwt, {})).status, 404);

        const denied = new WebSocket(wsUrl + id);
        sockets.push(denied);
        const rejected = once(denied, "close", { signal: AbortSignal.timeout(5000) });
        denied.on("open", () => denied.send(JSON.stringify({ token: otherJwt })));
        assert.equal((await rejected)[0], 1008);

        await writeFile(join(dir, "codex"), "#!/usr/bin/env node\nconsole.log('fixture ready'); process.stdin.on('data', data => { if (data.toString().trim() === 'continue') console.log('turn completed'); });", { mode: 0o700 });
        const child = spawn(process.execPath, [cli, "start", "--config", config], { env: { ...process.env, PATH: dir + ":" + process.env.PATH } });
        children.push(child);
        let online = false;
        for (let i = 0; i < 60 && !online; i++) {
            const list = await (await request(route, jwt)).json();
            online = list.some((a: { id: string; status: string }) => a.id === id && a.status === "online");
            if (!online) await delay(100);
        }
        assert(online, "registered agent must connect");
        const socket = new WebSocket(wsUrl + id);
        sockets.push(socket);
        const messages: { type: string; data?: string; workspace?: string }[] = [];
        socket.on("message", raw => messages.push(JSON.parse(raw.toString())));
        const send = (msg: unknown) => socket.send(JSON.stringify(msg));
        async function waitFor(check: () => boolean) {
            for (let i = 0; i < 100; i++) { if (check()) return; await delay(50); }
            assert.fail("Missing terminal event. Received " + messages.map(m => m.type).join(", "));
        }
        await once(socket, "open"); send({ token: jwt });
        await waitFor(() => messages.some(m => m.type === "ready"));
        send({ type: "list" });
        await waitFor(() => messages.some(m => m.type === "sessions" && m.workspace?.endsWith(dir.split("/").pop()!)));
        const session = { id: randomUUID(), cols: 80, rows: 24 };
        send({ type: "start", provider: "codex", ...session });
        await waitFor(() => messages.some(m => m.data?.includes("fixture ready")));
        send({ type: "input", id: session.id, data: "continue\r" });
        await waitFor(() => messages.some(m => m.data?.includes("turn completed")));
        send({ type: "stop", id: session.id });
        await waitFor(() => messages.some(m => m.type === "exit"));
        const revoked = once(child, "exit", { signal: AbortSignal.timeout(15000) });
        assert.equal((await request(route + "/" + id + "/revoke", jwt, {})).status, 200);
        assert.equal((await revoked)[0], 1);
    } finally {
        for (const socket of sockets) socket.terminate();
        for (const child of children) if (child.exitCode === null) child.kill();
        await request(route + "/" + id + "/revoke", jwt, {});
        if (created) await membership.destroy();
        await rm(dir, { recursive: true, force: true });
    }
}
