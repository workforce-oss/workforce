import { FormEvent, useCallback, useEffect, useState } from "react";
import { WorkforceAPIClient } from "workforce-api-client";
import type { CodingAgent, CodingAgentPairing } from "workforce-core/model";
import { shallow } from "zustand/shallow";
import { workforceApiUrl } from "../../config";
import { CodingState, codingStore } from "../../state/store.coding";
import { HiArrowPath, HiChevronLeft, HiPlus } from "react-icons/hi2";
import { alertClass, buttonClass, iconButtonClass, inputClass, navLinkClass, panelClass, panelTitleClass, primaryButtonClass, sidebarClass, sidebarItemClass, sidebarTitleClass } from "../_layout/classes";
import { CodingPreferencesComponent } from "./Preferences";
import { TerminalPanelComponent } from "./TerminalPanel";

const codingSelector = (state: CodingState) => {
    return {
        agents: state.agents,
        agentsLoaded: state.agentsLoaded,
        preferences: state.preferences,
        loadAgents: state.loadAgents,
        loadPreferences: state.loadPreferences,
        pairAgent: state.pairAgent,
        revokeAgent: state.revokeAgent,
    };
};

const preClass = "block select-all whitespace-pre-wrap break-all rounded-md bg-bg-200 p-3 font-mono text-sm";

const agentDotClass = (status: CodingAgent["status"]): string => {
    if (status === "online") {
        return "bg-accent-secondary-000";
    }
    return "bg-text-500";
};

const MachineSetupComponent = (props: { agent: CodingAgent, pairing?: CodingAgentPairing }) => {
    const { agent, pairing } = props;
    return (
        <section className={panelClass + " space-y-2"}>
            <h2 className={panelTitleClass}>{agent.name}</h2>
            {agent.status === "pairing" && (
                <>
                    <p>Install the agent on your coding machine with Node.js 20.17 or later.</p>
                    <pre className={preClass}>npm install --global {workforceApiUrl}/coding-agent/workforce-agent.tgz</pre>
                    <p>From the directory where you want Claude Code or Codex to work, run</p>
                    <pre className={preClass}>workforce-agent register --server {workforceApiUrl} --workspace .</pre>
                    {pairing?.id === agent.id ? (
                        <>
                            <p>Enter this single-use code at the prompt within ten minutes.</p>
                            <code className={preClass}>{pairing.code}</code>
                        </>
                    ) : (
                        <p>Use the code shown when this registration was created. If you lost it, revoke this registration and create another.</p>
                    )}
                </>
            )}
            {agent.status === "expired" && <p>The pairing code expired. Revoke this registration and register again.</p>}
            {(agent.status === "offline" || agent.status === "pairing") && (
                <>
                    <p>After registration, keep the agent running on the machine.</p>
                    <pre className={preClass}>workforce-agent start</pre>
                </>
            )}
        </section>
    );
};

const PairMachineComponent = (props: { busy: boolean, onPair: (name: string) => void }) => {
    const [name, setName] = useState("");
    const submit = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        props.onPair(name);
        setName("");
    };
    return (
        <form className={panelClass + " grid max-w-xl justify-items-start gap-4"} onSubmit={submit}>
            <h2 className={panelTitleClass}>Register a machine</h2>
            <label className="grid w-full gap-1 text-sm font-medium">
                Machine name
                <input
                    required
                    autoFocus
                    maxLength={80}
                    value={name}
                    placeholder="Development laptop"
                    onChange={(e) => setName(e.target.value)}
                    className={inputClass}
                />
            </label>
            <button className={primaryButtonClass} disabled={props.busy || !name.trim()}>Create pairing code</button>
        </form>
    );
};

/**
 * The user's registered machines, their settings and a terminal on the selected one.
 */
