import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";
import { CodingAgentTerminalEvent, CodingAgentTerminalSocketAPI, WorkforceAPIClient } from "workforce-api-client";
import { claudeModelAliases } from "workforce-core/model";
import { alertClass, buttonClass, inputClass, panelTitleClass, primaryButtonClass } from "../_layout/classes";

type Session = { id: string, provider: string, model?: string, started: string };

const inputChunkSize = 8192;

const providerName = (provider: string): string => {
    return provider === "claude" ? "Claude Code" : "Codex";
};

const createTerminal = (host: HTMLDivElement): { terminal: Terminal, fit: FitAddon } => {
    // xterm draws on a canvas, so it needs concrete colors rather than theme classes.
    const terminal = new Terminal({
        cursorBlink: true,
        fontSize: 14,
        scrollback: 1000,
        screenReaderMode: true,
        theme: {
            background: "#14211f",
            foreground: "#e6ede6",
            cursor: "#98e0bf",
        },
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host);
    return { terminal, fit };
};

export const TerminalPanelComponent = (props: {
    orgId: string,
    agentId: string,
    name: string,
    prompt?: string,
    defaultProvider?: string,
    defaultModels?: Record<string, string | undefined>,
}) => {
    const { orgId, agentId, name, prompt, defaultProvider, defaultModels } = props;
    const host = useRef<HTMLDivElement>(null);
    const terminal = useRef<Terminal>();
    const socket = useRef<CodingAgentTerminalSocketAPI>();
    const active = useRef<string>();
    const [sessions, setSessions] = useState<Session[]>([]);
    const [workspace, setWorkspace] = useState("");
    const [status, setStatus] = useState("Connecting…");
    const [provider, setProvider] = useState(defaultProvider ?? "claude");
    const [modelSelection, setModelSelection] = useState(false);
    const [choices, setChoices] = useState<Record<string, string[]>>({});
    const [overrides, setOverrides] = useState<Record<string, string>>({});
    const [attached, setAttached] = useState("");
    const [busy, setBusy] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const [error, setError] = useState("");
    const model = overrides[provider] ?? defaultModels?.[provider] ?? "";

    useEffect(() => {
        setProvider(defaultProvider ?? "claude");
    }, [defaultProvider]);

    useEffect(() => {
        if (!host.current) {
            return;
        }
        const { terminal: term, fit } = createTerminal(host.current);
        terminal.current = term;
        const api = WorkforceAPIClient.CodingAgentTerminalSocketAPI(orgId, agentId);
        socket.current = api;
        let requestedModels = false;

        const send = (message: CodingAgentTerminalEvent): void => {
            api.sendTerminalMessage(message);
        };

        const resize = () => {
            const dimensions = fit.proposeDimensions();
            if (dimensions) {
                term.resize(Math.max(2, Math.min(400, dimensions.cols)), Math.max(2, Math.min(160, dimensions.rows)));
            }
        };
        const observer = new ResizeObserver(resize);
        observer.observe(host.current);
        resize();

        term.onData((data) => {
            if (!active.current) {
                return;
            }
            for (let offset = 0; offset < data.length; offset += inputChunkSize) {
                send({ type: "input", id: active.current, data: data.slice(offset, offset + inputChunkSize) });
            }
        });
        term.onResize(({ cols, rows }) => {
            if (active.current) {
                send({ type: "resize", id: active.current, cols, rows });
            }
        });

        const handleEvent = (event: CodingAgentTerminalEvent): void => {
            switch (event.type) {
                case "ready":
                    send({ type: "list" });
                    break;
                case "models":
                    setChoices(event.options as Record<string, string[]>);
                    break;
                case "sessions":
                    setModelSelection(event.modelSelection === true);
                    if (event.modelSelection && !requestedModels) {
                        requestedModels = true;
                        send({ type: "models" });
                    }
                    setWorkspace(event.workspace as string);
                    setSessions(event.sessions as Session[]);
                    setStatus((current) => current === "Connecting…" ? "" : current);
                    break;
                case "attached":
                    term.reset();
                    active.current = event.id as string;
                    setAttached(event.id as string);
                    setBusy(false);
                    setError("");
                    setStatus("");
                    term.focus();
                    send({ type: "list" });
                    break;
                case "output":
                    if (event.id === active.current) {
                        term.write(event.data as string);
                    }
                    break;
                case "exit":
                case "detached":
                    if (event.id === active.current) {
                        active.current = undefined;
                        setAttached("");
                        if (event.type === "exit") {
                            setStatus("Session ended (exit " + String(event.exitCode) + ").");
                        } else {
                            setStatus("Session opened in another tab.");
                        }
                    }
                    setBusy(false);
                    send({ type: "list" });
                    break;
                case "error":
                    setError(event.message as string);
                    setBusy(false);
                    break;
                case "offline":
                    active.current = undefined;
                    setAttached("");
                    setWorkspace("");
                    setBusy(false);
                    setStatus("The machine went offline. Reconnect to open a running session.");
                    break;
            }
        };
        const subscription = api.subscribe(handleEvent);
        send({ type: "list" });

        return () => {
            subscription.unsubscribe();
            api.close();
            observer.disconnect();
            term.dispose();
            active.current = undefined;
            socket.current = undefined;
            terminal.current = undefined;
            setWorkspace("");
            setAttached("");
            setError("");
            setStatus("Connecting…");
            setSessions([]);
            setBusy(false);
            setModelSelection(false);
            setChoices({});
        };
    }, [orgId, agentId, attempt]);

    const open = (id?: string) => {
        const term = terminal.current;
        if (!term || !socket.current || busy) {
            return;
        }
        setError("");
        setBusy(true);
        if (id) {
            socket.current.sendTerminalMessage({ type: "attach", id, provider, cols: term.cols, rows: term.rows });
            return;
        }
        socket.current.sendTerminalMessage({
            type: "start",
            id: crypto.randomUUID(),
            provider,
            model: model || undefined,
            prompt,
            cols: term.cols,
            rows: term.rows,
        });
    };

    const stop = () => {
        if (attached && window.confirm("End this coding session?")) {
            socket.current?.sendTerminalMessage({ type: "stop", id: attached });
        }
    };

    return (
        <section>
            <header className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h2 className={panelTitleClass}>{name}</h2>
                    {workspace && <code className="break-all text-text-400">{workspace}</code>}
                </div>
                <div className="flex flex-wrap items-center gap-3">
                    <select aria-label="Coding provider" value={provider} onChange={(e) => setProvider(e.target.value)} className={inputClass + " w-auto"}>
                        <option value="claude">Claude Code</option>
                        <option value="codex">Codex</option>
                    </select>
                    <input
                        aria-label="Session model"
                        placeholder="CLI default"
                        list={"coding-models-" + provider}
                        maxLength={200}
                        value={model}
                        onChange={(e) => setOverrides({ ...overrides, [provider]: e.target.value })}
                        className={inputClass + " w-auto"}
                    />
                    {/* Codex lists the models its installed CLI knows; Claude Code's aliases are fixed by its docs. */}
                    {Object.entries({ ...choices, claude: [...claudeModelAliases] }).map(([choiceProvider, models]) => (
                        <datalist key={choiceProvider} id={"coding-models-" + choiceProvider}>
                            {models.map((id) => <option key={id} value={id} />)}
                        </datalist>
                    ))}
                    {workspace && model && !modelSelection && (
                        <small>Update this machine’s agent to launch with a specific model.</small>
                    )}
                    <button
                        className={primaryButtonClass}
                        disabled={!workspace || busy || (!!model && !modelSelection)}
                        onClick={() => open()}
                    >
                        Start session
                    </button>
                </div>
            </header>
            {sessions.length > 0 && (
                <nav aria-label="Running sessions" className="mt-3 flex flex-wrap gap-1">
                    {sessions.map((session) => (
                        <button
                            key={session.id}
                            aria-current={session.id === attached ? "page" : undefined}
                            disabled={busy || !workspace}
                            onClick={() => open(session.id)}
                            className={buttonClass + " aria-[current=page]:bg-bg-000"}
                        >
                            {providerName(session.provider)}
                            {session.model && " · " + session.model}
                            {" · " + new Date(session.started).toLocaleTimeString()}
                        </button>
                    ))}
                </nav>
            )}
            <div
                ref={host}
                aria-label="Coding terminal"
                className="my-3.5 h-[clamp(300px,62dvh,900px)] overflow-hidden rounded-lg bg-bg-300 p-2.5 [&_.xterm]:h-full"
            />
            <footer className="flex flex-wrap items-center gap-3">
                {error && <span role="alert" className={alertClass}>{error}</span>}
                {status && <span role="status">{status}</span>}
                {!workspace && <button className={buttonClass} onClick={() => setAttempt((n) => n + 1)}>Reconnect</button>}
                {attached && <button className={buttonClass} onClick={stop}>End session</button>}
            </footer>
        </section>
    );
};
