import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const providers = ["google", "openai", "anthropic"] as const;
export type SubscriptionProvider = typeof providers[number];

export async function subscriptionText(provider: SubscriptionProvider, prompt: string, signal?: AbortSignal): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), "workforce-session-"));
    // Only pass environment needed to locate the user's CLI, login session and TLS configuration.
    const env: NodeJS.ProcessEnv = {};
    for (const key of ["PATH", "HOME", "USERPROFILE", "SystemRoot", "LOCALAPPDATA", "APPDATA",
        "TMPDIR", "TEMP", "LANG", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS",
        "CODEX_HOME", "CLAUDE_CONFIG_DIR", "HTTPS_PROXY", "NO_PROXY", "NODE_EXTRA_CA_CERTS"]) {
        if (process.env[key]) env[key] = process.env[key];
    }
    function invoke(command: string, args: string[], input = ""): Promise<{ stdout: string; stderr: string }> {
        return new Promise((resolve, reject) => {
            const child = execFile(command, args, {
                cwd: directory, env, signal, timeout: 300_000, killSignal: "SIGKILL", maxBuffer: 8 * 1024 * 1024,
            }, (error, stdout, stderr) => {
                if (error) {
                    const message = error.code === "ENOENT" ? `Install ${command} and add it to PATH.`
                        : command === "claude" && args[0] === "auth" && error.code === 1 ? "Sign in with claude auth login and select your subscription."
                        : command === "codex" && args[0] === "login" && error.code === 1 ? "Use codex login and select Sign in with ChatGPT."
                        : command === "agy" && /authentication required|sign in|authentication failed/i.test(stderr) ? "Launch agy and sign in with your personal Google account."
                        : `${command} failed (${error.signal ?? error.code}). Check the account login, CLI version and usage limits.`;
                    reject(new Error(message));
                } else {
                    resolve({ stdout: stdout.trim(), stderr: stderr.trim() });
                }
            });
            child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
                if (error.code !== "EPIPE") reject(error);
            });
            child.stdin?.end(input);
        });
    }

    try {
        let result: string;
        if (provider === "openai") {
            const status = await invoke("codex", ["login", "status"]);
            if (!/logged in using chatgpt/i.test(status.stdout + status.stderr)) {
                throw new Error("Use codex login and select Sign in with ChatGPT.");
            }
            const reply = await invoke("codex", ["exec", "--ignore-user-config", "--ephemeral", "--skip-git-repo-check",
                "--sandbox", "read-only", "-c", 'model_provider="openai"', "-c", "features.shell_tool=false", "-"], prompt);
            result = reply.stdout;
        } else if (provider === "anthropic") {
            const status = JSON.parse((await invoke("claude", ["auth", "status", "--json"])).stdout);
            if (!status.loggedIn || status.authMethod !== "claude.ai") {
                throw new Error("Use claude auth login and select your Claude subscription account.");
            }
            result = (await invoke("claude", ["-p", "--output-format", "text", "--tools", "", "--strict-mcp-config",
                "--mcp-config", '{"mcpServers":{}}', "--no-session-persistence", "--setting-sources", "",
                "--disable-slash-commands"], prompt)).stdout;
        } else if (provider === "google") {
            const settings = JSON.stringify({
                permissions: { deny: ["command(*)", "read_file(*)", "write_file(*)", "read_url(*)", "execute_url(*)", "mcp(*)"] },
            });
            const message = JSON.stringify({ event: "user", message: { content: prompt } });
            const reply = await invoke("agy", ["--settings", settings, "--sandbox", "--disable-slash-commands",
                "--input-format", "stream-json", "--output-format", "stream-json"], message + "\n");
            const events = reply.stdout.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
            const data = events.find(event => event.event === "result")?.result;
            if (data?.status !== "SUCCESS" || typeof data.response !== "string") {
                throw new Error("Antigravity did not return a successful result. Check the account selected in agy.");
            }
            result = data.response;
        } else {
            throw new Error("Choose google, openai or anthropic.");
        }
        if (!result.trim()) throw new Error(`${provider} returned an empty response.`);
        return result.trim();
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
}
