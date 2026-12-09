import { CodingProvider } from "workforce-core/model";

// The server stores at most this much run output.
const MAX_OUTPUT_LENGTH = 12000;

export interface ActivitySnapshot {
    sequence: number;
    output: string;
}

interface CodexItem {
    type?: string;
    command?: string;
    aggregated_output?: string;
    exit_code?: number;
    status?: string;
    text?: unknown;
    changes?: { kind: string; path: string }[];
    server?: string;
    tool?: string;
}

interface ClaudeBlock {
    type?: string;
    text?: unknown;
    name?: string;
    input?: { command?: string; file_path?: string };
    content?: unknown;
    is_error?: boolean;
}

interface ProviderEvent {
    type?: string;
    subtype?: string;
    item?: CodexItem;
    message?: { content?: unknown };
}

/**
 * Renders only public tool activity. Provider streams can also contain
 * internal model events.
 */
export class ActivityFormatter {
    static format(provider: CodingProvider, event: ProviderEvent): string | undefined {
        if (provider === "codex") {
            return this.formatCodex(event);
        }
        return this.formatClaude(event);
    }

    private static formatCodex(event: ProviderEvent): string | undefined {
        if (event.type === "turn.started") {
            return "Codex started working.";
        }
        const item = event.item;
        if (!item || (event.type !== "item.started" && event.type !== "item.completed")) {
            return undefined;
        }
        if (item.type === "command_execution") {
            if (event.type === "item.started") {
                return `$ ${item.command}`;
            }
            return [item.aggregated_output, `Command exited ${item.exit_code ?? item.status}`].filter(Boolean).join("\n");
        }
        if (item.type === "agent_message" && this.isPublicText(item.text)) {
            return item.text;
        }
        if (item.type === "file_change") {
            return (item.changes ?? []).map((change) => `${change.kind} ${change.path}`).join("\n");
        }
        if (item.type === "mcp_tool_call") {
            return [item.server, item.tool, item.status].filter(Boolean).join(" · ");
        }
        return undefined;
    }

    private static formatClaude(event: ProviderEvent): string | undefined {
        if (event.type === "system" && event.subtype === "init") {
            return "Claude Code started working.";
        }
        const content = event.message?.content;
        if ((event.type !== "user" && event.type !== "assistant") || !Array.isArray(content)) {
            return undefined;
        }
        return (content as ClaudeBlock[]).flatMap((block) => {
            if (block.type === "text" && this.isPublicText(block.text)) {
                return [block.text];
            }
            if (block.type === "tool_use") {
                if (block.name === "Bash") {
                    return [`$ ${block.input?.command ?? "Bash"}`];
                }
                return [[block.name, block.input?.file_path].filter(Boolean).join(" ")];
            }
            if (block.type === "tool_result") {
                return [this.toolResult(block)];
            }
            return [];
        }).join("\n");
    }

    private static toolResult(block: ClaudeBlock): string {
        let content = block.content;
        if (Array.isArray(content)) {
            content = (content as ClaudeBlock[])
                .filter((part) => part.type === "text")
                .map((part) => part.text)
                .join("\n");
        }
        if (typeof content === "string" && content) {
            return content;
        }
        if (block.is_error) {
            return "Tool failed.";
        }
        return "Tool finished.";
    }

    // Structured final answers are JSON; they are reported as the result instead.
    private static isPublicText(text: unknown): text is string {
        return typeof text === "string" && !text.trimStart().startsWith("{");
    }
}

/**
 * The bounded tail of a run's console, numbered so the server keeps only the
 * newest copy.
 */
export class ActivityBuffer {
    private output = "";
    private sequence = 0;

    append(message: string | undefined): void {
        if (!message) {
            return;
        }
        const clean = message
            .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
            .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
        const time = new Date().toISOString().slice(11, 19);
        this.output = `${this.output}${time}  ${clean.trimEnd()}\n`.slice(-MAX_OUTPUT_LENGTH);
        this.sequence++;
    }

    snapshot(): ActivitySnapshot {
        return {
            sequence: this.sequence,
            output: this.output,
        };
    }
}
