import { useEffect, useRef, useState } from "react";
import type { InboxItem } from "workforce-core/model";
import { Card } from "./Card";
import { call, signInAgain, SignInRequired } from "./api";
import type { WorkspaceChannel as Channel } from "../task/ChannelTree";
import { ToolOutputComponent } from "../tool/ToolOutputComponent";
import "./inbox.css";

type Org = { orgId: string; role: string };
type Page = { items: InboxItem[]; before: string | null };
const params = () => new URLSearchParams(window.location.search);
const sort = (a: InboxItem, b: InboxItem) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id);
function merge(old: InboxItem[], items: InboxItem[]) {
    const map = new Map(old.map(i => [i.id, i]));
    items.forEach(i => map.set(i.id, i));
    return [...map.values()].sort(sort);
}
function conversationItems(items: InboxItem[]) {
    const groups = new Map<string, InboxItem>();
    const visible: InboxItem[] = [];
    for (const item of items) {
        const existing = item.stream && groups.get(item.stream.key);
        if (existing) {
            existing.text = item.stream?.final && item.text ? item.text : existing.text + item.text;
            existing.status = item.status;
        } else {
            const display = { ...item };
            visible.push(display);
            if (item.stream) groups.set(item.stream.key, display);
        }
    }
    return visible;
}
function navigate(orgId: string, channelId?: string) {
    const u = new URL(window.location.href);
    u.searchParams.set("orgId", orgId);
    if (channelId) u.searchParams.set("channelId", channelId); else u.searchParams.delete("channelId");
    u.searchParams.delete("card");
    window.history.replaceState({}, "", u);
}

