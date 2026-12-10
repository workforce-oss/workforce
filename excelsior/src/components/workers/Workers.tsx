import { FormEvent, useEffect, useState } from "react";
import { anthropicModels, googleModels, groqModels, openAIModels, openAIRealtimeModels, subscriptionModels } from "workforce-core/model";
import type { WorkerConfig } from "workforce-core/model";
import { shallow } from "zustand/shallow";
import { HiChevronLeft, HiPlus } from "react-icons/hi2";
import { SessionState, sessionStore } from "../../state/store.session";
import { WorkersState, workersStore } from "../../state/store.workers";
import { inboxRoles, workspaceStore } from "../../state/store.workspace";
import { alertClass, buttonClass, inputClass, linkClass, mutedClass, navLinkClass, panelClass, panelTitleClass, primaryButtonClass, sidebarClass, sidebarItemClass, sidebarTitleClass } from "../_layout/classes";
import { PageStatusComponent, TopBarComponent } from "../_layout/TopBar";

const fieldClass = "grid gap-1 text-sm font-medium";

const sessionSelector = (state: SessionState) => {
    return {
        userId: state.userId,
        error: state.error,
        signIn: state.signIn,
    };
};

const workersSelector = (state: WorkersState) => {
    return {
        workers: state.workers,
        credentials: state.credentials,
        skills: state.skills,
        machines: state.machines,
        loaded: state.loaded,
        loadWorkers: state.loadWorkers,
        saveWorker: state.saveWorker,
        deleteWorker: state.deleteWorker,
        createCredential: state.createCredential,
    };
};

type ModelGroup = {
    provider: string;
    models: readonly string[];
};

// Subscription models run the provider's CLI that is signed in on a registered machine.
const subscriptionLabels: Record<keyof typeof subscriptionModels, string> = {
    "subscription-openai": "Codex (ChatGPT subscription)",
    "subscription-anthropic": "Claude Code (Claude subscription)",
    "subscription-google": "Gemini CLI (Google subscription)",
};

// Subscriptions that run as harness sessions, and the ACP program each needs on the machine.
const sessionPrograms: Record<string, string> = {
    "subscription-anthropic": "claude-agent-acp",
    "subscription-openai": "codex-acp",
};

const keyedModelGroups: ModelGroup[] = [
    { provider: "Anthropic", models: anthropicModels },
    { provider: "OpenAI", models: [...openAIModels, ...openAIRealtimeModels] },
    { provider: "Google", models: googleModels },
    { provider: "Groq", models: groqModels },
];

const subscriptionModel = "subscription-openai";
// Someone without a registered machine needs an API key anyway.
const defaultModel = (hasMachine: boolean): string => {
    return hasMachine ? subscriptionModel : anthropicModels[0];
};

const isSubscription = (model: unknown): boolean => {
    return typeof model === "string" && model in subscriptionModels;
};

const providerFor = (model: unknown): string | undefined => {
    return keyedModelGroups.find((group) => group.models.includes(model as string))?.provider;
};

const modelLabel = (model: unknown): string => {
    if (isSubscription(model)) {
        return subscriptionLabels[model as keyof typeof subscriptionModels];
    }
    return typeof model === "string" ? model : "";
};

const workerSummary = (worker: WorkerConfig): string => {
    if (worker.type === "human-worker") {
        return "Person";
    }
    return modelLabel(worker.variables?.model) || "AI";
};

const newWorker = (orgId: string, hasMachine: boolean): WorkerConfig => {
    return {
        orgId,
        name: "",
        description: "",
        type: "ai-worker",
        wipLimit: 2,
        skills: [],
        variables: {
            model: defaultModel(hasMachine),
        },
    };
};

// Secrets live in credentials, so a worker carries only these settings.
const settingNames: Record<string, string[]> = {
    "ai-worker": ["model", "machine", "temperature", "max_tokens", "top_p"],
    "human-worker": ["user_id"],
};

const workerSettings = (worker: WorkerConfig): Record<string, unknown> => {
    const settings: Record<string, unknown> = {};
    for (const name of settingNames[worker.type] ?? []) {
        if (worker.variables?.[name] !== undefined) {
            settings[name] = worker.variables[name];
        }
    }
    return settings;
};

