import { verifiedJob, containsCommit, localCommand } from "./verified-job.js";
import { createInterface } from "node:readline";
import { activityBuffer, formatActivity } from "./activity.js";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { modelArgs, providerCommand } from "./provider.js";

const cardId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const resultSchema = JSON.stringify({
    type: "object", additionalProperties: false, required: ["outcome", "summary"],
    properties: { outcome: { type: "string", enum: ["completed", "blocked", "failed"] }, summary: { type: "string" } },
});

export async function runCodingJob(provider, workspace, prompt, signal, report = () => {}, model) {
    const command = providerCommand(provider);
    const dir = await mkdtemp(join(tmpdir(), "workforce-coding-"));
    const output = join(dir, "answer");
    try {
        const schemaPath = join(dir, "schema.json");
        if (provider === "codex") await writeFile(schemaPath, resultSchema);
        const selection = modelArgs(model);
        const args = provider === "codex"
            ? ["exec", ...selection, "--json", "--ephemeral", "--sandbox", "workspace-write", "--skip-git-repo-check", "--output-schema", schemaPath, "--output-last-message", output, "-"]
            : ["-p", ...selection, "--verbose", "--output-format", "stream-json", "--json-schema", resultSchema];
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

export async function pollJobs({ server, token, workspace, flowId, provider, connection, signal, defaultModel, profiles = {}, journal }) {
    const runId = randomUUID();
    let pending, recorded;
    function environment(profile, id) {
        const env = {...profile.env, WORKFORCE_TASK_ID: id};
        if (env.WORKFORCE_EXCELSIOR_BUILD_PATH) env.WORKFORCE_EXCELSIOR_BUILD_PATH = join(env.WORKFORCE_EXCELSIOR_BUILD_PATH, id);
        return env;
    }
    async function save(record) {
        const temp = journal + "." + runId + ".tmp";
        await writeFile(temp, JSON.stringify(record), {mode: 0o600});
        await rename(temp, journal);
        recorded = record;
    }
    if (journal) {
        try { recorded = JSON.parse(await readFile(journal, "utf8")); }
        catch (error) { if (error.code !== "ENOENT") throw error; }
        if (recorded) {
            if (recorded.workspace !== workspace || recorded.flowId !== flowId || recorded.server !== server)
                throw Error("An unfinished coding receipt belongs to another registration or checkout.");
            pending = recorded.pending;
            if (!pending.failed && !await containsCommit(workspace, pending.verification))
                pending = {id: pending.id, failed: true, result: "Commit interrupted before the branch was updated. Inspect the shared checkout."};
        }
    }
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
                if (recorded && !pending.failed && !recorded.published && profiles[recorded.profile]?.publish) {
                    try {
                        await localCommand(profiles[recorded.profile].publish, workspace, {...environment(profiles[recorded.profile], pending.id), WORKFORCE_COMMIT: pending.verification.commit}, signal, console.log);
                        await save({...recorded, published: true});
                    } catch (error) {
                        pending = {...pending, failed: true, result: "Committed " + pending.verification.commit + "; publishing failed: " + error.message};
                        await save({...recorded, pending});
                    }
                }
                await post("finish", peer, {...pending, runId: recorded?.runId ?? runId});
                if (recorded) {
                    const built = profiles[recorded.profile]?.env?.WORKFORCE_EXCELSIOR_BUILD_PATH;
                    if (built && recorded.published && cardId.test(pending.id)) await rm(join(built, pending.id), {recursive:true, force:true});
                    await rm(journal, {force: true});
                    recorded = undefined;
                }
                pending = undefined;
            } else {
                const job = await post("claim", peer, {consoleVersion: 1, modelSelection: true, defaultModel, workspace, buildProfiles: Object.keys(profiles)});
                if (job.id && typeof job.prompt === "string" && !signal.aborted) {
                    const selected = job.provider ?? provider;
                    const model = job.model ?? (selected === provider ? defaultModel : undefined);
                    const activity = activityBuffer();
                    activity.append("Starting " + selected + (model ? " (" + model + ")" : "") + " in " + workspace);
                    let stage = "coding";
                    let uploaded = 0, uploading = false;
                    async function flush() {
                        const current = connection(), snapshot = activity.snapshot();
                        if (!current || uploading || uploaded === snapshot.sequence) return;
                        uploading = true;
                        try {
                            await post("progress", current, {id: job.id, stage, activity: snapshot});
                            uploaded = snapshot.sequence;
                        } catch { /* Retry the latest snapshot after reconnecting. */ }
                        finally { uploading = false; }
                    }
                    const timer = setInterval(flush, 1000);
                    void flush();
                    try {
                        let outcome;
                        if (job.buildProfile) {
                            if (!cardId.test(job.id)) throw Error("Invalid verified job ID.");
                            if (!journal || !Object.hasOwn(profiles, job.buildProfile)) throw Error("Required local build profile is unavailable.");
                            const code = cwd => runCodingJob(selected, cwd, job.prompt +
                                "\nWork in the current task worktree. Leave source edits for Workforce to build and commit.", signal, activity.append, model);
                            outcome = await verifiedJob({workspace, profile: {...profiles[job.buildProfile], env: environment(profiles[job.buildProfile], job.id)}, id: job.id, signal, code,
                                report: activity.append, phase: value => { stage = value; activity.append(value); void flush(); },
                                prepare: info => save({server, workspace, flowId, runId, profile: job.buildProfile,
                                    pending: {id: job.id, failed: false, ...info}})});
                        } else {
                            outcome = {result: await runCodingJob(selected, workspace, job.prompt, signal, activity.append, model)};
                        }
                        activity.append("Task completed.");
                        pending = {id: job.id, failed: false, ...outcome, activity: activity.snapshot()};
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
