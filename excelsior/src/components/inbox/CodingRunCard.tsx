import { useEffect, useState } from "react";
import { WorkforceAPIClient } from "workforce-api-client";
import type { CodingRun } from "workforce-core/model";
import { alertClass, cardClass, mutedClass } from "../_layout/classes";
import { CodingRunResultComponent } from "../coding/CodingRunResultComponent";

export const CodingRunCardComponent = (props: { orgId: string, flowId: string, runId: string }) => {
    const { orgId, flowId, runId } = props;
    const [run, setRun] = useState<CodingRun>();
    const [error, setError] = useState("");

    useEffect(() => {
        let cancelled = false;
        WorkforceAPIClient.CodingRunAPI.get(runId, { orgId }).then((loaded) => {
            if (!cancelled) {
                setRun(loaded);
            }
        }).catch((e: Error) => {
            if (!cancelled) {
                setError(e.message);
            }
        });
        return () => {
            cancelled = true;
        };
    }, [orgId, runId]);

    if (!run) {
        return (
            <section className={cardClass}>
                {error ? <p role="alert" className={alertClass}>{error}</p> : <p role="status">Loading coding task…</p>}
            </section>
        );
    }

    const awaitingResult = run.mode === "manual" && run.status === "open";
    return (
        <section className={cardClass}>
            <small className={mutedClass}>Coding task · {run.status}</small>
            <p className="mt-1 whitespace-pre-wrap">{run.prompt}</p>
            {run.result && (
                <p className="mt-1 whitespace-pre-wrap">
                    <strong>Result</strong>
                    <br />
                    {run.result}
                </p>
            )}
            {!run.result && awaitingResult && <CodingRunResultComponent run={run} flowId={flowId} onCompleted={setRun} />}
        </section>
    );
};
