// Deploys a commit to the personal engine. Run from a checkout of the commit,
// as the repository's deploy job does on a machine (see docs/NATIVE_CI.md):
//
//   node workforce-server/scripts/deploy-personal.mjs [--install | --build-only]
//
// --install sets up the engine service on the first deploy, once nothing else
// serves the engine's port. --build-only builds the release and stops there.
//
// It builds the commit into ~/.workforce/personal/releases/<commit>, backs up
// the database, points releases/current at the new release and restarts the
// engine service. If the engine isn't healthy within 90 seconds, it points
// current back at the previous release, restarts that and fails. The three
// newest releases are kept.
import { execFile, spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { EngineService, currentRelease, engineLog, personalDirectory, releasesDirectory } from "./personal-service.mjs";

const executeFile = promisify(execFile);
const health = "http://127.0.0.1:8085/health";
const HEALTH_WAIT_MS = 90_000;
const KEEP_RELEASES = 3;
// Marks a release whose build finished, so a deploy of the same commit skips it.
const BUILT = ".workforce-release";
const commitPattern = /^[0-9a-f]{40,64}$/;

// Runs a command in a directory, showing its output, and fails if it does.
const run = (command, args, cwd, env = {}) => new Promise((resolve, reject) => {
    console.log(`$ ${command} ${args.join(" ")}`);
    const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: "inherit" });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve() : reject(new Error(`${command} ${args.join(" ")} failed (${code})`)));
});

const healthy = async () => {
    try {
        const response = await fetch(health, { signal: AbortSignal.timeout(2000) });
        return response.ok;
    } catch {
        return false;
    }
};

// Waits for the service to run a new process that answers.
const started = async (service, before) => {
    const deadline = Date.now() + HEALTH_WAIT_MS;
    while (Date.now() < deadline) {
        const pid = await service.pid();
        if (pid && pid !== before && await healthy()) {
            return true;
        }
        await delay(2000);
    }
    return false;
};

// Points current at a release, replacing the link in one step.
const point = async (release) => {
    const next = `${currentRelease}.next`;
    await rm(next, { force: true });
    await symlink(release, next);
    await rename(next, currentRelease);
};

const build = async (source, commit, release) => {
    if (existsSync(join(release, BUILT))) {
        console.log(`Release ${commit} is already built.`);
        return;
    }
    await rm(release, { recursive: true, force: true });
    await mkdir(release, { recursive: true });
    // The commit's files, without Git's.
    await new Promise((resolve, reject) => {
        const archive = spawn("git", ["-C", source, "archive", "--format=tar", commit], { stdio: ["ignore", "pipe", "inherit"] });
        const extract = spawn("tar", ["-x", "-C", release], { stdio: ["pipe", "inherit", "inherit"] });
        archive.stdout.pipe(extract.stdin);
        archive.on("error", reject);
        extract.on("error", reject);
        archive.on("close", (code) => code !== 0 && reject(new Error(`git archive failed (${code})`)));
        extract.on("close", (code) => code === 0 ? resolve() : reject(new Error(`tar failed (${code})`)));
    });
    await run("yarn", ["install", "--frozen-lockfile", "--prefer-offline"], release);
    // What the engine runs: the server and its packages, the agent it serves, and Excelsior at /excelsior.
    await run("npm", ["run", "build", "-w", "workforce-core", "-w", "workforce-api-client", "-w", "workforce-ui-core", "-w", "workforce-agent", "-w", "workforce-server"], release);
    await run("npm", ["run", "build", "-w", "excelsior"], release, { PUBLIC_URL: "/excelsior" });
    await writeFile(join(release, BUILT), `${commit}\n`);
};

// A copy of the database, taken with SQLite's online backup so it's consistent while the engine runs.
const backup = async () => {
    const database = join(personalDirectory, "workforce.sqlite");
    if (!existsSync(database)) {
        return undefined;
    }
    const directory = join(personalDirectory, "backups");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const file = join(directory, `${new Date().toISOString().replace(/[:.]/g, "-")}.sqlite`);
    await executeFile("sqlite3", [database, `.backup '${file}'`]);
    return file;
};

// Keeps the newest releases, and always the ones current and the previous deploy point at.
const prune = async (keep) => {
    const entries = await readdir(releasesDirectory, { withFileTypes: true });
    const releases = [];
    for (const entry of entries) {
        if (entry.isDirectory() && commitPattern.test(entry.name)) {
            const path = join(releasesDirectory, entry.name);
            releases.push({ path, time: (await stat(path)).mtimeMs });
        }
    }
    releases.sort((a, b) => b.time - a.time);
    for (const release of releases.slice(KEEP_RELEASES)) {
        if (!keep.includes(release.path)) {
            console.log(`Removing old release ${release.path}`);
            await rm(release.path, { recursive: true, force: true });
        }
    }
};

/*
 * Builds the checkout's commit and switches the engine to it. Returns the
 * exit code: 0 once the engine runs it, 1 when it was rolled back.
 */
async function deploy() {
    const source = process.cwd();
    const commit = (await executeFile("git", ["-C", source, "rev-parse", "HEAD"])).stdout.trim();
    if (process.env.WORKFORCE_COMMIT && process.env.WORKFORCE_COMMIT !== commit) {
        throw new Error(`The checkout is at ${commit}, not ${process.env.WORKFORCE_COMMIT}`);
    }
    const release = join(releasesDirectory, commit);
    if (process.argv.includes("--build-only")) {
        console.log(`Building ${commit} into ${release}`);
        await build(source, commit, release);
        return 0;
    }
    const service = new EngineService();
    const install = !(await service.installed());
    if (install && !process.argv.includes("--install")) {
        // Without the service, the engine can't be restarted, and another process may hold its port.
        throw new Error("The engine service isn't installed. Deploy once with --install to set it up.");
    }
    if (install && await healthy()) {
        throw new Error("Another engine answers on 127.0.0.1:8085. Stop it, then deploy with --install.");
    }
    let previous;
    try {
        previous = realpathSync(currentRelease);
    } catch {
        previous = undefined;
    }
    if (previous === release && await healthy()) {
        console.log(`The engine already runs ${commit}.`);
        return 0;
    }

    console.log(`Building ${commit} into ${release}`);
    await build(source, commit, release);
    const saved = await backup();
    if (saved) {
        console.log(`Backed up the database to ${saved}`);
    }
    const before = await service.pid();
    await point(release);
    if (install) {
        console.log(`Installing the engine service on ${commit}`);
        await service.install();
    } else {
        console.log(`Restarting the engine on ${commit}`);
        await service.restart();
    }
    if (await started(service, before)) {
        console.log(`The engine runs ${commit}.`);
        await prune([release, previous].filter(Boolean));
        return 0;
    }

    console.error(`The engine didn't become healthy on ${commit} within ${HEALTH_WAIT_MS / 1000} seconds. Its log ends:`);
    console.error((await readFile(engineLog, "utf8").catch(() => "")).split("\n").slice(-30).join("\n"));
    if (previous) {
        const failed = await service.pid();
        await point(previous);
        await service.restart();
        console.error(await started(service, failed) ? `Rolled back to ${previous}.` : `Rolled back to ${previous}, but it isn't healthy either.`);
    }
    return 1;
}

deploy().then((code) => {
    process.exit(code);
}, (error) => {
    console.error(error.message);
    process.exit(1);
});
