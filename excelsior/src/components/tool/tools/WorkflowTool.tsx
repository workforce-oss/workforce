import { lazy, Suspense, useEffect, useState } from "react";
import type { FlowConfig } from "workforce-core/model";
import { call } from "../../inbox/api";
import type { ToolProps } from "../ToolProps";
import { workforceLink } from "./workforceLink";
import "./workflow/workflow-inspector.css";

const WorkflowGraph = lazy(() => import("./workflow/WorkflowGraph").catch(() => ({
    default: () => <p role="alert">Could not load the graph. Open Stored spec or reload Excelsior to try again.</p>,
})));

type Workflow = Pick<FlowConfig, "name" | "status"> & { id: string };

// Each mounted reader owns one request and snapshot, including across view changes.
function WorkflowSnapshot({ orgId, flowId }: { orgId: string; flowId: string }) {
    const [flow, setFlow] = useState<FlowConfig>();
    const [error, setError] = useState("");
    const [attempt, setAttempt] = useState(0);
    const [view, setView] = useState<"graph" | "spec">("graph");
    useEffect(() => {
        const controller = new AbortController();
        setError("");
        call<FlowConfig>(`/orgs/${encodeURIComponent(orgId)}/flows/${encodeURIComponent(flowId)}`, { signal: controller.signal })
            .then(spec => {
                if (!spec || spec.id !== flowId || spec.orgId !== orgId) throw new Error("The requested workflow spec is unavailable.");
                if (!controller.signal.aborted) setFlow(spec);
            })
            .catch(e => { if (!controller.signal.aborted) setError(e.message); });
        return () => controller.abort();
    }, [orgId, flowId, attempt]);
    if (error) return <div role="alert"><p>Could not load the stored workflow spec. {error}</p>
        <button onClick={() => setAttempt(n => n + 1)}>Retry</button></div>;
    if (!flow) return <p role="status">Loading workflow spec…</p>;
    return <>
        <div className="workflow-views" role="group" aria-label="Workflow view">
            <button aria-pressed={view === "graph"} onClick={() => setView("graph")}>Graph</button>
            <button aria-pressed={view === "spec"} onClick={() => setView("spec")}>Stored spec</button>
        </div>
        {view === "graph" ? <Suspense fallback={<p role="status">Loading graph…</p>}><WorkflowGraph flow={flow} /></Suspense> :
            <pre className="workflow-spec" tabIndex={0} aria-label="Stored workflow JSON">{JSON.stringify(flow, null, 2)}</pre>}
    </>;
}

export function WorkflowToolComponent({ output, orgId, outputEvent }: ToolProps) {
    const link = workforceLink(output.directUrl);
    if (!link || link.searchParams.get("orgId") !== orgId) {
        return <p role="alert">Workflow output is unavailable in this workspace.</p>;
    }
    return <WorkflowInspector key={JSON.stringify([link.href, outputEvent])} orgId={orgId}
        initialFlowId={link.searchParams.get("workflowId") || ""} />;
}

function WorkflowInspector({ orgId, initialFlowId = "" }: { orgId: string; initialFlowId?: string }) {
    const [workflows, setWorkflows] = useState<Workflow[]>();
    const [flowId, setFlowId] = useState(initialFlowId);
    const [error, setError] = useState("");
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        setError("");
        call<Workflow[]>(`/orgs/${encodeURIComponent(orgId)}/inbox/workflows`, { signal: controller.signal })
            .then(list => {
                if (controller.signal.aborted) return;
                setWorkflows(list);
                if (!initialFlowId && list.length === 1) setFlowId(list[0].id);
            })
            .catch(e => { if (!controller.signal.aborted) setError(e.message); });
        return () => controller.abort();
    }, [orgId, initialFlowId, attempt]);
    return <section aria-label="Workflow inspector" className="workflow-inspector">
        {error ? <div role="alert"><p>Could not load workflows. {error}</p><button onClick={() => setAttempt(n => n + 1)}>Retry</button></div> :
            !workflows ? <p role="status">Loading workflows…</p> :
            !workflows.length ? <p>No workflows available in this organization.</p> :
            <label>Workflow<select value={flowId} onChange={e => setFlowId(e.target.value)}>
                <option value="" disabled>Choose a workflow</option>
                {flowId && !workflows.some(w => w.id === flowId) && <option value={flowId}>Unavailable workflow</option>}
                {workflows.map(w => <option key={w.id} value={w.id}>{w.name} · {w.status}</option>)}
            </select></label>}
        {flowId && <WorkflowSnapshot key={flowId} orgId={orgId} flowId={flowId} />}
    </section>;
}
