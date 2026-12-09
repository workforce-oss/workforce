import type { ToolCall } from "workforce-core/model";

type HumanState = NonNullable<ToolCall["humanState"]>;

export function workforceLink(directUrl?: string): URL | undefined {
    if (!directUrl) return undefined;
    try {
        const url = new URL(directUrl, window.location.href);
        if (url.origin === window.location.origin && url.pathname === "/excelsior/") return url;
    } catch {
        return undefined;
    }
}

/**
 * Builds the human state a Workforce tool would return for an Excelsior view,
 * so deep links and channel defaults open the same tool panel.
 */
export function workforceOutput(type: "workforce-form" | "workforce-workflow" | "workforce-coding-run", params: Record<string, string | undefined>): HumanState {
    const names = {
        "workforce-form": "Data entry",
        "workforce-workflow": "Workflow",
        "workforce-coding-run": "Coding task",
    };
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value) {
            query.set(key, value);
        }
    }
    return {
        name: names[type],
        type,
        directUrl: "/excelsior/?" + query.toString(),
    };
}
