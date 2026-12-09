import { FormEvent, useCallback, useEffect, useState } from "react";
import { WorkforceAPIClient } from "workforce-api-client";
import type { CodingAgent, CodingAgentPairing } from "workforce-core/model";
import { shallow } from "zustand/shallow";
import { workforceApiUrl } from "../../config";
import { CodingState, codingStore } from "../../state/store.coding";
import { alertClass, buttonClass, inputClass, linkClass, panelClass, primaryButtonClass } from "../_layout/classes";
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

const preClass = "block select-all whitespace-pre-wrap break-all bg-bg-200 p-3";

const MachineSetupComponent = (props: { agent: CodingAgent, pairing?: CodingAgentPairing }) => {
    const { agent, pairing } = props;
    return (
        <section className={panelClass + " mb-4 space-y-2"}>
            <h2 className="font-excelsior text-3xl">{agent.name}</h2>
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
        <form className={panelClass + " mb-4 grid max-w-xl justify-items-start gap-4"} onSubmit={submit}>
            <h2 className="font-excelsior text-3xl">Register a machine</h2>
            <label className="w-full">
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
            <aside className="border-b border-border-100 bg-bg-200 px-4 py-6 md:border-b-0 md:border-r">
                <a className={linkClass} href={"?" + backQuery.toString()}>{runId ? "← Back to coding task" : "← Workspace"}</a>
                <h2 className="mb-2 mt-6 font-semibold">Machines</h2>
                <nav aria-label="Registered machines" className="grid gap-1">
                    {agents.map((a) => (
                        <button
                            key={a.id}
                            aria-current={selectedId === a.id ? "page" : undefined}
                            onClick={() => {
                                setSelectedId(a.id);
                                setShowPair(false);
                            }}
                            className="grid w-full rounded-md p-2.5 text-left hover:bg-bg-000 aria-[current=page]:bg-bg-000"
                        >
                            <strong>{a.name}</strong>
                            <small className="capitalize text-text-400">{a.status}</small>
                        </button>
                    ))}
                </nav>
                <div className="mt-4 flex flex-wrap gap-2">
                    <button className={buttonClass} onClick={() => setShowPair(true)}>+ Register machine</button>
                    <button className={buttonClass} onClick={refreshAgents}>Refresh</button>
                </div>
            </aside>
            <main className="min-w-0 p-[clamp(15px,3vw,38px)]">
                {error && <p role="alert" className={alertClass + " mb-4"}>{error}</p>}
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
                    <section className={panelClass + " mb-4"}>
                        <strong>Coding task</strong>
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
                        <button className={buttonClass + " mt-3 text-sm text-danger-100"} disabled={busy} onClick={revoke}>
                            Revoke registration
                        </button>
                    </>
                )}
                {!agentsLoaded && !error && <p role="status">Loading machines…</p>}
            </main>
        </>
    );
};
