// Runs the personal engine and restarts it when it reports that a verified
// update to the engine is ready (see personal.mjs).
import { fork } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const engine = fileURLToPath(new URL("./personal.mjs", import.meta.url));
let child;
let stopping = false;

for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => {
        stopping = true;
        child?.kill("SIGTERM");
    });
}

while (!stopping) {
    let restart = false;
    child = fork(engine, [], { stdio: ["inherit", "inherit", "inherit", "ipc"] });
    child.on("message", (message) => {
        if (message === "verified-update-ready") {
            restart = true;
            child.kill("SIGTERM");
        }
    });
    const [code] = await once(child, "exit");
    if (!restart) {
        process.exitCode = stopping ? 0 : (code ?? 1);
        break;
    }
}