const uniqueName = (base: string, taken: string[]): string => {
    let name = base;
    for (let n = 2; taken.includes(name); n++) {
        name = `${base} ${n}`;
    }
    return name;
};

const WorkerFormComponent = (props: { orgId: string, userId: string, worker: WorkerConfig, first: boolean, onSaved: (worker: WorkerConfig) => void, onDeleted: () => void }) => {
    const { orgId, userId, first } = props;
    const { credentials, skills, machines, saveWorker, deleteWorker, createCredential } = workersStore(workersSelector, shallow);
    const [draft, setDraft] = useState<WorkerConfig>(props.worker);
    const [skillText, setSkillText] = useState((props.worker.skills ?? []).join(", "));
    const [keyMode, setKeyMode] = useState<"saved" | "new">(props.worker.credential ? "saved" : "new");
    const [apiKey, setApiKey] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");

    const ai = draft.type === "ai-worker";
    const model = draft.variables?.model;
    const subscription = isSubscription(model);
    const provider = providerFor(model);
    const savedKeys = credentials.map((credential) => credential.name);
    const editing = !!draft.id;
    // A new subscription worker runs on the user's first machine unless they choose another.
    const machine = (draft.variables?.machine as string | undefined) ?? (subscription ? machines[0]?.id : undefined);
    // Another member may have given the worker their own machine; it stays unless changed.
    const othersMachine = !!machine && !machines.some((m) => m.id === machine);
    const machinesUrl = "?" + new URLSearchParams({ view: "coding", orgId }).toString();

    const update = (changes: Partial<WorkerConfig>) => {
        setNotice("");
        setDraft({ ...draft, ...changes });
    };

    const setVariable = (name: string, value: unknown) => {
        update({ variables: { ...draft.variables, [name]: value } });
    };

    const setType = (type: WorkerConfig["type"]) => {
        if (type === "human-worker") {
            update({ type, credential: undefined, variables: { user_id: userId } });
        } else {
            update({ type, variables: { model: defaultModel(machines.length > 0) } });
        }
    };

    const submit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        setNotice("");
        try {
            const worker: WorkerConfig = {
                ...draft,
                orgId,
                name: draft.name.trim(),
                skills: skillText.split(",").map((skill) => skill.trim()).filter((skill) => skill),
            };
            worker.variables = workerSettings({ ...worker, variables: { ...worker.variables, machine } });
            if (!subscription) {
                delete worker.variables.machine;
            }
            if (!ai || subscription) {
                worker.credential = undefined;
            } else if (keyMode === "new") {
                const credential = await createCredential({
                    orgId,
                    name: uniqueName(`${worker.name} ${provider ?? "API"} key`, savedKeys),
                    description: `${provider ?? "Provider"} API key for ${worker.name}`,
                    type: "ai-worker",
                    variables: { api_token: apiKey.trim() },
                });
                // Keep the saved key if saving the worker fails, so a retry doesn't store it twice.
                worker.credential = credential.name;
                setDraft({ ...draft, credential: credential.name });
                setKeyMode("saved");
                setApiKey("");
            }
            const saved = await saveWorker(worker);
            setNotice("Saved.");
            props.onSaved(saved);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };

    const remove = async () => {
        if (!draft.id || !window.confirm(`Delete ${draft.name}? Tasks can no longer be assigned to it.`)) {
            return;
        }
        setBusy(true);
        setError("");
        try {
            await deleteWorker(orgId, draft.id);
            props.onDeleted();
        } catch (e) {
            setError((e as Error).message);
            setBusy(false);
        }
    };

    const needsKey = ai && !subscription && (keyMode === "new" ? !apiKey.trim() : !draft.credential);
    const needsMachine = ai && subscription && !machine;
    const cli = modelLabel(model).replace(/ \(.*\)$/, "");

    return (
        <form className={panelClass + " grid max-w-2xl gap-5"} onSubmit={submit}>
            <div className="grid gap-1">
                <h2 className={panelTitleClass}>{editing ? draft.name || "Worker" : first ? "Add your first worker" : "Add a worker"}</h2>
                {!editing && (
                    <p className="text-sm text-text-300">
                        Workers do the tasks in your workflows. An AI worker answers with a model; a person gets tasks in their Excelsior inbox.
                        {first && " Workflows can’t run until the organization has at least one worker."}
                    </p>
                )}
            </div>

            <label className={fieldClass}>
                Name
                <input required maxLength={120} value={draft.name} placeholder="Research assistant" onChange={(e) => update({ name: e.target.value })} className={inputClass} />
            </label>
            <label className={fieldClass}>
                <span>Description <span className="font-normal text-text-400">(optional)</span></span>
                <input maxLength={500} value={draft.description} onChange={(e) => update({ description: e.target.value })} className={inputClass} />
            </label>

            <fieldset className="grid gap-2" disabled={editing}>
                <legend className="mb-1 text-sm font-medium">Who does the work</legend>
                <div className="flex flex-wrap gap-2">
                    <label className="flex items-center gap-2 rounded-md border border-border-100 px-3 py-2 text-sm has-[:checked]:border-accent-main-100">
                        <input type="radio" name="type" checked={ai} onChange={() => setType("ai-worker")} />
                        An AI model
                    </label>
                    <label className="flex items-center gap-2 rounded-md border border-border-100 px-3 py-2 text-sm has-[:checked]:border-accent-main-100">
                        <input type="radio" name="type" checked={!ai} onChange={() => setType("human-worker")} />
                        A person
                    </label>
                </div>
                {editing && <p className={mutedClass}>To change this, add a new worker.</p>}
            </fieldset>

            {ai ? (
                <>
                    <label className={fieldClass}>
                        Model
                        <select value={(model as string) ?? ""} onChange={(e) => setVariable("model", e.target.value)} className={inputClass}>
                            <optgroup label="Your subscription, no API key">
                                {Object.keys(subscriptionModels).map((id) => <option key={id} value={id}>{modelLabel(id)}</option>)}
                            </optgroup>
                            {keyedModelGroups.map((group) => (
                                <optgroup key={group.provider} label={group.provider + " API key"}>
                                    {group.models.map((id) => <option key={id} value={id}>{id}</option>)}
                                </optgroup>
                            ))}
                        </select>
                    </label>
                    {subscription ? (
                        machines.length > 0 || othersMachine ? (
                            <label className={fieldClass}>
                                Runs on
                                <select value={machine ?? ""} onChange={(e) => setVariable("machine", e.target.value)} className={inputClass}>
                                    {othersMachine && <option value={machine}>Another member’s machine</option>}
                                    {machines.map((m) => <option key={m.id} value={m.id}>{m.name}{m.status === "online" ? "" : " (offline)"}</option>)}
                                </select>
                                <span className={mutedClass + " font-normal"}>
                                    {sessionPrograms[model as string]
                                        ? <>Runs each task as a {cli} session on this machine, signed in with your subscription. Install <code>{sessionPrograms[model as string]}</code> there, sign in to {cli} and keep <code>workforce-agent start</code> running.</>
                                        : <>Each turn runs the {cli} CLI on this machine, signed in with your subscription. Sign in to {cli} there and keep <code>workforce-agent start</code> running.</>}
                                    {" "}It only works on tasks you start.
                                </span>
                            </label>
                        ) : (
                            <p className={mutedClass}>
                                A subscription runs on a machine you registered, with the {cli} CLI signed in there.
                                {" "}<a className={linkClass} href={machinesUrl}>Register a machine</a>, then come back to add this worker.
                            </p>
                        )
                    ) : (
                        <fieldset className="grid gap-2">
                            <legend className="mb-1 text-sm font-medium">{provider ?? "Provider"} API key</legend>
                            {savedKeys.length > 0 && (
                                <div className="flex flex-wrap gap-4 text-sm">
                                    <label className="flex items-center gap-2">
                                        <input type="radio" name="key" checked={keyMode === "saved"} onChange={() => setKeyMode("saved")} />
                                        Use a saved key
                                    </label>
                                    <label className="flex items-center gap-2">
                                        <input type="radio" name="key" checked={keyMode === "new"} onChange={() => setKeyMode("new")} />
                                        Enter a new key
                                    </label>
                                </div>
                            )}
                            {keyMode === "saved" && savedKeys.length > 0 ? (
                                <select aria-label="Saved key" value={draft.credential ?? ""} onChange={(e) => update({ credential: e.target.value || undefined })} className={inputClass}>
                                    <option value="">Choose a saved key</option>
                                    {savedKeys.map((name) => <option key={name} value={name}>{name}</option>)}
                                </select>
                            ) : (
                                <>
                                    <input
                                        type="password"
                                        aria-label={(provider ?? "Provider") + " API key"}
                                        autoComplete="off"
                                        value={apiKey}
                                        placeholder="Paste the key"
                                        onChange={(e) => setApiKey(e.target.value)}
                                        className={inputClass}
                                    />
                                    <p className={mutedClass}>Stored encrypted as an organization key that other workers can reuse. It isn’t shown again.</p>
                                </>
                            )}
                        </fieldset>
                    )}
                </>
            ) : (
                <p className="text-sm text-text-300">
                    {draft.variables?.user_id === userId || !draft.variables?.user_id
                        ? "Tasks for this worker go to your Excelsior inbox."
                        : "Tasks for this worker go to another member’s inbox."}
                </p>
            )}

            <label className={fieldClass}>
                <span>Skills <span className="font-normal text-text-400">(optional, comma-separated)</span></span>
                <input list="worker-skills" value={skillText} placeholder="writing, research" onChange={(e) => setSkillText(e.target.value)} className={inputClass} />
                <datalist id="worker-skills">
                    {skills.map((skill) => <option key={skill.name} value={skill.name} />)}
                </datalist>
                <span className={mutedClass + " font-normal"}>Tasks that require skills go to workers that have them.</span>
            </label>
            <label className={fieldClass + " max-w-[12rem]"}>
                Tasks at a time
                <input type="number" min={1} max={50} value={draft.wipLimit ?? 1} onChange={(e) => update({ wipLimit: parseInt(e.target.value, 10) || 1 })} className={inputClass} />
            </label>

            {ai && (
                <details className="group text-sm">
                    <summary className="cursor-pointer text-text-300">Model settings</summary>
                    <div className="mt-3 grid gap-3 sm:grid-cols-3">
                        <label className={fieldClass}>
                            Temperature
                            <input type="number" min={0} max={1} step={0.1} value={(draft.variables?.temperature as number) ?? 0} onChange={(e) => setVariable("temperature", parseFloat(e.target.value))} className={inputClass} />
                        </label>
                        <label className={fieldClass}>
                            Max tokens
                            <input type="number" min={1} max={128000} value={(draft.variables?.max_tokens as number) ?? 2048} onChange={(e) => setVariable("max_tokens", parseInt(e.target.value, 10))} className={inputClass} />
                        </label>
                        <label className={fieldClass}>
                            Top P
                            <input type="number" min={0} max={1} step={0.05} value={(draft.variables?.top_p as number) ?? 1} onChange={(e) => setVariable("top_p", parseFloat(e.target.value))} className={inputClass} />
                        </label>
                    </div>
                </details>
            )}

            {error && <p role="alert" className={alertClass + " whitespace-pre-wrap text-sm"}>{error}</p>}
            <div className="flex flex-wrap items-center gap-3">
                <button className={primaryButtonClass} disabled={busy || !draft.name.trim() || needsKey || needsMachine}>{editing ? "Save worker" : "Add worker"}</button>
                {notice && <span role="status" className="text-sm text-text-300">{notice}</span>}
                {editing && (
                    <button type="button" className={buttonClass + " ml-auto text-sm text-danger-100"} disabled={busy} onClick={remove}>Delete worker</button>
                )}
            </div>
        </form>
    );
};

