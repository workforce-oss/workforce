import { BaseConfig, HumanState, ToolCall as ToolCall } from "../base/model.js";

export interface ToolResponse {
    toolId: string;
    requestId: string;
    success: boolean;
    timestamp: number;
    taskExecutionId: string;
    updateChannelId?: string;
    machine_message?: string;
    machine_state?: Record<string, unknown>;
    machine_image?: string;
    human_state?: HumanState;
    image?: string;
}
 
export interface ToolRequest {
    toolId: string;
    requestId: string;
    toolCall: ToolCall;
    taskExecutionId: string;
    timestamp: number;
    workerId: string;
    workerChannelUserConfig?: Record<"mock-channel" | "slack-channel" | "native-channel" | "discord-channel" | "custom-channel", string> | undefined
    channelThreadId?: string;
    channelId?: string;
    machine_state?: Record<string, unknown>;
}

export interface ToolSchema {
    tools: ToolCall[];
}

export interface ToolRequestData {
    id: string;
    toolId: string;
    taskExecutionId: string;
    status: ToolRequestStatus;
    request?: ToolRequest;
    response?: ToolResponse;
}

export type ToolRequestStatus = "awaiting-response" | "response-received" | "error";

export type ToolType = typeof toolTypes[number];

export const toolTypes = [
    "mock-tool",
    "web-service-tool",
    "template-tool",
    "openapi-tool",
    "openapi-channel-tool",
    "excalidraw-tool",
    "google-drive-tool",
    "google-slides-tool",
    "coding-tool",
    "trello-ticket-tool",
    "github-board-ticket-tool",
    "message-channel-tool",
    "workforce-collaboration-tool",
    "workflow-management-tool",
    "workforce-agent-tool",
] as const;

export interface ToolConfig extends BaseConfig {
    type: ToolType;

    /*
     * This the channel the tool may use for communication
     * with other tools or the user.
     * This is an id in the database, but a name in the API.
    */
    channel?: string;
}

export const formFieldTypes = ["text", "number", "select", "secret"] as const;

export type FormFieldType = typeof formFieldTypes[number];

export interface FormField {
    key: string;
    label: string;
    type: FormFieldType;
    required: boolean;
    options?: string[];
}

export type FormStatus = "open" | "submitted";

/*
 * A form a worker sends into a conversation for a person to fill in.
 * Private answers (secret fields, and fields the person marks private) are
 * kept in the secret manager; their answers hold a {{secret:<id>}} reference.
 */
export interface Form {
    id: string;
    orgId: string;
    flowId: string;
    toolId: string;
    taskExecutionId: string;
    channelId: string;
    threadId: string;
    title: string;
    fields: FormField[];
    status: FormStatus;
    answers?: Record<string, string>;
    // The fields whose answers are secret references.
    secretFields?: string[];
    submittedBy?: string;
}
