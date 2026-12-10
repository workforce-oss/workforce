import { SubscriptionProvider } from "../objects/worker/impl/ai/ai_models.js";

export const codingProviders = ["codex", "claude"] as const;

export type CodingProvider = typeof codingProviders[number];

// The aliases Claude Code's --model accepts (code.claude.com/docs/en/model-config). Full
// model names work too. "default" is left out because an empty model already means the CLI default.
export const claudeModelAliases = ["fable", "opus", "sonnet", "haiku", "best", "opusplan", "opus[1m]", "sonnet[1m]"] as const;

export type CodingAgentStatus = "pairing" | "expired" | "online" | "offline";

/*
 * A machine a user registered to run coding tasks. It belongs to that user
 * and only runs that user's tasks.
 */
export interface CodingAgent {
    id: string;
    orgId: string;
    userId: string;
    name: string;
    status: CodingAgentStatus;
    workspace?: string;
    provider?: CodingProvider;
    flowId?: string;
    lastSeen?: number;
    repositories?: CodingAgentRepository[];
}

/*
 * A repository a machine has a checkout of, named host/owner/repo from the
 * checkout's origin, with the names of its build profiles. Machines report
 * names, never paths.
 */
export interface CodingAgentRepository {
    repository: string;
    buildProfiles: string[];
}

// Returned once when a user starts pairing a machine.
export interface CodingAgentPairing {
    id: string;
    code: string;
}

// Returned once to the machine in exchange for its pairing code.
export interface CodingAgentRegistration {
    id: string;
    token: string;
}

export interface CodingPreferences {
    agentId?: string;
    provider?: CodingProvider;
    models: Partial<Record<CodingProvider, string>>;
}

export type CodingRunMode = "automatic" | "manual";

/*
 * open:    a manual run waiting for a human to report a result
 * queued:  an automatic run waiting for the owner's machine
 * running: claimed by a machine
 */
export type CodingRunStatus = "open" | "queued" | "running" | "completed" | "failed";

export type CodingRunStage = "coding" | "building" | "committing";

export interface BuildReceipt {
    branch: string;
    base: string;
    commit: string;
    build: string;
    files: string[];
}

export interface CodingRun {
    id: string;
    orgId: string;
    userId: string;
    channelId: string;
    threadId: string;
    taskExecutionId: string;
    mode: CodingRunMode;
    status: CodingRunStatus;
    prompt: string;
    provider?: CodingProvider;
    model?: string;
    buildProfile?: string;
    stage?: CodingRunStage;
    agentId?: string;
    result?: string;
    receipt?: BuildReceipt;
    createdAt: number;
    updatedAt: number;
}

// The machine's console output for a run. Only its owner can read it.
export interface CodingRunOutput {
    output: string;
    sequence: number;
    workspace?: string;
    agentName?: string;
    updatedAt: number;
}

export interface CodingRunClaimRequest {
    connectionId: string;
    attemptId: string;
    provider: CodingProvider;
    workspace: string;
    flowId?: string;
    defaultModel?: string;
    buildProfiles: string[];
}

export interface CodingRunClaim {
    id: string;
    attemptId: string;
    prompt: string;
    provider: CodingProvider;
    model?: string;
    buildProfile?: string;
}

export interface CodingRunProgress {
    attemptId: string;
    sequence: number;
    output: string;
    stage?: CodingRunStage;
}

export interface CodingRunFinish {
    attemptId: string;
    failed: boolean;
    result: string;
    receipt?: BuildReceipt;
    output?: {
        sequence: number;
        output: string;
    };
}

export type CodingRunEvent =
    | { type: "available"; orgId: string; userId: string; runId: string }
    | { type: "updated"; runId: string; status: CodingRunStatus };

/*
 * A turn of a subscription worker's conversation, run by the subscription's
 * CLI on the worker's machine. Turns are kept only until the machine answers.
 *
 * queued:  waiting for the machine
 * running: claimed by the machine's current connection
 */
export type CodingTurnStatus = "queued" | "running";

export interface CodingTurnClaimRequest {
    connectionId: string;
    // The subscriptions whose CLIs are installed on the machine.
    providers: SubscriptionProvider[];
}

export interface CodingTurnClaim {
    id: string;
    provider: SubscriptionProvider;
    prompt: string;
}

