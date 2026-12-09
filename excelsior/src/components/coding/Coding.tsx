import { useCallback, useEffect, useRef, useState } from "react";
import type { InboxItem } from "workforce-core/model";
import { base, call } from "../inbox/api";
import { TerminalPanel } from "./TerminalPanel";
import "../inbox/inbox.css";
import "./coding.css";

type Defaults = {agentId: string | null; provider: "codex" | "claude" | null; models?: Partial<Record<"codex" | "claude", string | null>>};
type Agent = { runner?: {workspace: string; flowId: string; provider: string; connected: boolean}; id: string; name: string; status: "online" | "offline" | "pairing" | "expired" };
type Org = { orgId: string; role: string };
const query = new URLSearchParams(window.location.search);
const requestedOrg = query.get("orgId");
const channel = query.get("channelId");
const card = query.get("card");
const apiUrl = new URL(base, window.location.href).href.replace(/\/$/, "");

function Machines({ org }: { org: string }) {
    const path = "/orgs/" + encodeURIComponent(org) + "/coding-agents";
    const [agents, setAgents] = useState<Agent[]>([]);
    const [id, setId] = useState("");
    const [name, setName] = useState("");
    const [pair, setPair] = useState<{ id: string; code: string }>();
    const [error, setError] = useState("");
    const [loadError, setLoadError] = useState("");
    const [busy, setBusy] = useState(false);
    const [loaded, setLoaded] = useState(false);
    const [defaults, setDefaults] = useState<Defaults>();
    const [draft, setDraft] = useState<Defaults>({agentId: null, provider: null});
    const [saved, setSaved] = useState(false);
    const selectedOnce = useRef(false);
    useEffect(() => {
        const ctrl = new AbortController();
        call<Defaults>(path + "/defaults", {signal: ctrl.signal}).then(value => {
            if (!ctrl.signal.aborted) {setDraft(value); setDefaults(value);}
        }).catch(e => { if (!ctrl.signal.aborted) setError(e.message); });
        return () => ctrl.abort();
    }, [path]);
    useEffect(() => {
        if (selectedOnce.current || !loaded || !defaults) return;
        selectedOnce.current = true;
        if (defaults.agentId && agents.some(a => a.id === defaults.agentId)) setId(defaults.agentId);
    }, [agents, defaults, loaded]);
    async function saveDefaults() {
        setBusy(true); setError(""); setSaved(false);
        try {
            const value = await call<Defaults>(path + "/defaults", {body: draft});
            setDefaults(value); setSaved(true);
            if (value.agentId) setId(value.agentId);
        } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
    }
    const [prompt, setPrompt] = useState("");
    const [showPair, setShowPair] = useState(false);
    const fromTask = org === requestedOrg && !!channel && !!card;
    const back = fromTask ? "?" + new URLSearchParams({ orgId: org, channelId: channel!, card: card! }) : "?" + new URLSearchParams({orgId:org, ...(channel && requestedOrg === org && {channelId:channel}), ...(query.get("threadId") && {threadId:query.get("threadId")!})});
    const refresh = useCallback(async (signal?: AbortSignal) => {
        const list = await call<Agent[]>(path, { signal });
        if (signal?.aborted) return;
        setAgents(list); setLoaded(true); setLoadError("");
        setId(current => list.some(a => a.id === current) ? current : (list.find(a => a.status === "online") || list[0])?.id || "");
    }, [path]);
    useEffect(() => {
        const ctrl = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        async function poll() {
            try { await refresh(ctrl.signal); }
            catch (e) { if (!ctrl.signal.aborted) setLoadError((e as Error).message); }
            finally { if (!ctrl.signal.aborted) timer = setTimeout(poll, 3500); }
        }
        poll(); return () => { ctrl.abort(); clearTimeout(timer); };
    }, [refresh]);
    useEffect(() => {
        if (!fromTask) return;
        const ctrl = new AbortController();
        call<InboxItem>("/orgs/" + org + "/inbox/channels/" + encodeURIComponent(channel!) + "/cards/" + encodeURIComponent(card!), { signal: ctrl.signal })
            .then(item => {
                if (ctrl.signal.aborted) return;
                if (item.state?.kind !== "coding" || item.status !== "open") throw new Error("This coding task is unavailable or completed.");
                setPrompt(item.state.prompt);
            }).catch(e => { if (!ctrl.signal.aborted) setError(e.message); });
        return () => ctrl.abort();
    }, [org, fromTask]);
    const agent = agents.find(a => a.id === id);
    const preferred = agents.find(a => a.id === draft.agentId);
    useEffect(() => {
        if (pair && agents.some(a => a.id === pair.id && a.status !== "pairing")) setPair(undefined);
    }, [pair, agents]);
    async function register() {
        setBusy(true); setError("");
        try {
            const result = await call<{ id: string; code: string }>(path, { body: { name } });
            setPair(result); setName(""); setShowPair(false); await refresh(); setId(result.id);
        } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
    }
    async function revoke() {
        if (!agent || !window.confirm("Revoke " + agent.name + " and disconnect its sessions?")) return;
        setBusy(true); setError("");
        try { await call(path + "/" + agent.id + "/revoke", { body: {} }); setPair(undefined); await refresh(); }
        catch (e) { setError((e as Error).message); } finally { setBusy(false); }
    }
    return <>
        <aside><a href={back}>{fromTask ? "← Back to coding task" : "← Workspace"}</a><h2>Machines</h2>
            <nav aria-label="Registered machines">{agents.map(a => <button key={a.id} aria-current={id === a.id ? "page" : undefined}
                onClick={() => { setId(a.id); setShowPair(false); }}><strong>{a.name}</strong><small>{a.status}</small></button>)}</nav>
            <button className="pair-toggle" onClick={() => setShowPair(true)}>+ Register machine</button></aside>
        <main className="coding-main">
            {(error || loadError) && <p role="alert">{error || loadError}</p>}
            <form id="defaults" className="coding-setup" onSubmit={e => {e.preventDefault(); saveDefaults();}}>
                <h2>Agent settings</h2>
                <div className="coding-actions">
                    <label>Default machine<select disabled={!defaults || !loaded || busy} value={draft.agentId ?? ""} onChange={e => {setSaved(false); const agentId = e.target.value || null; setDraft(previous => ({...previous, agentId}));}}>
                        <option value="">Any eligible machine</option>
                        {draft.agentId && !agents.some(a => a.id === draft.agentId) && <option value={draft.agentId}>Unavailable machine</option>}
                        {agents.filter(a => a.status === "online" || a.status === "offline").map(a =>
                            <option value={a.id} key={a.id}>{a.name} · {a.status}{a.runner?.connected ? " · automatic runner" : ""}</option>)}
                    </select></label>
                    <label>Default provider<select disabled={!defaults || !loaded || busy} value={draft.provider ?? ""} onChange={e => {setSaved(false); const provider = e.target.value as Defaults["provider"] || null; setDraft(previous => ({...previous, provider}));}}>
                        <option value="">Use agent preference</option><option value="codex">Codex</option><option value="claude">Claude Code</option>
                    </select></label>
                    {(["codex","claude"] as const).map(provider => <label key={provider}>
                        {provider === "codex" ? "Codex" : "Claude Code"} model
                        <input list={"coding-models-" + provider} maxLength={200} disabled={!defaults || busy}
                            placeholder="CLI default" value={draft.models?.[provider] ?? ""}
                            onChange={e => {const model = e.target.value; setSaved(false);
                                setDraft(previous => ({...previous, models: {...previous.models, [provider]: model || null}}));}}/>
                    </label>)}
                    <button className="inbox-primary" disabled={!defaults || busy}>Save defaults</button>
                </div>
                {preferred?.runner && <p>Checkout <code>{preferred.runner.workspace}</code><br/>
                    Workflow <code>{preferred.runner.flowId}</code> · {preferred.runner.provider}</p>}
                {preferred && (!preferred.runner?.connected || (query.get("flowId") && query.get("flowId") !== preferred.runner.flowId)) &&
                    <p>To run automatic tasks for this workflow, start the paired agent with <code>--auto-flow {query.get("flowId") || "<workflow UUID>"}</code>.</p>}
                <small>New tasks wait for the selected machine to be online and enabled for their workflow.</small>
                {saved && <p role="status">Defaults saved</p>}
            </form>
            {fromTask && <section className="coding-task"><strong>Coding task</strong><p className="message-text">{prompt || "Loading task…"}</p></section>}
            {(showPair || (loaded && !agents.length)) && <form className="coding-pair" onSubmit={e => { e.preventDefault(); register(); }}>
                <h2>Register a machine</h2><label>Machine name<input required autoFocus maxLength={80} value={name} placeholder="Development laptop" onChange={e => setName(e.target.value)} /></label>
                <button className="inbox-primary" disabled={busy || !name.trim()}>Create pairing code</button></form>}
            {agent && !showPair && <>{agent.status === "online" && (!fromTask || prompt)
                ? <TerminalPanel key={agent.id} defaultProvider={defaults?.provider} defaultModels={defaults?.models} org={org} agent={agent.id} name={agent.name} prompt={prompt || undefined} />
                : <section className="coding-setup"><h2>{agent.name}</h2>
                    {agent.status === "pairing" && <><p>Install the agent on your coding machine with Node.js 20.17 or later.</p>
                        <pre>npm install --global {apiUrl}/coding-agent/workforce-agent.tgz</pre>
                        <p>From the directory where you want Claude Code or Codex to work, run</p>
                        <pre>workforce-agent register --server {apiUrl} --workspace .</pre>
                        {pair?.id === agent.id ? <><p>Enter this single-use code at the prompt within ten minutes.</p><code className="pair-code">{pair.code}</code></> :
                        <p>Use the code shown when this registration was created. If you lost it, revoke this registration and create another.</p>}</>}
                    {agent.status === "expired" && <p>The pairing code expired. Revoke this registration and register again.</p>}
                    {(agent.status === "offline" || agent.status === "pairing") && <><p>After registration, keep the agent running on the machine.</p><pre>workforce-agent start</pre></>}
                </section>}
                <button className="revoke-agent" disabled={busy} onClick={revoke}>Revoke registration</button></>}
            {!loaded && !loadError && <p role="status">Loading machines…</p>}
        </main></>;
}

