import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

const execute = promisify(execFile);
async function git(cwd, ...args) {
    return (await execute("git", ["-C", cwd, ...args], { maxBuffer: 64 * 1024 * 1024 })).stdout.trimEnd();
}

async function checkBase(workspace, branch, base) {
    if (await git(workspace, "symbolic-ref", "--short", "HEAD") !== branch || await git(workspace, "rev-parse", "HEAD") !== base)
        throw Error("The checkout changed branch or revision. Review the task before retrying.");
}

async function checkClean(workspace) {
    const changes = await git(workspace, "status", "--porcelain", "--untracked-files=all");
    if (changes) throw Error("The shared checkout has uncommitted changes:\n" + changes.slice(0, 3000));
}

// A prepared Git transaction releases its lock on EOF, including if the runner exits.
async function lockCheckout(workspace, base) {
    const proc = spawn("git", ["-C", workspace, "update-ref", "--stdin"], {stdio: ["pipe", "pipe", "pipe"]});
    const closed = once(proc, "close");
    closed.catch(() => {}); // The readiness read below can outlive a failed spawn.
    proc.stderr.resume();
    proc.stdin.on("error", () => {});
    const lines = createInterface({input: proc.stdout})[Symbol.asyncIterator]();
    proc.stdin.write("start\ncreate refs/workforce/checkout-lock " + base + "\nprepare\n");
    if ((await lines.next()).value !== "start: ok" || (await lines.next()).value !== "prepare: ok") {
        proc.stdin.end();
        await closed;
        throw Error("Another Workforce job holds the checkout lock.");
    }
    return async () => { proc.stdin.end(); await closed; };
}

export async function localCommand(argv, workspace, env, signal, report) {
    if (!Array.isArray(argv) || !argv.length || !argv.every(s => typeof s === "string" && s.length))
        throw Error("Configure a local command as an array of arguments.");
    signal?.throwIfAborted();
    const group = process.platform !== "win32";
    const child = spawn(argv[0], argv.slice(1), {cwd: workspace, env: {...process.env, ...env},
        detached: group, stdio: ["ignore", "pipe", "pipe"]});
    const closed = once(child, "close");
    // A cancelled npm build must also stop its compiler children before the checkout is released.
    function stop() {
        if (!child.pid) return;
        try { if (group) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); }
        catch (error) { if (error.code !== "ESRCH") throw error; }
    }
    signal?.addEventListener("abort", stop, {once:true});
    const timeout = setTimeout(stop, 30 * 60_000);
    try {
        for (const output of [child.stdout, child.stderr]) createInterface({input: output}).on("line", report);
        const [code, sig] = await closed;
        if (code !== 0) throw Error(argv.join(" ") + " failed (" + (sig || code) + "). See the run console.");
    } finally {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", stop);
    }
}

export async function containsCommit(workspace, receipt) {
    try {
        await git(workspace, "merge-base", "--is-ancestor", receipt.commit, "refs/heads/" + receipt.branch);
        return true;
    } catch { return false; }
}

export async function verifiedJob({workspace, profile, id, signal, code, report, phase, prepare}) {
    const {branch, command, env} = profile;
    if (!branch || !Array.isArray(command) || !command.length) throw Error("The local build profile needs a branch and command.");
    await git(workspace, "check-ref-format", "--branch", branch);
    if (await realpath(await git(workspace, "rev-parse", "--show-toplevel")) !== await realpath(workspace))
        throw Error("Register the root of the shared Git checkout.");
    const base = await git(workspace, "rev-parse", "HEAD");
    const release = await lockCheckout(workspace, base);
    let work, parent, preserve = false;
    try {
        await checkBase(workspace, branch, base);
        await checkClean(workspace);
        report("Shared checkout: " + workspace + " · " + branch + " at " + base);
        parent = await mkdtemp(join(tmpdir(), "workforce-candidate-"));
        work = join(parent, "source");
        await git(workspace, "worktree", "add", "--detach", work, base);
        // Isolate authorship from edits in the IDE while the provider is running.
        preserve = true;
        const summary = await code(work);
        signal?.throwIfAborted();
        await git(work, "add", "-A");
        const tree = await git(work, "write-tree");
        if (tree === await git(workspace, "rev-parse", base + "^{tree}")) {
            preserve = false;
            throw Error("The provider produced no source changes to build and commit.");
        }
        const files = (await git(workspace, "diff", "--no-renames", "--name-only", "-z", base, tree)).split("\0").filter(Boolean);
        if (files.length > 2000 || Buffer.byteLength(JSON.stringify(files)) > 44000) throw Error("The change set exceeds the coding card file limit.");
        const patch = join(parent, "candidate.patch");
        await git(work, "diff", "--binary", "--full-index", "--no-ext-diff", "--output=" + patch, base, tree);
        await checkBase(workspace, branch, base);
        await checkClean(workspace);
        await git(workspace, "apply", "--index", "--binary", patch);
        async function checkCandidate() {
            await checkBase(workspace, branch, base);
            if (await git(workspace, "write-tree") !== tree || await git(workspace, "diff", "--name-only") ||
                await git(workspace, "ls-files", "--others", "--exclude-standard"))
                throw Error("The checkout changed during verification. Inspect the staged candidate and the local edits.");
        }
        await checkCandidate();
        preserve = false; // From here the shared checkout retains failed changes.
        phase("building");
        report("$ " + command.join(" "));
        await localCommand(command, workspace, env, signal, report);
        await checkCandidate();
        signal?.throwIfAborted();
        phase("committing");
        const message = join(parent, "message");
        await writeFile(message, (summary.split("\n")[0].slice(0, 100) || "Complete development task") + "\n\nWorkforce-Task: " + id + "\n");
        const commit = await git(workspace, "commit-tree", tree, "-p", base, "-F", message);
        const verification = {branch, base, commit, files, build: command.join(" ")};
        await prepare({result: summary, verification});
        await checkCandidate();
        signal?.throwIfAborted();
        // Compare-and-swap the branch to the exact tree that passed the build.
        await git(workspace, "update-ref", "-m", "Workforce task " + id, "refs/heads/" + branch, commit, base);
        return {result: summary, verification};
    } catch (error) {
        if (preserve) throw Error(error.message + "\nTask edits retained in " + work);
        throw error;
    } finally {
        try {
            if (parent && !preserve) {
                if (work) await git(workspace, "worktree", "remove", "--force", work).catch(() => {});
                await rm(parent, {recursive: true, force: true}).catch(() => {});
            }
        } finally { await release(); }
    }
}
