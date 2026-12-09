import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { NativeChatSocketAPI, TaskExecutionAPI, TaskExecutionWatchAPI, WorkforceAPIClient } from "workforce-api-client";
import { Auth, AuthSession, ChatBoxMessage, ChatBoxState, TaskExecutionDataState, ToolState, chatStore, taskExecutionDataStore, toolStore, uuidv4 } from "workforce-ui-core";
import { shallow } from "zustand/shallow";
import { ChannelTree, type WorkspaceChannel } from "./components/task/ChannelTree";
import { Conversation } from "./components/inbox/Inbox";
import { call } from "./components/inbox/api";
import type { InboxItem, ToolCall } from "workforce-core/model";
import { ChatComponent } from "./components/chat/ChatComponent";
import { TaskExecutionListComponent } from "./components/task/TaskExecutionListComponent";
import { ToolOutputComponent } from "./components/tool/ToolOutputComponent";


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
}

const taskExecutionSelector = (state: TaskExecutionDataState) => {
    return {
        taskExecutions: state.taskExecutions,
        selectedTaskExecutionId: state.selectedTaskExecutionId,
        addTaskExecutions: state.addTaskExecutions,
        updateTaskExecution: state.updateTaskExecution,
        selectTaskExecutionData: state.selectTaskExecutionData
    };
}

const sessionId = new URLSearchParams(window.location.search).get("threadId") || uuidv4();
const workforceUrl = new URL(process.env.REACT_APP_WORKFORCE_API_URL || (process.env.NODE_ENV === "development" ? "http://localhost:8084/workforce-api" : "/workforce-api"), window.location.origin).origin;
const workforceSocketUrl = workforceUrl.replace(/^http/, "ws");
const workforceAuthUrl = process.env.REACT_APP_WORKFORCE_AUTH_URL || workforceUrl + "/insecure";

