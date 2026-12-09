import React from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ChatBoxMessage, ChatForm, chatFormFromToolCalls } from "workforce-ui-core";
import { ChatFormMessageComponent, SubmitFormHandler } from "./ChatFormMessageComponent";

export const ChatOutputComponent = (props: {
    messages: ChatBoxMessage[],
    localSenderId: string,
    innerWidth: number | string,
    innerHeight: number | string,
    mode: "default" | "webview",
    onSubmitForm?: SubmitFormHandler,
}) => {
    const {
        messages,
        localSenderId,
        innerWidth,
        innerHeight,
        mode,
        onSubmitForm,
    } = props;
    const messageComponents = chatMessages(messages, localSenderId, innerWidth.toString(), mode, onSubmitForm);
    const messageEndRef = React.useRef<HTMLDivElement>(null);

    React.useEffect(() => {
        messageEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    }, [messages]);

    const height = mode === "webview" ? "calc(100vh - 176px)" : `calc(${innerHeight}px - 10px)`;
    const maxHeight = innerHeight;

    return (
        <div style={{
            overflow: "auto",
            borderRadius: 24,
            width: innerWidth,
            height,
            maxHeight,
            border: mode === "default" ? "1px solid rgba(148, 163, 184, 0.18)" : "none",
            boxShadow: mode === "default" ? "0 24px 60px rgba(15, 23, 42, 0.14)" : "none",
            background: mode === "default"
                ? "linear-gradient(180deg, rgba(248,250,252,0.95), rgba(241,245,249,0.9))"
                : "linear-gradient(180deg, rgba(248,250,252,0.92), rgba(255,255,255,0.92))",
            backdropFilter: "blur(14px)",
        }}>
            <div
                style={{
                    width: `calc(${innerWidth} - 24px)`,
                    minHeight: height,
                    maxHeight,
                    padding: mode === "webview" ? "18px 14px 24px" : "16px 12px 20px",
                    marginLeft: 10,
                    fontFamily: "'IBM Plex Sans', 'Segoe UI', sans-serif",
                }}
            >
                {messageComponents.length > 0 ? messageComponents : <EmptyState mode={mode} />}
                <div ref={messageEndRef} />
            </div>
        </div>
    );
};

type AggregatedMessage = {
    id: string;
    message: string;
    senderId: string;
    senderName?: string;
    timestamp: number;
    done: boolean;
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

function chatMessages(messages: ChatBoxMessage[], localSenderId: string, boxWidth: string, mode: "default" | "webview", onSubmitForm?: SubmitFormHandler) {
    if (!messages) {
        return [];
    }
    try {
        const components: JSX.Element[] = [];
        const messageMap = new Map<string, AggregatedMessage>();
        for (let i = 0; i < messages.length; i++) {
            const message = messages[i];
            // Each form shows once, where it was first sent.
            const form = chatFormFromToolCalls(message.toolCalls);
            if (form) {
                const key = "form:" + form.id;
                const existing = messageMap.get(key);
                messageMap.set(key, {
                    id: key,
                    message: "",
                    senderId: message.senderId ?? "worker",
                    senderName: existing?.senderName ?? message.senderName,
                    done: true,
                    timestamp: existing?.timestamp ?? message.timestamp ?? Date.now(),
                    form: latestForm(existing?.form, form),
                });
                if (!message.message) {
                    continue;
                }
            }
            const messageId = message.messageId ?? `${message.senderId ?? "unknown"}-${message.timestamp ?? i}-${i}`;
            const current = messageMap.get(messageId);

            if (!current) {
                messageMap.set(messageId, {
                    id: messageId,
                    message: message.message ?? "",
                    senderId: message.senderId ?? "worker",
                    senderName: message.senderName,
                    done: !!message.final,
                    timestamp: message.timestamp ?? Date.now(),
                });
                continue;
            }

            const nextText = message.message ?? "";
            const shouldReplaceText = !!message.final && nextText.length > 0;
            messageMap.set(messageId, {
                ...current,
                senderName: current.senderName ?? message.senderName,
                message: shouldReplaceText ? nextText : `${current.message}${nextText}`,
                done: current.done || !!message.final,
                timestamp: message.timestamp ?? current.timestamp,
            });
        }

        const messageArray = Array.from(messageMap.values()).sort((a, b) => a.timestamp - b.timestamp);
        for (let i = 0; i < messageArray.length; i++) {
            const message = messageArray[i];
            const isLocal = message.senderId === localSenderId;
            const isStreaming = !message.done && !isLocal;
            components.push(
                <div
                    key={`message-wrapper-${message.id}`}
                    style={{
                        display: "flex",
                        flexDirection: "column",
                        alignItems: isLocal ? "flex-end" : "flex-start",
                        marginBottom: 14,
                    }}
                >
                    <div
                        style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            marginBottom: 6,
                            paddingLeft: isLocal ? 0 : 4,
                            paddingRight: isLocal ? 4 : 0,
                            color: "#64748b",
                            fontSize: 11,
                            letterSpacing: "0.04em",
                            textTransform: "uppercase",
                            width: `calc(${boxWidth} - 72px)`,
                            justifyContent: isLocal ? "flex-end" : "flex-start",
                        }}
                    >
                        <span>{isLocal ? "You" : message.senderName ?? "Workforce"}</span>
                        <span style={{ opacity: 0.55 }}>{formatTimestamp(message.timestamp)}</span>
                        {isStreaming && <StreamingPill />}
                    </div>
                    <div
                        style={{
                            marginLeft: isLocal ? "64px" : "0px",
                            marginRight: isLocal ? "0px" : "64px",
                            maxWidth: `calc(${boxWidth} - 84px)`,
                            borderRadius: isLocal ? "24px 24px 8px 24px" : "24px 24px 24px 8px",
                            padding: mode === "webview" ? "14px 16px" : "13px 15px",
                            color: isLocal ? "#eff6ff" : "#0f172a",
                            background: isLocal
                                ? "linear-gradient(135deg, #0f766e, #1d4ed8)"
                                : "linear-gradient(180deg, rgba(255,255,255,0.98), rgba(241,245,249,0.94))",
                            boxShadow: isLocal
                                ? "0 18px 32px rgba(29, 78, 216, 0.24)"
                                : "0 14px 30px rgba(15, 23, 42, 0.12)",
                            border: isLocal ? "none" : "1px solid rgba(148, 163, 184, 0.22)",
                            position: "relative",
                            overflow: "hidden",
                        }}
                    >
                        {message.form ? (
                            <ChatFormMessageComponent form={message.form} onSubmitForm={onSubmitForm} />
                        ) : (
                            <Markdown
                                components={{
                                    a: renderLink,
                                    p: ({ children }) => <p style={{ margin: "0 0 10px", lineHeight: 1.6 }}>{children}</p>,
                                    ul: ({ children }) => <ul style={{ margin: "0 0 10px 18px", lineHeight: 1.6 }}>{children}</ul>,
                                    ol: ({ children }) => <ol style={{ margin: "0 0 10px 18px", lineHeight: 1.6 }}>{children}</ol>,
                                    li: ({ children }) => <li style={{ marginBottom: 4 }}>{children}</li>,
                                    pre: ({ children }) => (
                                        <pre style={{
                                            margin: "12px 0",
                                            padding: "14px 16px",
                                            borderRadius: 16,
                                            background: "rgba(15, 23, 42, 0.92)",
                                            color: "#e2e8f0",
                                            overflowX: "auto",
                                            fontSize: 13,
                                            lineHeight: 1.5,
                                        }}>
                                            {children}
                                        </pre>
                                    ),
                                    code: (props) => (props as { inline?: boolean; children?: React.ReactNode }).inline
                                        ? <code style={{
                                            background: isLocal ? "rgba(255,255,255,0.18)" : "rgba(15,23,42,0.08)",
                                            padding: "2px 6px",
                                            borderRadius: 8,
                                            fontSize: "0.92em",
                                        }}>{props.children}</code>
                                        : <code>{props.children}</code>,
                                }}
                                remarkPlugins={[remarkGfm]}
                            >
                                {formatMessage(message.message)}
                            </Markdown>
                        )}
                    </div>
                </div>
            );
        }
        return components;
    } catch (e) {
        console.error(e);
        return [];
    }
}

