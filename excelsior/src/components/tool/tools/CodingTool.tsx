import { useEffect, useRef, useState } from "react";
import type { InboxItem } from "workforce-core/model";
import { Auth } from "workforce-ui-core";
import ReactMarkdown from "react-markdown";
import { call } from "../../inbox/api";

import type { ToolProps } from "../ToolProps";
import { workforceLink } from "./workforceLink";

export function CodingToolComponent({ output }: ToolProps) {
    const link = workforceLink(output.directUrl ?? "/excelsior/");
    if (!link) return null;
    const ids = ["orgId", "channelId", "card"].map(key => link.searchParams.get(key));
    if (output.name === "Coding task" && ids.every(id => id && /^[a-f0-9-]{36}$/i.test(id))) {
        const [orgId, channelId, cardId] = ids;
        const path = `/orgs/${orgId}/inbox/channels/${channelId}/cards/${cardId}`;
        return <CodingTask key={path} path={path} />;
    }
    link.searchParams.set("view", "inbox");
    return <a className="block p-4 underline" href={link.href}>View {output.name || "card"}</a>;
}

interface Activity { output: string; workspace: string; agentName: string; updatedAt: string }
function CodingTask({ path }: { path: string }) {
    const [item, setItem] = useState<InboxItem>();
    const [activity, setActivity] = useState<Activity | null>(null);
    const [error, setError] = useState("");
    const consoleRef = useRef<HTMLPreElement>(null);
    const follow = useRef(true);
    useEffect(() => {
        const el = consoleRef.current;
        if (el && follow.current) el.scrollTop = el.scrollHeight;
    }, [activity?.output]);
    useEffect(() => {
        const ctrl = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        async function refresh() {
            try {
                const value = await call<InboxItem>(path, { signal: ctrl.signal });
                if (ctrl.signal.aborted) return;
                setItem(value);
                if (value.state?.kind === "coding" && value.state.ownerId && value.state.ownerId === Auth.getUserId()) {
                    const snapshot = await call<Activity | null>(path + "/activity", {signal: ctrl.signal});
                    if (ctrl.signal.aborted) return;
                    setActivity(snapshot);
                }
                setError("");
                if (value.status === "completed" || value.status === "failed") return;
            } catch (e) { if (!ctrl.signal.aborted) setError((e as Error).message); }
            if (!ctrl.signal.aborted) timer = setTimeout(refresh, 1500);
        }
        refresh();
        return () => { ctrl.abort(); clearTimeout(timer); };
    }, [path]);
    const task = item?.state;
    return <article aria-label="Coding task details" className="h-full overflow-auto p-5 text-text-100">
        {error && <p role="alert">{error}</p>}
        {task?.kind === "coding" ? <>
            <p className="mb-2 text-sm capitalize text-text-400">{task.provider && task.provider + " · "}{task.model && <><code className="normal-case">{task.model}</code> · </>}{item.status === "running" && task.stage ? task.stage : item.status.replaceAll("-", " ")}</p>
            {activity && <p className="mb-3 break-words text-sm">{activity.agentName}<br/><code>{activity.workspace}</code></p>}
            {(activity || item.status === "running" || item.status === "waiting-for-agent") && <section className="mb-5">
                <h3 className="mb-2 font-semibold">Run console</h3>
                <pre ref={consoleRef} role="log" aria-label="Run console" aria-live="off"
                    onScroll={e => {const el=e.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;}}
                    className="max-h-[40vh] min-h-[6rem] overflow-auto whitespace-pre-wrap break-words rounded border border-border-100 bg-bg-000 p-3 font-mono text-xs">
                    {activity?.output || (item.status === "waiting-for-agent" ? "Waiting for an eligible agent to claim this task…" :
                        activity ? "Starting the provider…" : "This run has no recorded console output.")}
                </pre>
                {activity && <small>Recent output · updated {new Date(activity.updatedAt).toLocaleTimeString()}</small>}
            </section>}
            <h3 className="mb-2 font-semibold">Request</h3><p className="whitespace-pre-wrap">{task.prompt}</p>
            {item.status === "open" && !task.automatic && <a className="mt-4 block underline"
                href={"?" + new URLSearchParams({view:"inbox",orgId:path.split("/")[2],channelId:item.channelId,card:item.id})}>Open coding session or share a result</a>}
            {task.verification && <section className="my-4">
                <h3 className="font-semibold">Verified commit</h3>
                <p>{task.verification.branch} · <code className="break-all">{task.verification.commit}</code></p>
                <p>Build passed · <code>{task.verification.build}</code></p>
                <details><summary>Changed files ({task.verification.files.length})</summary>
                    <ul>{task.verification.files.map(file => <li key={file}><code>{file}</code></li>)}</ul>
                </details>
            </section>}
            {task.result && <><h3 className="mb-2 mt-6 font-semibold">{item.status === "failed" ? "Failure" : "Result"}</h3>
                <div className="prose prose-invert max-w-none"><ReactMarkdown>{task.result}</ReactMarkdown></div></>}
        </> : !error && <p role="status">Loading coding task…</p>}
    </article>;
}