/**
 * The organization's workers: who and what can be assigned tasks.
 */
export const WorkersComponent = () => {
    const { userId, error: sessionError, signIn } = sessionStore(sessionSelector, shallow);
    const loadOrgs = workspaceStore((state) => state.loadOrgs);
    const { workers, machines, loaded, loadWorkers } = workersStore(workersSelector, shallow);
    const [orgIds, setOrgIds] = useState<string[]>([]);
    const [orgId, setOrgId] = useState("");
    const [selected, setSelected] = useState<string>("");
    const [error, setError] = useState("");

    useEffect(() => {
        signIn().catch((e: Error) => console.error(e));
    }, [signIn]);

    useEffect(() => {
        if (!userId) {
            return;
        }
        loadOrgs(userId).then((orgs) => {
            const allowed = [...new Set(orgs.filter((org) => inboxRoles.includes(org.role)).map((org) => org.orgId))];
            setOrgIds(allowed);
            const requested = new URLSearchParams(window.location.search).get("orgId");
            const initial = requested ? allowed.find((id) => id === requested) : allowed[0];
            if (initial) {
                setOrgId(initial);
            } else {
                setError("Choose an organization where you are an admin or maintainer.");
            }
        }).catch((e: Error) => setError(e.message));
    }, [userId, loadOrgs]);

    useEffect(() => {
        if (!orgId) {
            return;
        }
        loadWorkers(orgId).catch((e: Error) => setError(e.message));
    }, [orgId, loadWorkers]);

    const shownError = error || sessionError;
    const home = orgId ? "?orgId=" + encodeURIComponent(orgId) : "?";
    // Nothing selected shows the first worker, or the add form when there are none.
    const shown = selected || workers[0]?.id || "new";
    const worker = workers.find((w) => w.id === shown);

    return (
        <div className="flex min-h-[100dvh] w-full min-w-0 flex-col bg-bg-100 text-text-100">
            <TopBarComponent home={home} title={<h1 className="inline">Workers</h1>}>
                {orgIds.length > 1 && (
                    <select
                        aria-label="Organization"
                        value={orgId}
                        className={inputClass + " max-w-[40vw] py-1"}
                        onChange={(e) => {
                            window.location.search = new URLSearchParams({ view: "workers", orgId: e.target.value }).toString();
                        }}
                    >
                        {orgIds.map((id) => <option key={id}>{id}</option>)}
                    </select>
                )}
            </TopBarComponent>
            {orgId && userId && loaded ? (
                <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[clamp(220px,22vw,300px)_minmax(0,1fr)]">
                    <aside className={sidebarClass + " border-b px-3 py-4 md:border-b-0 md:border-r"}>
                        {/* The workspace sends an organization without workers back here. */}
                        {workers.length > 0 && (
                            <a className={navLinkClass + " -ml-1 mb-5 inline-flex items-center gap-1 text-sm"} href={home}>
                                <HiChevronLeft aria-hidden="true" size={14} />
                                Back to workspace
                            </a>
                        )}
                        <h2 className={sidebarTitleClass}>Workers</h2>
                        <nav aria-label="Workers" className="grid gap-0.5">
                            {workers.map((w) => (
                                <button key={w.id} aria-current={shown === w.id ? "page" : undefined} onClick={() => setSelected(w.id ?? "")} className={sidebarItemClass}>
                                    <span className="truncate text-sm font-medium">{w.name}</span>
                                    <span className="truncate text-xs text-text-400">{workerSummary(w)}</span>
                                </button>
                            ))}
                        </nav>
                        <button className={buttonClass + " mt-2 inline-flex items-center gap-1.5 text-sm"} onClick={() => setSelected("new")}>
                            <HiPlus aria-hidden="true" size={14} />
                            Add worker
                        </button>
                    </aside>
                    <main className="min-w-0 space-y-4 p-[clamp(15px,3vw,32px)]">
                        {error && <p role="alert" className={alertClass}>{error}</p>}
                        <WorkerFormComponent
                            key={shown}
                            orgId={orgId}
                            userId={userId}
                            worker={worker ?? newWorker(orgId, machines.length > 0)}
                            first={!workers.length}
                            onSaved={(saved) => setSelected(saved.id ?? "")}
                            onDeleted={() => setSelected("")}
                        />
                    </main>
                </div>
            ) : (
                <PageStatusComponent error={!!shownError} message={shownError || "Loading workers…"}>
                    <a className={linkClass} href="?">Back to workspace</a>
                </PageStatusComponent>
            )}
        </div>
    );
};
