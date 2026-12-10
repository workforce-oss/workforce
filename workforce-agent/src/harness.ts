import { Harness, harnesses } from "workforce-core/model";
import { ProviderHelper } from "./provider.js";

// Long Workforce functions (subtasks, coding runs) hold an MCP call open this long.
const TOOL_TIMEOUT_SECONDS = 2 * 60 * 60;

export interface HarnessLaunch {
    file: string;
    args: string[];
    env: NodeJS.ProcessEnv;
    // Passed as _meta in session/new and session/load.
    sessionMeta?: Record<string, unknown>;
    // False when the harness gets the Workforce MCP server from its own configuration instead of session/new.
    sessionMcp: boolean;
}

// The task's Workforce MCP server for one session.
export interface WorkforceMcp {
    url: string;
    token: string;
}

// The program that speaks the Agent Client Protocol for each harness.
const programs: Record<Harness, string> = {
    claude: "claude-agent-acp",
    codex: "codex-acp",
    opencode: "opencode",
};

/**
 * How to start each harness so that a Workforce session gets only the task's
 * MCP server, without the user's own skills, plugins and MCP servers.
 */
export class HarnessHelper {
    static isHarness(value: unknown): value is Harness {
        return harnesses.includes(value as Harness);
    }

    // The harnesses whose ACP program is installed on this machine.
    static installed(): Harness[] {
        return harnesses.filter((harness) => ProviderHelper.findOnPath(programs[harness]) !== undefined);
    }

    static launch(harness: Harness, mcp: WorkforceMcp): HarnessLaunch {
        const file = ProviderHelper.findOnPath(programs[harness]);
        if (!file) {
            throw new Error(`Install ${programs[harness]} on this machine and add it to PATH.`);
        }
        switch (harness) {
            case "claude":
                return {
                    file,
                    args: [],
                    env: {
                        ...process.env,
                        MCP_TOOL_TIMEOUT: String(TOOL_TIMEOUT_SECONDS * 1000),
                    },
                    sessionMeta: {
                        claudeCode: {
                            options: {
                                settingSources: [],
                                strictMcpConfig: true,
                            },
                        },
                    },
                    sessionMcp: true,
                };
            case "codex":
                // Codex only takes a longer tool timeout from its configuration, so the server is defined there.
                return {
                    file,
                    args: [],
                    env: {
                        ...process.env,
                        CODEX_CONFIG: JSON.stringify({
                            features: {
                                apps: false,
                                plugins: false,
                                image_generation: false,
                            },
                            web_search: "disabled",
                            mcp_servers: {
                                workforce: {
                                    url: mcp.url,
                                    http_headers: {
                                        Authorization: `Bearer ${mcp.token}`,
                                    },
                                    tool_timeout_sec: TOOL_TIMEOUT_SECONDS,
                                },
                            },
                        }),
                    },
                    sessionMcp: false,
                };
            case "opencode":
                return {
                    file,
                    args: ["acp"],
                    env: process.env,
                    sessionMcp: true,
                };
        }
    }
}
