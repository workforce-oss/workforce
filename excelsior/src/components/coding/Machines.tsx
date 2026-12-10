import { FormEvent, ReactNode, useCallback, useEffect, useState } from "react";
import { WorkforceAPIClient } from "workforce-api-client";
import type { CodingAgent, CodingAgentPairing } from "workforce-core/model";
import { shallow } from "zustand/shallow";
import { workforceApiUrl } from "../../config";
import { CodingState, codingStore } from "../../state/store.coding";
import { HiArrowPath, HiCheck, HiChevronLeft, HiOutlineClipboard, HiPlus } from "react-icons/hi2";
import { alertClass, buttonClass, iconButtonClass, inputClass, mutedClass, navLinkClass, panelClass, panelTitleClass, primaryButtonClass, sidebarClass, sidebarItemClass, sidebarTitleClass } from "../_layout/classes";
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

const preClass = "block select-all whitespace-pre-wrap break-all font-mono text-sm";

const stepClass = "grid gap-2 border-l-2 border-border-100 pl-4";

const agentDotClass = (status: CodingAgent["status"]): string => {
    if (status === "online") {
        return "bg-accent-secondary-000";
    }
    return "bg-text-500";
};

/**
 * A command or code to type on the coding machine, with a copy button.
 */
const CopyableComponent = (props: { text: string, label: string }) => {
    const [copied, setCopied] = useState(false);
    const copy = () => {
        navigator.clipboard.writeText(props.text).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        }).catch((e: Error) => console.error(`copy() error=${e.message}`));
    };
    return (
        <div className="flex items-start gap-2 rounded-md bg-bg-200 py-1.5 pl-3 pr-1.5">
            <code className={preClass + " min-w-0 flex-1 py-1.5"}>{props.text}</code>
            <button type="button" className={iconButtonClass} aria-label={copied ? "Copied" : "Copy " + props.label} title={copied ? "Copied" : "Copy"} onClick={copy}>
                {copied ? <HiCheck aria-hidden="true" size={16} /> : <HiOutlineClipboard aria-hidden="true" size={16} />}
            </button>
        </div>
    );
};

const installCommand = `npm install --global ${workforceApiUrl}/coding-agent/workforce-agent.tgz`;

const registerCommand = `workforce-agent register --server ${workforceApiUrl} --workspace . && workforce-agent start`;

/**
 * Every step from a fresh machine to a connected agent, with the pairing code step supplied by the caller.
 */
const RegistrationStepsComponent = (props: { codeStep: ReactNode }) => {
    return (
        <ol className="grid gap-5">
            <li className={stepClass}>
                <p><span className="font-semibold">1. Prepare the machine.</span> The agent needs Node.js 20.17 or later. Check the version with</p>
                <CopyableComponent label="Node.js version command" text="node --version" />
                <p className={mutedClass}>If the command is missing or the version is older, install the LTS release from nodejs.org first.</p>
                <p>It also needs Claude Code or Codex. Install either one, then run it once (claude or codex) to sign in.</p>
                <CopyableComponent label="Claude Code install command" text="npm install --global @anthropic-ai/claude-code" />
                <CopyableComponent label="Codex install command" text="npm install --global @openai/codex" />
            </li>
            <li className={stepClass}>
                <p><span className="font-semibold">2. Install the agent</span> from this Workforce server.</p>
                <CopyableComponent label="agent install command" text={installCommand} />
            </li>
            <li className={stepClass}>
                <p className="font-semibold">3. Get a pairing code.</p>
                {props.codeStep}
            </li>
            <li className={stepClass}>
                <p><span className="font-semibold">4. Register and start the agent.</span> In a terminal, go to the folder where terminals should start and run</p>
                <CopyableComponent label="register command" text={registerCommand} />
                <p className={mutedClass}>Enter the pairing code from step 3 when it asks. If that folder is a Git checkout, it becomes the machine's first repository; add others with workforce-agent repo add. Leave the agent running; closing the terminal disconnects the machine.</p>
            </li>
        </ol>
    );
};

