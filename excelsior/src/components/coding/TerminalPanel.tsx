import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { accessToken, base } from "../inbox/api";

type Session = { id: string; provider: string; model?: string; started: string };
const providerName = (provider: string) => provider === "claude" ? "Claude Code" : "Codex";

export function TerminalPanel({ org, agent, name, prompt, defaultProvider, defaultModels }: { defaultModels?: Record<string, string | null>; defaultProvider?: string | null; org: string; agent: string; name: string; prompt?: string }) {
    const host = useRef<HTMLDivElement>(null);
    const terminal = useRef<Terminal>();
    const socket = useRef<WebSocket>();
    const active = useRef<string>();
    const [sessions, setSessions] = useState<Session[]>([]);
    const [workspace, setWorkspace] = useState("");
    const [status, setStatus] = useState("Connecting…");
    const [provider, setProvider] = useState(defaultProvider || "claude");
    useEffect(() => { setProvider(defaultProvider || "claude"); }, [defaultProvider]);
    const [modelSelection, setModelSelection] = useState(false);
    const [choices, setChoices] = useState<Record<string, string[]>>({});
    const [overrides, setOverrides] = useState<Record<string,string>>({});
    const model = overrides[provider] ?? defaultModels?.[provider] ?? "";
    const [attached, setAttached] = useState("");
    const [busy, setBusy] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const [error, setError] = useState("");

    function send(payload: object) {
        if (socket.current?.readyState !== WebSocket.OPEN) return false;
        socket.current.send(JSON.stringify(payload)); return true;
    }
    useEffect(() => {
        let closed = false;
        let ws: WebSocket | undefined;
        const term = new Terminal({ cursorBlink: true, fontSize: 14, scrollback: 1000, screenReaderMode: true,
            theme: { background: "#14211f", foreground: "#e6ede6", cursor: "#98e0bf" } });
        const fit = new FitAddon();
        term.loadAddon(fit); term.open(host.current!); terminal.current = term;
        const resize = () => {
            const dim = fit.proposeDimensions();
            if (dim) term.resize(Math.max(2, Math.min(400, dim.cols)), Math.max(2, Math.min(160, dim.rows)));
        };
        const observer = new ResizeObserver(resize);
        observer.observe(host.current!); resize();
        term.onData(data => {
            if (active.current) {
                for (let offset = 0; offset < data.length; offset += 8192) {
                    send({ type: "input", id: active.current, data: data.slice(offset, offset + 8192) });
                }
            }
        });
        term.onResize(({ cols, rows }) => { if (active.current) send({ type: "resize", id: active.current, cols, rows }); });
        active.current = undefined;
        setWorkspace(""); setAttached(""); setError(""); setStatus("Connecting…"); setSessions([]); setBusy(false);
        setModelSelection(false); setChoices({});
        let requestedModels = false;
        let lastList = Date.now();
        const timer = window.setInterval(() => {
            if (Date.now() - lastList > 16000 && ws?.readyState === WebSocket.OPEN) {
                ws.close(); return;
            }
            send({ type: "list" });
        }, 4000);
        accessToken().then(token => {
            if (closed) return;
            const url = new URL(base.replace(/\/$/, "") + "/coding-agent/terminal/" + encodeURIComponent(org) + "/" + encodeURIComponent(agent), window.location.href);
            url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
            ws = new WebSocket(url); socket.current = ws;
            ws.onopen = () => ws!.send(JSON.stringify({ token }));
            ws.onmessage = event => {
                if (closed) return;
                const msg = JSON.parse(event.data);
                switch (msg.type) {
                    case "ready": send({ type: "list" }); break;
                    case "models": setChoices(msg.options); break;
                    case "sessions":
                        setModelSelection(msg.modelSelection === true);
                        if (msg.modelSelection && !requestedModels) requestedModels = send({type:"models"});
                        lastList = Date.now(); setWorkspace(msg.workspace); setSessions(msg.sessions); setStatus(current => current === "Connecting…" ? "" : current); break;
                    case "attached":
                        term.reset(); active.current = msg.id; setAttached(msg.id); setBusy(false); setError(""); setStatus(""); term.focus();
                        send({ type: "list" }); break;
                    case "output": if (msg.id === active.current) term.write(msg.data); break;
                    case "exit":
                    case "detached":
                        if (msg.id === active.current) {
                            active.current = undefined; setAttached("");
                            setStatus(msg.type === "exit" ? "Session ended (exit " + msg.exitCode + ")." : "Session opened in another tab.");
                        }
                        setBusy(false); send({ type: "list" }); break;
                    case "error": setError(msg.message); setBusy(false); break;
                    case "offline": ws?.close(); break;
                }
            };
            ws.onclose = () => {
                if (closed) return;
                active.current = undefined; setAttached(""); setWorkspace(""); setBusy(false);
                setStatus("Disconnected. Reconnect to open a running session.");
            };
        }).catch(e => { if (!closed) { setError(e.message); setStatus(""); } });
        return () => {
            closed = true; clearInterval(timer); observer.disconnect(); ws?.close();
            active.current = undefined; socket.current = undefined; terminal.current = undefined; term.dispose();
        };
    }, [org, agent, attempt]);

    function open(id?: string) {
        const term = terminal.current;
        if (!term || busy) return;
        setError("");
        setBusy(send({ type: id ? "attach" : "start", id: id || crypto.randomUUID(), provider,
            model: id ? undefined : model || undefined, prompt: id ? undefined : prompt, cols: term.cols, rows: term.rows }));
    }
    return <section className="coding-console"><header><div><h2>{name}</h2>{workspace && <code>{workspace}</code>}</div>
        <div className="coding-actions"><select aria-label="Coding provider" value={provider} onChange={e => setProvider(e.target.value)}>
            <option value="claude">Claude Code</option><option value="codex">Codex</option></select>
            <input aria-label="Session model" placeholder="CLI default" list={"coding-models-" + provider}
                maxLength={200} value={model} onChange={e => setOverrides({...overrides,[provider]:e.target.value})}/>
            {Object.entries(choices).map(([name, models]) => <datalist key={name} id={"coding-models-" + name}>
                {models.map(id => <option key={id} value={id}/>)}
            </datalist>)}
            {workspace && model && !modelSelection && <small>Update this machine’s agent to launch with a specific model.</small>}
            <button className="inbox-primary" disabled={!workspace || busy || (!!model && !modelSelection)} onClick={() => open()}>Start session</button></div></header>
        {sessions.length > 0 && <nav aria-label="Running sessions">{sessions.map(s => <button key={s.id} aria-current={s.id === attached ? "page" : undefined}
            disabled={busy || !workspace} onClick={() => open(s.id)}>{providerName(s.provider)}{s.model && " · " + s.model} · {new Date(s.started).toLocaleTimeString()}</button>)}</nav>}
        <div className="coding-terminal" aria-label="Coding terminal" ref={host} />
        <footer>{error && <span role="alert">{error}</span>}{status && <span role="status">{status}</span>}
            {!workspace && <button onClick={() => setAttempt(n => n + 1)}>Reconnect</button>}
            {attached && <button onClick={() => { if (window.confirm("End this coding session?")) send({ type: "stop", id: attached }); }}>End session</button>}
        </footer></section>;
}
