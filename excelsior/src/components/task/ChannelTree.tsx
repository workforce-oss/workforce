import { useEffect, useState } from "react";
import { WorkforceAPIClient } from "workforce-api-client";
import type { CodingRun, InboxThread } from "workforce-core/model";
import { taskExecutionDataStore } from "workforce-ui-core";
import { codingStore } from "../../state/store.coding";
import { WorkspaceChannel, workspaceStore } from "../../state/store.workspace";
import { alertClass } from "../_layout/classes";
import { TaskExecutionNodeComponent } from "./TaskExecutionNodeComponent";

const noRuns: CodingRun[] = [];

type ChannelTreeProps = {
    orgId: string,
    selectedChannel: string,
    sessionId: string,
    onDiscoverCoding: (runId: string) => void,
    onOpenCoding: (runId: string) => void,
};

const ChannelBranchComponent = (props: ChannelTreeProps & { channel: WorkspaceChannel }) => {
    const { channel, orgId, selectedChannel, sessionId, onDiscoverCoding, onOpenCoding } = props;
    const current = channel.id === selectedChannel;
    const [expanded, setExpanded] = useState(current);
    const [threads, setThreads] = useState<InboxThread[]>();
    const [error, setError] = useState("");
    const runs = codingStore((state) => state.runs[channel.id] ?? noRuns);
    const loadRuns = codingStore((state) => state.loadRuns);
    const roots = taskExecutionDataStore((state) => state.taskExecutionTree);
    const taskExecutions = taskExecutionDataStore((state) => state.taskExecutions);
    const selectedTask = taskExecutionDataStore((state) => state.selectedTaskExecutionId);

    const url = (threadId?: string, runId?: string): string => {
        const query = new URLSearchParams({
            orgId,
            flowId: channel.flowId,
            channelId: channel.id,
        });
        if (threadId) {
            query.set("threadId", threadId);
        }
        if (runId) {
            query.set("runId", runId);
        }
        return "?" + query.toString();
    };

    // Threads and coding runs change as task executions progress, so re-read them on each update.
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
        Promise.all([
            WorkforceAPIClient.InboxAPI.threads(options),
            loadRuns(orgId, channel.id),
        ]).then(([loadedThreads]) => {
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
    }, [expanded, orgId, channel.flowId, channel.id, loadRuns, taskExecutions]);

    // Open the panel for this thread's coding run, or for any active run on a fresh page.
    useEffect(() => {
        if (!current) {
            return;
        }
        const inThread = runs.find((run) => run.threadId === sessionId);
        const freshPage = !new URLSearchParams(window.location.search).has("threadId");
        const active = freshPage ? runs.find((run) => run.status === "running" || run.status === "queued") : undefined;
        const discovered = inThread ?? active;
        if (discovered) {
            onDiscoverCoding(discovered.id);
        }
    }, [current, runs, sessionId, onDiscoverCoding]);

    let threadStatus = "";
    if (!error && !threads) {
        threadStatus = "Loading threads…";
    } else if (!error && !threads?.length) {
        threadStatus = "No threads yet";
    }

    return (
        <li className="mb-2">
            <div className={"flex items-baseline gap-1 rounded px-1 py-1 " + (current ? "bg-bg-300" : "")}>
                <button
                    onClick={() => setExpanded(!expanded)}
                    aria-label={(expanded ? "Collapse " : "Expand ") + channel.name}
                    aria-expanded={expanded}
                    className="w-5 shrink-0"
                >
                    {expanded ? "▾" : "▸"}
                </button>
                <a className="min-w-0 break-words text-sm font-semibold" href={url()} aria-current={current ? "page" : undefined}>
                    {channel.name}
                    {channel.name !== channel.flowName && <small className="block font-normal text-text-400">{channel.flowName}</small>}
                </a>
                {!channel.active && <small className="ml-auto text-text-400">Inactive</small>}
            </div>
            {expanded && (
                <div className="ml-4 border-l border-border-100 pl-2">
                    {channel.active && (
                        <a href={url()} className="block py-1 text-xs underline">
                            {channel.type === "native-channel" ? "New thread" : "Open channel"}
                        </a>
                    )}
                    {error && <p role="alert" className={alertClass}>{error}</p>}
                    {threadStatus && <p className="py-1 text-xs text-text-400">{threadStatus}</p>}
                    <ul>
                        {threads?.map((thread) => {
                            const open = current && sessionId === thread.id;
                            return (
                                <li key={thread.id} className="py-1">
                                    <details open={open || undefined}>
                                        <summary aria-label={"Tasks for " + (thread.title || thread.id)} className="cursor-pointer text-sm">
                                            <a href={url(thread.id)} className="break-words underline" aria-current={open ? "location" : undefined}>
                                                {thread.title || thread.id}
                                            </a>
                                        </summary>
                                        <div className="ml-2 mt-1 border-l border-border-100 pl-2">
                                            {roots.filter((node) => thread.taskExecutionIds.includes(node.data.id)).map((node) => (
                                                <TaskExecutionNodeComponent
                                                    key={node.data.id}
                                                    taskExecutionTreeNode={node}
                                                    selectedTaskExecutionId={selectedTask ?? undefined}
                                                    runs={runs}
                                                    onOpenCoding={(runId) => {
                                                        if (current) {
                                                            onOpenCoding(runId);
                                                        } else {
                                                            window.location.assign(url(thread.id, runId));
                                                        }
                                                    }}
                                                />
                                            ))}
                                            {!thread.taskExecutionIds.length && <small className="text-text-400">No tasks in this thread</small>}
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
        <aside aria-label="Channels and tasks" className="max-h-[35vh] overflow-auto border-border-100 bg-bg-100 px-3 py-3 lg:max-h-full lg:w-72 lg:shrink-0 lg:border-r">
            <h2 className="mb-2 font-medium">Channels</h2>
            <ul>
                {channels.map((channel) => <ChannelBranchComponent key={channel.id} channel={channel} {...props} />)}
            </ul>
        </aside>
    );
};
