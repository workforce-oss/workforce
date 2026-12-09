// Publishes the Excelsior build of a verified coding run to the personal
// engine. Run by the coding agent's workforce-development build profile.
//
// Versioned assets are installed before the HTML entry point is switched, so
// open tabs can keep loading chunks from the previous version. If the commit
// changed the engine itself, leaves a marker so the supervised engine reloads.
import { execFileSync } from "node:child_process";
import { cp, mkdir, readdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const engineFiles = /^(workforce-(core|server|api-client|sdk)\/|package(-lock)?\.json$|yarn\.lock$)/;

const source = process.env.WORKFORCE_EXCELSIOR_BUILD_PATH;
const runId = process.env.WORKFORCE_TASK_ID;
const commit = process.env.WORKFORCE_COMMIT;
if (!source || !/^[\da-f-]{36}$/.test(runId ?? "") || !/^[\da-f]{40,64}$/.test(commit ?? "")) {
    throw new Error("Publishing requires a verified Workforce coding run.");
}
const current = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
if (current !== commit) {
    throw new Error("The checkout advanced before publication.");
}

const destination = new URL("../../excelsior/build/", import.meta.url);
await mkdir(destination, { recursive: true });
for (const entry of await readdir(source)) {
    if (entry !== "index.html") {
        await cp(join(source, entry), new URL(encodeURIComponent(entry), destination), { recursive: true });
    }
}
const staged = new URL(`index.${runId}.tmp`, destination);
await cp(join(source, "index.html"), staged);
await rename(staged, new URL("index.html", destination));

const changed = execFileSync("git", ["diff", "--name-only", "-z", `${commit}^`, commit], { encoding: "utf8" }).split("\0");
if (changed.some((file) => engineFiles.test(file))) {
    const marker = join(homedir(), ".workforce", "personal", "pending-engine-reload");
    await writeFile(`${marker}.${runId}`, JSON.stringify({ id: runId, commit }), { mode: 0o600 });
    await rename(`${marker}.${runId}`, marker);
}
console.log(`Published Excelsior for ${commit}`);
