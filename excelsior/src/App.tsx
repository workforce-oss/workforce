import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { NativeChatSocketAPI, TaskExecutionWatchAPI, WorkforceAPIClient } from "workforce-api-client";
import type { Form, InboxMessage, ToolCall } from "workforce-core/model";
import { ChatBoxMessage, ChatBoxState, FORM_HUMAN_STATE_TYPE, TaskExecutionDataState, ToolState, chatStore, isFormEvent, taskExecutionDataStore, toolStore, uuidv4 } from "workforce-ui-core";
import { shallow } from "zustand/shallow";
import { alertClass, navLinkClass } from "./components/_layout/classes";
import { TopBarComponent } from "./components/_layout/TopBar";
import { ChatComponent } from "./components/chat/ChatComponent";
import { ConversationComponent } from "./components/inbox/Inbox";
import { ChannelTreeComponent } from "./components/task/ChannelTree";
import { TaskExecutionListComponent } from "./components/task/TaskExecutionListComponent";
import { ToolOutputComponent } from "./components/tool/ToolOutputComponent";
import { workforceOutput } from "./components/tool/tools/workforceLink";
import { codingStore } from "./state/store.coding";
import { SessionState, sessionStore } from "./state/store.session";
import { workspaceStore } from "./state/store.workspace";

type HumanState = NonNullable<ToolCall["humanState"]>;

const chatBoxSelector = (state: ChatBoxState) => {
    return {
        selectedMessages: state.selectedMessages,
        addMessage: state.addMessage,
        selectSession: state.selectSession,
    };
};

const toolStateSelector = (state: ToolState) => {
    return {
        addToolCalls: state.addToolCalls,
        selectToolSession: state.selectToolSession,
    };
};

const taskExecutionSelector = (state: TaskExecutionDataState) => {
    return {
        selectedTaskExecutionId: state.selectedTaskExecutionId,
        addTaskExecutions: state.addTaskExecutions,
        updateTaskExecution: state.updateTaskExecution,
        selectTaskExecutionData: state.selectTaskExecutionData,
    };
};

const sessionSelector = (state: SessionState) => {
    return {
        userId: state.userId,
        apiVersion: state.apiVersion,
    };
};

const threadParam = new URLSearchParams(window.location.search).get("threadId");
const sessionId = threadParam ?? uuidv4();
const uuidPattern = /^[a-f0-9-]{36}$/i;

const toChatMessage = (message: InboxMessage): ChatBoxMessage => {
    return {
        messageId: message.id,
        sessionId,
        message: message.text,
        timestamp: message.timestamp,
        senderId: message.senderId,
        senderName: uuidPattern.test(message.senderId) ? "Worker" : message.senderId,
        final: true,
    };
};

// A form card in the inbox becomes a form tool call, so the chat shows it inline.
const toFormMessage = (message: InboxMessage, form: Form): ChatBoxMessage => {
    return {
        ...toChatMessage(message),
        message: "",
        toolCalls: [{
            name: "request_form",
            arguments: {},
            humanState: {
                type: FORM_HUMAN_STATE_TYPE,
                name: form.title,
                data: {
                    form: {
                        id: form.id,
                        title: form.title,
                        fields: form.fields,
                        status: form.status,
                        answers: form.answers,
                        secretFields: form.secretFields,
                    },
                },
            },
        }],
    };
};