export const MachinesComponent = (props: { orgId: string }) => {
    const { orgId } = props;
    const { agents, agentsLoaded, preferences, loadAgents, loadPreferences, pairAgent, revokeAgent } = codingStore(codingSelector, shallow);
    const query = new URLSearchParams(window.location.search);
    const runId = query.get("orgId") === orgId ? query.get("runId") : null;
    const channelId = query.get("orgId") === orgId ? query.get("channelId") : null;
    const flowId = query.get("flowId") ?? undefined;
    const [selectedId, setSelectedId] = useState("");
    const [pairing, setPairing] = useState<CodingAgentPairing>();
    const [showPair, setShowPair] = useState(false);
    const [prompt, setPrompt] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    const refreshAgents = useCallback(() => {
        loadAgents(orgId).catch((e: Error) => setError(e.message));
    }, [orgId, loadAgents]);

    useEffect(() => {
        refreshAgents();
        loadPreferences(orgId).catch((e: Error) => setError(e.message));
        // Machines pair and connect elsewhere; re-read them when the user comes back.
        window.addEventListener("focus", refreshAgents);
        return () => {
            window.removeEventListener("focus", refreshAgents);
        };
    }, [orgId, refreshAgents, loadPreferences]);

    useEffect(() => {
        if (!runId) {
            return;
        }
        WorkforceAPIClient.CodingRunAPI.get(runId, { orgId }).then((run) => {
            if (run.mode !== "manual" || run.status !== "open") {
                throw new Error("This coding task is unavailable or completed.");
            }
            setPrompt(run.prompt);
        }).catch((e: Error) => setError(e.message));
    }, [orgId, runId]);

    // Select the preferred machine once, then keep the selection while it exists.
    useEffect(() => {
        if (!agentsLoaded) {
            return;
        }
        setSelectedId((current) => {
            if (agents.some((agent) => agent.id === current)) {
                return current;
            }
            const preferred = agents.find((agent) => agent.id === preferences?.agentId);
            const online = agents.find((agent) => agent.status === "online");
            return (preferred ?? online ?? agents[0])?.id ?? "";
        });
    }, [agents, agentsLoaded, preferences?.agentId]);

    useEffect(() => {
        if (pairing && agents.some((agent) => agent.id === pairing.id && agent.status !== "pairing")) {
            setPairing(undefined);
        }
    }, [pairing, agents]);

    const pair = async (name: string) => {
        setBusy(true);
        setError("");
        try {
            const created = await pairAgent(orgId, name);
            setPairing(created);
            setShowPair(false);
            setSelectedId(created.id);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };

    const agent = agents.find((a) => a.id === selectedId);

    const revoke = async () => {
        if (!agent || !window.confirm("Revoke " + agent.name + " and disconnect its sessions?")) {
            return;
        }
        setBusy(true);
        setError("");
        try {
            await revokeAgent(orgId, agent.id);
            setPairing(undefined);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };

    const backQuery = new URLSearchParams({ orgId });
    if (flowId) {
        backQuery.set("flowId", flowId);
    }
    if (channelId) {
        backQuery.set("channelId", channelId);
    }
    if (runId) {
        backQuery.set("runId", runId);
    } else if (query.get("threadId")) {
        backQuery.set("threadId", query.get("threadId")!);
    }
    const showTerminal = agent?.status === "online" && (!runId || !!prompt);

    return (
        <>
            <aside className={sidebarClass + " border-b px-3 py-4 md:border-b-0 md:border-r"}>
                <a className={navLinkClass + " -ml-1 inline-flex items-center gap-1 text-sm"} href={"?" + backQuery.toString()}>
                    <HiChevronLeft aria-hidden="true" size={14} />
                    {runId ? "Back to coding task" : "Back to workspace"}
                </a>
                <div className="mb-1 mt-5 flex items-center justify-between">
                    <h2 className={sidebarTitleClass + " mb-0"}>Machines</h2>
                    <button className={iconButtonClass} aria-label="Refresh machines" title="Refresh" onClick={refreshAgents}>
                        <HiArrowPath aria-hidden="true" size={14} />
                    </button>
                </div>
                <nav aria-label="Registered machines" className="grid gap-0.5">
                    {agents.map((a) => (
                        <button
                            key={a.id}
                            aria-current={selectedId === a.id ? "page" : undefined}
                            onClick={() => {
                                setSelectedId(a.id);
                                setShowPair(false);
                            }}
                            className={sidebarItemClass}
                        >
                            <span className="truncate text-sm font-medium">{a.name}</span>
                            <span className="flex items-center gap-1.5 text-xs capitalize text-text-400">
                                <span aria-hidden="true" className={"h-1.5 w-1.5 rounded-full " + agentDotClass(a.status)} />
                                {a.status}
                            </span>
                        </button>
                    ))}
                </nav>
                <button className={buttonClass + " mt-2 inline-flex items-center gap-1.5 text-sm"} onClick={() => setShowPair(true)}>
                    <HiPlus aria-hidden="true" size={14} />
                    Register machine
                </button>
            </aside>
            <main className="min-w-0 space-y-4 p-[clamp(15px,3vw,32px)]">
                {error && <p role="alert" className={alertClass}>{error}</p>}
                <CodingPreferencesComponent
                    orgId={orgId}
                    flowId={flowId}
                    onSaved={(saved) => {
                        if (saved.agentId) {
                            setSelectedId(saved.agentId);
                        }
                    }}
                />
                {runId && (
                    <section className={panelClass}>
                        <h2 className="text-sm font-semibold text-text-300">Coding task</h2>
                        <p className="mt-1 whitespace-pre-wrap">{prompt || "Loading task…"}</p>
                    </section>
                )}
                {(showPair || (agentsLoaded && !agents.length)) && <PairMachineComponent busy={busy} onPair={pair} />}
                {agent && !showPair && (
                    <>
                        {showTerminal ? (
                            <TerminalPanelComponent
                                key={agent.id}
                                orgId={orgId}
                                agentId={agent.id}
                                name={agent.name}
                                prompt={prompt || undefined}
                                defaultProvider={preferences?.provider}
                                defaultModels={preferences?.models}
                            />
                        ) : <MachineSetupComponent agent={agent} pairing={pairing} />}
                        <button className={buttonClass + " text-sm text-danger-100"} disabled={busy} onClick={revoke}>
                            Revoke registration
                        </button>
                    </>
                )}
                {!agentsLoaded && !error && <p role="status" className="text-text-400">Loading machines…</p>}
            </main>
        </>
    );
};
