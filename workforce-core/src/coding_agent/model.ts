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
    // Its owner's tags for it. It runs only check jobs whose tags it all has.
    tags?: string[];
}

/*
 * A repository a machine has a checkout of, named host/owner/repo from the
 * checkout's origin. Machines report names, never paths.
 */
export interface CodingAgentRepository {
    repository: string;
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
    // buildJob: a job of the worktree's .workforce/ci.yaml to run before pushing.
    | { type: "workspace-push"; agentId: string; workspaceId: string; requestId: string; branch: string; existing: boolean; message: string; buildJob?: string }
    | { type: "workspace-checkout"; agentId: string; workspaceId: string; requestId: string; branch: string }
    | { type: "workspace-close"; agentId: string; workspaceId: string; requestId: string };

export type CodingAgentWorkspaceEvent =
    | { type: "workspace-opened"; workspaceId: string; requestId: string; path: string; commit: string }
    | { type: "workspace-pushed"; workspaceId: string; requestId: string; branch: string; commit: string; build?: string }
    | { type: "workspace-checked-out"; workspaceId: string; requestId: string; branch: string; commit: string }
    | { type: "workspace-closed"; workspaceId: string; requestId: string; keptBranch?: string }
    | { type: "workspace-failed"; workspaceId: string; requestId: string; message: string };

export type CodingAgentWorkspaceEventEnvelope = CodingAgentWorkspaceEvent & { agentId: string };

/*
 * What Workforce asks a machine to do with a check run: run a job of a
 * repository's .workforce/ci.yaml on a commit, in a fresh worktree, reading
 * the job from that commit; or stop it.
 */
export type CodingAgentCheckCommand =
    | { type: "check-run"; agentId: string; checkRunId: string; repository: string; branch: string; commit: string; trigger: "push" | "pull_request"; job: string; timeoutMs: number }
    | { type: "check-cancel"; agentId: string; checkRunId: string };

/*
 * What a machine reports about its check runs. checks-held lists the runs it
 * is running; it follows each report of the machine's repositories, so
 * Workforce knows the machine can take more.
 */
export type CodingAgentCheckEvent =
    | { type: "check-started"; checkRunId: string }
    // exitCode: the command's, when it ran to the end; error: why it didn't.
    | { type: "check-finished"; checkRunId: string; exitCode?: number; output: string; error?: string }
    | { type: "checks-held"; checkRunIds: string[] };

export type CodingAgentCheckEventEnvelope = CodingAgentCheckEvent & { agentId: string };