const App = ({ orgId, channelId, channelName, canReadInbox, channels, channel }: { channels: WorkspaceChannel[]; channel?: WorkspaceChannel; orgId: string; channelId: string; channelName: string; canReadInbox: boolean }) => {

    const { addMessage, selectSession, selectedMessages } = chatStore(chatBoxSelector, shallow);
    const { addToolCalls, selectToolSession } = toolStore(toolStateSelector, shallow);
    const { selectedTaskExecutionId, addTaskExecutions, selectTaskExecutionData, updateTaskExecution } = taskExecutionDataStore(taskExecutionSelector, shallow);
    const [authSession, setAuthSession] = useState<{
        session: AuthSession | undefined,
        userId: string
    } | undefined>(undefined);

    const nativeChat = !channel || channel.active && channel.type === "native-channel";
    const [history, setHistory] = useState<ChatBoxMessage[]>([]);
    const [historyError, setHistoryError] = useState("");
    useEffect(() => {
        if (!canReadInbox || !nativeChat || !new URLSearchParams(location.search).get("threadId")) return;
        const ctrl = new AbortController();
        async function load() {
            const items: InboxItem[] = [];
            const query = new URLSearchParams({threadId: sessionId});
            for (;;) {
                const page = await call<{items: InboxItem[]; before?: string}>(`/orgs/${orgId}/inbox/channels/${channelId}/messages?` + query, {signal: ctrl.signal});
                items.unshift(...page.items);
                if (!page.before) break;
                query.set("before", page.before);
            }
            if (!ctrl.signal.aborted) setHistory(items.filter(item => item.text && !item.state).map(item => ({
                messageId: item.stream?.key.split("/").pop() || item.id, sessionId, message: item.text,
                timestamp: Date.parse(item.timestamp), senderId: item.sender, senderName: /^[a-f0-9-]{36}$/i.test(item.sender) ? "Worker" : item.sender,
                final: item.stream?.final ?? true
            })));
        }
        load().catch(e => { if (!ctrl.signal.aborted) setHistoryError(e.message); });
        return () => ctrl.abort();
    }, [canReadInbox, nativeChat, channelId, orgId]);
    const visibleMessages = useMemo(() => {
        const liveIds = new Set(selectedMessages.map(m => m.messageId));
        return [...history.filter(m => !liveIds.has(m.messageId)), ...selectedMessages];
    }, [history, selectedMessages]);
    const codingOutput = useCallback((card: string) => ({name: "Coding task", type: "workforce-card",
        directUrl: "/excelsior/?" + new URLSearchParams({orgId, channelId, card})}), [orgId, channelId]);
    const [output, setOutput] = useState<ToolCall["humanState"]>(() => {
        const query = new URLSearchParams(location.search);
        if (query.get("card")) return codingOutput(query.get("card")!);
        if (channel?.toolOutput && query.get("tool") === "workflows") return {...channel.toolOutput, directUrl: location.href};
    });
    const [outputEvent, setOutputEvent] = useState("");
    const [toolOutputHidden, setToolOutputHidden] = useState(!output);
    const discovered = useRef<string>();
    const panelPinned = useRef(!!output);
    const discoverCoding = useCallback((id: string) => {
        if (discovered.current === id) return;
        discovered.current = id;
        if (!panelPinned.current) { setOutput(codingOutput(id)); setToolOutputHidden(false); }
    }, [codingOutput]);
    function openCoding(id: string) {
        panelPinned.current = true;
        setOutput(codingOutput(id));
        setToolOutputHidden(false);
    }
    const [chatSocketApi, setChatSocketAPI] = useState<NativeChatSocketAPI | undefined>(undefined);
    const [taskExecutionApi, setTaskExecutionAPI] = useState<TaskExecutionAPI | undefined>(undefined);
    const [taskExecutionSocketAPI, setTaskExecutionSocketAPI] = useState<TaskExecutionWatchAPI | undefined>(undefined);
    const [apiVersion, setApiVersion] = useState<number | undefined>(undefined);

    const authActive = useRef<boolean>(false);

    const clean = visibleMessages.length === 0;
    const cleanHeaderClasses = clean ? "hidden" : "opacity-100 w-full border-b-0.5 border-border-100 z-10";

    useEffect(() => {
        if (!authSession?.userId) {
            return;
        }

        const unauthorizedCallBack = () => {
            Auth.refreshToken().then(() => {
                Auth.session().then((newSession) => {
                    WorkforceAPIClient.setAccessToken(newSession.auth.accessToken);
                    setAuthSession({ session: newSession, userId: Auth.getUserId() });
                }).catch(() => {
                    console.error("Error refreshing token");
                }).catch(() => {
                    console.error("Error refreshing token");
                });
            }).catch(() => {
                console.error("Error refreshing token");
            });
        };

        WorkforceAPIClient.init({
            accessToken: authSession.session?.auth.accessToken,
            basePath: `/workforce-api`,
            baseUrl: `${workforceUrl}`,
            baseSocketUrl: `${workforceSocketUrl}`,
            unauthorizedCallBack
        })

        setApiVersion(apiVersion ? apiVersion + 1 : 1);

    }, [authSession]);

    useEffect(() => {
        if (!apiVersion) return;
        const taskExecutionAPI = WorkforceAPIClient.TaskExecutionAPI;
        setTaskExecutionAPI(taskExecutionAPI);
        return () => {
            console.log("Closing Task Execution API");
        }
    }, [apiVersion]);

    useEffect(() => {
        if (!nativeChat || !authSession?.userId || !apiVersion) {
            return;
        }
        const socketApi = WorkforceAPIClient.NativeChatSocketAPI(`${orgId}/${channelId}/chat`);
        setChatSocketAPI(socketApi);
        return () => {
            console.log("Closing Chat Socket API");
            socketApi.close();
        }
    }, [apiVersion, nativeChat, orgId, channelId]);


    useEffect(() => {
        if (!authSession?.userId || !chatSocketApi || !apiVersion) {
            return;
        }
        const registerSocket = (newSenderId: string) => {
            chatSocketApi.setChatMessageCallback((message) => {
                const chatBoxMessage: ChatBoxMessage = {
                    final: message.final_part,
                    message: message.text,
                    senderId: message.senderId,
                    sessionId: sessionId,
                    timestamp: message.timestamp,
                    messageId: message.messageId,
                    senderName: message.displayName,
                    taskExecutionId: message.taskExecutionId,
                };

                addMessage(chatBoxMessage);
                if (message.toolCalls && message.toolCalls.length > 0) {
                    console.log(`received tool calls: ${JSON.stringify(message.toolCalls)}`);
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
                        }
                    }), true);
                    if (message.toolCalls.length > 0) {
                        selectToolSession(message.toolCalls[0].sessionId);
                    }
                    const visible = [...message.toolCalls].reverse().find(call => call.humanState?.type)?.humanState;
                    if (!panelPinned.current && visible) {
                        setOutput(visible);
                        setOutputEvent(message.messageId);
                        setToolOutputHidden(false);
                    }
                }
                selectSession(sessionId);
                if (message.taskExecutionId) selectTaskExecutionData(message.taskExecutionId);
            });
            chatSocketApi.sendChatMessage({
                messageId: uuidv4(),
                senderId: newSenderId,
                text: '',
                threadId: sessionId,
                timestamp: Date.now(),
                command: 'join',
            });
        }

        registerSocket(authSession.userId);

        return () => {
        }

    }, [chatSocketApi]);

    useEffect(() => {
        if (!authSession?.userId || !apiVersion) {
            return;
        }
        const taskExecutionWatchAPI = WorkforceAPIClient.TaskExecutionWatchAPI("watch/task-executions")
        setTaskExecutionSocketAPI(taskExecutionWatchAPI);
        return () => {
            console.log("Closing Task Execution Watch API");
            taskExecutionWatchAPI.close();
        }
    }, [apiVersion]);

    useEffect(() => {
        if (!authSession?.userId || !taskExecutionSocketAPI || !apiVersion) {
            return;
        }

        taskExecutionSocketAPI.setTaskExecutionWatchCallback((taskExecution) => {
            console.log("Task Execution Watch: ", taskExecution);
            updateTaskExecution(taskExecution);
            console.log("Task Execution Updated: ", taskExecution);
        });

        return () => {
        }

    }, [taskExecutionSocketAPI]);



    useEffect(() => {
        if (!authSession?.userId || !taskExecutionApi || !apiVersion) {
            return;
        }
        taskExecutionApi.list({ orgId, queryParams: {userId: authSession.userId }}).then((response) => {
            addTaskExecutions(response);
        }).catch((error) => {
            console.error(error);
        });

        return () => {

        }
    }, [taskExecutionApi, authSession]);



    useEffect(() => {
        if (authActive.current) {
            return;
        }
        Auth.init(`${workforceAuthUrl}`, "workforce-ui");
        Auth.session().then((session) => {
            const userId = Auth.getUserId();
            setAuthSession({ session, userId });
            authActive.current = false;
        }).catch((err) => {
            authActive.current = false;
            console.error(err);
        });

        authActive.current = true;

        return () => {
        }
    }, []);

    return (
        <div className="flex flex-col h-[100dvh] overflow-hidden w-full text-text-100">
            <nav className="flex flex-wrap shrink-0 items-center gap-4 px-4 py-2 border-b border-border-100 bg-bg-100 text-sm">
                <a className="font-excelsior italic text-2xl" href="?">Excelsior</a>
                <span className="flex-1 truncate">{channelName}</span>
                <a href={"?" + new URLSearchParams({view: "coding", orgId, channelId, ...(channel && {flowId:channel.flowId}), ...(new URLSearchParams(location.search).has("threadId") && {threadId:sessionId})}) + "#defaults"}>Agent settings</a>
                {canReadInbox && <a href={`?view=build&orgId=${orgId}`}>Workflow builder</a>}
                <a href={`?view=coding&orgId=${orgId}`}>Coding sessions</a>
            </nav>
            <div className="min-h-0 w-full min-w-0 flex-1">
                <div className="flex h-full w-full flex-col overflow-hidden">
                    <div className={`sticky top-0 flex h-14 items-center gap-3 bg-bg-100 transition-[margin,height,width] ease-in-out duration-1000 ${cleanHeaderClasses}`}>
                        <h1 className="text-4xl lg:text-6xl mx-auto  italic font-excelsior ">Excelsior</h1>
                    </div>
                    {authSession?.userId ?
                        <div id="main-content" className="relative flex min-h-0 w-full flex-1 flex-col overflow-hidden lg:flex-row">
                            {canReadInbox ? <ChannelTree channels={channels} orgId={orgId} selectedChannel={channelId} sessionId={sessionId} onDiscoverCoding={discoverCoding} onOpenCoding={openCoding} /> : <TaskExecutionListComponent
                                canReadInbox={canReadInbox} onOpenCoding={openCoding} selectedTaskExecutionId={selectedTaskExecutionId} orgId={orgId} channelId={channelId}
                            />}

                            {!nativeChat && channel ? <div className="workforce-inbox workspace-conversation"><Conversation orgId={orgId} channel={channel} threadId={new URLSearchParams(location.search).get("threadId") || undefined} /></div> :
                            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                                {historyError && <p role="alert">{historyError}</p>}
                                {authSession?.userId && chatSocketApi && <ChatComponent
                                    localSenderId={authSession?.userId}
                                    messages={visibleMessages}
                                    placeholder={channel?.management ? "Describe a workflow to build or manage…" : undefined}
                                    onMessageInput={(message) => {
                                        try {
                                            panelPinned.current = false;
                                            const messageId = uuidv4();
                                            const timestamp = Date.now();
                                            chatSocketApi.sendChatMessage({
                                                senderId: authSession?.userId,
                                                messageId: messageId,
                                                text: message,
                                                threadId: sessionId,
                                                timestamp: timestamp,
                                            });
                                            const url = new URL(location.href);
                                            url.searchParams.set("orgId", orgId);
                                            url.searchParams.set("channelId", channelId);
                                            url.searchParams.set("threadId", sessionId);
                                            window.history.replaceState({}, "", url);
                                            addMessage({
                                                final: true,
                                                message,
                                                senderId: authSession?.userId,
                                                sessionId,
                                                timestamp: timestamp,
                                                messageId
                                            });
                                        } catch (error) {
                                            console.error(error);
                                        }
                                    }}
                                    sessionId={sessionId}
                                />
                                }
                            </div>}
                            {nativeChat && chatSocketApi && <ToolOutputComponent
                                hidden={toolOutputHidden}
                                orgId={orgId} output={output ?? channel?.toolOutput} outputEvent={outputEvent}
                                onToggle={() => setToolOutputHidden(hidden => !hidden)}
                                chatSocketApi={chatSocketApi}
                            />}
                        </div>
                        :
                        <div className="flex flex-col items-center justify-center h-full">
                            <div className="flex flex-col items-center gap-4">
                                <h1 className="text-2xl">Loading...</h1>
                            </div>
                        </div>
                    }

                </div>
            </div>

        </div>
    );

}

export default App;
