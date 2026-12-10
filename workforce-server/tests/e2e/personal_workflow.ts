import { expect } from "chai";
import { ChildProcess, spawn } from "child_process";
import { randomUUID } from "crypto";
import { once } from "events";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { delimiter, join } from "path";
import { fileURLToPath } from "url";
import WebSocket from "ws";
import { BrokerManager, Configuration, FlowConfig, OrgUserRelationDb, WebhookRouteManager } from "workforce-core";
import { CodingAgent, CodingAgentPairing } from "workforce-core/model";
import { buildWorkflow } from "workforce-core/workflow";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Stands in for the Codex CLI on the owner's machine: the coordinator calls its step, then completes with the step's result.
const fakeCodex = `#!/usr/bin/env node
if (process.argv[2] === "login") {
    console.log("Logged in using ChatGPT");
    process.exit();
}
const input = require("fs").readFileSync(0, "utf8").trim().split("\\n").at(-1);
const { functions, messages } = JSON.parse(input);
const coordinator = functions.some((f) => f.name === "draft");
const stepFinished = messages.some((m) => m.toolCalls?.some((c) => c.name === "draft" && c.result?.includes("child result")));
let call;
if (coordinator && !stepFinished) {
    call = { name: "draft", arguments: { brief: "sample notes" } };
} else if (coordinator) {
    call = { name: "complete_task", arguments: { final_message_workflow_chat: { message: "Workflow finished" } } };
} else {
    call = { name: "complete_task", arguments: { provide_summary: { summary: "child result" }, final_message_workflow_chat: { message: "Drafted" } } };
}
console.log(JSON.stringify({ toolCalls: [call] }));
`;

/**
 * Runs a coordinator and its step on a subscription worker, in a chat channel
 * that only the owner may use, as the personal engine configures it. The
 * worker's turns run on the owner's registered machine, served by the built
 * workforce-agent CLI.
 */
export async function runPersonalWorkflow(orgId: string, jwt: string, otherJwt: string): Promise<void> {
    const api = Configuration.BaseUrl;
    const owner = JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString()).sub as string;
    const workerId = randomUUID();
    const dir = await mkdtemp(join(tmpdir(), "workforce-personal-test-"));
    const config = join(dir, "registration.json");
    const cli = fileURLToPath(new URL("../../../workforce-agent/dist/index.js", import.meta.url));
    const sockets: WebSocket[] = [];
    const children: ChildProcess[] = [];
    let machineId: string | undefined;
    // A maintainer in the same organization, who may save workers but must not use the owner's machine.
    const otherUser = JSON.parse(Buffer.from(otherJwt.split(".")[1], "base64url").toString()).sub as string;
    const [membership, addedMembership] = await OrgUserRelationDb.findOrCreate({ where: { userId: otherUser, orgId, role: "maintainer" } });
    const request = (url: string, token: string, init: { method?: string; body?: unknown } = {}) => fetch(url, {
        method: init.method ?? (init.body ? "POST" : "GET"),
        headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
        },
        body: init.body ? JSON.stringify(init.body) : undefined,
    });
    const create = async (collection: string, body: unknown) => {
        const response = await request(`${api}/orgs/${orgId}/${collection}`, jwt, { body });
        expect(response.status, `create ${collection}`).to.equal(201);
        return response.json();
    };

    try {
        const paired = await create("coding-agents", { name: "Owner laptop" }) as CodingAgentPairing;
        machineId = paired.id;
        const register = spawn(process.execPath, [cli, "register", "--server", api, "--workspace", dir, "--config", config]);
        children.push(register);
        const registered = once(register, "exit");
        register.stdin.end(`${paired.code}\n`);
        expect((await registered)[0]).to.equal(0);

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
            const list = await (await request(`${api}/orgs/${orgId}/coding-agents`, jwt)).json() as CodingAgent[];
            online = list.some((machine) => machine.id === machineId && machine.status === "online");
            if (!online) {
                await delay(100);
            }
        }
        expect(online, "the owner's machine connects").to.equal(true);

        // The maintainer may not hand the owner's machine to a worker.
        const borrowed = await request(`${api}/orgs/${orgId}/workers`, otherJwt, {
            body: { name: "Borrowed worker", description: "Test worker", type: "ai-worker", variables: { model: "subscription-openai", machine: machineId } },
        });
        expect(borrowed.status).to.equal(404);

        // Other workers in this organization must not take the tasks, so they require a skill only this worker has.
        const skill = `personal-${randomUUID()}`;
        await create("skills", { name: skill });
        await create("workers", { id: workerId, name: "Personal worker", description: "Test worker", type: "ai-worker", wipLimit: 2, skills: [skill], variables: { model: "subscription-openai", machine: machineId } });
        const draft = buildWorkflow({ name: "Personal chat", description: "Draft a note", steps: [{ name: "Draft", instruction: "Draft from the notes" }] });
        draft.status = "active";
        for (const task of draft.tasks!) {
            task.requiredSkills = [skill];
        }
        draft.channels![0].variables = {
            ...draft.channels![0].variables,
            oauth2_claims: JSON.stringify({ sub: { exact: owner } }),
        };
        const flow = await create("flows", draft) as FlowConfig;
        const route = `/${orgId}/${flow.channels![0].id}/chat`;
        for (let i = 0; i < 100; i++) {
            if (await WebhookRouteManager.routeExists(route) && BrokerManager.workerBroker.getObject(workerId)) {
                break;
            }
            await delay(100);
        }

        const conversation = (token: string, expected: string) => new Promise<void>((resolve, reject) => {
            const socket = new WebSocket(Configuration.BaseUrl.replace(/^http/, "ws") + route);
            sockets.push(socket);
            const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${expected}`)), 25000);
            const finish = (error?: Error) => {
                clearTimeout(timer);
                if (error) {
                    reject(error);
                } else {
                    resolve();
                }
            };
            socket.on("error", finish);
            socket.on("open", () => socket.send(JSON.stringify({ token })));
            socket.on("message", (raw: Buffer) => {
                const message = JSON.parse(raw.toString()) as { success?: boolean; message?: string; text?: string };
                if (message.message === expected || message.text === expected) {
                    finish();
                    return;
                }
                if (message.success === true) {
                    socket.send(JSON.stringify({ command: "message", senderId: "untrusted", messageId: randomUUID(), threadId: randomUUID(), text: "sample notes", timestamp: Date.now() }));
                }
            });
        });

        await conversation(otherJwt, "Invalid auth token");
        await conversation(jwt, "Workflow finished");
    } finally {
        sockets.forEach((socket) => socket.terminate());
        for (const child of children) {
            if (child.exitCode === null) {
                child.kill();
            }
        }
        if (machineId) {
            await request(`${api}/orgs/${orgId}/coding-agents/${machineId}`, jwt, { method: "DELETE" });
        }
        if (addedMembership) {
            await membership.destroy();
        }
        await rm(dir, { recursive: true, force: true });
    }
}
