import { FormEvent, useState } from "react";
import { WorkforceAPIClient } from "workforce-api-client";
import type { CodingRun } from "workforce-core/model";
import { alertClass, inputClass, linkClass, primaryButtonClass } from "../_layout/classes";

export const codingSessionsUrl = (run: CodingRun, flowId?: string): string => {
    const query = new URLSearchParams({
        view: "coding",
        orgId: run.orgId,
        channelId: run.channelId,
        runId: run.id,
    });
    if (flowId) {
        query.set("flowId", flowId);
    }
    return "?" + query.toString();
};

/**
 * Lets the user open a coding session for a manual run and share its result.
 */
export const CodingRunResultComponent = (props: { run: CodingRun, flowId?: string, onCompleted: (run: CodingRun) => void }) => {
    const { run, flowId, onCompleted } = props;
    const [result, setResult] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);

    const submit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        try {
            const completed = await WorkforceAPIClient.CodingRunAPI.complete(run.id, result, { orgId: run.orgId });
            setResult("");
            onCompleted(completed);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <a className={"mt-3 block " + linkClass} href={codingSessionsUrl(run, flowId)}>Open in coding sessions →</a>
            <form onSubmit={submit} className="mt-3 space-y-2">
                <label className="block font-medium">
                    Share the result with this workflow
                    <textarea
                        required
                        name="result"
                        maxLength={12000}
                        value={result}
                        onChange={(e) => setResult(e.target.value)}
                        className={inputClass}
                    />
                </label>
                <button className={primaryButtonClass} disabled={busy}>Complete task</button>
                {error && <p role="alert" className={alertClass}>{error}</p>}
            </form>
        </>
    );
};
