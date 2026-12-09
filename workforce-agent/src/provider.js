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