const MachineSetupComponent = (props: { agent: CodingAgent, pairing?: CodingAgentPairing, onRefresh: () => void }) => {
    const { agent, pairing } = props;
    let codeStep: ReactNode = (
        <p className={mutedClass}>The code was shown once, when you created this registration. If you no longer have it, revoke this registration and register the machine again.</p>
    );
    if (pairing?.id === agent.id) {
        codeStep = (
            <>
                <CopyableComponent label="pairing code" text={pairing.code} />
                <p className={mutedClass}>It works once, for ten minutes.</p>
            </>
        );
    }
    return (
        <section className={panelClass + " max-w-3xl space-y-5"}>
            <h2 className={panelTitleClass}>{agent.name}</h2>
            {agent.status === "pairing" && <RegistrationStepsComponent codeStep={codeStep} />}
            {agent.status === "expired" && <p>The pairing code expired before the machine used it. Revoke this registration and register the machine again.</p>}
            {agent.status === "offline" && (
                <div className={stepClass}>
                    <p>This machine is registered but not connected. On it, start the agent and leave it running.</p>
                    <CopyableComponent label="start command" text="workforce-agent start" />
                    <p className={mutedClass}>If you registered with --config, pass the same --config here.</p>
                </div>
            )}
            {(agent.status === "pairing" || agent.status === "offline") && (
                <p className={mutedClass + " flex flex-wrap items-center gap-2"}>
                    This page checks again when you come back to it.
                    <button type="button" className={buttonClass + " text-sm"} onClick={props.onRefresh}>Check now</button>
                </p>
            )}
        </section>
    );
};

/**
 * The repositories the machine reported. Workforce matches them to a flow's coding tool by their origin.
 */
const MachineRepositoriesComponent = (props: { agent: CodingAgent }) => {
    const repositories = props.agent.repositories ?? [];
    return (
        <section className={panelClass + " max-w-3xl space-y-3"}>
            <h2 className={panelTitleClass}>Repositories</h2>
            {repositories.length ? (
                <ul className="grid gap-1">
                    {repositories.map((repository) => (
                        <li key={repository.repository} className="flex flex-wrap items-baseline gap-x-2">
                            <span className="font-mono text-sm">{repository.repository}</span>
                            {repository.buildProfiles.length > 0 && (
                                <span className={mutedClass + " text-xs"}>build profiles: {repository.buildProfiles.join(", ")}</span>
                            )}
                        </li>
                    ))}
                </ul>
            ) : (
                <p className={mutedClass}>{props.agent.status === "online" ? "This machine has no repositories." : "The machine reports its repositories when it connects."}</p>
            )}
            <p>To add a checkout, or clone a repository, run this on the machine:</p>
            <CopyableComponent label="add repository command" text="workforce-agent repo add <directory or URL>" />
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
    const codeStep = (
        <form className="grid max-w-md justify-items-start gap-3" onSubmit={submit}>
            <label className="grid w-full gap-1 text-sm font-medium">
                Name the machine so you can tell it apart later
                <input
                    required
                    maxLength={80}
                    value={name}
                    placeholder="Development laptop"
                    onChange={(e) => setName(e.target.value)}
                    className={inputClass}
                />
            </label>
            <button className={primaryButtonClass} disabled={props.busy || !name.trim()}>Get pairing code</button>
        </form>
    );
    return (
        <section className={panelClass + " max-w-3xl space-y-5"}>
            <div className="grid gap-1">
                <h2 className={panelTitleClass}>Register a machine</h2>
                <p>Run Claude Code or Codex on your own computer from Excelsior chats and coding tasks. Do these steps on that computer.</p>
            </div>
            <RegistrationStepsComponent codeStep={codeStep} />
        </section>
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
                        ) : <MachineSetupComponent agent={agent} pairing={pairing} onRefresh={refreshAgents} />}
                        {(agent.status === "online" || agent.status === "offline") && <MachineRepositoriesComponent agent={agent} />}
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
