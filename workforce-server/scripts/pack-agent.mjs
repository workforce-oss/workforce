// Packs workforce-agent into dist/workforce-agent.tgz, which the server
// offers at /coding-agent/workforce-agent.tgz.
import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dist = new URL("../dist/", import.meta.url);
mkdirSync(dist, { recursive: true });
const output = execFileSync("npm", ["pack", "../../workforce-agent", "--workspaces=false", "--json"], {
    cwd: fileURLToPath(dist),
    encoding: "utf8",
    shell: process.platform === "win32",
});
const [{ filename }] = JSON.parse(output);
renameSync(new URL(filename, dist), new URL("workforce-agent.tgz", dist));