export default function Coding() {
    const [orgs, setOrgs] = useState<Org[]>([]);
    const [org, setOrg] = useState("");
    const [error, setError] = useState("");
    useEffect(() => {
        const ctrl = new AbortController();
        call<Org[]>("/orgs", { signal: ctrl.signal }).then(all => {
            if (ctrl.signal.aborted) return;
            const allowed = all.filter(o => ["admin", "maintainer", "developer"].includes(o.role));
            setOrgs([...new Map(allowed.map(o => [o.orgId, o])).values()]);
            const initial = requestedOrg ? allowed.find(o => o.orgId === requestedOrg) : allowed[0];
            if (initial) setOrg(initial.orgId); else setError("Choose an organization where you have developer, maintainer or admin access.");
        }).catch(e => { if (!ctrl.signal.aborted) setError(e.message); });
        return () => ctrl.abort();
    }, []);
    return <div className="coding-page"><header className="coding-header"><div><span>Excelsior</span><h1>Coding sessions</h1></div>
        {orgs.length > 1 && <select aria-label="Organization" value={org} onChange={e => { window.location.search = new URLSearchParams({ view: "coding", orgId: e.target.value }).toString(); }}>
            <option hidden value="">Select organization</option>{orgs.map(o => <option key={o.orgId}>{o.orgId}</option>)}</select>}</header>
        {org ? <div className="workforce-inbox coding-layout"><Machines org={org} key={org} /></div> :
            <main className="coding-setup">{error ? <p role="alert">{error}</p> : <p>Loading organizations…</p>}<a href="?">Channel inbox</a></main>}</div>;
}
