export interface FormField {
    key: string;
    label: string;
    type: "text" | "number" | "select" | "secret";
    required: boolean;
    options?: string[];
}

export interface WorkflowView {
    id: string;
    name: string;
    status: string;
    channels: { id: string; name: string; type: string }[];
    objects?: { id: string; name: string; type: string }[];
    tasks: { id: string; name: string; inputs?: Record<string, string | string[]>; uses?: string[]; triggers: string[]; subtasks: string[]; outputs: string[] }[];
}

export interface BuildReceipt {
    branch: string;
    base: string;
    commit: string;
    build: string;
    files: string[];
}

export type CollaborationState =
    | { kind: "coding"; prompt: string; result?: string; automatic?: boolean; buildProfile?: string; stage?: "coding" | "building" | "committing"; verification?: BuildReceipt; ownerId?: string; agentId?: string; runId?: string; provider?: "claude" | "codex"; model?: string; taskExecutionId?: string }
    | { kind: "workflow"; workflow: WorkflowView }
    | { kind: "form"; title: string; fields: FormField[]; answers?: Record<string, string>; privateFields?: string[] };

export interface InboxItem {
    id: string;
    channelId: string;
    threadId: string;
    sender: string;
    text: string;
    status: string;
    timestamp: string;
    state?: CollaborationState;
    stream?: { key: string; final: boolean };
}