export interface CodingTurnFinish {
    // Must be the connection that claimed the turn.
    connectionId: string;
    failed: boolean;
    // The CLI's reply, or why it failed.
    output: string;
}

export type CodingTurnEvent =
    | { type: "available"; agentId: string; turnId: string }
    | { type: "cancelled"; agentId: string; turnId: string }
    | { type: "finished"; turnId: string; failed: boolean; output: string };

// The agent harnesses a machine runs sessions in, over the Agent Client Protocol.
export const harnesses = ["claude", "codex", "opencode"] as const;

export type Harness = typeof harnesses[number];

/*
 * Sent to a machine through its relay connection to run a worker's session
 * in a harness. session-open carries a new session token each time, so a
 * machine that reconnects reopens with a token that works.
 */
export type CodingAgentSessionCommand =
    | { type: "session-open"; agentId: string; sessionId: string; harness: Harness; mcpUrl: string; token: string; harnessSessionId?: string; workspaceId?: string }
    | { type: "session-prompt"; agentId: string; sessionId: string; promptId: string; text: string }
    | { type: "session-cancel"; agentId: string; sessionId: string }
    | { type: "session-close"; agentId: string; sessionId: string };

// Reported by a machine about one of its sessions.
export type CodingAgentSessionEvent =
    | { type: "session-opened"; sessionId: string; harnessSessionId: string }
    | { type: "session-text"; sessionId: string; promptId?: string; text: string }
    | { type: "session-tool"; sessionId: string; promptId?: string; toolCallId: string; title: string; status: string }
    | { type: "session-turn-ended"; sessionId: string; promptId: string; stopReason: string }
    | { type: "session-failed"; sessionId: string; message: string };

// A session event as the relay publishes it, with the machine it came from.
export type CodingAgentSessionEventEnvelope = CodingAgentSessionEvent & { agentId: string };

// Carries terminal traffic between a browser and a machine through the relay.
export interface CodingAgentRelayEnvelope {
    agentId: string;
    peerId: string;
    to: "agent" | "browser";
    payload: Record<string, unknown>;
}

/*
 * A task's worktree on a machine, made for a coding tool when the task
 * starts and removed when it ends.
 *
 * opening: the machine hasn't made it yet (it may be offline)
 * open:    the machine holds it
 * closing: the task ended; the machine hasn't removed it yet (it may be offline)
 * closed:  the machine removed it
 * failed:  the machine couldn't make it
 */
export type TaskWorkspaceStatus = "opening" | "open" | "closing" | "closed" | "failed";

export interface TaskWorkspace {
    id: string;
    orgId: string;
    taskExecutionId: string;
    toolId?: string;
    agentId: string;
    // host/owner/repo, as the machine names its checkouts.
    repository: string;
    baseBranch: string;
    status: TaskWorkspaceStatus;
    // The worktree on the machine.
    path?: string;
    // The branch the task pushes to, once it has pushed or checked one out.
    branch?: string;
    commit?: string;
    // Where unpushed work was kept when the worktree was removed.
    keptBranch?: string;
    error?: string;
}

/*
 * What Workforce asks a machine to do with a task's worktree. Each command
 * carries a request id, which the machine's answer repeats.
 */
export type CodingAgentWorkspaceCommand =
    | { type: "workspace-open"; agentId: string; workspaceId: string; requestId: string; repository: string; baseBranch: string }
    // branch: as Workforce chose it. existing: it's the workspace's own branch already, so push to it as it is.
    | { type: "workspace-push"; agentId: string; workspaceId: string; requestId: string; branch: string; existing: boolean; message: string; buildProfile?: string }
    | { type: "workspace-checkout"; agentId: string; workspaceId: string; requestId: string; branch: string }
    | { type: "workspace-close"; agentId: string; workspaceId: string; requestId: string };

export type CodingAgentWorkspaceEvent =
    | { type: "workspace-opened"; workspaceId: string; requestId: string; path: string; commit: string }
    | { type: "workspace-pushed"; workspaceId: string; requestId: string; branch: string; commit: string; build?: string }
    | { type: "workspace-checked-out"; workspaceId: string; requestId: string; branch: string; commit: string }
    | { type: "workspace-closed"; workspaceId: string; requestId: string; keptBranch?: string }
    | { type: "workspace-failed"; workspaceId: string; requestId: string; message: string };

export type CodingAgentWorkspaceEventEnvelope = CodingAgentWorkspaceEvent & { agentId: string };

