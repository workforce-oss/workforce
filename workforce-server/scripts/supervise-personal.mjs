// Runs the personal engine (personal.mjs) in a child process and stops it
// with this one.
import { fork } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const engine = fileURLToPath(new URL("./personal.mjs", import.meta.url));
const child = fork(engine, [], { stdio: ["inherit", "inherit", "inherit", "ipc"] });

for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => {
        child.kill("SIGTERM");
    });
}

const [code] = await once(child, "exit");
process.exitCode = code ?? 0;
