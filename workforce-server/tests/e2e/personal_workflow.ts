import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { BrokerManager, Configuration, WebhookRouteManager } from "workforce-core";
import { buildWorkflow } from "workforce-core/workflow";

export async function runPersonalWorkflow(orgId: string, jwt: string, otherJwt: string) {
    const owner: string = JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString()).sub;
    const workerId = randomUUID();
    const dir = await mkdtemp(join(tmpdir(), "workforce-personal-test-"));
    const previous = { PATH: process.env.PATH, WORKFORCE_PERSONAL_WORKER_ID: process.env.WORKFORCE_PERSONAL_WORKER_ID,
        WORKFORCE_PERSONAL_USER_ID: process.env.WORKFORCE_PERSONAL_USER_ID };
    const sockets: WebSocket[] = [];
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
    async function create(collection: string, body: unknown) {
        const response = await fetch(`${Configuration.BaseUrl}/orgs/${orgId}/${collection}`, { method: "POST", headers, body: JSON.stringify(body) });
        assert.equal(response.status, 201, `Create ${collection}`);
        return response.json();
    }
    try {
        await writeFile(join(dir, "codex"), `#!/usr/bin/env node
if (process.argv[2] === "login") { console.log("Logged in using ChatGPT"); process.exit(); }
const input = require("fs").readFileSync(0, "utf8").trim().split("\\n").at(-1);
const { functions, messages } = JSON.parse(input);
const coordinator = functions.some(f => f.name === "draft");
const finished = messages.some(m => m.toolCalls?.some(c => c.name === "draft" && c.result?.includes("child result")));
let call;
if (coordinator && !finished) call = {name:"draft", arguments:{brief:"sample notes"}};
else if (coordinator) call = {name:"complete_task", arguments:{final_message_workflow_chat:{message:"Workflow finished"}}};
else call = {name:"complete_task", arguments:{provide_summary:{summary:"child result"},final_message_workflow_chat:{message:"Drafted"}}};
console.log(JSON.stringify({toolCalls:[call]}));
`, { mode: 0o700 });
        Object.assign(process.env, { PATH: dir + delimiter + previous.PATH, WORKFORCE_PERSONAL_WORKER_ID: workerId, WORKFORCE_PERSONAL_USER_ID: owner });
        await create("workers", { id: workerId, name: "Personal worker", description: "Test worker", type: "ai-worker", wipLimit: 2, variables: { model: "subscription-openai" } });
        const flow = buildWorkflow({ name: "Personal chat", description: "Draft a note", steps: [{ name: "Draft", instruction: "Draft from the notes" }] });
        flow.status = "active";
        const stored = await create("flows", flow);
        const route = `/${orgId}/${stored.channels[0].id}/chat`;
        for (let i = 0; i < 100; i++) {
            if (await WebhookRouteManager.routeExists(route) && BrokerManager.workerBroker.getObject(workerId)) break;
            await delay(100);
        }
        const address = Configuration.BaseUrl.replace(/^http/, "ws") + route;
        async function conversation(token: string, expected: string) {
            const socket = new WebSocket(address);
            sockets.push(socket);
            await new Promise<void>((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${expected}`)), 25000);
                const finish = (err?: Error) => { clearTimeout(timer); if (err) reject(err); else resolve(); };
                socket.on("error", finish);
                socket.on("open", () => socket.send(JSON.stringify({ token })));
                socket.on("message", raw => {
                    const message = JSON.parse(raw.toString());
                    if (message.message === expected || message.text === expected) return finish();
                    if (message.success === true) socket.send(JSON.stringify({ command: "message", senderId: "untrusted-client-value",
                        messageId: randomUUID(), threadId: randomUUID(), text: "sample notes", timestamp: Date.now() }));
                });
            });
        }
        await conversation(otherJwt, "Invalid auth token");
        await conversation(jwt, "Workflow finished");
    } finally {
        for (const socket of sockets) socket.terminate();
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        await rm(dir, { recursive: true, force: true });
    }
}
