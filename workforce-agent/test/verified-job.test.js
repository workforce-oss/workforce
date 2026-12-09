import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifiedJob, containsCommit } from "../src/verified-job.js";

async function fixture(t) {
    const workspace = await mkdtemp(join(tmpdir(), "verified-run-test-"));
    const git = (...args) => execFileSync("git", ["-C", workspace, ...args], {encoding: "utf8"}).trim();
    t.after(() => rm(workspace, {recursive:true, force:true}));
    git("init", "-q", "-b", "v2");
    git("config", "user.name", "Local test");
    git("config", "user.email", "test@example.invalid");
    git("commit", "-qm", "Baseline", "--allow-empty");
    const opts = {workspace, id:"test-task", profile:{branch:"v2", command:[process.execPath, "-e",
        "if(require('fs').readFileSync('change','utf8')!=='task') process.exit(1)"]},
        report() {}, phase() {}, prepare() {}, async code(cwd) { await writeFile(join(cwd,"change"), "task"); return "Implement change"; }};
    return {opts, git};
}

test("builds in the registered checkout and advances v2 to the verified tree once", async t => {
    const {opts, git} = await fixture(t);
    const base = git("rev-parse", "HEAD"), phases = [];
    let intent;
    const {verification} = await verifiedJob({...opts, phase:p => phases.push(p), prepare:r => {intent = r;}});
    assert.deepEqual(phases, ["building","committing"]);
    assert.equal(verification.base, base);
    assert.deepEqual(verification.files, ["change"]);
    assert.equal(verification.commit, git("rev-parse","HEAD"));
    assert.deepEqual(intent.verification, verification);
    assert.equal(await containsCommit(opts.workspace, verification), true);
    assert.match(git("log","-1","--format=%B"), /Workforce-Task: test-task/);
    assert.equal(git("status","--porcelain"), "");
});

test("keeps failed build edits staged for repair without advancing the branch", async t => {
    const {opts, git} = await fixture(t);
    const base = git("rev-parse","HEAD");
    opts.profile.command = [process.execPath, "-e", "process.exit(12)"];
    await assert.rejects(verifiedJob(opts), /failed \(12\)/);
    assert.equal(git("rev-parse","HEAD"),base);
    assert.equal(git("diff","--cached","--name-only"),"change");
    await assert.rejects(verifiedJob(opts), /uncommitted changes/);
});

test("refuses overlapping jobs and retains concurrent IDE edits", async t => {
    const {opts, git} = await fixture(t);
    const base = git("rev-parse","HEAD");
    let candidate;
    await assert.rejects(verifiedJob({...opts, async code(cwd) {
        candidate = cwd;
        await assert.rejects(verifiedJob(opts), /checkout lock/);
        await writeFile(join(opts.workspace,"change"), "IDE");
        return opts.code(cwd);
    }}), /uncommitted changes/);
    assert.equal(await readFile(join(opts.workspace,"change"),"utf8"), "IDE");
    assert.equal(await readFile(join(candidate,"change"),"utf8"), "task");
    assert.equal(git("rev-parse","HEAD"), base);
    git("worktree","remove","--force", candidate);
});

test("build-time source edits are excluded from commits", async t => {
    const {opts, git} = await fixture(t);
    const base = git("rev-parse","HEAD");
    opts.profile.command = [process.execPath, "-e", "require('fs').appendFileSync('change','manual edit')"];
    await assert.rejects(verifiedJob(opts), /changed during verification/);
    assert.equal(git("rev-parse","HEAD"), base);
});

test("a restarted runner reports its committed receipt using the original run without repeating the job", async t => {
    const {pollJobs} = await import("../src/jobs.js");
    const {opts, git} = await fixture(t);
    const state = await mkdtemp(join(tmpdir(), "workforce-receipt-test-"));
    t.after(() => rm(state, {recursive:true,force:true}));
    const journal = join(state, "registration.receipt"), server = "http://localhost:1", flowId = "test-flow";
    await verifiedJob({...opts, prepare: async info => writeFile(journal, JSON.stringify({workspace:opts.workspace,
        server, flowId, runId:"original-run", profile:"test", pending:{id:"test-task",failed:false,...info}}))});
    const controller = new AbortController();
    const requests = [];
    t.mock.method(globalThis,"fetch", async (url, init) => {
        requests.push([url, JSON.parse(init.body)]);
        controller.abort();
        return new Response("{}");
    });
    // A stop wakes the poll timer after the finish request has been acknowledged.
    await pollJobs({workspace:opts.workspace, flowId, server, token:"unused", provider:"codex",
        connection:() => "new-connection", signal:controller.signal, journal});
    assert.equal(requests.length,1);
    assert.equal(requests[0][0],server + "/coding-agent/jobs/finish");
    assert.equal(requests[0][1].runId,"original-run");
    assert.equal(requests[0][1].verification.commit,git("rev-parse","HEAD"));
    await assert.rejects(readFile(journal),{code:"ENOENT"});
});
