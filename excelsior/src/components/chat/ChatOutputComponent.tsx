import { useEffect, useRef } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { NativeChatSocketAPI } from "workforce-api-client";
import { ChatBoxMessage, ChatForm, TaskExecutionDataState, chatFormFromToolCalls, taskExecutionDataStore } from "workforce-ui-core";
import { TaskExecution } from "workforce-core/model";
import { ChatFormMessageComponent } from "./ChatFormMessage";

const taskExecutionSelector = (state: TaskExecutionDataState) => {
    return {
        taskExecutions: state.taskExecutions,
    };
}
type FormContext = {
    chatSocketApi?: NativeChatSocketAPI,
    threadId: string,
};

export const ChatOutputComponent = (props: {
    messages: ChatBoxMessage[],
    localSenderId: string,
    threadId: string,
    chatSocketApi?: NativeChatSocketAPI,
}) => {
    const { messages, localSenderId, threadId, chatSocketApi } = props;
    const { taskExecutions } = taskExecutionDataStore(taskExecutionSelector);
    const feed = useRef<HTMLDivElement>(null);
    const follow = useRef(true);
    useEffect(() => {
        if (feed.current && follow.current) {
            feed.current.scrollTop = feed.current.scrollHeight;
        }
    }, [messages]);
    if (!messages.length) {
        return null;
    }
    return (
        <div
            ref={feed}
            role="log"
            aria-label="Conversation"
            className="min-h-0 flex-1 overflow-y-auto px-2 pt-2"
            onScroll={() => {
                const el = feed.current;
                if (el) {
                    follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 64;
                }
            }}
        >
            {chatMessages(messages, localSenderId, { chatSocketApi, threadId }, taskExecutions)}
        </div>
    );
}

type ChatBoxMessageItem = {
    message: string;
    senderId: string;
    timestamp: number;
    done: boolean;
    taskExecutionId?: string,
    senderName?: string;
    taskName?: string;
    isToolMessage?: boolean;
    // A form a worker sent into the conversation, shown in place of text.
    form?: ChatForm;
}

// A later copy of a form (for example from read_form) can carry its answers.
const latestForm = (current: ChatForm | undefined, next: ChatForm): ChatForm => {
    if (current?.status === "submitted" && next.status !== "submitted") {
        return current;
    }
    return next;
};


function chatMessages(messages: ChatBoxMessage[], localSenderId: string, formContext: FormContext, taskExecutions?: TaskExecution[]): JSX.Element[] {
    try {
        const components: JSX.Element[] = [];
        let messageMap = new Map<string, ChatBoxMessageItem>();
        const taskNameMap = new Map<string, string>();
        for (let i = 0; i < messages.length; i++) {
            if (messages[i].taskExecutionId && !taskNameMap.has(messages[i].taskExecutionId)) {
                const taskExecution = taskExecutions?.find((taskExecution) => taskExecution?.id === messages[i].taskExecutionId);
                if (taskExecution) {
                    taskNameMap.set(messages[i].taskExecutionId, taskExecution.taskName);
                }
            }
            const message = messages[i];
            // Each form shows once, where it was first sent.
            const form = chatFormFromToolCalls(message.toolCalls);
            if (form) {
                const key = "form:" + form.id;
                const current = messageMap.get(key);
                messageMap.set(key, {
                    message: "",
                    senderId: message.senderId,
                    done: true,
                    timestamp: current?.timestamp ?? message.timestamp,
                    senderName: current?.senderName ?? message.senderName,
                    taskName: taskNameMap.get(message.taskExecutionId) ?? "unknown",
                    form: latestForm(current?.form, form),
                });
            }
            if (!message.message) {
                continue;
            }
            if (!messageMap.has(message.messageId)) {
                messageMap.set(message.messageId, {
                    message: message.message,
                    senderId: message.senderId,
                    done: !message.toolCalls && (message.final || message.message?.includes("Click here to authorize")),
                    timestamp: message.timestamp,
                    senderName: message.senderName,
                    taskName: taskNameMap.get(message.taskExecutionId) ?? "unknown",
                    isToolMessage: message.toolCalls && message.toolCalls.length > 0
                });
            } else if (!message.final) {
                messageMap.set(message.messageId, {
                    message: messageMap.get(message.messageId)?.message + message.message,
                    senderId: message.senderId,
                    done: message.toolCalls && (message.toolCalls.length) > 0 && message.toolCalls.every((toolCall) => (toolCall.result !== undefined && toolCall.result !== null && toolCall.result !== "")),
                    timestamp: message.timestamp,
                    senderName: message.senderName,
                    taskName: taskNameMap.get(message.taskExecutionId) ?? "unknown",
                    isToolMessage: message.toolCalls && message.toolCalls.length > 0
                });
            } else if (message.final && message.message !== "" && messageMap.has(message.messageId)) {
                messageMap.set(message.messageId, {
                    message: message.message,
                    senderId: message.senderId,
                    done: true,
                    timestamp: message.timestamp,
                    senderName: message.senderName,
                    taskName: taskNameMap.get(message.taskExecutionId) ?? "unknown",
                    isToolMessage: message.toolCalls && message.toolCalls.length > 0
                });
            } else if (message.final) {
                messageMap.set(message.messageId, {
                    message: messageMap.get(message.messageId)?.message,
                    senderId: message.senderId,
                    done: message.final || (message.toolCalls && (message.toolCalls.length > 0) && message.toolCalls.every((toolCall) => (toolCall.result !== undefined && toolCall.result !== null && toolCall.result !== ""))),
                    timestamp: message.timestamp,
                    senderName: message.senderName,
                    taskName: taskNameMap.get(message.taskExecutionId) ?? "unknown",
                    isToolMessage: message.toolCalls && message.toolCalls.length > 0
                });
            }
        }

        const messageArray = Array.from(messageMap.values());
        messageArray.sort((a, b) => a.timestamp - b.timestamp);

        for (let i = 0; i < messageArray.length; i++) {
            components.push(chatMessage(messageArray[i], localSenderId, formContext, i));
        }
        return components;
    } catch (e) {
        console.error(e);
        return [];
    }
}

