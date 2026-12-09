#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, readFile, realpath, stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import WebSocket from "ws";
import { pollJobs } from "./jobs.js";
import { modelArgs } from "./provider.js";
import { Sessions } from "./sessions.js";

const help = `workforce-agent register --server <workforce-api URL> --workspace <directory>
workforce-agent start [--auto-flow <workflow UUID> --provider codex|claude --model <model-id>] [--build-profile workforce-development]

Use --config <file> to select a different machine registration.
Get a pairing code from Coding sessions in Excelsior. Paste it when prompted.`;

function serverUrl(input) {
    const url = new URL(input);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.username || url.password || url.search || url.hash ||
        (url.protocol !== "https:" && !(loopback && url.protocol === "http:"))) {
        throw new Error("Use an HTTPS API URL or HTTP on localhost.");
    }
    return url.href.replace(/\/$/, "");
}

async function register(config, options) {
    if (!options.server || !options.workspace) throw new Error(help);
    const server = serverUrl(options.server);
    const workspace = await realpath(options.workspace);
    if (!(await stat(workspace)).isDirectory()) throw new Error("Choose an existing workspace directory.");
    await mkdir(dirname(config), { recursive: true, mode: 0o700 });
    const existing = await lstat(config).catch(error => {
        if (error.code !== "ENOENT") throw error;
    });
    if (existing) throw new Error("Registration file already exists. Use --config for another registration.");
    const temporary = config + "." + randomUUID() + ".tmp";
    const file = await open(temporary, "wx", 0o600);
    try {
        const input = createInterface({ input: process.stdin, output: process.stdout });
        let code;
        try { code = (await input.question("Pairing code: ")).trim(); } finally { input.close(); }
        const response = await fetch(server + "/coding-agent/register", {
            method: "POST", headers: { Authorization: "Bearer " + code }, redirect: "error", signal: AbortSignal.timeout(15000),
        });
        if (!response.ok) throw new Error("Registration failed (" + response.status + "). Generate a new pairing code in Excelsior.");
        const { token, id } = await response.json();
        if (typeof token !== "string" || !id) throw new Error("Unexpected registration response.");
        await file.writeFile(JSON.stringify({ server, workspace, id, token }) + "\n");
        await file.sync();
        // Publish the complete credential without replacing a concurrent registration.
        await link(temporary, config);
    } finally {
        await file.close();
        await unlink(temporary);
    }
    console.log("Registered " + workspace + ". Run workforce-agent start with the same configuration.");
}

async function run(config, options) {
    const { server, workspace, token, buildProfiles = {} } = JSON.parse(await readFile(config, "utf8"));
    const url = serverUrl(server).replace(/^http/, "ws") + "/coding-agent/connect";
    if (!(await stat(workspace)).isDirectory() || !token) throw new Error("Invalid registration or missing workspace.");
    let socket, timer, stopping = false, delay = 1000;
    const flowId = options["auto-flow"];
    const provider = options.provider || "codex";
    modelArgs(options.model);
    if (options["build-profile"]) {
        if (options["build-profile"] !== "workforce-development") throw Error("Unknown built-in build profile.");
        buildProfiles["workforce-development"] ??= {
            branch: "v2", command: ["npm", "run", "build"],
            env: {PUBLIC_URL: "/excelsior", WORKFORCE_EXCELSIOR_BUILD_PATH: join(dirname(config), "builds")},
            publish: [process.execPath, "workforce-server/scripts/publish-personal.mjs"],
        };
    }
    if (flowId && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(flowId)) throw new Error("Choose a workflow UUID for --auto-flow.");
    if (!["codex", "claude"].includes(provider)) throw new Error("Choose codex or claude for --provider.");
    const controller = new AbortController();
    let connection;
    const sessions = new Sessions(workspace, (peer, payload) => {
        if (socket?.readyState !== WebSocket.OPEN) return;
        if (socket.bufferedAmount > 2_000_000) socket.terminate();
        else socket.send(JSON.stringify({ peer, payload }));
    });
    function close() {
        controller.abort(); stopping = true; clearTimeout(timer);
        sessions.close(); socket?.terminate();
    }
    function connect() {
        socket = new WebSocket(url, { handshakeTimeout: 10000, maxPayload: 256 * 1024 });
        let lastContact = Date.now();
        const watchdog = setInterval(() => { if (Date.now() - lastContact > 45000) socket.terminate(); }, 10000);
        socket.on("ping", () => { lastContact = Date.now(); });
        socket.on("open", () => socket.send(JSON.stringify({ token })));
        socket.on("message", raw => {
            lastContact = Date.now();
            try {
                const message = JSON.parse(raw.toString());
                if (message.type === "ready") { connection = message.connection; delay = 1000; console.log("Connected · " + workspace); }
                else if (typeof message.peer === "string") sessions.handle(message.peer, message.payload);
            } catch { socket.close(1002, "Invalid relay message"); }
        });
        socket.on("error", error => console.error("Connection failed: " + error.message));
        socket.on("close", code => {
            connection = undefined; clearInterval(watchdog); sessions.detach();
            if (stopping) return;
            if (code === 1008) {
                console.error("Workforce rejected this registration. Pair again in Excelsior.");
                process.exitCode = 1; close(); return;
            }
            console.error("Disconnected. Reconnecting in " + delay / 1000 + "s.");
            timer = setTimeout(connect, delay);
            delay = Math.min(30000, delay * 2);
        });
    }
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
    connect();
    if (flowId) await pollJobs({ server: serverUrl(server), token, workspace, profiles: buildProfiles, journal: config + ".receipt", flowId, provider, defaultModel: options.model, connection: () => connection, signal: controller.signal });
}

try {
    const { positionals, values } = parseArgs({ allowPositionals: true, options: {
        "build-profile": { type: "string" }, "auto-flow": { type: "string" }, provider: { type: "string" }, model: { type: "string" }, config: { type: "string" }, server: { type: "string" }, workspace: { type: "string" }, help: { type: "boolean", short: "h" },
    } });
    const config = resolve(values.config || join(homedir(), ".workforce-agent", "config.json"));
    if (values.help || !positionals.length) console.log(help);
    else if (positionals.length === 1 && positionals[0] === "register") await register(config, values);
    else if (positionals.length === 1 && positionals[0] === "start") await run(config, values);
    else throw new Error(help);
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
