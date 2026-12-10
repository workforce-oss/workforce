import { execFile } from "child_process";
import { accessSync, constants, statSync } from "fs";
import { delimiter, isAbsolute, join } from "path";
import { promisify } from "util";
import { claudeModelAliases, CodingProvider, SubscriptionProvider, subscriptionProviders } from "workforce-core/model";

const providers: CodingProvider[] = ["codex", "claude"];
// The CLI that serves each subscription's turns, as SubscriptionCli runs it.
const subscriptionCommands: Record<SubscriptionProvider, string> = {
    openai: "codex",
    anthropic: "claude",
    google: "agy",
};
const modelPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:/+[\]-]*$/;

export interface ProviderCommand {
    file: string;
    args: string[];
}

export interface ModelOptions {
    codex: string[];
    claude: string[];
}

export class ProviderHelper {
    static isProvider(value: unknown): value is CodingProvider {
        return providers.includes(value as CodingProvider);
    }

    /**
     * Resolves the provider binary on the host that runs the agent. Never
     * invokes a shell or searches the workspace.
     */
    static command(provider: unknown): ProviderCommand {
        if (!this.isProvider(provider)) {
            throw new Error("Choose Claude Code or Codex.");
        }
        const directories = (process.env.PATH ?? "").split(delimiter).filter(isAbsolute);
        for (const directory of directories) {
            const filename = join(directory, process.platform === "win32" ? `${provider}.exe` : provider);
            try {
                accessSync(filename, constants.X_OK);
                if (statSync(filename).isFile()) {
                    return {
                        file: filename,
                        args: [],
                    };
                }
            } catch {
                // Try the next PATH entry.
            }
            if (process.platform === "win32" && provider === "codex") {
                const script = join(directory, "node_modules", "@openai", "codex", "bin", "codex.js");
                if (statSync(script, { throwIfNoEntry: false })?.isFile()) {
                    return {
                        file: process.execPath,
                        args: [script],
                    };
                }
            }
        }
        throw new Error(`Install ${provider} on the agent machine and add it to PATH.`);
    }

    /**
     * The subscriptions this machine can run turns for. SubscriptionCli runs
     * each CLI by name, so only programs on PATH count.
     */
    static subscriptions(): SubscriptionProvider[] {
        return subscriptionProviders.filter((provider) => this.findOnPath(subscriptionCommands[provider]) !== undefined);
    }

    /**
     * The executable a program name resolves to on PATH, without a shell.
     */
    static findOnPath(program: string): string | undefined {
        const names = process.platform === "win32" ? [`${program}.exe`, `${program}.cmd`] : [program];
        const directories = (process.env.PATH ?? "").split(delimiter).filter(isAbsolute);
        for (const directory of directories) {
            for (const name of names) {
                try {
                    const filename = join(directory, name);
                    accessSync(filename, constants.X_OK);
                    if (statSync(filename).isFile()) {
                        return filename;
                    }
                } catch {
                    // Try the next PATH entry.
                }
            }
        }
        return undefined;
    }

    /**
     * The model is passed to the provider as a single argument, so it must not
     * look like a flag.
     */
    static modelArgs(model: unknown): string[] {
        if (model === undefined || model === null) {
            return [];
        }
        if (typeof model !== "string" || model.length > 200 || !modelPattern.test(model)) {
            throw new Error("Enter a valid model ID or alias.");
        }
        return ["--model", model];
    }

    /**
     * The Codex catalog ships with the local CLI and can be read without
     * starting an inference session.
     */
    static async modelOptions(): Promise<ModelOptions> {
        let codex: string[] = [];
        try {
            const command = this.command("codex");
            const { stdout } = await promisify(execFile)(command.file, [...command.args, "debug", "models", "--bundled"], {
                timeout: 5000,
                maxBuffer: 8 * 1024 * 1024,
            });
            const catalog = JSON.parse(stdout) as { models?: { slug?: unknown; visibility?: unknown }[] };
            codex = (catalog.models ?? [])
                .filter((model) => model.visibility === "list" && typeof model.slug === "string")
                .map((model) => model.slug as string);
        } catch {
            // Older CLI versions still accept a model ID typed in Excelsior.
        }
        return {
            codex,
            claude: [...claudeModelAliases],
        };
    }
}
