import { useEffect, useState } from "react";
import { taskExecutionDataStore } from "workforce-ui-core";
import type { InboxItem } from "workforce-core/model";
import { call } from "../inbox/api";
import { TaskExecutionNodeComponent } from "./TaskExecutionNodeComponent";

export type CodingItem = InboxItem & { taskExecutionId?: string };

export function TaskExecutionListComponent({ selectedTaskExecutionId, orgId, channelId, canReadInbox, onOpenCoding }: {
    canReadInbox: boolean; onOpenCoding: (id: string) => void; selectedTaskExecutionId?: string; orgId: string; channelId: string;
}) {
    const roots = taskExecutionDataStore(s => s.taskExecutionTree);
    const [cards, setCards] = useState<CodingItem[]>([]);
    const [error, setError] = useState("");
    useEffect(() => {
        if (!canReadInbox) return;
        const ctrl = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        async function refresh() {
            try {
                const items = await call<CodingItem[]>(`/orgs/${orgId}/inbox/channels/${channelId}/coding-tasks`, { signal: ctrl.signal });
                setCards(items); setError("");
            } catch (e) { if (!ctrl.signal.aborted) setError((e as Error).message); }
            finally { if (!ctrl.signal.aborted) timer = setTimeout(refresh, 3000); }
        }
        refresh();
        return () => { ctrl.abort(); clearTimeout(timer); };
    }, [orgId, channelId, canReadInbox]);
    return <aside aria-label="Task tracking" className="max-h-[30vh] overflow-auto border-border-100 bg-bg-100 px-3 py-4 lg:max-h-full lg:w-72 lg:shrink-0 lg:border-r">
        <h2 className="mb-2 text-lg font-medium">Tasks</h2>
        {error && <p role="alert">{error}</p>}
        {[...roots].sort((a,b) => Number(b.data.timestamp)-Number(a.data.timestamp)).map(root =>
            <TaskExecutionNodeComponent key={root.data.id} taskExecutionTreeNode={root} selectedTaskExecutionId={selectedTaskExecutionId} cards={cards} onOpenCoding={onOpenCoding} />)}
        {!roots.length && <p className="text-sm">Tasks appear here when you send a request.</p>}
    </aside>;
}
