import { FormEvent, useState } from "react";
import { buildWorkflow } from "workforce-core/workflow";
import { v4 as uuid } from "uuid";
import YAML from "yaml";

type Props = {
    existingNames?: string[];
    onSaveDraft?: (flow: ReturnType<typeof buildWorkflow>) => Promise<void>;
    onCreate?: (yaml: string) => void;
};

function emptyStep() {
    return { key: uuid(), name: "", instruction: "" };
}

export function WorkflowBuilder({ existingNames = [], onCreate, onSaveDraft }: Props) {
    const [name, setName] = useState("");
    const [goal, setGoal] = useState("");
    const [steps, setSteps] = useState(() => [emptyStep()]);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);

    function move(index: number, delta: number) {
        setSaved(false); setNotice("");
        const next = steps.slice();
        [next[index], next[index + delta]] = [next[index + delta], next[index]];
        setSteps(next);
    }

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setError("");
        try {
            const flow = buildWorkflow({ name, description: goal, steps });
            if (existingNames.includes(flow.name)) throw new Error("A workflow with this name already exists.");
            if (onSaveDraft && (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "save") {
                if (saving || saved) return;
                setSaving(true);
                await onSaveDraft(flow);
                setSaved(true);
                setNotice("Saved inactive workflow draft");
                return;
            }
            const yaml = YAML.stringify({ flows: [flow] });
            if (onCreate) {
                onCreate(yaml);
            } else {
                const link = document.createElement("a");
                link.href = URL.createObjectURL(new Blob([yaml], { type: "application/yaml" }));
                link.download = `${flow.name.replace(/[^\w.-]+/g, "-") || "workflow"}.yaml`;
                link.click();
                setNotice(`Downloaded ${link.download}`);
                setTimeout(() => URL.revokeObjectURL(link.href), 1000);
            }
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setSaving(false);
        }
    }

    return <form className="workflow-builder" onSubmit={submit} onChange={() => { setNotice(""); setSaved(false); }}>
        <fieldset disabled={saving} style={{ display: "contents" }}>
        <header>
            <h1>Build a workflow</h1>
            <p>Define what arrives in chat, the steps a worker takes, and the result to return.</p>
        </header>
        <label>Workflow name<input required maxLength={255} value={name} placeholder="Weekly release brief"
            onChange={e => setName(e.target.value)} /></label>
        <label>Goal<textarea required maxLength={2048} value={goal} rows={2}
            placeholder="Turn release notes into a brief for the support team."
            onChange={e => setGoal(e.target.value)} /></label>
        <h2>Steps</h2>
        <ol>{steps.map((step, index) => <li key={step.key}>
            <div className="workflow-step-actions">
                <strong>Step {index + 1}</strong>
                <button type="button" disabled={!index} onClick={() => move(index, -1)} aria-label={`Move step ${index + 1} up`}>↑</button>
                <button type="button" disabled={index === steps.length - 1} onClick={() => move(index, 1)} aria-label={`Move step ${index + 1} down`}>↓</button>
                <button type="button" disabled={steps.length === 1} onClick={() => { setSaved(false); setNotice(""); setSteps(steps.filter(s => s.key !== step.key)); }}
                    aria-label={`Remove step ${index + 1}`}>Remove</button>
            </div>
            <label>Step name<input required maxLength={255} value={step.name} placeholder="Extract changes"
                onChange={e => setSteps(steps.map(s => s.key === step.key ? { ...s, name: e.target.value } : s))} /></label>
            <label>Instructions<textarea required maxLength={2048} rows={2} value={step.instruction}
                placeholder="What should this step produce?"
                onChange={e => setSteps(steps.map(s => s.key === step.key ? { ...s, instruction: e.target.value } : s))} /></label>
        </li>)}</ol>
        <button className="workflow-add" type="button" onClick={() => { setSaved(false); setNotice(""); setSteps([...steps, emptyStep()]); }}>+ Add step</button>
        {error && <p role="alert">{error}</p>}
        <footer>
            <span role="status">{notice || "Chat request → ordered steps → chat reply"}</span>
            {onSaveDraft && <button className="workflow-submit" type="submit" value="save" disabled={saved || saving}>{saving ? "Saving…" : "Save draft"}</button>}
            <button className="workflow-submit" type="submit">{onCreate ? "Open in designer" : "Download workflow"}</button>
        </footer>
        </fieldset>
    </form>;
}
