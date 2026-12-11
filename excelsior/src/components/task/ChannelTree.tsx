import { useEffect, useState } from "react";
import { WorkforceAPIClient } from "workforce-api-client";
import type { InboxThread } from "workforce-core/model";
import { taskExecutionDataStore } from "workforce-ui-core";
import { WorkspaceChannel, workspaceStore } from "../../state/store.workspace";
import { HiChevronRight, HiPlus } from "react-icons/hi2";
import { alertClass, mutedClass, sidebarClass, sidebarTitleClass } from "../_layout/classes";
import { TaskExecutionNodeComponent } from "./TaskExecutionNodeComponent";

type ChannelTreeProps = {
    orgId: string,
    selectedChannel: string,
    sessionId: string,
};

const ChannelBranchComponent = (props: ChannelTreeProps & { channel: WorkspaceChannel }) => {
    const { channel, orgId, selectedChannel, sessionId } = props;
    const current = channel.id === selectedChannel;
    const [expanded, setExpanded] = useState(current);
    const [threads, setThreads] = useState<InboxThread[]>();
    const [error, setError] = useState("");
    const roots = taskExecutionDataStore((state) => state.taskExecutionTree);
    const taskExecutions = taskExecutionDataStore((state) => state.taskExecutions);
    const selectedTask = taskExecutionDataStore((state) => state.selectedTaskExecutionId);

    const url = (threadId?: string): string => {
        const query = new URLSearchParams({
            orgId,
            flowId: channel.flowId,
            channelId: channel.id,
        });
        if (threadId) {
            query.set("threadId", threadId);
        }
        return "?" + query.toString();
    };

    // Threads change as task executions progress, so re-read them on each update.
    useEffect(() => {
        if (!expanded) {
            return;
        }
        let cancelled = false;
        const options = {
            orgId,
            flowId: channel.flowId,
            channelId: channel.id,
        };
        WorkforceAPIClient.InboxAPI.threads(options).then((loadedThreads) => {
            if (!cancelled) {
                setThreads(loadedThreads);
                setError("");
            }
        }).catch((e: Error) => {
            if (!cancelled) {
                setError(e.message);
            }
        });
        return () => {
            cancelled = true;
        };
    }, [expanded, orgId, channel.flowId, channel.id, taskExecutions]);

    let threadStatus = "";
    if (!error && !threads) {
        threadStatus = "Loading threads…";
    } else if (!error && !threads?.length) {
        threadStatus = "No threads yet";
    }

    return (
        <li className="mb-1">
            <div
                aria-current={current ? "page" : undefined}
                className="flex items-start gap-1 rounded-md px-1 py-1.5 hover:bg-bg-000 aria-[current]:bg-bg-000"
            >
                <button
                    onClick={() => setExpanded(!expanded)}
                    aria-label={(expanded ? "Collapse " : "Expand ") + channel.name}
                    aria-expanded={expanded}
                    className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded text-text-400 hover:text-text-100"
                >
                    <HiChevronRight aria-hidden="true" size={14} className={"transition-transform " + (expanded ? "rotate-90" : "")} />
                </button>
                <a className="min-w-0 flex-1 break-words text-sm font-medium" href={url()} aria-current={current ? "page" : undefined}>
                    {channel.name}
                    {channel.name !== channel.flowName && <span className={"block font-normal " + mutedClass}>{channel.flowName}</span>}
                </a>
                {!channel.active && <span className={"shrink-0 " + mutedClass}>Inactive</span>}
            </div>
            {expanded && (
                <div className="mb-2 ml-3.5 border-l border-border-100 pl-2">
                    {channel.active && (
                        <a href={url()} className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-text-400 hover:bg-bg-000 hover:text-text-100">
                            <HiPlus aria-hidden="true" size={12} />
                            {channel.type === "native-channel" ? "New thread" : "Open channel"}
                        </a>
                    )}
                    {error && <p role="alert" className={"px-2 py-1 text-xs " + alertClass}>{error}</p>}
                    {threadStatus && <p className={"px-2 py-1 " + mutedClass}>{threadStatus}</p>}
                    <ul>
                        {threads?.map((thread) => {
                            const open = current && sessionId === thread.id;
                            return (
                                <li key={thread.id}>
                                    <details open={open || undefined} className="group">
                                        <summary
                                            aria-label={"Tasks for " + (thread.title || thread.id)}
                                            className="flex cursor-pointer list-none items-start gap-1 rounded-md px-2 py-1 text-sm text-text-300 hover:bg-bg-000 hover:text-text-100 [&::-webkit-details-marker]:hidden"
                                        >
                                            <HiChevronRight aria-hidden="true" size={12} className="mt-1 shrink-0 text-text-500 transition-transform group-open:rotate-90" />
                                            <a
                                                href={url(thread.id)}
                                                aria-current={open ? "location" : undefined}
                                                className="line-clamp-2 min-w-0 break-words aria-[current]:font-medium aria-[current]:text-text-100"
                                            >
                                                {thread.title || thread.id}
                                            </a>
                                        </summary>
                                        <div className="mb-1 ml-3 mt-1 pl-1">
                                            {roots.filter((node) => thread.taskExecutionIds.includes(node.data.id)).map((node) => (
                                                <TaskExecutionNodeComponent
                                                    key={node.data.id}
                                                    taskExecutionTreeNode={node}
                                                    selectedTaskExecutionId={selectedTask ?? undefined}
                                                />
                                            ))}
                                            {!thread.taskExecutionIds.length && <p className={"px-2 " + mutedClass}>No tasks in this thread</p>}
                                        </div>
                                    </details>
                                </li>
                            );
                        })}
                    </ul>
                </div>
            )}
        </li>
    );
};

export const ChannelTreeComponent = (props: ChannelTreeProps) => {
    const channels = workspaceStore((state) => state.channels);
    return (
        <aside aria-label="Channels and tasks" className={sidebarClass + " max-h-[35vh] border-b px-2 py-3 lg:max-h-full lg:w-72 lg:shrink-0 lg:border-b-0 lg:border-r"}>
            <h2 className={sidebarTitleClass}>Channels</h2>
            <ul>
                {channels.map((channel) => <ChannelBranchComponent key={channel.id} channel={channel} {...props} />)}
            </ul>
        </aside>
    );
};
