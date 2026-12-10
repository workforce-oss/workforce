import { lazy, Suspense, useEffect, useState } from "react";
import { WorkforceAPIClient } from "workforce-api-client";
import type { FlowConfig } from "workforce-core/model";
import { workspaceStore } from "../../../state/store.workspace";
import { alertClass, buttonClass, inputClass } from "../../_layout/classes";
import type { ToolProps } from "../ToolProps";
import { workforceLink } from "./workforceLink";

const WorkflowGraphComponent = lazy(() => import("./workflow/WorkflowGraph")
    .then((module) => ({ default: module.WorkflowGraphComponent }))
    .catch(() => ({
        default: () => <p role="alert" className={alertClass}>Could not load the graph. Open Stored spec or reload Excelsior to try again.</p>,
    })));

const toggleClass = "rounded-md border border-border-100 bg-bg-000 px-2.5 py-1 aria-pressed:bg-text-100 aria-pressed:text-bg-100";

// Each mounted snapshot owns one request, including across view changes.
const WorkflowSnapshotComponent = (props: { orgId: string, flowId: string }) => {
    const { orgId, flowId } = props;
    const [flow, setFlow] = useState<FlowConfig>();
    const [error, setError] = useState("");
    const [attempt, setAttempt] = useState(0);
    const [view, setView] = useState<"graph" | "spec">("graph");

    useEffect(() => {
        let cancelled = false;
        setError("");
        WorkforceAPIClient.FlowAPI.get(flowId, {
            orgId,
            queryParams: { replaceIdsWithNames: "true" },
        }).then((spec) => {
            if (!spec || spec.id !== flowId || spec.orgId !== orgId) {
                throw new Error("The requested workflow spec is unavailable.");
            }
            if (!cancelled) {
                setFlow(spec);
            }
        }).catch((e: Error) => {
            if (!cancelled) {
                setError(e.message);
            }
        });
        return () => {
            cancelled = true;
        };
    }, [orgId, flowId, attempt]);

    if (error) {
        return (
            <div role="alert" className={alertClass}>
                <p>Could not load the stored workflow spec. {error}</p>
                <button className={buttonClass} onClick={() => setAttempt((n) => n + 1)}>Retry</button>
            </div>
        );
    }
    if (!flow) {
        return <p role="status">Loading workflow spec…</p>;
    }
    return (
        <>
            <div className="mb-4 flex items-center gap-2" role="group" aria-label="Workflow view">
                <button className={toggleClass} aria-pressed={view === "graph"} onClick={() => setView("graph")}>Graph</button>
                <button className={toggleClass} aria-pressed={view === "spec"} onClick={() => setView("spec")}>Stored spec</button>
            </div>
            {view === "graph" ? (
                <Suspense fallback={<p role="status">Loading graph…</p>}>
                    <WorkflowGraphComponent flow={flow} />
                </Suspense>
            ) : (
                <pre
                    tabIndex={0}
                    aria-label="Stored workflow JSON"
                    className="max-h-[54dvh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border-100 bg-bg-200 p-4 text-sm leading-relaxed"
                >
                    {JSON.stringify(flow, null, 2)}
                </pre>
            )}
        </>
    );
};

const WorkflowInspectorComponent = (props: { orgId: string, initialFlowId?: string }) => {
    const { orgId, initialFlowId = "" } = props;
    const flows = workspaceStore((state) => state.flows);
    const loadFlows = workspaceStore((state) => state.loadFlows);
    const [loaded, setLoaded] = useState(false);
    const [flowId, setFlowId] = useState(initialFlowId);
    const [error, setError] = useState("");
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        let cancelled = false;
        setError("");
        loadFlows(orgId).then((list) => {
            if (cancelled) {
                return;
            }
            setLoaded(true);
            if (!initialFlowId && list.length === 1 && list[0].id) {
                setFlowId(list[0].id);
            }
        }).catch((e: Error) => {
            if (!cancelled) {
                setError(e.message);
            }
        });
        return () => {
            cancelled = true;
        };
    }, [orgId, initialFlowId, attempt, loadFlows]);

    let picker = <p role="status">Loading workflows…</p>;
    if (error) {
        picker = (
            <div role="alert" className={alertClass}>
                <p>Could not load workflows. {error}</p>
                <button className={buttonClass} onClick={() => setAttempt((n) => n + 1)}>Retry</button>
            </div>
        );
    } else if (loaded && !flows.length) {
        picker = <p>No workflows available in this organization.</p>;
    } else if (loaded) {
        picker = (
            <label>
                {/* The panel header already reads "Workflow"; keep the name for screen readers only. */}
                <span className="sr-only">Workflow</span>
                <select value={flowId} onChange={(e) => setFlowId(e.target.value)} className={inputClass + " mb-4"}>
                    <option value="" disabled>Choose a workflow</option>
                    {flowId && !flows.some((flow) => flow.id === flowId) && <option value={flowId}>Unavailable workflow</option>}
                    {flows.map((flow) => <option key={flow.id} value={flow.id}>{flow.name} · {flow.status}</option>)}
                </select>
            </label>
        );
    }

    return (
        <section aria-label="Workflow inspector" className="h-full overflow-auto p-4 text-text-100">
            {picker}
            {flowId && <WorkflowSnapshotComponent key={flowId} orgId={orgId} flowId={flowId} />}
        </section>
    );
};

export const WorkflowToolComponent = (props: ToolProps) => {
    const { output, orgId, outputEvent } = props;
    const link = workforceLink(output.directUrl);
    if (!link || link.searchParams.get("orgId") !== orgId) {
        return <p role="alert" className={"p-4 " + alertClass}>Workflow output is unavailable in this workspace.</p>;
    }
    return (
        <WorkflowInspectorComponent
            key={JSON.stringify([link.href, outputEvent])}
            orgId={orgId}
            initialFlowId={link.searchParams.get("workflowId") ?? ""}
        />
    );
};
