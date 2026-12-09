// Render only public tool activity. Provider streams can also contain internal model events.
export function formatActivity(provider, event) {
    if (provider === "codex") {
        if (event.type === "turn.started") return "Codex started working.";
        const item = event.item;
        if (!item || !["item.started", "item.completed"].includes(event.type)) return;
        if (item.type === "command_execution") {
            if (event.type === "item.started") return "$ " + item.command;
            return [item.aggregated_output, "Command exited " + (item.exit_code ?? item.status)].filter(Boolean).join("\n");
        }
        if (item.type === "agent_message" && typeof item.text === "string" && !item.text.trimStart().startsWith("{")) return item.text;
        if (item.type === "file_change") return (item.changes ?? []).map(change => change.kind + " " + change.path).join("\n");
        if (item.type === "mcp_tool_call") return [item.server, item.tool, item.status].filter(Boolean).join(" · ");
    } else {
        if (event.type === "system" && event.subtype === "init") return "Claude Code started working.";
        if (!["user","assistant"].includes(event.type) || !Array.isArray(event.message?.content)) return;
        return event.message.content.flatMap(block => {
            if (block.type === "text" && typeof block.text === "string" && !block.text.trimStart().startsWith("{")) return [block.text];
            if (block.type === "tool_use") {
                if (block.name === "Bash") return ["$ " + (block.input?.command ?? "Bash")];
                return [[block.name, block.input?.file_path].filter(Boolean).join(" ")];
            }
            if (block.type === "tool_result") {
                const content = Array.isArray(block.content) ? block.content.filter(x => x.type === "text").map(x => x.text).join("\n") : block.content;
                return [typeof content === "string" && content ? content : block.is_error ? "Tool failed." : "Tool finished."];
            }
            return [];
        }).join("\n");
    }
}

export function activityBuffer() {
    let output = "", sequence = 0;
    return {
        append(message) {
            if (!message) return;
            const clean = String(message).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
            output = (output + new Date().toISOString().slice(11,19) + "  " + clean.trimEnd() + "\n").slice(-12000);
            sequence++;
        },
        snapshot() { return {sequence, output}; },
    };
}
