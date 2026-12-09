import { useEffect, useState } from "react";
import { WorkforceAPIClient } from "workforce-api-client";
import type { FlowConfig, TaskConfig } from "workforce-core/model";
import { alertClass, cardClass, cardTitleClass, mutedClass } from "../_layout/classes";

const WorkflowStepComponent = (props: { task: TaskConfig }) => {
    const { task } = props;
    const triggers = task.triggers ?? [];
    const tools = task.tools ?? [];
    const subtasks = task.subtasks ?? [];
    const outputs = task.outputs ?? [];
    return (
        <li className="mt-2.5 first:mt-0">
            <strong>{task.name}</strong>
            <div className="text-sm text-text-300">
                {triggers.length > 0 && <p>Starts from {triggers.join(", ")}</p>}
                {Object.entries(task.inputs ?? {}).map(([input, source]) => (
                    <p key={input}>{input} ← {[source].flat().join(", ")}</p>
                ))}
                {tools.length > 0 && <p>Uses {tools.map((tool) => tool.name).join(", ")}</p>}
                {subtasks.length > 0 && <p>Runs {subtasks.map((subtask) => subtask.name).join(" → ")}</p>}
                {outputs.length > 0 && <p>Sends to {outputs.join(", ")}</p>}
            </div>
        </li>
    );
};

export const WorkflowCardComponent = (props: { orgId: string, flowId: string }) => {
    const { orgId, flowId } = props;
    const [flow, setFlow] = useState<FlowConfig>();
    const [error, setError] = useState("");

    useEffect(() => {
        let cancelled = false;
        WorkforceAPIClient.FlowAPI.get(flowId, {
            orgId,
            queryParams: { replaceIdsWithNames: "true" },
        }).then((loaded) => {
            if (!cancelled) {
                setFlow(loaded);
            }
        }).catch((e: Error) => {
            if (!cancelled) {
                setError(e.message);
            }
        });
        return () => {
            cancelled = true;
        };
    }, [orgId, flowId]);

    if (!flow) {
        return (
            <section className={cardClass}>
                {error ? <p role="alert" className={alertClass}>{error}</p> : <p role="status">Loading workflow…</p>}
            </section>
        );
    }

    const tasks = flow.tasks ?? [];
    return (
        <section className={cardClass}>
            <small className={mutedClass}>Workflow · {flow.status}</small>
            <h3 className={cardTitleClass}>{flow.name}</h3>
            {tasks.length > 0 ? (
                <ol className="ml-1.5 mt-3 border-l-2 border-border-100 pl-4">
                    {tasks.map((task) => <WorkflowStepComponent key={task.id ?? task.name} task={task} />)}
                </ol>
            ) : <p>No tasks in this workflow.</p>}
        </section>
    );
};
