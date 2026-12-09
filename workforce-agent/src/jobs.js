import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { providerCommand } from "./provider.js";

const resultSchema = JSON.stringify({
    type: "object", additionalProperties: false, required: ["outcome", "summary"],
    properties: { outcome: { type: "string", enum: ["completed", "blocked", "failed"] }, summary: { type: "string" } },
});

export async function runCodingJob(provider, workspace, prompt, signal) {
    const command = providerCommand(provider);
    const dir = await mkdtemp(join(tmpdir(), "workforce-coding-"));
    const output = join(dir, "answer");
    try {
        const schemaPath = join(dir, "schema.json");
        if (provider === "codex") await writeFile(schemaPath, resultSchema);
        const args = provider === "codex"
            ? ["exec", "--ephemeral", "--sandbox", "workspace-write", "--skip-git-repo-check", "--output-schema", schemaPath, "--output-last-message", output, "-"]
            : ["-p", "--output-format", "json", "--json-schema", resultSchema];
        const stdout = await new Promise((resolve, reject) => {
            const child = execFile(command.file, [...command.args, ...args], {
                cwd: workspace, signal, timeout: 30 * 60_000, maxBuffer: 8 * 1024 * 1024, killSignal: "SIGKILL",
            }, (err, stdout) => err ? reject(new Error(provider + " exited with " + (err.signal || err.code) + ".")) : resolve(stdout));
            child.stdin.on("error", e => { if (e.code !== "EPIPE") reject(e); });
            child.stdin.end(prompt + "\n\nReport completed only when the requested work is finished. If blocked, explain the missing input or permission in the summary.");
        });
        let result;
        if (provider === "codex") result = JSON.parse(await readFile(output, "utf8"));
        else {
            const reply = JSON.parse(stdout);
            if (reply.is_error || reply.subtype !== "success" || reply.permission_denials?.length) throw new Error("Claude Code failed or needed permission to finish.");
            result = reply.structured_output;
        }
        if (!["completed","blocked","failed"].includes(result?.outcome) || typeof result.summary !== "string" || !result.summary.trim())
            throw new Error("The provider returned no valid task outcome.");
        const summary = result.summary.trim().slice(0, 12000);
        if (result.outcome !== "completed") throw new Error(summary);
        return summary;
    } finally { await rm(dir, { recursive: true, force: true }); }
}

export async function pollJobs({ server, token, workspace, flowId, provider, connection, signal }) {
    const runId = randomUUID();
    let pending;
    async function post(action, peer, data) {
        const r = await fetch(server + "/coding-agent/jobs/" + action, { method: "POST", redirect: "error",
            headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
            body: JSON.stringify({ flowId, provider, connection: peer, runId, ...data }), signal: AbortSignal.timeout(15000) });
        if (action === "finish" && [404,409].includes(r.status)) {
            console.error("The coding task is no longer assigned to this run; its recorded outcome was preserved.");
            return {};
        }
        if (!r.ok) throw new Error("Workforce returned " + r.status + " reporting coding work.");
        return r.json();
    }
    while (!signal.aborted) {
        const peer = connection();
        if (peer) try {
            if (pending) {
                await post("finish", peer, pending);
                pending = undefined;
            } else {
                const job = await post("claim", peer, {});
                if (job.id && typeof job.prompt === "string" && !signal.aborted) {
                    try { pending = { id: job.id, failed: false, result: await runCodingJob(provider, workspace, job.prompt, signal) }; }
                    catch (e) { pending = { id: job.id, failed: true, result: (e.message || "Provider failed").slice(0,12000) }; }
                }
            }
        } catch (e) { console.error(e.message); }
        await delay(2000, undefined, { signal }).catch(() => {});
    }
}