const streamingIndicator = (
    <div role="status" aria-label="Working" className="mt-3 flex gap-1">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-text-400" />
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-text-400 [animation-delay:150ms]" />
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-text-400 [animation-delay:300ms]" />
    </div>
);

function chatMessage(message: ChatBoxMessageItem, localSenderId: string, formContext: FormContext, index: number) {
    if (message.senderId === localSenderId) {
        return (
            <div key={`message-wrapper-${index}`} className="my-4">
                <div className="inline-flex min-w-[5rem] max-w-[75ch] break-words rounded-xl bg-bg-300 px-4 py-2 text-text-200">
                    <Markdown
                        remarkPlugins={[remarkGfm]}
                        className="font-user-message max-w-none"
                        children={formatMessage(message.message)}
                    />
                </div>
            </div>
        );
    }
    const showTask = message.taskName && message.taskName !== "unknown" && message.taskName !== message.senderName;
    return (
        <div key={`message-wrapper-${index}`} className="my-5">
            <div className="mb-1.5 flex items-baseline gap-1.5 text-sm">
                <span className="font-semibold text-text-200">{message.senderName ?? "Assistant"}</span>
                {showTask && <span className="truncate text-text-500">· {message.taskName}</span>}
            </div>
            <div data-is-streaming={!message.done} className="-tracking-[0.015em]">
                {message.form ? (
                    <ChatFormMessageComponent
                        form={message.form}
                        chatSocketApi={formContext.chatSocketApi}
                        senderId={localSenderId}
                        threadId={formContext.threadId}
                    />
                ) : (
                    <div className="font-excelsior-message prose dark:prose-invert max-w-none prose-code:before:content-none prose-code:after:content-none">
                        <Markdown
                            components={{
                                a: renderLink
                            }}
                            remarkPlugins={[remarkGfm]}
                            children={formatMessage(message.message)}
                        />
                    </div>
                )}
                {!message.done && streamingIndicator}
            </div>
        </div>
    );
}

const renderLink = ({ node, ...props }) => {
    // if target is http, open in new tab, otherwise just normal link
    if (props.href.startsWith("http")) {
        return <a {...props} target="_blank" onClick={(e) => {
            if (props.href.includes("response_type=code")) {
                e.preventDefault();
                // open at the cursor
                const width = 360;
                const height = 760;
                const top = e.clientY - (height / 2);
                const left = e.clientX - (width / 2);

                const authPopup = window.open(props.href, 'popup', `width=${width},height=${height},top=${top}, left=${left}`);
                authPopup?.focus();

                const bc = new BroadcastChannel('auth');
                const listener = (e: MessageEvent) => {
                    if (e.data === 'auth') {
                        authPopup?.close();
                        bc.close();
                        window.removeEventListener('message', listener);
                    }
                }
                bc.onmessage = (ev) => {
                    if (ev.data === 'auth') {
                        authPopup?.close();
                        bc.close();
                        window.removeEventListener('message', listener);
                    }
                }

                window.addEventListener('message', listener);
            }
        }}>{props.children}</a>;
    } else {
        if (node.children && node.children.length > 0) {
            const href = node.children[0].value;
            if (href.startsWith("vscode://")) {
                const content = href.replace(/(vscode:\/\/)([^?]*)([^\s]*)/, "$2");
                return <a href={href}>{content}</a>;
            }
        }
        return <a href={props.href}>{props.children}</a>;
    }
}


// Turns vscode:// URLs into markdown links and trims surrounding whitespace.
function formatMessage(message?: string): string {
    if (!message) {
        return "";
    }
    let replaced = message;
    //Turn vscode:// urls into markdown links
    replaced = replaced.replace(/(vscode:\/\/)([^?]*)([^\s]*)/g, "[$1$2$3]($1$2$3)");

    replaced = replaced.replace(/^\s+|\s+$/g, "");
    return replaced;
}