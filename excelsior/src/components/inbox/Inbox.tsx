import { useCallback, useEffect, useRef, useState } from "react";
import { WorkforceAPIClient } from "workforce-api-client";
import type { InboxMessage } from "workforce-core/model";
import { shallow } from "zustand/shallow";
import { SessionState, sessionStore } from "../../state/store.session";
import { inboxRoles, WorkspaceChannel, WorkspaceState, workspaceStore } from "../../state/store.workspace";
import { HiArrowPath } from "react-icons/hi2";
import { alertClass, buttonClass, iconButtonClass, inputClass, linkClass, mutedClass, navLinkClass, primaryButtonClass, sidebarClass, sidebarItemClass, sidebarTitleClass } from "../_layout/classes";
import { SignOutButtonComponent } from "../_layout/TopBar";
import { ToolOutputComponent } from "../tool/ToolOutputComponent";
import { workforceOutput } from "../tool/tools/workforceLink";
import { CardComponent } from "./Card";

const pageSize = 50;

const sessionSelector = (state: SessionState) => {
    return {
        userId: state.userId,
        error: state.error,
        signIn: state.signIn,
    };
};

const workspaceSelector = (state: WorkspaceState) => {
    return {
        orgs: state.orgs,
        flows: state.flows,
        channels: state.channels,
        loadOrgs: state.loadOrgs,
        loadFlows: state.loadFlows,
    };
};

const params = () => new URLSearchParams(window.location.search);

const byTime = (a: InboxMessage, b: InboxMessage): number => {
    return a.timestamp - b.timestamp || a.id.localeCompare(b.id);
};

const merge = (existing: InboxMessage[], incoming: InboxMessage[]): InboxMessage[] => {
    const messages = new Map(existing.map((message) => [message.id, message]));
    for (const message of incoming) {
        messages.set(message.id, message);
    }
    return [...messages.values()].sort(byTime);
};

const navigate = (orgId: string, channelId?: string): void => {
    const url = new URL(window.location.href);
    url.searchParams.set("orgId", orgId);
    if (channelId) {
        url.searchParams.set("channelId", channelId);
    } else {
        url.searchParams.delete("channelId");
    }
    window.history.replaceState({}, "", url);
};

const uuidPattern = /^[a-f0-9-]{36}$/i;

// Workers post under their id; people and remote senders post under a readable name.
const senderName = (senderId: string, userId?: string): string => {
    if (senderId === userId) {
        return "You";
    }
    if (uuidPattern.test(senderId)) {
        return "Worker";
    }
    return senderId;
};

const InboxMessageComponent = (props: {
    orgId: string,
    channel: WorkspaceChannel,
    message: InboxMessage,
    remote: boolean,
    historyBusy: boolean,
    onReply: (message: InboxMessage) => void,
    onLoadThreadHistory: (threadId: string) => void,
}) => {
    const { orgId, channel, message, remote, historyBusy } = props;
    const userId = sessionStore((state) => state.userId);
    const plain = !message.card;
    return (
        <article id={"entry-" + message.id} className="border-b border-border-100 py-3.5">
            <header className="flex flex-wrap items-baseline gap-2.5">
                <strong className="text-sm">{senderName(message.senderId, userId)}</strong>
                <time className={mutedClass} dateTime={new Date(message.timestamp).toISOString()}>
                    {new Date(message.timestamp).toLocaleString()}
                </time>
            </header>
            {message.card
                ? <CardComponent orgId={orgId} flowId={channel.flowId} message={message} />
                : <p className="mt-1 whitespace-pre-wrap">{message.text}</p>}
            <footer className="mt-1.5 flex flex-wrap items-center gap-1 text-xs">
                <small className={mutedClass + " mr-1"}>{message.status}</small>
                {plain && message.threadId && (
                    <button className={buttonClass + " px-2 py-1"} onClick={() => props.onReply(message)}>Reply in thread</button>
                )}
                {remote && plain && message.threadId && (
                    <button className={buttonClass + " px-2 py-1"} disabled={historyBusy} onClick={() => props.onLoadThreadHistory(message.threadId)}>
                        Load thread history
                    </button>
                )}
            </footer>
        </article>
    );
};

