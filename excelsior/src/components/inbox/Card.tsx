import { FormEvent, useState } from "react";
import type { InboxItem, WorkflowView } from "workforce-core/model";
import { call } from "./api";

function Workflow({ flow }: { flow: WorkflowView }) {
    const names = new Map([...flow.channels, ...flow.tasks, ...(flow.objects ?? [])].map(n => [n.id, n.name]));
    const label = (id: string) => names.get(id) || id;
    return <section className="inbox-card"><small>Workflow · {flow.status}</small><h3>{flow.name}</h3>
        <ol className="flow-steps">{flow.tasks.map(t => <li key={t.id}><strong>{t.name}</strong>
            {t.triggers.length > 0 && <p>Starts from {t.triggers.map(label).join(", ")}</p>}
            {Object.entries(t.inputs ?? {}).map(([input, source]) => <p key={input}>{input} ← {[source].flat().map(label).join(", ")}</p>)}
            {!!t.uses?.length && <p>Uses {t.uses.map(label).join(", ")}</p>}
            {t.subtasks.length > 0 && <p>Runs {t.subtasks.map(label).join(" → ")}</p>}
            {t.outputs.length > 0 && <p>Sends to {t.outputs.map(label).join(", ")}</p>}</li>)}</ol>
        {flow.tasks.length === 0 && <p>No tasks in this workflow.</p>}
    </section>;
}
export function Card({ item, path, update }: { item: InboxItem; path: string; update: (item: InboxItem) => void }) {
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const state = item.state;
    if (!state) return null;
    if (state.kind === "coding") {
        const org = path.split("/")[2];
        const query = new URLSearchParams({ view: "coding", orgId: org, channelId: item.channelId, card: item.id });
        return <section className="inbox-card"><small>Coding task · {item.status}</small><p className="message-text">{state.prompt}</p>
            {state.result ? <p className="message-text"><strong>Result</strong><br />{state.result}</p> : state.automatic || item.status !== "open" ? null : <>
                <a href={"?" + query}>Open in coding sessions →</a>
                <form onSubmit={async event => {
                    event.preventDefault(); setBusy(true); setError("");
                    const result = new FormData(event.currentTarget).get("result");
                    try { update(await call<InboxItem>(path + "/cards/" + item.id + "/result", { body: { result } })); }
                    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
                }}><label>Share the result with this workflow<textarea required name="result" maxLength={12000} /></label>
                    <button disabled={busy}>Complete task</button>{error && <p role="alert">{error}</p>}</form></>}
        </section>;
    }
    if (state.kind === "workflow") return <Workflow flow={state.workflow} />;
    const { fields, title } = state;
    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (busy) return;
        const form = event.currentTarget;
        const data = new FormData(form);
        const values = Object.fromEntries(fields.map(f => [f.key, data.get("value-" + f.key)]));
        const privateFields = fields.filter(f => f.type === "secret" || data.has("private-" + f.key)).map(f => f.key);
        setBusy(true); setError("");
        try {
            const saved = await call<InboxItem>(path + "/cards/" + item.id + "/submit", { body: { values, privateFields } });
            form.reset();
            update(saved);
        } catch { setError("Submission failed. Check the fields and try again."); }
        finally { setBusy(false); }
    }
    return <section className="inbox-card"><small>Data entry · {item.status}</small><h3>{title}</h3>
        {item.status === "submitted" ? <dl>{fields.map(f => <div key={f.key}><dt>{f.label}</dt>
            <dd>{state.privateFields?.includes(f.key) ? "Received privately" : state.answers?.[f.key] || "—"}</dd></div>)}</dl> :
            <form onSubmit={submit} autoComplete="off"><p>Private values go directly to Workforce. Chat receives a receipt.</p>
                {fields.map(f => <div className="form-field" key={f.key}><label>{f.label}{f.required && " *"}
                    {f.type === "select" ? <select name={"value-" + f.key} required={f.required} defaultValue=""><option value="">Choose…</option>
                        {f.options?.map((o, i) => <option key={i} value={o}>{o}</option>)}</select> :
                        <input name={"value-" + f.key} type={f.type === "secret" ? "password" : f.type}
                            step={f.type === "number" ? "any" : undefined} required={f.required} maxLength={16384} autoComplete={f.type === "secret" ? "new-password" : "off"} />}
                </label>{f.type === "secret" ? <small>Always private</small> :
                    <label className="private-check"><input type="checkbox" name={"private-" + f.key} /> Keep private</label>}</div>)}
                {error && <p role="alert">{error}</p>}<button className="inbox-primary" disabled={busy}>Submit form</button>
            </form>}</section>;
}
