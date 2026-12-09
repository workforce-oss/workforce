import { useRef, useState } from "react";
import { ChatInputComponent } from "./ChatInputComponent";
import { ChatOutputComponent } from "./ChatOutputComponent";
import {
    ArrowDownIcon,
    ArrowUpIcon,
    CubeTransparentIcon,
    MicrophoneIcon,
    SpeakerWaveIcon,
    SpeakerXMarkIcon,
    SparklesIcon
} from "@heroicons/react/24/outline";
import { ChatBoxMessage } from "workforce-ui-core";
import { OpenAIVoiceInterface } from "workforce-ui-openai-webrtc";
import { AudioVisualizationAvatar } from "./avatar/AudioVisualizationAvatar";
import { SubmitFormHandler } from "./ChatFormMessageComponent";

export interface ChatBoxProps {
    sessionId: string;
    onMessageInput: (message: string) => void
    onSubmitForm?: SubmitFormHandler;
    messages: ChatBoxMessage[];
    localSenderId: string;
    voiceService?: OpenAIVoiceInterface;
    voiceEnabled?: boolean;
    draggingEnabled?: boolean;
    mode?: ChatBoxMode;
    title?: string;
    subtitle?: string;
    statusLabel?: string;
}

export type ChatBoxMode = "default" | "webview";


