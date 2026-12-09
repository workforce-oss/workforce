import { createInterface } from "node:readline";
import { activityBuffer, formatActivity } from "./activity.js";
import { spawn } from "node:child_process";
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

export async function runCodingJob(provider, workspace, prompt, signal, report = () => {}) {
    const command = providerCommand(provider);
    const dir = await mkdtemp(join(tmpdir(), "workforce-coding-"));
    const output = join(dir, "answer");
    try {
        const schemaPath = join(dir, "schema.json");
        if (provider === "codex") await writeFile(schemaPath, resultSchema);
        const args = provider === "codex"
            ? ["exec", "--json", "--ephemeral", "--sandbox", "workspace-write", "--skip-git-repo-check", "--output-schema", schemaPath, "--output-last-message", output, "-"]
            : ["-p", "--verbose", "--output-format", "stream-json", "--json-schema", resultSchema];
        let reply;
        await new Promise((resolve, reject) => {
            const child = spawn(command.file, [...command.args, ...args], {
                cwd: workspace, signal, timeout: 30 * 60_000, killSignal: "SIGKILL", stdio: ["pipe", "pipe", "pipe"],
            });
            child.stderr.resume();
            const lines = createInterface({input: child.stdout});
            lines.on("line", line => {
                let event;
                try { event = JSON.parse(line); } catch { return; }
                if (provider === "claude" && event.type === "result") reply = event;
                report(formatActivity(provider, event));
            });
            child.once("error", reject);
            child.once("close", (code, sig) => code === 0 ? resolve() : reject(new Error(provider + " exited with " + (sig || code) + ".")));
            child.stdin.on("error", e => { if (e.code !== "EPIPE") reject(e); });
            child.stdin.end(prompt + "\n\nReport completed only when the requested work is finished. If blocked, explain the missing input or permission in the summary.");
        });
        let result;
        if (provider === "codex") result = JSON.parse(await readFile(output, "utf8"));
        else {
            if (!reply || reply.is_error || reply.subtype !== "success" || reply.permission_denials?.length) throw new Error("Claude Code failed or needed permission to finish.");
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
                const job = await post("claim", peer, {consoleVersion: 1, workspace});
                if (job.id && typeof job.prompt === "string" && !signal.aborted) {
                    const selected = job.provider ?? provider;
                    const activity = activityBuffer();
                    activity.append("Starting " + selected + " in " + workspace);
                    let uploaded = 0, uploading = false;
                    async function flush() {
                        const current = connection(), snapshot = activity.snapshot();
                        if (!current || uploading || uploaded === snapshot.sequence) return;
                        uploading = true;
                        try {
                            await post("progress", current, {id: job.id, activity: snapshot});
                            uploaded = snapshot.sequence;
                        } catch { /* Retry the latest snapshot after reconnecting. */ }
                        finally { uploading = false; }
                    }
                    const timer = setInterval(flush, 1000);
                    void flush();
                    try {
                        const result = await runCodingJob(selected, workspace, job.prompt, signal, activity.append);
                        activity.append("Task completed.");
                        pending = {id: job.id, failed: false, result, activity: activity.snapshot()};
                    } catch (e) {
                        const result = (e.message || "Provider failed").slice(0,12000);
                        activity.append("Task failed: " + result);
                        pending = {id: job.id, failed: true, result, activity: activity.snapshot()};
                    } finally { clearInterval(timer); }
                }
            }
        } catch (e) { console.error(e.message); }
        await delay(2000, undefined, { signal }).catch(() => {});
    }
}
