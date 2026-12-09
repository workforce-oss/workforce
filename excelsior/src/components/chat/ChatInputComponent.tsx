import { useState } from "react";
import { HiArrowUp } from "react-icons/hi2";

export const ChatInputComponent = (props: {
    messagesLength: number,
    placeholder?: string,
    onMessageInput: (message: string) => void,
}) => {
    const { onMessageInput } = props;
    const [message, setMessage] = useState("");

    const submit = () => {
        if (!message.trim()) {
            return;
        }
        onMessageInput(message.trim());
        setMessage("");
    };

    return (
        <form
            className="mx-auto w-full shrink-0 pb-4 pt-2"
            onSubmit={(e) => {
                e.preventDefault();
                submit();
            }}
        >
            <div className="flex cursor-text items-end gap-2 rounded-2xl border border-border-100 bg-bg-000 py-2.5 pl-4 pr-2.5 shadow-[0_0.25rem_1.25rem_rgba(0,0,0,0.035)] transition-shadow focus-within:border-text-500 focus-within:shadow-[0_0.25rem_1.25rem_rgba(0,0,0,0.075)]">
                <label className="sr-only" htmlFor="chat-message">Message</label>
                <textarea
                    id="chat-message"
                    className="autosize max-h-96 min-h-[3rem] w-full resize-none overflow-y-auto break-words bg-transparent py-1 text-base text-text-100 placeholder:text-text-500 focus:outline-none"
                    placeholder={props.placeholder ?? "Type a message…"}
                    rows={1}
                    value={message}
                    onChange={(e) => {
                        setMessage(e.target.value);
                    }}
                    onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            submit();
                        }
                    }}
                />
                <button
                    type="submit"
                    aria-label="Send message"
                    title="Send (Enter) · New line (Shift+Enter)"
                    disabled={!message.trim()}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-main-100 text-oncolor-100 transition-colors hover:bg-accent-main-200 disabled:bg-bg-200 disabled:text-text-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-main-100"
                >
                    <HiArrowUp aria-hidden="true" size={16} />
                </button>
            </div>
        </form>
    );
};
