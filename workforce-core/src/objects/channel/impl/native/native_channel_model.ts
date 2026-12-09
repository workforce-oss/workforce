import { Form } from "../../../tool/model.js";
export interface NativeChannelMessage {
    senderId: string;
    messageId: string;
    threadId: string;
    text: string;
    timestamp: number;
    displayName?: string;
    toolCalls?: NativeChannelToolCall[];
    taskExecutionId?: string;
    image?: string;
    command?: "join" | "leave" | "message" | "form";
    // With command "form": the answers to a form a worker sent into the conversation.
    form?: NativeChannelFormSubmission;
    final_part?: boolean;
    file_names?: string[];
}

export interface NativeChannelWebRTCSessionMessage {
    senderId: string,
    messageId: string,
    threadId: string,
    
}

export interface NativeChannelToolCall {
    toolRequestId?: string;
    toolType?: string;
    name?: string;
    arguments?: Record<string, unknown>;
    call_id?: string;
    sessionId?: string;
    result?: string;
    image?: string;
    taskExecutionId?: string;
    humanState?: { name?: string, type?: string, embed?: string, directUrl?: string, data?: Record<string, unknown> };
    timestamp?: number;
}

export interface NativeChannelFormSubmission {
    formId: string;
    values: Record<string, string>;
    // Answers the user marked private. Secret fields are always private.
    privateFields: string[];
}

/*
 * Sent to the conversation's clients once a form is submitted, or when a
 * submission is refused. The form's answers hold {{secret:<id>}} references
 * in place of private values.
 */
export interface NativeChannelFormEvent {
    type: "form-submitted" | "form-error";
    formId: string;
    form?: Form;
    message?: string;
}
