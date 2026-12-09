import { useEffect, useState } from "react";
import type { InboxItem } from "workforce-core/model";
import ReactMarkdown from "react-markdown";
import { call } from "../inbox/api";

export function CodingTaskOutput({ path }: { path: string }) {
    const [item, setItem] = useState<InboxItem>();
    const [error, setError] = useState("");
    useEffect(() => {
        const ctrl = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        async function refresh() {
            try {
                const value = await call<InboxItem>(path, { signal: ctrl.signal });
                setItem(value); setError("");
                if (value.status === "completed" || value.status === "failed") return;
            } catch (e) { if (!ctrl.signal.aborted) setError((e as Error).message); }
            if (!ctrl.signal.aborted) timer = setTimeout(refresh, 3000);
        }
        refresh();
        return () => { ctrl.abort(); clearTimeout(timer); };
    }, [path]);
    const task = item?.state;
    return <article aria-label="Coding task details" className="h-full overflow-auto p-5 text-text-100">
        {error && <p role="alert">{error}</p>}
        {task?.kind === "coding" ? <>
            <p className="mb-4 text-sm capitalize text-text-400">{task.provider && task.provider + " · "}{item.status.replaceAll("-", " ")}</p>
            <h3 className="mb-2 font-semibold">Request</h3><p className="whitespace-pre-wrap">{task.prompt}</p>
            {item.status === "open" && !task.automatic && <a className="mt-4 block underline"
                href={"?" + new URLSearchParams({ view: "inbox", orgId: path.split("/")[2], channelId: item.channelId, card: item.id })}>
                Open coding session or share a result
            </a>}
            {task.result && <><h3 className="mb-2 mt-6 font-semibold">{item.status === "failed" ? "Failure" : "Result"}</h3>
                <div className="prose prose-invert max-w-none"><ReactMarkdown>{task.result}</ReactMarkdown></div></>}
        </> : !error && <p role="status">Loading coding task…</p>}
    </article>;
}
