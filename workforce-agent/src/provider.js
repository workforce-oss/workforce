import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

// Resolve on the host that runs the agent. Never invoke a shell or search the remote workspace.
export function providerCommand(provider) {
    if (provider !== "claude" && provider !== "codex") throw new Error("Choose Claude Code or Codex.");
    for (const directory of (process.env.PATH || "").split(delimiter).filter(isAbsolute)) {
        const filename = join(directory, process.platform === "win32" ? provider + ".exe" : provider);
        try {
            accessSync(filename, constants.X_OK);
            if (statSync(filename).isFile()) return { file: filename, args: [] };
        } catch { /* Try the next PATH entry. */ }
        if (process.platform === "win32" && provider === "codex") {
            const script = join(directory, "node_modules", "@openai", "codex", "bin", "codex.js");
            if (statSync(script, { throwIfNoEntry: false })?.isFile()) return { file: process.execPath, args: [script] };
        }
    }
    throw new Error("Install " + provider + " on the agent machine and add it to PATH.");
}

export function modelArgs(model) {
    if (model === undefined || model === null) return [];
    if (typeof model !== "string" || model.length > 200 || !/^[a-zA-Z0-9][a-zA-Z0-9._:/+\[\]-]*$/.test(model))
        throw Error("Enter a valid model ID or alias.");
    return ["--model", model];
}

// This catalog ships with the local CLI and can be read without starting an inference session.
export async function modelOptions() {
    let codex = [];
    try {
        const command = providerCommand("codex");
        const {stdout} = await promisify(execFile)(command.file, [...command.args, "debug", "models", "--bundled"],
            {timeout: 5000, maxBuffer: 8 * 1024 * 1024});
        codex = JSON.parse(stdout).models.filter(m => m.visibility === "list" && typeof m.slug === "string").map(m => m.slug);
    } catch { /* Older CLI versions still accept a model ID typed in Excelsior. */ }
    return {codex, claude: ["sonnet", "opus", "haiku"]};
}
