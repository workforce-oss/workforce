import type { Form, NativeChannelFormEvent, ToolCall } from "workforce-core/model";

// What a chat client needs to render and submit a form a worker sent into the conversation.
export type ChatForm = Pick<Form, "id" | "title" | "fields" | "status" | "answers" | "secretFields">;

export const FORM_HUMAN_STATE_TYPE = "workforce-form";

const secretReferencePattern = /^\{\{secret:[^}]+\}\}$/;

/**
 * Returns the form carried by a tool call's human state, if it has one.
 */
export const chatFormFromToolCall = (toolCall?: Partial<ToolCall>): ChatForm | undefined => {
    const humanState = toolCall?.humanState;
    if (humanState?.type !== FORM_HUMAN_STATE_TYPE) {
        return undefined;
    }
    const form = humanState.data?.form as ChatForm | undefined;
    if (!form?.id || !Array.isArray(form.fields)) {
        return undefined;
    }
    return form;
};

/**
 * Returns the last form carried by a message's tool calls, if any.
 */
export const chatFormFromToolCalls = (toolCalls?: Partial<ToolCall>[]): ChatForm | undefined => {
    let found: ChatForm | undefined;
    for (const toolCall of toolCalls ?? []) {
        found = chatFormFromToolCall(toolCall) ?? found;
    }
    return found;
};

/**
 * Form events arrive on the chat socket next to chat messages. They have a
 * type and a form id, and no message id.
 */
export const isFormEvent = (message: unknown): message is NativeChannelFormEvent => {
    if (!message || typeof message !== "object") {
        return false;
    }
    const event = message as Partial<NativeChannelFormEvent>;
    const knownType = event.type === "form-submitted" || event.type === "form-error";
    return knownType && typeof event.formId === "string";
};

/**
 * True when an answer was kept private: the worker and the conversation only
 * see a secret reference in its place.
 */
export const isPrivateAnswer = (form: ChatForm, key: string): boolean => {
    if (form.secretFields?.includes(key)) {
        return true;
    }
    const answer = form.answers?.[key];
    return typeof answer === "string" && secretReferencePattern.test(answer.trim());
};
