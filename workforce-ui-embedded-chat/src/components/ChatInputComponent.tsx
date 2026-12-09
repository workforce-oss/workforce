import { PaperAirplaneIcon } from "@heroicons/react/24/solid";
import { CSSProperties, useRef, useState } from "react";

export const ChatInputComponent = (props: {
    style?: CSSProperties,
    height?: string,
    width?: string,
    borderRadius?: number,
    mode: "default" | "webview",
    placeholder?: string,
    disabled?: boolean,
    onMessageInput: (message: string) => void
}) => {
    const {
        onMessageInput,
        style,
        width = "100%",
        height = "56px",
        mode,
        borderRadius = 18,
        placeholder,
        disabled
    } = props;

    const [message, setMessage] = useState("");
    const textAreaRef = useRef<HTMLTextAreaElement>(null);

    const resetHeight = () => {
        const element = textAreaRef.current;
        if (!element) {
            return;
        }
        element.style.height = "0px";
        const nextHeight = Math.min(Math.max(element.scrollHeight, parseInt(height, 10) || 56), mode === "webview" ? 220 : 180);
        element.style.height = `${nextHeight}px`;
    };

    const sendMessage = () => {
        const trimmed = message.trim();
        if (!trimmed || disabled) {
            return;
        }
        onMessageInput(trimmed);
        setMessage("");
        requestAnimationFrame(() => {
            if (textAreaRef.current) {
                textAreaRef.current.style.height = height;
            }
        });
    };

    return (
        <div
            style={{
                display: "flex",
                alignItems: "flex-end",
                gap: 12,
                padding: mode === "webview" ? "12px 14px" : "12px",
                borderRadius,
                border: "1px solid rgba(148, 163, 184, 0.22)",
                background: "linear-gradient(180deg, rgba(255,255,255,0.96), rgba(244,247,251,0.88))",
                boxShadow: "0 18px 48px rgba(15, 23, 42, 0.18)",
                backdropFilter: "blur(16px)",
                ...style,
            }}
        >
            <textarea
                ref={textAreaRef}
                style={{
                    fontFamily: "'IBM Plex Sans', 'Segoe UI', sans-serif",
                    width,
                    minHeight: height,
                    maxHeight: mode === "webview" ? "220px" : "180px",
                    border: "none",
                    margin: 0,
                    outline: "none",
                    borderRadius: borderRadius - 6,
                    padding: "12px 14px",
                    fontSize: mode === "default" ? 15 : 14,
                    lineHeight: 1.45,
                    resize: "none",
                    color: "#0f172a",
                    backgroundColor: "rgba(255, 255, 255, 0.72)",
                    boxShadow: "inset 0 0 0 1px rgba(148, 163, 184, 0.18)",
                }}
                disabled={disabled}
                placeholder={placeholder ?? "Message Workforce"}
                value={message}
                onChange={(e) => {
                    setMessage(e.target.value);
                    requestAnimationFrame(resetHeight);
                }}
                onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        sendMessage();
                    }
                }}
            />
            <button
                type="button"
                disabled={disabled || message.trim().length === 0}
                onClick={sendMessage}
                style={{
                    flexShrink: 0,
                    width: 44,
                    height: 44,
                    borderRadius: 14,
                    border: "none",
                    cursor: disabled || message.trim().length === 0 ? "not-allowed" : "pointer",
                    background: disabled || message.trim().length === 0
                        ? "linear-gradient(135deg, rgba(148,163,184,0.5), rgba(148,163,184,0.7))"
                        : "linear-gradient(135deg, #0f766e, #1d4ed8)",
                    color: "white",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    boxShadow: disabled || message.trim().length === 0
                        ? "none"
                        : "0 12px 24px rgba(29, 78, 216, 0.28)",
                    transition: "transform 120ms ease, box-shadow 120ms ease",
                }}
            >
                <PaperAirplaneIcon style={{ width: 18, height: 18 }} />
            </button>
        </div>
    );
}
