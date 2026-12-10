import { execFile } from "child_process";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { SubscriptionProvider } from "./ai_models.js";

export { subscriptionProviders } from "./ai_models.js";
export type { SubscriptionProvider } from "./ai_models.js";

const TIMEOUT_MS = 300_000;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

// Only what a CLI needs to find itself, its login session and the network's TLS configuration.
const inheritedEnvironment = [
    "PATH", "HOME", "USERPROFILE", "SystemRoot", "LOCALAPPDATA", "APPDATA", "TMPDIR", "TEMP", "LANG",
    "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS",
    "CODEX_HOME", "CLAUDE_CONFIG_DIR", "HTTPS_PROXY", "NO_PROXY", "NODE_EXTRA_CA_CERTS",
];

interface CliOutput {
    stdout: string;
    stderr: string;
}

/**
 * Runs a single prompt through a provider's CLI with the user's own
 * subscription login. Each call runs in an empty temporary directory with
 * tools, MCP servers and user configuration disabled.
 */
export class SubscriptionCli {
    static async complete(provider: SubscriptionProvider, prompt: string, signal?: AbortSignal): Promise<string> {
        const directory = await mkdtemp(join(tmpdir(), "workforce-session-"));
        try {
            let result: string;
            switch (provider) {
                case "openai":
                    result = await this.codex(directory, prompt, signal);
                    break;
                case "anthropic":
                    result = await this.claude(directory, prompt, signal);
                    break;
                case "google":
                    result = await this.antigravity(directory, prompt, signal);
                    break;
                default:
                    throw new Error(`SubscriptionCli.complete() unknown provider ${provider as string}`);
            }
            if (!result.trim()) {
                throw new Error(`${provider} returned an empty response.`);
            }
            return result.trim();
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    }

    private static async codex(cwd: string, prompt: string, signal?: AbortSignal): Promise<string> {
        const status = await this.invoke({ command: "codex", args: ["login", "status"], cwd, signal });
        if (!/logged in using chatgpt/i.test(status.stdout + status.stderr)) {
            throw new Error("Use codex login and select Sign in with ChatGPT.");
        }
        const reply = await this.invoke({
            command: "codex",
            args: [
                "exec", "--ignore-user-config", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only",
                "-c", 'model_provider="openai"', "-c", "features.shell_tool=false", "-",
            ],
            input: prompt,
            cwd,
            signal,
        });
        return reply.stdout;
    }

    private static async claude(cwd: string, prompt: string, signal?: AbortSignal): Promise<string> {
        const status = await this.invoke({ command: "claude", args: ["auth", "status", "--json"], cwd, signal });
        const login = JSON.parse(status.stdout) as { loggedIn?: boolean; authMethod?: string };
        if (!login.loggedIn || login.authMethod !== "claude.ai") {
            throw new Error("Use claude auth login and select your Claude subscription account.");
        }
        const reply = await this.invoke({
            command: "claude",
            args: [
                "-p", "--output-format", "text", "--tools", "", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
                "--no-session-persistence", "--setting-sources", "", "--disable-slash-commands",
            ],
            input: prompt,
            cwd,
            signal,
        });
        return reply.stdout;
    }

    private static async antigravity(cwd: string, prompt: string, signal?: AbortSignal): Promise<string> {
        const settings = {
            permissions: {
                deny: ["command(*)", "read_file(*)", "write_file(*)", "read_url(*)", "execute_url(*)", "mcp(*)"],
            },
        };
        const message = {
            event: "user",
            message: {
                content: prompt,
            },
        };
        const reply = await this.invoke({
            command: "agy",
            args: [
                "--settings", JSON.stringify(settings), "--sandbox", "--disable-slash-commands",
                "--input-format", "stream-json", "--output-format", "stream-json",
            ],
            input: `${JSON.stringify(message)}\n`,
            cwd,
            signal,
        });
        const events = reply.stdout.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line) as { event?: string; result?: { status?: string; response?: unknown } });
        const result = events.find((event) => event.event === "result")?.result;
        if (result?.status !== "SUCCESS" || typeof result.response !== "string") {
            throw new Error("Antigravity did not return a successful result. Check the account selected in agy.");
        }
        return result.response;
    }

    private static invoke(args: { command: string; args: string[]; cwd: string; input?: string; signal?: AbortSignal }): Promise<CliOutput> {
        const env: NodeJS.ProcessEnv = {};
        for (const key of inheritedEnvironment) {
            if (process.env[key]) {
                env[key] = process.env[key];
            }
        }
        return new Promise<CliOutput>((resolve, reject) => {
            const child = execFile(args.command, args.args, {
                cwd: args.cwd,
                env,
                signal: args.signal,
                timeout: TIMEOUT_MS,
                killSignal: "SIGKILL",
                maxBuffer: MAX_OUTPUT_BYTES,
            }, (error, stdout, stderr) => {
                if (error) {
                    reject(new Error(this.explain(args.command, args.args, error, stderr)));
                    return;
                }
                resolve({
                    stdout: stdout.trim(),
                    stderr: stderr.trim(),
                });
            });
            child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
                // The CLI may exit before reading its input. Its exit status reports the real problem.
                if (error.code !== "EPIPE") {
                    reject(error);
                }
            });
            child.stdin?.end(args.input ?? "");
        });
    }

    // Turns a CLI failure into what the user should do about it.
    private static explain(command: string, args: string[], error: { code?: string | number | null; signal?: string | null }, stderr: string): string {
        if (error.code === "ENOENT") {
            return `Install ${command} and add it to PATH.`;
        }
        const exitCode = error.code;
        if (command === "claude" && args[0] === "auth" && exitCode === 1) {
            return "Sign in with claude auth login and select your subscription.";
        }
        if (command === "codex" && args[0] === "login" && exitCode === 1) {
            return "Use codex login and select Sign in with ChatGPT.";
        }
        if (command === "agy" && /authentication required|sign in|authentication failed/i.test(stderr)) {
            return "Launch agy and sign in with your personal Google account.";
        }
        return `${command} failed (${error.signal ?? String(error.code)}). Check the account login, CLI version and usage limits.`;
    }
}