const App = (props: {
    orgId: string,
    channelId: string,
    channelName: string,
    canReadInbox: boolean,
    initialOutput?: HumanState,
}) => {
    const { orgId, channelId, channelName, canReadInbox, initialOutput } = props;
    const { addMessage, selectSession, selectedMessages } = chatStore(chatBoxSelector, shallow);
    const { addToolCalls, selectToolSession } = toolStore(toolStateSelector, shallow);
    const { selectedTaskExecutionId, addTaskExecutions, updateTaskExecution, selectTaskExecutionData } = taskExecutionDataStore(taskExecutionSelector, shallow);
    const { userId, apiVersion } = sessionStore(sessionSelector, shallow);
    const channel = workspaceStore((state) => state.channels.find((c) => c.id === channelId));
    const loadRuns = codingStore((state) => state.loadRuns);

    const nativeChat = !channel || (channel.active && channel.type === "native-channel");
    const flowId = channel?.flowId;
    const [history, setHistory] = useState<ChatBoxMessage[]>([]);
    const [historyError, setHistoryError] = useState("");
    const [output, setOutput] = useState<HumanState | undefined>(initialOutput);
    const [outputEvent, setOutputEvent] = useState("");
    const [toolOutputHidden, setToolOutputHidden] = useState(!initialOutput);
    const [chatSocketApi, setChatSocketAPI] = useState<NativeChatSocketAPI | undefined>(undefined);
    const [taskExecutionSocketAPI, setTaskExecutionSocketAPI] = useState<TaskExecutionWatchAPI | undefined>(undefined);
    const discovered = useRef<string>();
    // A panel the user opened stays put until they send another message.
    const panelPinned = useRef(!!initialOutput);

    const defaultOutput = useMemo(() => {
        if (!channel?.management) {
            return undefined;
        }
        return workforceOutput("workforce-workflow", { orgId, flowId: channel.flowId, channelId });
    }, [channel?.management, channel?.flowId, orgId, channelId]);

    const codingOutput = useCallback((runId: string): HumanState => {
        return workforceOutput("workforce-coding-run", { orgId, flowId, channelId, runId });
    }, [orgId, flowId, channelId]);

    const discoverCoding = useCallback((runId: string) => {
        if (discovered.current === runId) {
            return;
        }
        discovered.current = runId;
        if (!panelPinned.current) {
            setOutput(codingOutput(runId));
            setToolOutputHidden(false);
        }
    }, [codingOutput]);

    const openCoding = (runId: string) => {
        panelPinned.current = true;
        setOutput(codingOutput(runId));
        setToolOutputHidden(false);
    };

    // Load the thread's earlier messages from the channel inbox.
    useEffect(() => {
        if (!canReadInbox || !nativeChat || !threadParam || !flowId || !apiVersion) {
            return;
        }
        let cancelled = false;
        const load = async () => {
            const messages: InboxMessage[] = [];
            let before: string | undefined;
            for (;;) {
                const queryParams: Record<string, string> = { threadId: sessionId };
                if (before) {
                    queryParams.before = before;
                }
                const page = await WorkforceAPIClient.InboxAPI.list({ orgId, flowId, channelId, queryParams });
                messages.unshift(...page);
                if (!page.length || page.length < 50) {
                    break;
                }
                before = page[0].id;
            }
            const loaded = await Promise.all(messages.map(async (message): Promise<ChatBoxMessage | undefined> => {
                if (message.card?.type === "form") {
                    const form = await WorkforceAPIClient.FormAPI.get(message.card.formId, { orgId }).catch((e: Error) => {
                        console.error(e);
                        return undefined;
                    });
                    return form ? toFormMessage(message, form) : undefined;
                }
                if (message.text && !message.card) {
                    return toChatMessage(message);
                }
                return undefined;
            }));
            if (!cancelled) {
                setHistory(loaded.filter((message): message is ChatBoxMessage => !!message));
            }
        };
        load().catch((e: Error) => {
            if (!cancelled) {
                setHistoryError(e.message);
            }
        });
        return () => {
            cancelled = true;
        };
    }, [canReadInbox, nativeChat, orgId, flowId, channelId, apiVersion]);

    const visibleMessages = useMemo(() => {
        const liveIds = new Set(selectedMessages.map((message) => message.messageId));
        return [...history.filter((message) => !liveIds.has(message.messageId)), ...selectedMessages];
    }, [history, selectedMessages]);

    useEffect(() => {
        if (!nativeChat || !userId || !apiVersion) {
            return;
        }
        const socketApi = WorkforceAPIClient.NativeChatSocketAPI(`${orgId}/${channelId}/chat`);
        setChatSocketAPI(socketApi);
        return () => {
            socketApi.close();
        };
    }, [apiVersion, nativeChat, orgId, channelId, userId]);

    useEffect(() => {
        if (!userId || !chatSocketApi) {
            return;
        }
        chatSocketApi.setChatMessageCallback((message) => {
            // Form events update the inline form; ChatComponent handles them.
            if (isFormEvent(message)) {
                return;
            }
            addMessage({
                final: message.final_part,
                message: message.text,
                senderId: message.senderId,
                sessionId: sessionId,
                timestamp: message.timestamp,
                messageId: message.messageId,
                senderName: message.displayName,
                taskExecutionId: message.taskExecutionId,
                toolCalls: message.toolCalls?.map((toolCall) => {
                    return {
                        name: toolCall.name,
                        arguments: toolCall.arguments,
                        humanState: toolCall.humanState,
                    };
                }),
            });
            if (message.toolCalls && message.toolCalls.length > 0) {
                addToolCalls(message.toolCalls.map((toolCall) => {
                    return {
                        name: toolCall.name,
                        call_id: toolCall.call_id,
                        arguments: toolCall.arguments,
                        sessionId: toolCall.sessionId,
                        toolType: toolCall.toolType,
                        humanState: toolCall.humanState,
                        result: toolCall.result,
                        toolRequestId: toolCall.toolRequestId,
                        image: toolCall.image,
                        timestamp: toolCall.timestamp ?? Date.now(),
                    };
                }), true);
                selectToolSession(message.toolCalls[0].sessionId);
                // Forms show inline in the conversation, so they don't open the panel.
                const visible = [...message.toolCalls].reverse().find((call) => {
                    return call.humanState?.type && call.humanState.type !== FORM_HUMAN_STATE_TYPE;
                })?.humanState;
                if (!panelPinned.current && visible) {
                    setOutput(visible);
                    setOutputEvent(message.messageId);
                    setToolOutputHidden(false);
                }
                if (canReadInbox) {
                    loadRuns(orgId, channelId).catch((e: Error) => console.error(e));
                }
            }
            selectSession(sessionId);
            if (message.taskExecutionId) {
                selectTaskExecutionData(message.taskExecutionId);
            }
        });
        chatSocketApi.sendChatMessage({
            messageId: uuidv4(),
            senderId: userId,
            text: "",
            threadId: sessionId,
            timestamp: Date.now(),
            command: "join",
        });
    }, [chatSocketApi]);

    useEffect(() => {
        if (!userId || !apiVersion) {
            return;
        }
        const taskExecutionWatchAPI = WorkforceAPIClient.TaskExecutionWatchAPI("watch/task-executions");
        setTaskExecutionSocketAPI(taskExecutionWatchAPI);
        return () => {
            taskExecutionWatchAPI.close();
        };
    }, [apiVersion, userId]);

    useEffect(() => {
        if (!taskExecutionSocketAPI) {
            return;
        }
        taskExecutionSocketAPI.setTaskExecutionWatchCallback((taskExecution) => {
            updateTaskExecution(taskExecution);
        });
    }, [taskExecutionSocketAPI]);

    useEffect(() => {
        if (!userId || !apiVersion) {
            return;
        }
        WorkforceAPIClient.TaskExecutionAPI.list({ orgId, queryParams: { userId } }).then((response) => {
            addTaskExecutions(response);
        }).catch((error) => {
            console.error(error);
        });
    }, [apiVersion, userId, orgId]);

    const sendMessage = (message: string) => {
        if (!chatSocketApi || !userId) {
            return;
        }
        panelPinned.current = false;
        const messageId = uuidv4();
        const timestamp = Date.now();
        chatSocketApi.sendChatMessage({
            messageId,
            senderId: userId,
            text: message,
            threadId: sessionId,
            timestamp,
        });
        const url = new URL(window.location.href);
        url.searchParams.set("orgId", orgId);
        url.searchParams.set("channelId", channelId);
        url.searchParams.set("threadId", sessionId);
        window.history.replaceState({}, "", url);
        addMessage({
            final: true,
            message,
            senderId: userId,
            sessionId,
            timestamp,
            messageId,
        });
    };

    // The coding page links back to this channel and thread.
    const codingQuery = new URLSearchParams({ view: "coding", orgId, channelId });
    if (flowId) {
        codingQuery.set("flowId", flowId);
    }
    if (threadParam) {
        codingQuery.set("threadId", sessionId);
    }

    return (
        <div className="flex h-[100dvh] w-full flex-col overflow-hidden bg-bg-100 text-text-100">
            <TopBarComponent title={channelName}>
                {canReadInbox && <a className={navLinkClass} href={`?view=workers&orgId=${orgId}`}>Workers</a>}
                <a className={navLinkClass} href={`?view=repositories&orgId=${orgId}`}>Repositories</a>
                <a className={navLinkClass} href={"?" + codingQuery.toString()}>Coding &amp; agent settings</a>
            </TopBarComponent>
            <div className="min-h-0 w-full min-w-0 flex-1">
                <div className="flex h-full w-full flex-col overflow-hidden">
                    {userId ? (
                        <div id="main-content" className="relative flex min-h-0 w-full flex-1 flex-col overflow-hidden lg:flex-row">
                            {canReadInbox ? (
                                <ChannelTreeComponent
                                    orgId={orgId}
                                    selectedChannel={channelId}
                                    sessionId={sessionId}
                                    onDiscoverCoding={discoverCoding}
                                    onOpenCoding={openCoding}
                                />
                            ) : (
                                <TaskExecutionListComponent
                                    canReadInbox={canReadInbox}
                                    onOpenCoding={openCoding}
                                    selectedTaskExecutionId={selectedTaskExecutionId ?? undefined}
                                    orgId={orgId}
                                    channelId={channelId}
                                />
                            )}
                            {!nativeChat && channel ? (
                                <ConversationComponent orgId={orgId} channel={channel} threadId={threadParam ?? undefined} />
                            ) : (
                                <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                                    {historyError && <p role="alert" className={alertClass + " mx-auto w-full max-w-3xl px-5 pt-3"}>{historyError}</p>}
                                    {chatSocketApi && (
                                        <ChatComponent
                                            localSenderId={userId}
                                            messages={visibleMessages}
                                            chatSocketApi={chatSocketApi}
                                            placeholder={channel?.management ? "Describe a workflow to build or manage…" : undefined}
                                            onMessageInput={(message) => {
                                                try {
                                                    sendMessage(message);
                                                } catch (e) {
                                                    console.error(e);
                                                }
                                            }}
                                            sessionId={sessionId}
                                        />
                                    )}
                                </div>
                            )}
                            {nativeChat && chatSocketApi && (
                                <ToolOutputComponent
                                    hidden={toolOutputHidden}
                                    orgId={orgId}
                                    output={output ?? defaultOutput}
                                    outputEvent={outputEvent}
                                    onToggle={() => setToolOutputHidden((hidden) => !hidden)}
                                    chatSocketApi={chatSocketApi}
                                />
                            )}
                        </div>
                    ) : (
                        <div className="flex h-full w-full items-center justify-center">
                            <p role="status" className="text-text-400">Signing in…</p>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default App;