const EmptyState = ({ mode }: { mode: "default" | "webview" }) => {
    return (
        <div style={{
            minHeight: mode === "webview" ? "40vh" : "240px",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "24px 18px",
        }}>
            <div style={{
                maxWidth: 460,
                borderRadius: 28,
                padding: "24px 26px",
                background: "linear-gradient(135deg, rgba(255,255,255,0.96), rgba(226,232,240,0.92))",
                border: "1px solid rgba(148,163,184,0.18)",
                boxShadow: "0 24px 60px rgba(15, 23, 42, 0.10)",
            }}>
                <div style={{
                    color: "#0f172a",
                    fontSize: 22,
                    fontWeight: 700,
                    marginBottom: 8,
                    letterSpacing: "-0.03em",
                }}>
                    Workforce is ready.
                </div>
                <div style={{
                    color: "#475569",
                    fontSize: 14,
                    lineHeight: 1.6,
                }}>
                    Start with a clear request, paste in code, or ask for a step-by-step plan. The shared chat surface is now designed to feel more like a real AI workspace than a bare message log.
                </div>
            </div>
        </div>
    );
};

const StreamingPill = () => (
    <span style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        padding: "4px 8px",
        borderRadius: 999,
        background: "rgba(15, 118, 110, 0.1)",
        color: "#0f766e",
        fontSize: 10,
        fontWeight: 700,
    }}>
        <span className="loading-ellipsis">Streaming</span>
    </span>
);

const renderLink = ({ node, ...props }) => {
    if (props.href.startsWith("http")) {
        return <a {...props} target="_blank" rel="noreferrer" onClick={(e) => {
            if (props.href.includes("response_type=code")) {
                e.preventDefault();
                const width = 360;
                const height = 760;
                const top = e.clientY - (height / 2);
                const left = e.clientX - (width / 2);

                const authPopup = window.open(props.href, 'popup', `width=${width},height=${height},top=${top}, left=${left}`);
                authPopup?.focus();

                const bc = new BroadcastChannel('auth');
                const listener = (event: MessageEvent) => {
                    if (event.data === 'auth') {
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
        }} style={{
            color: "#0f766e",
            fontWeight: 700,
            textDecoration: "none",
            borderBottom: "1px solid rgba(15, 118, 110, 0.25)",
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

function formatMessage(message?: string): string {
    if (!message) {
        return "";
    }
    let replaced = message.replace(/(\d+\.\s)/g, "\n\n$1");
    replaced = replaced.replace(/(vscode:\/\/)([^?]*)([^\s]*)/g, "[$1$2$3]($1$2$3)");
    replaced = replaced.replace(/^\s+|\s+$/g, "");
    return replaced;
}

function formatTimestamp(timestamp: number): string {
    return new Date(timestamp).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
    });
}
