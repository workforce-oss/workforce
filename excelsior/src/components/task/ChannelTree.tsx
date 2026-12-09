import { useEffect, useState } from "react";
import type { ToolCall } from "workforce-core/model";
import { taskExecutionDataStore } from "workforce-ui-core";
import { call } from "../inbox/api";
import type { CodingItem } from "./TaskExecutionListComponent";
import { TaskExecutionNodeComponent } from "./TaskExecutionNodeComponent";

export interface WorkspaceChannel { toolOutput?: ToolCall["humanState"]; id: string; name: string; type: string; flowId: string; flowName: string; active: boolean; management?: boolean }
interface Thread { id: string; title: string; executionIds: string[] }

type Props = {orgId: string; selectedChannel: string; sessionId: string; onDiscoverCoding: (id: string) => void; onOpenCoding: (id: string) => void};
export function ChannelTree({channels, ...props}: Props & {channels: WorkspaceChannel[]}) {
    return <aside aria-label="Channels and tasks" className="max-h-[35vh] overflow-auto border-border-100 bg-bg-100 px-3 py-3 lg:max-h-full lg:w-72 lg:shrink-0 lg:border-r">
        <h2 className="mb-2 font-medium">Channels</h2>
        <ul>{channels.map(channel => <ChannelBranch key={channel.id} channel={channel} {...props} />)}</ul>
    </aside>;
}
function ChannelBranch({channel, orgId, selectedChannel, sessionId, onDiscoverCoding, onOpenCoding}: Props & {channel: WorkspaceChannel}) {
    const current = channel.id === selectedChannel;
    const [expanded, setExpanded] = useState(current);
    const [threads, setThreads] = useState<Thread[]>();
    const [cards, setCards] = useState<CodingItem[]>([]);
    const [error, setError] = useState("");
    const roots = taskExecutionDataStore(s => s.taskExecutionTree);
    const selectedTask = taskExecutionDataStore(s => s.selectedTaskExecutionId);
    const base = "/orgs/" + orgId + "/inbox/channels/" + channel.id;
    const url = (threadId?: string, card?: string) => "?" + new URLSearchParams({ orgId, channelId: channel.id, ...(threadId && {threadId}), ...(card && {card}) });
    useEffect(() => {
        if (!expanded && !current) return;
        const ctrl = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        async function refresh() {
            try {
                const [threads, cards] = await Promise.all([call<Thread[]>(base + "/threads", {signal:ctrl.signal}), call<CodingItem[]>(base + "/coding-tasks", {signal:ctrl.signal})]);
                if (!ctrl.signal.aborted) { setThreads(threads); setCards(cards); setError("");
                    if (current) {
                        const task = cards.find(c => c.threadId === sessionId) ?? (!new URLSearchParams(location.search).has("threadId")
                            ? cards.find(c => c.status === "running" || c.status === "waiting-for-agent") : undefined);
                        if (task) onDiscoverCoding(task.id);
                    } }
            } catch (e) { if (!ctrl.signal.aborted) setError((e as Error).message); }
            if (!ctrl.signal.aborted) timer = setTimeout(refresh, 4000);
        }
        refresh();
        return () => {ctrl.abort(); clearTimeout(timer);};
    }, [expanded, base, current, sessionId, onDiscoverCoding]);
    return <li className="mb-2">
        <div className={'flex items-baseline gap-1 rounded px-1 py-1 ' + (current ? 'bg-bg-300' : '')}>
            <button onClick={() => setExpanded(!expanded)} aria-label={(expanded ? "Collapse " : "Expand ") + channel.name} aria-expanded={expanded} className="w-5 shrink-0">{expanded ? "▾" : "▸"}</button>
            <a className="min-w-0 break-words text-sm font-semibold" href={url()} aria-current={current ? "page" : undefined}>{channel.name}
                {channel.name !== channel.flowName && <small className="block font-normal text-text-400">{channel.flowName}</small>}
            </a>{!channel.active && <small className="ml-auto text-text-400">Inactive</small>}
        </div>
        {expanded && <div className="ml-4 border-l border-border-100 pl-2">
            {channel.active && <a href={url()} className="block py-1 text-xs underline">{channel.type === "native-channel" ? "New thread" : "Open channel"}</a>}
            {error && <p role="alert">{error}</p>}
            {!error && !threads?.length && <p className="py-1 text-xs text-text-400">{threads ? "No threads yet" : "Loading threads…"}</p>}
            <ul>{threads?.map(thread => <li key={thread.id} className="py-1">
                <details open={current && sessionId === thread.id || undefined}>
                    <summary aria-label={"Tasks for " + (thread.title || thread.id)} className="cursor-pointer text-sm">
                        <a href={url(thread.id)} className="break-words underline" aria-current={current && sessionId === thread.id ? "location" : undefined}>{thread.title || thread.id}</a>
                    </summary>
                    <div className="ml-2 mt-1 border-l border-border-100 pl-2">
                        {roots.filter(node => thread.executionIds.includes(node.data.id)).map(node => <TaskExecutionNodeComponent key={node.data.id}
                            taskExecutionTreeNode={node} selectedTaskExecutionId={selectedTask} cards={cards}
                            onOpenCoding={id => current ? onOpenCoding(id) : window.location.assign(url(thread.id, id))} />)}
                        {!thread.executionIds.length && <small className="text-text-400">No tasks in this thread</small>}
                    </div>
                </details>
            </li>)}</ul>
        </div>}
    </li>;
}
