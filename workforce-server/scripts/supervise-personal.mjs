import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { once } from "node:events";

let child, stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { stopping = true; child?.kill("SIGTERM"); });
while (!stopping) {
    let restart = false;
    child = fork(fileURLToPath(new URL("./personal.mjs", import.meta.url)), [], {stdio: ["inherit","inherit","inherit","ipc"]});
    child.on("message", message => {
        if (message === "verified-update-ready") { restart = true; child.kill("SIGTERM"); }
    });
    const [code] = await once(child, "exit");
    if (!restart) { process.exitCode = stopping ? 0 : (code ?? 1); break; }
}