export function Conversation({ orgId, channel, threadId }: { orgId: string; channel: Channel; threadId?: string }) {
    const [showTool, setShowTool] = useState(false);
    const root = "/orgs/" + orgId + "/inbox";
    const path = root + "/channels/" + channel.id;
    const messagesPath = path + "/messages?" + (threadId ? new URLSearchParams({threadId}) : "");
    const [items, setItems] = useState<InboxItem[]>([]);
    const [before, setBefore] = useState<string | null>(null);
    const [draft, setDraft] = useState("");
    const requestId = useRef<string>();
    const [reply, setReply] = useState<InboxItem>();
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [loading, setLoading] = useState(true);
    const [syncError, setSyncError] = useState("");
    const [olderBusy, setOlderBusy] = useState(false);
    const [flows, setFlows] = useState<{ id: string; name: string }[]>([]);
    const remote = ["slack-channel", "discord-channel"].includes(channel.type);
    const [archive, setArchive] = useState<{ parent?: string; next: string | null; count: number }>();
    const [historyBusy, setHistoryBusy] = useState(false);
    async function history(parent?: string, cursor?: string) {
        setHistoryBusy(true); setError("");
        const q = new URLSearchParams();
        if (parent) q.set("parent", parent);
        if (cursor) q.set("cursor", cursor);
        try {
            const page = await call<{ items: InboxItem[]; next: string | null }>(path + "/provider-history?" + q);
            setArchive({ parent, next: page.next, count: page.items.length });
            setItems(old => merge(old, page.items));
            if (page.items.length) {
                bottom.current = false;
                const oldest = [...page.items].sort(sort)[0];
                requestAnimationFrame(() => document.getElementById("entry-" + oldest.id)?.scrollIntoView({ block: "center" }));
            }
        } catch (e) { setError((e as Error).message); } finally { setHistoryBusy(false); }
    }
    const [flowId, setFlowId] = useState(channel.flowId);
    const timeline = useRef<HTMLDivElement>(null);
    const bottom = useRef(true);
    const focusedCard = useRef(params().get("card"));
    useEffect(() => {
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        let first = true;
        let newest: InboxItem | undefined;
        const signal = controller.signal;
        call<typeof flows>(root + "/workflows", { signal }).then(setFlows).catch(() => {});
        const refresh = async () => {
            try {
                let page = await call<Page>(messagesPath, { signal });
                const batch = [...page.items];
                if (first) setBefore(page.before);
                while (!first && newest && page.before && (!page.items.length || sort(page.items[0], newest) > 0)) {
                    page = await call<Page>(messagesPath + "&before=" + encodeURIComponent(page.before), { signal });
                    batch.push(...page.items);
                }
                if (first && focusedCard.current) {
                    const card = await call<InboxItem>(path + "/cards/" + encodeURIComponent(focusedCard.current), { signal });
                    batch.push(card);
                }
                if (signal.aborted) return;
                if (batch.length) newest = batch.sort(sort)[batch.length - 1];
                setItems(old => merge(old, batch));
                first = false;
                setSyncError("");
            } catch (e) { if (!signal.aborted) setSyncError((e as Error).message); }
            finally {
                if (!signal.aborted) { setLoading(false); timer = setTimeout(refresh, 2500); }
            }
        };
        refresh();
        return () => { controller.abort(); clearTimeout(timer); };
    }, [path, root, messagesPath]);
    useEffect(() => {
        if (focusedCard.current && items.some(i => i.id === focusedCard.current)) {
            document.getElementById("entry-" + focusedCard.current)?.scrollIntoView({ block: "center" });
            focusedCard.current = null; bottom.current = false;
        } else if (bottom.current && timeline.current) timeline.current.scrollTop = timeline.current.scrollHeight;
    }, [items]);
    async function send() {
        if (busy || !draft.trim() || (threadId && !items.some(i => i.threadId === threadId && !i.state))) return;
        setBusy(true); setError("");
        requestId.current ??= crypto.randomUUID();
        try {
            const entry = await call<InboxItem>(path + "/messages", { body: { text: draft, replyTo: reply?.id ?? (threadId ? items.find(i => i.threadId === threadId && !i.state)?.id : undefined), requestId: requestId.current } });
            setItems(old => merge(old, [entry])); setDraft(""); setReply(undefined); requestId.current = undefined; bottom.current = true;
        } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
    }
    async function share() {
        setBusy(true);
        try {
            const entry = await call<InboxItem>(path + "/cards", { body: { kind: "workflow", flowId, threadId: reply?.threadId ?? threadId } });
            setItems(old => merge(old, [entry])); bottom.current = true;
        } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
    }
    async function older() {
        setOlderBusy(true);
        try {
            const page = await call<Page>(messagesPath + "&before=" + encodeURIComponent(before!));
            bottom.current = false; setItems(old => merge(old, page.items)); setBefore(page.before);
        } catch (e) { setError((e as Error).message); } finally { setOlderBusy(false); }
    }
    return <div className="relative flex min-h-0 min-w-0 flex-1"><main className="inbox-conversation flex-1"><header className="conversation-head"><div><small>{channel.flowName}</small><h2>{channel.name}</h2></div>
        {channel.type === "native-channel" && <a href={"?view=workspace&orgId=" + orgId + "&channelId=" + channel.id + (reply ? "&threadId=" + encodeURIComponent(reply.threadId) : "")}>Native workspace ↗</a>}</header>
        <div className="timeline" ref={timeline} onScroll={() => { const el = timeline.current!; bottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }}>
        {remote && <div className="archive-controls"><button disabled={historyBusy} onClick={() => history()}>Load provider history</button>
            {archive?.next && <button disabled={historyBusy} onClick={() => history(archive.parent, archive.next!)}>Load next provider page</button>}
            {archive && <small role="status">{archive.count} messages loaded</small>}</div>}
        {before && <button disabled={olderBusy} onClick={older}>Load older messages</button>}
        {loading && <p role="status">Loading messages…</p>}
        {!loading && !items.length && <p className="inbox-empty">No messages in this channel yet.</p>}
        {conversationItems(threadId ? items.filter(i => i.threadId === threadId) : items).map(item => <article id={"entry-" + item.id} key={item.id}><header><strong>{item.sender}</strong>
            <time dateTime={item.timestamp}>{new Date(item.timestamp).toLocaleString()}</time></header>
            {item.state ? <Card item={item} path={path} update={saved => setItems(old => merge(old, [saved]))} /> : <p className="message-text">{item.text}</p>}
            <footer><small>{item.status}</small>{item.threadId && !item.state && <button onClick={() => { setReply(item); requestId.current = undefined; }}>Reply in thread</button>}
                {remote && item.threadId && !item.state && <button disabled={historyBusy} onClick={() => history(item.id)}>Load thread history</button>}</footer>
        </article>)}</div>
        <div className="compose-area">{(error || syncError) && <p role="alert">{error || syncError}</p>}
        <details><summary>Share a workflow</summary><div className="share-flow"><select aria-label="Workflow to share" value={flowId} onChange={e => setFlowId(e.target.value)}>
            {flows.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}</select><button disabled={busy || !flows.length} onClick={share}>Share in chat</button></div></details>
        {reply && <p>Replying to {reply.sender} <button onClick={() => { setReply(undefined); requestId.current = undefined; }}>Cancel reply</button></p>}
        <form onSubmit={e => { e.preventDefault(); send(); }}><label className="sr-only" htmlFor="inbox-message">Message</label>
            <textarea id="inbox-message" disabled={busy || !channel.active} maxLength={12000} value={draft} rows={2}
                placeholder={channel.active ? "Message " + channel.name : "Activate the workflow to send messages"} onChange={e => { setDraft(e.target.value); requestId.current = undefined; }} />
            <button className="inbox-primary" disabled={busy || !channel.active || !draft.trim() || (!!threadId && !items.some(i => !i.state && i.threadId === threadId))}>Send</button></form></div></main>
        {channel.toolOutput && <ToolOutputComponent orgId={orgId} output={channel.toolOutput} hidden={!showTool} onToggle={() => setShowTool(open => !open)}/>}
    </div>;
}

