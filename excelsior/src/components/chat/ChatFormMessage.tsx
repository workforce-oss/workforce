import type { NativeChatSocketAPI } from "workforce-api-client";
import { ChatForm, ChatFormComponent, ChatFormState, chatFormStore } from "workforce-ui-core";

const startSubmitSelector = (state: ChatFormState) => state.startSubmit;

/**
 * A form a worker sent into the conversation, answered over the chat socket.
 * The socket's form events update chatFormStore.
 */
export const ChatFormMessageComponent = (props: {
    form: ChatForm,
    chatSocketApi?: NativeChatSocketAPI,
    senderId: string,
    threadId: string,
}) => {
    const { form, chatSocketApi, senderId, threadId } = props;
    const status = chatFormStore((state) => state.forms[form.id]);
    const startSubmit = chatFormStore(startSubmitSelector);
    const current = status?.form ?? form;

    const submit = (values: Record<string, string>, privateFields: string[]) => {
        if (!chatSocketApi) {
            return;
        }
        startSubmit(form.id);
        chatSocketApi.submitForm({
            senderId,
            threadId,
            submission: {
                formId: form.id,
                values,
                privateFields,
            },
        });
    };

    return (
        <div className="max-w-xl rounded-xl border border-border-100 bg-bg-000 p-4 text-text-100">
            <small className="text-xs text-text-400">
                {current.status === "submitted" ? "Form submitted" : "Form requested"}
            </small>
            <ChatFormComponent
                form={current}
                disabled={!chatSocketApi}
                submitting={status?.submitting}
                error={status?.error}
                onSubmit={submit}
            />
        </div>
    );
};