export const ConversationComponent = (props: { orgId: string, channel: WorkspaceChannel, threadId?: string }) => {
    const { orgId, channel, threadId } = props;
    const userId = sessionStore((state) => state.userId);
    const flows = workspaceStore((state) => state.flows);
    const [messages, setMessages] = useState<InboxMessage[]>([]);
    const [hasOlder, setHasOlder] = useState(false);
    const [draft, setDraft] = useState("");
    const [reply, setReply] = useState<InboxMessage>();
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [loading, setLoading] = useState(true);
    const [olderBusy, setOlderBusy] = useState(false);
    const [shareFlowId, setShareFlowId] = useState(channel.flowId);
    const [archive, setArchive] = useState<{ threadId?: string, next?: string, count: number }>();
    const [historyBusy, setHistoryBusy] = useState(false);
    const [showTool, setShowTool] = useState(false);
    // Reusing the id makes a retried send idempotent on the server.
    const requestId = useRef<string>();
    const timeline = useRef<HTMLDivElement>(null);
    const followBottom = useRef(true);
    const loadedLatest = useRef(false);
    const remote = channel.type === "slack-channel" || channel.type === "discord-channel";
    const sendThreadId = reply?.threadId ?? threadId;

    const options = useCallback((queryParams?: Record<string, string>) => {
        return {
            orgId,
            flowId: channel.flowId,
            channelId: channel.id,
            queryParams,
        };
    }, [orgId, channel.flowId, channel.id]);

    const refresh = useCallback(async () => {
        try {
            const page = await WorkforceAPIClient.InboxAPI.list(options(threadId ? { threadId } : undefined));
            if (!loadedLatest.current) {
                loadedLatest.current = true;
                setHasOlder(page.length >= pageSize);
            }
            setMessages((existing) => merge(existing, page));
            setError("");
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setLoading(false);
        }
    }, [options, threadId]);

    useEffect(() => {
        refresh().catch((e: Error) => console.error(e));
    }, [refresh]);

    useEffect(() => {
        if (followBottom.current && timeline.current) {
            timeline.current.scrollTop = timeline.current.scrollHeight;
        }
    }, [messages]);

    const loadOlder = async () => {
        const oldest = messages[0];
        if (!oldest) {
            return;
        }
        setOlderBusy(true);
        try {
            const queryParams: Record<string, string> = { before: oldest.id };
            if (threadId) {
                queryParams.threadId = threadId;
            }
            const page = await WorkforceAPIClient.InboxAPI.list(options(queryParams));
            followBottom.current = false;
            setMessages((existing) => merge(existing, page));
            setHasOlder(page.length >= pageSize);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setOlderBusy(false);
        }
    };

    const loadHistory = async (historyThreadId?: string, cursor?: string) => {
        setHistoryBusy(true);
        setError("");
        try {
            const page = await WorkforceAPIClient.InboxAPI.history({
                ...options(),
                threadId: historyThreadId,
                cursor,
            });
            setArchive({
                threadId: historyThreadId,
                next: page.next,
                count: page.messages.length,
            });
            if (page.messages.length) {
                followBottom.current = false;
                const oldest = [...page.messages].sort(byTime)[0];
                requestAnimationFrame(() => {
                    document.getElementById("entry-" + oldest.id)?.scrollIntoView({ block: "center" });
                });
            }
            setMessages((existing) => merge(existing, page.messages));
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setHistoryBusy(false);
        }
    };

    const send = async () => {
        if (busy || !draft.trim()) {
            return;
        }
        setBusy(true);
        setError("");
        requestId.current ??= crypto.randomUUID();
        try {
            const sent = await WorkforceAPIClient.InboxAPI.create({
                id: requestId.current,
                text: draft,
                threadId: sendThreadId,
                replyTo: reply?.id,
            } as InboxMessage, options());
            setMessages((existing) => merge(existing, [sent as InboxMessage]));
            setDraft("");
            setReply(undefined);
            requestId.current = undefined;
            followBottom.current = true;
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };

    const share = async () => {
        setBusy(true);
        setError("");
        try {
            const shared = await WorkforceAPIClient.InboxAPI.create({
                threadId: sendThreadId,
                card: {
                    type: "workflow",
                    flowId: shareFlowId,
                },
            } as InboxMessage, options());
            setMessages((existing) => merge(existing, [shared as InboxMessage]));
            followBottom.current = true;
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };

    const visible = threadId ? messages.filter((message) => message.threadId === threadId) : messages;
    const nativeUrl = "?" + new URLSearchParams({
        orgId,
        channelId: channel.id,
        ...(reply && { threadId: reply.threadId }),
    }).toString();

    return (
        <div className="relative flex min-h-0 min-w-0 flex-1">
            <main className="flex min-h-0 min-w-0 flex-1 flex-col">
                <header className="flex items-center justify-between gap-4 border-b border-border-100 px-[clamp(18px,4vw,64px)] py-3.5">
                    <div className="min-w-0">
                        <small className={mutedClass}>{channel.flowName}</small>
                        <h2 className="truncate font-excelsior text-2xl">{channel.name}</h2>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                        {channel.type === "native-channel" && <a className={navLinkClass + " text-sm"} href={nativeUrl}>Open as chat</a>}
                        <button className={iconButtonClass} aria-label="Refresh" title="Refresh" onClick={() => refresh()}>
                            <HiArrowPath aria-hidden="true" size={16} />
                        </button>
                    </div>
                </header>
                <div
                    ref={timeline}
                    className="min-h-0 flex-1 overflow-auto break-words px-[clamp(18px,4vw,64px)] py-4"
                    onScroll={() => {
                        const element = timeline.current;
                        if (element) {
                            followBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 60;
                        }
                    }}
                >
                    {remote && (
                        <div className="flex flex-wrap items-center gap-3">
                            <button className={buttonClass} disabled={historyBusy} onClick={() => loadHistory()}>Load provider history</button>
                            {archive?.next && (
                                <button className={buttonClass} disabled={historyBusy} onClick={() => loadHistory(archive.threadId, archive.next)}>
                                    Load next provider page
                                </button>
                            )}
                            {archive && <small role="status" className={mutedClass}>{archive.count} messages loaded</small>}
                        </div>
                    )}
                    {hasOlder && <button className={buttonClass} disabled={olderBusy} onClick={loadOlder}>Load older messages</button>}
                    {loading && <p role="status" className="p-6 text-text-400">Loading messages…</p>}
                    {!loading && !visible.length && <p className="p-6 text-text-300">No messages in this channel yet.</p>}
                    {visible.map((message) => (
                        <InboxMessageComponent
                            key={message.id}
                            orgId={orgId}
                            channel={channel}
                            message={message}
                            remote={remote}
                            historyBusy={historyBusy}
                            onReply={(selected) => {
                                setReply(selected);
                                requestId.current = undefined;
                            }}
                            onLoadThreadHistory={(selectedThreadId) => loadHistory(selectedThreadId)}
                        />
                    ))}
                </div>
                <div className="border-t border-border-100 px-[clamp(18px,4vw,64px)] py-3.5">
                    {error && <p role="alert" className={alertClass + " mb-2"}>{error}</p>}
                    <details className="mb-2">
                        <summary className="cursor-pointer text-sm text-text-400 hover:text-text-100">Share a workflow</summary>
                        <div className="mt-2 flex items-center gap-3">
                            <select aria-label="Workflow to share" value={shareFlowId} onChange={(e) => setShareFlowId(e.target.value)} className={inputClass}>
                                {flows.map((flow) => <option key={flow.id} value={flow.id}>{flow.name}</option>)}
                            </select>
                            <button className={primaryButtonClass} disabled={busy || !flows.length} onClick={share}>Share in chat</button>
                        </div>
                    </details>
                    {reply && (
                        <p className="flex items-center gap-2 text-sm text-text-300">
                            Replying to <strong className="font-medium text-text-100">{senderName(reply.senderId, userId)}</strong>
                            <button
                                className={buttonClass + " px-2 py-1 text-xs"}
                                onClick={() => {
                                    setReply(undefined);
                                    requestId.current = undefined;
                                }}
                            >
                                Cancel reply
                            </button>
                        </p>
                    )}
                    <form
                        className="mt-2 flex items-end gap-3"
                        onSubmit={(e) => {
                            e.preventDefault();
                            send().catch((err: Error) => console.error(err));
                        }}
                    >
                        <label className="sr-only" htmlFor="inbox-message">Message</label>
                        <textarea
                            id="inbox-message"
                            disabled={busy || !channel.active}
                            maxLength={12000}
                            value={draft}
                            rows={2}
                            placeholder={channel.active ? "Message " + channel.name : "Activate the workflow to send messages"}
                            onChange={(e) => {
                                setDraft(e.target.value);
                                requestId.current = undefined;
                            }}
                            className={inputClass + " max-h-[22vh] resize-y"}
                        />
                        <button className={primaryButtonClass} disabled={busy || !channel.active || !draft.trim()}>Send</button>
                    </form>
                </div>
            </main>
            {channel.management && (
                <ToolOutputComponent
                    orgId={orgId}
                    output={workforceOutput("workforce-workflow", { orgId, flowId: channel.flowId, channelId: channel.id })}
                    hidden={!showTool}
                    onToggle={() => setShowTool((open) => !open)}
                />
            )}
        </div>
    );
};

export const InboxComponent = () => {
    const { userId, error: sessionError, signIn } = sessionStore(sessionSelector, shallow);
    const { orgs, channels, loadOrgs, loadFlows } = workspaceStore(workspaceSelector, shallow);
    const [orgId, setOrgId] = useState("");
    const [selected, setSelected] = useState("");
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(true);
    const [filter, setFilter] = useState("");
    const visibleOrgs = orgs.filter((org) => inboxRoles.includes(org.role));

    useEffect(() => {
        signIn().catch((e: Error) => console.error(e));
    }, [signIn]);

    useEffect(() => {
        if (!userId) {
            return;
        }
        loadOrgs(userId).then((all) => {
            const allowed = all.filter((org) => inboxRoles.includes(org.role));
            const requested = params().get("orgId");
            if (requested && !allowed.some((org) => org.orgId === requested)) {
                setLoading(false);
                setError("This organization is unavailable to your inbox account.");
                return;
            }
            const initial = allowed.find((org) => org.orgId === requested) ?? allowed[0];
            if (initial) {
                setOrgId(initial.orgId);
            } else {
                setLoading(false);
            }
        }).catch((e: Error) => {
            setError(e.message);
            setLoading(false);
        });
    }, [userId, loadOrgs]);

    useEffect(() => {
        if (!orgId) {
            return;
        }
        setLoading(true);
        setError("");
        loadFlows(orgId).then(() => {
            const loaded = workspaceStore.getState().channels;
            const requested = loaded.find((channel) => channel.id === params().get("channelId"));
            setSelected(requested?.id ?? loaded[0]?.id ?? "");
        }).catch((e: Error) => {
            setError(e.message);
        }).finally(() => {
            setLoading(false);
        });
    }, [orgId, loadFlows]);

    const channel = channels.find((c) => c.id === selected);
    const shownChannels = channels.filter((c) => {
        return (c.name + c.flowName + c.type).toLowerCase().includes(filter.toLowerCase());
    });
    const shownError = error || sessionError;
    const requestedChannel = params().get("channelId");
    let emptyTitle = "No accessible channels";
    if (shownError) {
        emptyTitle = "Couldn’t open your inbox";
    } else if (loading) {
        emptyTitle = "Loading channels…";
    }
    const orgQuery = orgId ? "&orgId=" + encodeURIComponent(orgId) : "";

    return (
        <div className="grid h-[100dvh] w-full grid-cols-1 grid-rows-[auto_minmax(0,1fr)] bg-bg-100 text-text-100 md:grid-cols-[clamp(220px,25vw,330px)_minmax(0,1fr)] md:grid-rows-1">
            <aside className={sidebarClass + " max-h-[30dvh] border-b px-3 py-3 md:max-h-none md:border-b-0 md:border-r md:py-4"}>
                <h1 className="mb-3 px-2 font-excelsior text-3xl italic">Excelsior</h1>
                <nav aria-label="Excelsior" className="mb-5 flex flex-wrap gap-1 text-sm">
                    <a className={navLinkClass} href={"?view=build" + orgQuery}>Workflow builder</a>
                    <a className={navLinkClass} href={"?view=coding" + orgQuery}>Coding &amp; agent settings</a>
                    <SignOutButtonComponent />
                </nav>
                <h2 className={sidebarTitleClass}>Channels</h2>
                {visibleOrgs.length > 1 && (
                    <select
                        aria-label="Organization"
                        value={orgId}
                        className={inputClass}
                        onChange={(e) => {
                            setSelected("");
                            setOrgId(e.target.value);
                            navigate(e.target.value);
                        }}
                    >
                        {visibleOrgs.map((org) => <option key={org.orgId}>{org.orgId}</option>)}
                    </select>
                )}
                <input
                    aria-label="Find a channel"
                    type="search"
                    placeholder="Find a channel"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    className={inputClass + " mt-2"}
                />
                <nav aria-label="Channels" className="mt-3 grid gap-1">
                    {shownChannels.map((c) => (
                        <button
                            key={c.id}
                            aria-current={c.id === selected ? "page" : undefined}
                            className={sidebarItemClass}
                            onClick={() => {
                                setSelected(c.id);
                                navigate(orgId, c.id);
                            }}
                        >
                            <span className="truncate text-sm font-medium">{c.name}</span>
                            <small className={mutedClass}>{c.type.replace("-channel", "")} · {c.flowName}</small>
                        </button>
                    ))}
                </nav>
            </aside>
            {channel ? <ConversationComponent key={orgId + selected} orgId={orgId} channel={channel} /> : (
                <main className="flex flex-col items-start gap-2 p-6 text-text-300">
                    <h2 className="font-excelsior text-2xl">{emptyTitle}</h2>
                    {shownError && <p role="alert" className={alertClass}>{shownError}</p>}
                    {!loading && !shownError && !channels.length && (
                        <p className="text-sm text-text-400">
                            Channels come from workflows in this organization. <a className={linkClass} href={"?view=build" + orgQuery}>Build a workflow</a> with a chat channel to start a conversation.
                        </p>
                    )}
                    {!loading && !shownError && requestedChannel && (
                        <a className={linkClass} href={"?" + new URLSearchParams({ orgId: params().get("orgId") ?? "", channelId: requestedChannel }).toString()}>
                            Open native workspace
                        </a>
                    )}
                </main>
            )}
        </div>
    );
};
