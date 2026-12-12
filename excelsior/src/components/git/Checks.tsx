import { useEffect, useState } from "react";
import type { GitCheckRun, GitCheckRunStatus, GitRepository } from "workforce-core/model";
import { shallow } from "zustand/shallow";
import { ChecksQuery, ChecksState, checksStore } from "../../state/store.checks";
import { reason } from "../../state/store.pull_requests";
import { alertClass, buttonClass, linkClass, mutedClass, panelClass } from "../_layout/classes";

const badgeClass = "rounded-full px-2 py-0.5 text-xs font-medium";

const checksSelector = (state: ChecksState) => {
    return {
        runs: state.runs,
        opened: state.opened,
        loadRuns: state.loadRuns,
        openRun: state.openRun,
        closeRun: state.closeRun,
        rerun: state.rerun,
        cancel: state.cancel,
    };
};

const statusLabels: Record<GitCheckRunStatus, string> = {
    queued: "Queued",
    running: "Running",
    passed: "Passed",
    failed: "Failed",
    cancelled: "Cancelled",
    error: "Error",
};

const statusBadge = (status: GitCheckRunStatus): string => {
    if (status === "passed") {
        return badgeClass + " bg-accent-secondary-900 text-accent-secondary-000";
    }
    if (status === "failed" || status === "error") {
        return badgeClass + " bg-danger-900 text-danger-100";
    }
    if (status === "running") {
        return badgeClass + " bg-accent-main-900 text-accent-main-000";
    }
    return badgeClass + " bg-bg-300 text-text-300";
};

// How long a finished run took, or how long ago a waiting one was queued.
const timing = (run: GitCheckRun): string => {
    const seconds = (from?: number, to?: number) => from && to ? Math.max(0, Math.round((to - from) / 1000)) : undefined;
    const format = (total: number) => total >= 60 ? `${Math.floor(total / 60)}m ${total % 60}s` : `${total}s`;
    const took = seconds(run.startedAt, run.finishedAt);
    if (took !== undefined) {
        return `in ${format(took)}`;
    }
    if (run.status === "running" && run.startedAt) {
        return `started ${new Date(run.startedAt).toLocaleTimeString()}`;
    }
    return run.queuedAt ? `queued ${new Date(run.queuedAt).toLocaleString()}` : "";
};

const where = (run: GitCheckRun): string => {
    const on = run.pullRequestNumber ? `#${run.pullRequestNumber}` : run.branch;
    return `${on} · ${run.commit.slice(0, 10)}`;
};

const RunComponent = (props: { run: GitCheckRun, canWrite: boolean, onRerun: () => Promise<void>, onCancel: () => Promise<void>, onClose: () => void }) => {
    const { run, canWrite } = props;
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const act = async (action: () => Promise<void>) => {
        setBusy(true);
        setError("");
        try {
            await action();
        } catch (e) {
            setError(reason(e));
        } finally {
            setBusy(false);
        }
    };
    const active = run.status === "queued" || run.status === "running";
    return (
        <div className="space-y-2 rounded-md border border-border-100 bg-bg-000 p-3">
            <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{run.job}</span>
                <span className={statusBadge(run.status)}>{statusLabels[run.status]}</span>
                <span className={mutedClass + " text-xs"}>{where(run)}{run.tags?.length ? ` · tags ${run.tags.join(", ")}` : ""}{typeof run.exitCode === "number" ? ` · exit code ${run.exitCode}` : ""}</span>
                <button type="button" className={linkClass + " ml-auto text-sm"} onClick={props.onClose}>Close</button>
            </div>
            {error && <p role="alert" className={alertClass}>{error}</p>}
            {run.error && <p className="text-sm">{run.error}</p>}
            {run.status === "queued" && <p className={mutedClass + " text-sm"}>{run.tags?.length ? `Waiting for a machine that has this repository and the tags ${run.tags.join(", ")}.` : "Waiting for a machine that has this repository."}</p>}
            {run.status === "running" && <p className={mutedClass + " text-sm"}>Its output shows here when it finishes.</p>}
            {run.output && <pre aria-label={`Output of ${run.job}`} className="max-h-96 overflow-auto whitespace-pre-wrap break-all rounded-md bg-bg-200 p-3 font-mono text-xs">{run.output}</pre>}
            {!active && !run.output && !run.error && <p className={mutedClass + " text-sm"}>No output.</p>}
            {canWrite && (
                <div className="flex gap-2">
                    {active && <button className={buttonClass + " text-sm"} disabled={busy} onClick={() => act(props.onCancel)}>Cancel run</button>}
                    {!active && run.tags && <button className={buttonClass + " text-sm"} disabled={busy} onClick={() => act(props.onRerun)}>Run again</button>}
                </div>
            )}
        </div>
    );
};

/**
 * A repository's check runs: a pull request's, those of one commit, or the
 * newest. Opening one shows the end of its output. required names the jobs
 * a pull request must pass to merge; onRefresh reloads what they gate.
 */
export const ChecksComponent = (props: { orgId: string, repository: GitRepository, title: string, query: ChecksQuery, commit?: string, canWrite: boolean, empty: string, required?: string[], onRefresh?: () => void }) => {
    const { orgId, repository, query, commit, canWrite } = props;
    const { runs, opened, loadRuns, openRun, closeRun, rerun, cancel } = checksStore(checksSelector, shallow);
    const [error, setError] = useState("");
    // The query as a value, so a new object with the same fields doesn't load again.
    const key = JSON.stringify(query);

    useEffect(() => {
        closeRun();
        loadRuns(orgId, repository.id, JSON.parse(key) as ChecksQuery).catch((e) => setError(reason(e)));
    }, [orgId, repository.id, key, loadRuns, closeRun]);

    const refresh = () => {
        setError("");
        loadRuns(orgId, repository.id, query).catch((e) => setError(reason(e)));
        if (opened) {
            openRun(orgId, repository.id, opened.id).catch((e) => setError(reason(e)));
        }
        props.onRefresh?.();
    };
    const shown = commit ? runs.filter((run) => run.commit === commit) : runs;

    return (
        <section className={panelClass + " space-y-3"}>
            <div className="flex items-center gap-3">
                <h3 className="font-semibold">{props.title}</h3>
                <button type="button" className={linkClass + " ml-auto text-sm"} onClick={refresh}>Refresh</button>
            </div>
            {error && <p role="alert" className={alertClass}>{error}</p>}
            {shown.length === 0 && <p className={mutedClass + " text-sm"}>{props.empty}</p>}
            <ul className="grid gap-1">
                {shown.map((run) => (
                    <li key={run.id}>
                        {opened?.id === run.id ? (
                            <RunComponent
                                run={opened}
                                canWrite={canWrite}
                                onRerun={() => rerun(orgId, repository.id, run.id, query)}
                                onCancel={() => cancel(orgId, repository.id, run.id, query)}
                                onClose={closeRun}
                            />
                        ) : (
                            <button type="button" className="flex w-full flex-wrap items-center gap-x-2 rounded-md px-2 py-1.5 text-left hover:bg-bg-200" onClick={() => openRun(orgId, repository.id, run.id).catch((e) => setError(reason(e)))}>
                                <span className={statusBadge(run.status)}>{statusLabels[run.status]}</span>
                                <span className="font-medium">{run.job}</span>
                                {props.required?.includes(run.job) && <span className={mutedClass + " text-xs"}>required</span>}
                                <span className={mutedClass + " text-xs"}>{where(run)}</span>
                                <span className={mutedClass + " ml-auto text-xs"}>{timing(run)}</span>
                            </button>
                        )}
                    </li>
                ))}
            </ul>
        </section>
    );
};
