import { ChatForm, ChatFormComponent, chatFormStore } from "workforce-ui-core";

export type SubmitFormHandler = (formId: string, values: Record<string, string>, privateFields: string[]) => void;

/**
 * A form a worker sent into the conversation. The chat socket's form events
 * update chatFormStore with the submission's progress and result.
 */
export const ChatFormMessageComponent = (props: {
    form: ChatForm,
    onSubmitForm?: SubmitFormHandler,
}) => {
    const { form, onSubmitForm } = props;
    const status = chatFormStore((state) => state.forms[form.id]);
    const current = status?.form ?? form;

    return (
        <div style={{ minWidth: 240 }}>
            <div style={{
                color: "#64748b",
                fontSize: 11,
                letterSpacing: "0.04em",
                textTransform: "uppercase",
                marginBottom: 4,
            }}>
                {current.status === "submitted" ? "Form submitted" : "Form requested"}
            </div>
            <ChatFormComponent
                form={current}
                disabled={!onSubmitForm}
                submitting={status?.submitting}
                error={status?.error}
                onSubmit={(values, privateFields) => onSubmitForm?.(form.id, values, privateFields)}
            />
        </div>
    );
};