export const ChatBoxComponent = (props: ChatBoxProps) => {
    const {
        mode = "default",
        sessionId,
        messages,
        onMessageInput,
        onSubmitForm,
        localSenderId,
        voiceService,
        voiceEnabled,
        draggingEnabled,
        title,
        subtitle,
        statusLabel
    } = props;

    const [speechEnabled, setSpeechEnabled] = useState(true);
    const [microphoneEnabled, setMicrophoneEnabled] = useState(true);
    const [expanded, setExpanded] = useState(mode === "webview");
    const [mousePressed, setMousePressed] = useState(false);

    const ref = useRef<HTMLDivElement>(null);

    const chatBoxHeight = expanded ? 700 : 180;
    const voiceOffset = voiceEnabled ? 128 : 0;
    const chatBoxWidth = (expanded ? 760 : 96) + voiceOffset;

    const minLeft = -108 + voiceOffset;
    const maxX = window.innerWidth - chatBoxWidth - 20;
    const maxY = window.innerHeight - chatBoxHeight - 24;
    const [position, setPosition] = useState({ x: maxX, y: maxY });

    const leftOffset = `clamp(${minLeft}px, ${position.x}px, ${maxX}px)`;
    const topOffset = `clamp(20px, ${position.y}px, ${maxY}px)`;

    const shellTitle = title ?? "Workforce";
    const shellSubtitle = subtitle ?? `Thread ${sessionId.slice(0, 8)}`;
    const shellStatus = statusLabel ?? "Ready";

    if (mode === "webview") {
        return (
            <div style={{
                fontFamily: "'IBM Plex Sans', 'Segoe UI', sans-serif",
                minHeight: "100vh",
                background: "radial-gradient(circle at top left, rgba(29,78,216,0.12), transparent 34%), radial-gradient(circle at top right, rgba(15,118,110,0.12), transparent 30%), linear-gradient(180deg, #f8fafc 0%, #eef2ff 100%)",
                color: "#0f172a",
                padding: "14px 14px 18px",
                boxSizing: "border-box",
            }}>
                <ChatShellHeader
                    title={shellTitle}
                    subtitle={shellSubtitle}
                    statusLabel={shellStatus}
                    messageCount={messages.length}
                />
                <ChatOutputComponent
                    messages={messages}
                    localSenderId={localSenderId}
                    innerWidth={"calc(100vw - 28px)"}
                    innerHeight={"calc(100vh - 176px)"}
                    mode="webview"
                    onSubmitForm={onSubmitForm}
                />
                <div style={{
                    position: "fixed",
                    bottom: 14,
                    left: 14,
                    right: 14,
                    zIndex: 2147483647,
                }}>
                    <ChatInputComponent
                        mode="webview"
                        placeholder="Ask Workforce to inspect, edit, explain, or plan"
                        onMessageInput={onMessageInput}
                    />
                </div>
            </div>
        );
    }

    return (
        <div
            style={{
                fontFamily: "'IBM Plex Sans', 'Segoe UI', sans-serif",
            }}
            onMouseUp={() => {
                setMousePressed(false);
            }}
            onMouseMove={
                mousePressed
                    ? (e) => {
                        setPosition({
                            x: clamp(minLeft, position.x + e.movementX, maxX),
                            y: clamp(20, position.y + e.movementY, maxY)
                        });
                    }
                    : undefined
            }
            onMouseLeave={() => {
                setMousePressed(false);
            }}
        >
            <div
                style={{
                    position: "fixed",
                    top: 0,
                    left: 0,
                    width: "100vw",
                    height: "100vh",
                    background: "rgba(255, 255, 255, 0)",
                    pointerEvents: mousePressed ? "auto" : "none",
                }}
            />
            <div
                ref={ref}
                draggable={false}
                style={{
                    width: chatBoxWidth,
                    height: chatBoxHeight,
                    position: "fixed",
                    top: topOffset,
                    left: leftOffset,
                    zIndex: 2147483647,
                }}
            >
                {draggingEnabled &&
                    <FloatingIconButton
                        top={0}
                        left={voiceOffset}
                        cursor={mousePressed ? "grabbing" : "grab"}
                        onMouseDown={() => setMousePressed(true)}
                    >
                        <CubeTransparentIcon />
                    </FloatingIconButton>
                }
                <FloatingIconButton
                    top={draggingEnabled ? 42 : 0}
                    left={voiceOffset}
                    onClick={() => setExpanded(!expanded)}
                >
                    {expanded ? <ArrowUpIcon /> : <ArrowDownIcon />}
                </FloatingIconButton>
                {voiceEnabled && (
                    <FloatingIconButton
                        top={130}
                        left={voiceOffset}
                        color={microphoneEnabled ? "linear-gradient(135deg, #059669, #10b981)" : "linear-gradient(135deg, #dc2626, #f97316)"}
                        onClick={() => {
                            if (microphoneEnabled) {
                                voiceService?.muteMicrophone();
                            } else {
                                voiceService?.unMuteMicrophone();
                            }
                            setMicrophoneEnabled(!microphoneEnabled);
                        }}
                    >
                        <MicrophoneIcon />
                    </FloatingIconButton>
                )}
                {voiceEnabled &&
                    <FloatingIconButton
                        top={86}
                        left={voiceOffset}
                        color={speechEnabled ? "linear-gradient(135deg, #0f766e, #1d4ed8)" : "linear-gradient(135deg, #475569, #64748b)"}
                        onClick={() => {
                            if (speechEnabled) {
                                voiceService?.muteOutput();
                            } else {
                                voiceService?.unMuteOutput();
                            }
                            setSpeechEnabled(!speechEnabled);
                        }}
                    >
                        {speechEnabled ? <SpeakerWaveIcon /> : <SpeakerXMarkIcon />}
                    </FloatingIconButton>
                }

                {voiceEnabled &&
                    <AudioVisualizationAvatar width={116} height={160} stream={voiceService?.outputStream} />
                }

                <div style={{
                    position: "absolute",
                    top: 0,
                    left: voiceOffset + 44,
                    width: chatBoxWidth - 88,
                    height: expanded ? chatBoxHeight : 0,
                    opacity: expanded ? 1 : 0,
                    transition: "opacity 180ms ease",
                    pointerEvents: expanded ? "auto" : "none",
                }}>
                    <div style={{
                        height: "100%",
                        borderRadius: 32,
                        background: "linear-gradient(180deg, rgba(255,255,255,0.9), rgba(241,245,249,0.82))",
                        border: "1px solid rgba(148,163,184,0.18)",
                        boxShadow: "0 30px 80px rgba(15, 23, 42, 0.20)",
                        backdropFilter: "blur(18px)",
                        overflow: "hidden",
                    }}>
                        <ChatShellHeader
                            title={shellTitle}
                            subtitle={shellSubtitle}
                            statusLabel={shellStatus}
                            messageCount={messages.length}
                            compact
                        />
                        <div style={{ padding: "0 14px 12px" }}>
                            <ChatOutputComponent
                                messages={messages}
                                localSenderId={localSenderId}
                                innerWidth={chatBoxWidth - 116}
                                innerHeight={chatBoxHeight - 170}
                                mode="default"
                                onSubmitForm={onSubmitForm}
                            />
                        </div>
                        <div style={{ padding: "0 14px 14px" }}>
                            <ChatInputComponent
                                mode="default"
                                placeholder="Describe what you want Workforce to do"
                                onMessageInput={onMessageInput}
                            />
                        </div>
                    </div>
                </div>
                {!expanded && (
                    <button
                        type="button"
                        onClick={() => setExpanded(true)}
                        style={{
                            position: "absolute",
                            top: draggingEnabled ? 42 : 0,
                            left: voiceOffset + 44,
                            width: 172,
                            height: 54,
                            display: "flex",
                            alignItems: "center",
                            gap: 10,
                            borderRadius: 20,
                            padding: "0 16px",
                            border: "1px solid rgba(148,163,184,0.18)",
                            background: "linear-gradient(135deg, rgba(15,118,110,0.98), rgba(29,78,216,0.95))",
                            boxShadow: "0 24px 48px rgba(29, 78, 216, 0.26)",
                            color: "white",
                            cursor: "pointer",
                        }}
                    >
                        <SparklesIcon style={{ width: 20, height: 20 }} />
                        <div style={{ textAlign: "left" }}>
                            <div style={{ fontWeight: 700, fontSize: 14 }}>Open Workforce</div>
                            <div style={{ fontSize: 11, opacity: 0.88 }}>{shellStatus}</div>
                        </div>
                    </button>
                )}
            </div>
        </div>
    );
};

