import { FormEvent, useEffect, useState } from "react";
import type { CodingPreferences, CodingProvider } from "workforce-core/model";
import { shallow } from "zustand/shallow";
import { CodingState, codingStore } from "../../state/store.coding";
import { alertClass, inputClass, panelClass, primaryButtonClass } from "../_layout/classes";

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

    return (
        <form id="defaults" className={panelClass + " mb-4"} onSubmit={submit}>
            <h2 className="font-excelsior text-3xl">Agent settings</h2>
            {error && <p role="alert" className={alertClass}>{error}</p>}
            <div className="mt-3 flex flex-wrap items-end gap-3">
                <label>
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
                <label>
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
                    <label key={provider}>
                        {providerLabels[provider]} model
                        <input
                            list={"coding-models-" + provider}
                            maxLength={200}
                            disabled={!preferences || busy}
                            placeholder="CLI default"
                            value={draft.models?.[provider] ?? ""}
                            onChange={(e) => update({ models: { ...draft.models, [provider]: e.target.value || undefined } })}
                            className={inputClass}
                        />
                    </label>
                ))}
                <button className={primaryButtonClass} disabled={!preferences || busy}>Save defaults</button>
            </div>
            {preferred?.workspace && (
                <p className="mt-3.5">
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
                <p className="mt-3.5">
                    To run automatic tasks for this workflow, start the paired agent with <code>--auto-flow {flowId ?? "<workflow UUID>"}</code>.
                </p>
            )}
            <small className="mt-2 block">New tasks wait for the selected machine to be online and enabled for their workflow.</small>
            {saved && <p role="status">Defaults saved</p>}
        </form>
    );
};
