import { FormEvent, useEffect, useState } from "react";
import { claudeModelAliases } from "workforce-core/model";
import type { CodingPreferences, CodingProvider } from "workforce-core/model";
import { shallow } from "zustand/shallow";
import { CodingState, codingStore } from "../../state/store.coding";
import { HiChevronRight } from "react-icons/hi2";
import { alertClass, inputClass, mutedClass, panelClass, primaryButtonClass } from "../_layout/classes";

const fieldClass = "grid gap-1 text-sm font-medium";

const codingProviders: CodingProvider[] = ["codex", "claude"];

const providerLabels: Record<CodingProvider, string> = {
    codex: "Codex",
    claude: "Claude Code",
};

const codingSelector = (state: CodingState) => {
    return {
        agents: state.agents,
        agentsLoaded: state.agentsLoaded,
        preferences: state.preferences,
        savePreferences: state.savePreferences,
    };
};

/**
 * The user's default machine, provider and models for new coding runs.
 */
export const CodingPreferencesComponent = (props: { orgId: string, flowId?: string, onSaved: (preferences: CodingPreferences) => void }) => {
    const { orgId, flowId, onSaved } = props;
    const { agents, agentsLoaded, preferences, savePreferences } = codingStore(codingSelector, shallow);
    const [draft, setDraft] = useState<CodingPreferences>({ models: {} });
    const [busy, setBusy] = useState(false);
    const [saved, setSaved] = useState(false);
    const [error, setError] = useState("");
    const disabled = !preferences || !agentsLoaded || busy;
    const preferred = agents.find((agent) => agent.id === draft.agentId);
    const eligible = agents.filter((agent) => agent.status === "online" || agent.status === "offline");
    const needsAutoFlow = preferred && (preferred.status !== "online" || !preferred.flowId || (!!flowId && flowId !== preferred.flowId));

    useEffect(() => {
        if (preferences) {
            setDraft(preferences);
        }
    }, [preferences]);

    const update = (changes: Partial<CodingPreferences>) => {
        setSaved(false);
        setDraft((previous) => ({ ...previous, ...changes }));
    };

    const submit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        setSaved(false);
        try {
            const value = await savePreferences(orgId, draft);
            setSaved(true);
            onSaved(value);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };

    // Open when there is nothing chosen yet, or when a link asks for the settings.
    const openByDefault = (!!preferences && !preferences.agentId) || window.location.hash === "#defaults";

    return (
        <details id="defaults" className={panelClass + " group py-3"} open={openByDefault || undefined}>
            <summary className="flex cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">
                <HiChevronRight aria-hidden="true" size={14} className="text-text-400 transition-transform group-open:rotate-90" />
                <h2 className="font-semibold">Agent settings</h2>
                <span className={"truncate " + mutedClass}>
                    {preferred?.name ?? "Any eligible machine"} · {draft.provider ? providerLabels[draft.provider] : "agent preference"}
                </span>
            </summary>
            <form className="pt-3" onSubmit={submit}>
                {error && <p role="alert" className={alertClass}>{error}</p>}
                <div className="flex flex-wrap items-end gap-3">
                    <label className={fieldClass}>
                        Default machine
                        <select
                            disabled={disabled}
                            value={draft.agentId ?? ""}
                            onChange={(e) => update({ agentId: e.target.value || undefined })}
                            className={inputClass}
                        >
                            <option value="">Any eligible machine</option>
                            {draft.agentId && !agents.some((agent) => agent.id === draft.agentId) && (
                                <option value={draft.agentId}>Unavailable machine</option>
                            )}
                            {eligible.map((agent) => (
                                <option key={agent.id} value={agent.id}>
                                    {agent.name} · {agent.status}{agent.flowId ? " · automatic runner" : ""}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label className={fieldClass}>
                        Default provider
                        <select
                            disabled={disabled}
                            value={draft.provider ?? ""}
                            onChange={(e) => update({ provider: (e.target.value || undefined) as CodingProvider | undefined })}
                            className={inputClass}
                        >
                            <option value="">Use agent preference</option>
                            {codingProviders.map((provider) => (
                                <option key={provider} value={provider}>{providerLabels[provider]}</option>
                            ))}
                        </select>
                    </label>
                    {codingProviders.map((provider) => (
                        <label key={provider} className={fieldClass}>
                            {providerLabels[provider]} model
                            <input
                                list={provider === "claude" ? "default-claude-models" : "coding-models-codex"}
                                maxLength={200}
                                disabled={!preferences || busy}
                                placeholder="CLI default"
                                value={draft.models?.[provider] ?? ""}
                                onChange={(e) => update({ models: { ...draft.models, [provider]: e.target.value || undefined } })}
                                className={inputClass}
                            />
                        </label>
                    ))}
                    <datalist id="default-claude-models">
                        {claudeModelAliases.map((alias) => <option key={alias} value={alias} />)}
                    </datalist>
                    <button className={primaryButtonClass} disabled={!preferences || busy}>Save defaults</button>
                </div>
                {preferred?.workspace && (
                    <p className="mt-3.5 text-sm">
                        Checkout <code>{preferred.workspace}</code>
                        {preferred.flowId && (
                            <>
                                <br />
                                Workflow <code>{preferred.flowId}</code> · {preferred.provider}
                            </>
                        )}
                    </p>
                )}
                {needsAutoFlow && (
                    <p className="mt-3.5 text-sm">
                        To run automatic tasks for this workflow, start the paired agent with <code>--auto-flow {flowId ?? "<workflow UUID>"}</code>.
                    </p>
                )}
                <p className={"mt-3 " + mutedClass}>New tasks wait for the selected machine to be online and enabled for their workflow.</p>
                {saved && <p role="status" className="mt-1 text-sm text-text-300">Defaults saved</p>}
            </form>
        </details>
    );
};