const ChatShellHeader = (props: {
    title: string;
    subtitle: string;
    statusLabel: string;
    messageCount: number;
    compact?: boolean;
}) => {
    const { title, subtitle, statusLabel, messageCount, compact } = props;
    return (
        <div style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: compact ? "center" : "flex-start",
            gap: 16,
            padding: compact ? "16px 18px 12px" : "8px 4px 16px",
        }}>
            <div>
                <div style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "6px 10px",
                    borderRadius: 999,
                    background: "rgba(255,255,255,0.64)",
                    color: "#0f766e",
                    fontSize: 11,
                    fontWeight: 700,
                    letterSpacing: "0.08em",
                    textTransform: "uppercase",
                    marginBottom: 10,
                }}>
                    <span style={{
                        width: 8,
                        height: 8,
                        borderRadius: 999,
                        background: "linear-gradient(135deg, #0f766e, #1d4ed8)",
                        boxShadow: "0 0 0 4px rgba(15,118,110,0.12)",
                    }} />
                    {statusLabel}
                </div>
                <div style={{
                    fontSize: compact ? 24 : 30,
                    fontWeight: 800,
                    color: "#0f172a",
                    letterSpacing: "-0.04em",
                }}>
                    {title}
                </div>
                <div style={{
                    color: "#64748b",
                    fontSize: 13,
                    marginTop: 4,
                }}>
                    {subtitle}
                </div>
            </div>
            <div style={{
                flexShrink: 0,
                borderRadius: 18,
                padding: "10px 12px",
                background: "rgba(255,255,255,0.66)",
                border: "1px solid rgba(148,163,184,0.18)",
                textAlign: "right",
                color: "#334155",
                minWidth: 86,
            }}>
                <div style={{ fontSize: 22, fontWeight: 800, lineHeight: 1 }}>{messageCount}</div>
                <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.08em", marginTop: 4 }}>Messages</div>
            </div>
        </div>
    );
};

const FloatingIconButton = (props: {
    top: number;
    left: number;
    cursor?: string;
    color?: string;
    onClick?: () => void;
    onMouseDown?: () => void;
    children: JSX.Element;
}) => {
    const { top, left, cursor, color, onClick, onMouseDown, children } = props;
    return (
        <button
            type="button"
            style={{
                position: "absolute",
                top,
                left,
                width: "34px",
                height: "34px",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: cursor ?? "pointer",
                borderRadius: 14,
                padding: 6,
                backdropFilter: "blur(12px)",
                background: color ?? "linear-gradient(135deg, rgba(255,255,255,0.88), rgba(226,232,240,0.84))",
                color: "light-dark(#0f172a, #dcdcdc)",
                border: "1px solid rgba(148,163,184,0.18)",
                boxShadow: "0 16px 36px rgba(15, 23, 42, 0.18)",
            }}
            onClick={onClick}
            onMouseDown={onMouseDown}
        >
            {children}
        </button>
    );
};

function clamp(min: number, num: number, max: number) {
    return num <= min
        ? min
        : num >= max
            ? max
            : num;
}