export default function Inbox() {
    const [orgs, setOrgs] = useState<Org[]>([]);
    const [org, setOrg] = useState("");
    const [channels, setChannels] = useState<Channel[]>([]);
    const [selected, setSelected] = useState("");
    const [error, setError] = useState<Error>();
    const [loading, setLoading] = useState(true);
    const [filter, setFilter] = useState("");
    useEffect(() => {
        const ctrl = new AbortController();
        call<Org[]>("/orgs", { signal: ctrl.signal }).then(all => {
            const visible = all.filter(o => ["admin", "maintainer"].includes(o.role));
            const requested = params().get("orgId");
            if (requested && !visible.some(o => o.orgId === requested)) {
                setLoading(false);
                setError(new Error("This organization is unavailable to your inbox account."));
                return;
            }
            setOrgs(visible); setOrg(visible.find(o => o.orgId === params().get("orgId"))?.orgId || visible[0]?.orgId || "");
            if (!visible.length) setLoading(false);
        }).catch(e => { if (!ctrl.signal.aborted) { setError(e); setLoading(false); } });
        return () => ctrl.abort();
    }, []);
    useEffect(() => {
        if (!org) return;
        const ctrl = new AbortController();
        setLoading(true); setError(undefined);
        call<Channel[]>("/orgs/" + org + "/inbox/channels", { signal: ctrl.signal }).then(list => {
            setChannels(list); setSelected(list.find(c => c.id === params().get("channelId"))?.id || list[0]?.id || "");
        }).catch(e => { if (!ctrl.signal.aborted) setError(e); }).finally(() => { if (!ctrl.signal.aborted) setLoading(false); });
        return () => ctrl.abort();
    }, [org]);
    const channel = channels.find(c => c.id === selected);
    return <div className="workforce-inbox"><aside><h1>Excelsior</h1><a className="builder-link" href={"?view=coding" + (org ? "&orgId=" + encodeURIComponent(org) : "")}>Coding sessions</a><a className="builder-link" href={"?view=build" + (org ? "&orgId=" + encodeURIComponent(org) : "")}>Build a workflow</a><h2>Channels</h2>
        {orgs.length > 1 && <select aria-label="Organization" value={org} onChange={e => { const id = e.target.value; setChannels([]); setSelected(""); setOrg(id); navigate(id); }}>
            {orgs.map(o => <option key={o.orgId}>{o.orgId}</option>)}</select>}
        <input aria-label="Find a channel" type="search" placeholder="Find a channel" value={filter} onChange={e => setFilter(e.target.value)} />
        <nav aria-label="Channels">{channels.filter(c => (c.name + c.flowName + c.type).toLowerCase().includes(filter.toLowerCase())).map(c =>
            <button aria-current={c.id === selected ? "page" : undefined} key={c.id} onClick={() => { setSelected(c.id); navigate(org, c.id); }}>
                <strong>{c.name}</strong><small>{c.type.replace("-channel", "")} · {c.flowName}</small></button>)}</nav></aside>
        {channel ? <Conversation key={org + selected} orgId={org} channel={channel} /> :
            <main className="inbox-empty"><h2>{loading ? "Loading channels…" : error ? "Couldn’t open your inbox" : "No accessible channels"}</h2>
                {error && <p role="alert">{error.message}</p>}
                {error instanceof SignInRequired && <button onClick={signInAgain}>Sign in again</button>}
                {!loading && !error && params().has("channelId") && <a href={"?view=workspace&orgId=" + encodeURIComponent(params().get("orgId") || "") + "&channelId=" + encodeURIComponent(params().get("channelId")!)}>Open native workspace</a>}</main>}</div>;
}
