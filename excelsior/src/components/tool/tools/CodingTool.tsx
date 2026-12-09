import { useCallback, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import { WorkforceAPIClient } from "workforce-api-client";
import type { CodingRun, CodingRunOutput } from "workforce-core/model";
import { Auth } from "workforce-ui-core";
import { alertClass } from "../../_layout/classes";
import { CodingRunResultComponent } from "../../coding/CodingRunResultComponent";
import type { ToolProps } from "../ToolProps";
import { workforceLink } from "./workforceLink";

// Run output has no push channel, so an active run is re-read on this interval.
const activeRunRefreshMs = 1500;

const isActive = (run: CodingRun): boolean => {
    return run.status === "queued" || run.status === "running";
};

const statusLabel = (run: CodingRun): string => {
    if (run.status === "running" && run.stage) {
        return run.stage;
    }
    return run.status;
};

const consolePlaceholder = (run: CodingRun, output?: CodingRunOutput): string => {
    if (run.status === "queued") {
        return "Waiting for an eligible agent to claim this task…";
    }
    if (output) {
        return "Starting the provider…";
    }
    return "This run has no recorded console output.";
};

const CodingRunConsoleComponent = (props: { run: CodingRun, output?: CodingRunOutput }) => {
    const { run, output } = props;
    const consoleRef = useRef<HTMLPreElement>(null);
    const follow = useRef(true);

    useEffect(() => {
        const element = consoleRef.current;
        if (element && follow.current) {
            element.scrollTop = element.scrollHeight;
        }
    }, [output?.output]);

    return (
        <section className="mb-5">
            <h3 className="mb-2 font-semibold">Run console</h3>
            <pre
                ref={consoleRef}
                role="log"
                aria-label="Run console"
                aria-live="off"
                onScroll={(e) => {
                    const element = e.currentTarget;
                    follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
                }}
                className="max-h-[40vh] min-h-[6rem] overflow-auto whitespace-pre-wrap break-words rounded border border-border-100 bg-bg-000 p-3 font-mono text-xs"
            >
                {output?.output || consolePlaceholder(run, output)}
            </pre>
            {output && <small>Recent output · updated {new Date(output.updatedAt).toLocaleTimeString()}</small>}
        </section>
    );
};

const CodingRunReceiptComponent = (props: { run: CodingRun }) => {
    const { receipt } = props.run;
    if (!receipt) {
        return null;
    }
    return (
        <section className="my-4">
            <h3 className="font-semibold">Verified commit</h3>
            <p>{receipt.branch} · <code className="break-all">{receipt.commit}</code></p>
            <p>Build passed · <code>{receipt.build}</code></p>
            <details>
                <summary>Changed files ({receipt.files.length})</summary>
                <ul>
                    {receipt.files.map((file) => <li key={file}><code>{file}</code></li>)}
                </ul>
            </details>
        </section>
    );
};

export const CodingRunDetailsComponent = (props: { orgId: string, runId: string, flowId?: string }) => {
    const { orgId, runId, flowId } = props;
    const [run, setRun] = useState<CodingRun>();
    const [output, setOutput] = useState<CodingRunOutput>();
    const [error, setError] = useState("");

    const refresh = useCallback(async (): Promise<CodingRun> => {
        const loaded = await WorkforceAPIClient.CodingRunAPI.get(runId, { orgId });
        // Only the run's owner can read the machine's console.
        if (loaded.userId === Auth.getUserId()) {
            setOutput(await WorkforceAPIClient.CodingRunAPI.output(runId, { orgId }));
        }
        setRun(loaded);
        setError("");
        return loaded;
    }, [orgId, runId]);

    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let cancelled = false;
        const load = () => {
            refresh().then((loaded) => {
                if (!cancelled && isActive(loaded)) {
                    timer = setTimeout(load, activeRunRefreshMs);
                }
            }).catch((e: Error) => {
                if (!cancelled) {
                    setError(e.message);
                }
            });
        };
        load();
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [refresh]);

    if (!run) {
        return (
            <article aria-label="Coding task details" className="h-full overflow-auto p-5 text-text-100">
                {error ? <p role="alert" className={alertClass}>{error}</p> : <p role="status">Loading coding task…</p>}
            </article>
        );
    }

    const awaitingResult = run.mode === "manual" && run.status === "open";
    return (
        <article aria-label="Coding task details" className="h-full overflow-auto p-5 text-text-100">
            {error && <p role="alert" className={alertClass}>{error}</p>}
            <p className="mb-2 text-sm capitalize text-text-400">
                {run.provider && run.provider + " · "}
                {run.model && <><code className="normal-case">{run.model}</code> · </>}
                {statusLabel(run)}
            </p>
            {output?.agentName && (
                <p className="mb-3 break-words text-sm">
                    {output.agentName}
                    <br />
                    <code>{output.workspace}</code>
                </p>
            )}
            {(output || isActive(run)) && <CodingRunConsoleComponent run={run} output={output} />}
            <h3 className="mb-2 font-semibold">Request</h3>
            <p className="whitespace-pre-wrap">{run.prompt}</p>
            {awaitingResult && <CodingRunResultComponent run={run} flowId={flowId} onCompleted={setRun} />}
            <CodingRunReceiptComponent run={run} />
            {run.result && (
                <>
                    <h3 className="mb-2 mt-6 font-semibold">{run.status === "failed" ? "Failure" : "Result"}</h3>
                    <div className="prose prose-invert max-w-none prose-code:before:content-none prose-code:after:content-none">
                        <ReactMarkdown>{run.result}</ReactMarkdown>
                    </div>
                </>
            )}
        </article>
    );
};

export const CodingToolComponent = (props: ToolProps) => {
    const link = workforceLink(props.output.directUrl);
    const orgId = link?.searchParams.get("orgId");
    const runId = link?.searchParams.get("runId");
    if (!orgId || !runId || orgId !== props.orgId) {
        return <p role="alert" className={"p-4 " + alertClass}>This coding task is unavailable in this workspace.</p>;
    }
    return (
        <CodingRunDetailsComponent
            key={runId}
            orgId={orgId}
            runId={runId}
            flowId={link.searchParams.get("flowId") ?? undefined}
        />
    );
};
