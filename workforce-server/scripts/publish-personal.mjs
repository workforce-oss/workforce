// Install versioned assets before switching the HTML entry point. Existing tabs
// can continue loading chunks from the previous version.
import { cp, mkdir, readdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const source = process.env.WORKFORCE_EXCELSIOR_BUILD_PATH;
const id = process.env.WORKFORCE_TASK_ID;
const commit = process.env.WORKFORCE_COMMIT;
if (!source || !/^[\da-f-]{36}$/.test(id) || !/^[\da-f]{40,64}$/.test(commit))
    throw Error("Publish requires a verified Workforce coding job.");
const destination = new URL("../../excelsior/build/", import.meta.url);
const current = execFileSync("git", ["rev-parse", "HEAD"], {encoding: "utf8"}).trim();
if (current !== commit) throw Error("The checkout advanced before publication.");
await mkdir(destination, {recursive: true});
for (const entry of await readdir(source)) {
    if (entry !== "index.html") await cp(join(source, entry), new URL(encodeURIComponent(entry), destination), {recursive: true});
}
const temp = new URL("index." + id + ".tmp", destination);
await cp(join(source, "index.html"), temp);
await rename(temp, new URL("index.html", destination));
const files = execFileSync("git", ["diff", "--name-only", "-z", commit + "^", commit], {encoding:"utf8"}).split("\0");
if (files.some(f => /^(workforce-(core|server|api-client|sdk)\/|package(-lock)?\.json$)/.test(f))) {
    const path = join(homedir(), ".workforce", "personal", "pending-engine-reload");
    await writeFile(path + "." + id, JSON.stringify({id, commit}), {mode: 0o600});
    await rename(path + "." + id, path);
}
console.log("Published Excelsior for " + commit);
