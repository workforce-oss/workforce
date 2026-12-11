import { FormEvent, Fragment, useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import type { GitDiffFile, GitPullRequestComment, GitPullRequestDetail, GitRepository, GitReviewState } from "workforce-core/model";
import { shallow } from "zustand/shallow";
import { PullRequestFilter, PullRequestsState, pullRequestsStore, reason } from "../../state/store.pull_requests";
import { alertClass, buttonClass, inputClass, linkClass, mutedClass, panelClass, panelTitleClass, primaryButtonClass } from "../_layout/classes";
import { ChecksComponent } from "./Checks";

const fieldClass = "grid gap-1 text-sm font-medium";
const badgeClass = "rounded-full px-2 py-0.5 text-xs font-medium capitalize";

const pullRequestsSelector = (state: PullRequestsState) => {
    return {
        pullRequests: state.pullRequests,
        branches: state.branches,
        current: state.current,
        diff: state.diff,
        loadPullRequests: state.loadPullRequests,
        loadBranches: state.loadBranches,
        loadPullRequest: state.loadPullRequest,
        openPullRequest: state.openPullRequest,
        comment: state.comment,
        review: state.review,
        change: state.change,
    };
};

const statusBadge = (status: string): string => {
    if (status === "open") {
        return badgeClass + " bg-accent-secondary-900 text-accent-secondary-000";
    }
    if (status === "merged") {
        return badgeClass + " bg-accent-main-900 text-accent-main-000";
    }
    return badgeClass + " bg-bg-300 text-text-300";
};

const when = (time?: number): string => {
    return time ? new Date(time).toLocaleString() : "";
};

/*
 * A diff line with its line number on each side. Comments attach to the
 * new side's line, so removed lines take none.
 */
interface DiffLine {
    kind: "hunk" | "add" | "remove" | "context";
    text: string;
    oldLine?: number;
    newLine?: number;
}

const parsePatch = (patch: string): DiffLine[] => {
    const lines: DiffLine[] = [];
    let oldLine = 0;
    let newLine = 0;
    for (const text of patch.split("\n")) {
        const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
        if (hunk) {
            oldLine = parseInt(hunk[1], 10);
            newLine = parseInt(hunk[2], 10);
            lines.push({ kind: "hunk", text });
        } else if (text.startsWith("+")) {
            lines.push({ kind: "add", text: text.slice(1), newLine: newLine++ });
        } else if (text.startsWith("-")) {
            lines.push({ kind: "remove", text: text.slice(1), oldLine: oldLine++ });
        } else if (!text.startsWith("\\")) {
            lines.push({ kind: "context", text: text.slice(1), oldLine: oldLine++, newLine: newLine++ });
        }
    }
    return lines;
};

const lineClass = (kind: DiffLine["kind"]): string => {
    if (kind === "add") {
        return "bg-accent-secondary-900";
    }
    if (kind === "remove") {
        return "bg-danger-900";
    }
    if (kind === "hunk") {
        return "bg-bg-200 text-text-400";
    }
    return "";
};

const CommentFormComponent = (props: { label: string, placeholder?: string, onSubmit: (body: string) => Promise<void>, onCancel?: () => void }) => {
    const [body, setBody] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const submit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        try {
            await props.onSubmit(body.trim());
            setBody("");
        } catch (e) {
            setError(reason(e));
        } finally {
            setBusy(false);
        }
    };
    return (
        <form className="grid gap-2" onSubmit={submit}>
            {error && <p role="alert" className={alertClass}>{error}</p>}
            <textarea aria-label={props.label} className={inputClass + " min-h-[4rem]"} value={body} placeholder={props.placeholder} onChange={(e) => setBody(e.target.value)} />
            <div className="flex gap-2">
                <button className={primaryButtonClass + " text-sm"} disabled={busy || !body.trim()}>{props.label}</button>
                {props.onCancel && <button type="button" className={buttonClass + " text-sm"} onClick={props.onCancel}>Cancel</button>}
            </div>
        </form>
    );
};

const CommentComponent = (props: { comment: GitPullRequestComment, outdated?: boolean }) => {
    const { comment } = props;
    return (
        <div className="rounded-md border border-border-100 bg-bg-000 p-3">
            <p className={mutedClass + " text-xs"}>
                <span className="font-medium text-text-200">{comment.authorName ?? "Someone"}</span> · {when(comment.createdAt)}
                {props.outdated && " · on an earlier version"}
            </p>
            <div className="prose-sm mt-1 whitespace-pre-wrap text-sm">{comment.body}</div>
        </div>
    );
};

const DiffFileComponent = (props: { file: GitDiffFile, pullRequest: GitPullRequestDetail, canComment: boolean, onComment: (path: string, line: number, body: string) => Promise<void> }) => {
    const { file, pullRequest } = props;
    const [commenting, setCommenting] = useState<number | undefined>();
    const lineComments = pullRequest.comments.filter((comment) => comment.path === file.path && comment.line);
    const heading = file.oldPath ? `${file.oldPath} → ${file.path}` : file.path;
    return (
        <section className="overflow-hidden rounded-md border border-border-100">
            <header className="flex flex-wrap items-baseline gap-x-3 border-b border-border-100 bg-bg-200 px-3 py-2">
                <span className="font-mono text-sm">{heading}</span>
                <span className={mutedClass + " text-xs"}>{file.status} · +{file.additions} −{file.deletions}</span>
            </header>
            {file.binary && <p className={mutedClass + " p-3 text-sm"}>Binary file.</p>}
            {!file.binary && !file.patch && <p className={mutedClass + " p-3 text-sm"}>This diff is too large to show.</p>}
            {file.patch && (
                <table className="w-full border-collapse font-mono text-xs">
                    <tbody>
                        {parsePatch(file.patch).map((line, index) => {
                            const comments = line.newLine ? lineComments.filter((comment) => comment.line === line.newLine) : [];
                            return (
                                <Fragment key={index}>
                                    <tr className={lineClass(line.kind)}>
                                        <td className="w-10 select-none px-2 text-right text-text-400">{line.oldLine ?? ""}</td>
                                        <td className="w-10 select-none px-2 text-right text-text-400">{line.newLine ?? ""}</td>
                                        <td className="w-6 select-none text-center">
                                            {props.canComment && line.newLine && (
                                                <button type="button" className="text-text-400 hover:text-accent-main-100" aria-label={`Comment on line ${line.newLine} of ${file.path}`} onClick={() => setCommenting(line.newLine)}>+</button>
                                            )}
                                        </td>
                                        <td className="whitespace-pre-wrap break-all pr-3">{line.kind === "hunk" ? line.text : line.text || " "}</td>
                                    </tr>
                                    {(comments.length > 0 || commenting === line.newLine) && line.newLine && (
                                        <tr>
                                            <td colSpan={4} className="space-y-2 bg-bg-100 p-3 font-sans">
                                                {comments.map((comment) => <CommentComponent key={comment.id} comment={comment} outdated={!!comment.commit && comment.commit !== pullRequest.sourceCommit} />)}
                                                {commenting === line.newLine && (
                                                    <CommentFormComponent
                                                        label="Comment on line"
                                                        onSubmit={async (body) => {
                                                            await props.onComment(file.path, line.newLine!, body);
                                                            setCommenting(undefined);
                                                        }}
                                                        onCancel={() => setCommenting(undefined)}
                                                    />
                                                )}
                                            </td>
                                        </tr>
                                    )}
                                </Fragment>
                            );
                        })}
                    </tbody>
                </table>
            )}
        </section>
    );
};

const PullRequestComponent = (props: { orgId: string, repository: GitRepository, number: number, userId: string, canWrite: boolean, onBack: () => void }) => {
    const { orgId, repository, number, userId, canWrite } = props;
    const { current, diff, loadPullRequest, comment, review, change } = pullRequestsStore(pullRequestsSelector, shallow);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [reviewState, setReviewState] = useState<GitReviewState>("approved");

    useEffect(() => {
        loadPullRequest(orgId, repository.id, number).catch((e) => setError(reason(e)));
    }, [orgId, repository.id, number, loadPullRequest]);

    const act = async (kind: "merge" | "close" | "reopen") => {
        setBusy(true);
        setError("");
        try {
            await change(orgId, repository.id, number, kind);
        } catch (e) {
            setError(reason(e));
        } finally {
            setBusy(false);
        }
    };

    if (!current || current.number !== number || current.repositoryId !== repository.id) {
        return error ? <p role="alert" className={alertClass}>{error}</p> : <p role="status" className={mutedClass}>Loading pull request…</p>;
    }
    const mergeability = current.mergeability;
    const generalComments = current.comments.filter((c) => !c.path);
    const canReview = canWrite && current.status === "open" && current.authorId !== userId;

    return (
        <div className="space-y-4">
            <button type="button" className={linkClass + " text-sm"} onClick={props.onBack}>← Pull requests</button>
            <section className={panelClass + " space-y-3"}>
                <div className="flex flex-wrap items-center gap-2">
                    <h2 className={panelTitleClass}>{current.title} <span className="text-text-400">#{current.number}</span></h2>
                    <span className={statusBadge(current.status)}>{current.status}</span>
                </div>
                <p className={mutedClass + " text-sm"}>
                    {current.authorName ?? "Someone"} wants to merge <code>{current.sourceBranch}</code> into <code>{current.targetBranch}</code> · opened {when(current.createdAt)}
                </p>
                {current.body && <div className="prose-sm text-sm"><ReactMarkdown>{current.body}</ReactMarkdown></div>}
                {error && <p role="alert" className={alertClass}>{error}</p>}
                {current.status === "open" && mergeability && (
                    <div className="rounded-md border border-border-100 p-3 text-sm">
                        {mergeability.mergeable && <p>These branches merge cleanly.</p>}
                        {mergeability.reason && <p>{mergeability.reason}.</p>}
                        {mergeability.conflicts && (
                            <p>Conflicts in {mergeability.conflicts.join(", ")}. Resolve them on <code>{current.sourceBranch}</code> and push.</p>
                        )}
                    </div>
                )}
                {current.status === "merged" && current.mergeCommit && <p className="text-sm">Merged as <code>{current.mergeCommit.slice(0, 10)}</code>.</p>}
                {canWrite && (
                    <div className="flex flex-wrap gap-2">
                        {current.status === "open" && <button className={primaryButtonClass} disabled={busy || !mergeability?.mergeable} onClick={() => act("merge")}>Merge pull request</button>}
                        {current.status === "open" && <button className={buttonClass} disabled={busy} onClick={() => act("close")}>Close</button>}
                        {current.status === "closed" && <button className={buttonClass} disabled={busy} onClick={() => act("reopen")}>Reopen</button>}
                    </div>
                )}
            </section>

            <ChecksComponent
                orgId={orgId}
                repository={repository}
                title="Checks"
                query={{ pullRequest: number }}
                commit={current.sourceCommit}
                canWrite={canWrite}
                empty="No checks on this version. The repository's .workforce/ci.yaml names the jobs pull requests run."
                required={mergeability?.requiredChecks?.map((check) => check.job)}
                onRefresh={() => loadPullRequest(orgId, repository.id, number).catch((e) => setError(reason(e)))}
            />

            <section className={panelClass + " space-y-3"}>
                <h3 className="font-semibold">Reviews</h3>
                {current.reviews.length === 0 && <p className={mutedClass + " text-sm"}>No reviews yet.</p>}
                {current.reviews.map((r) => (
                    <div key={r.id} className="text-sm">
                        <span className="font-medium">{r.authorName ?? "Someone"}</span> {r.state === "approved" ? "approved" : "requested changes"}
                        <span className={mutedClass}> · {when(r.createdAt)}{r.commit && r.commit !== current.sourceCommit ? " · on an earlier version" : ""}</span>
                        {r.body && <p className="mt-1 whitespace-pre-wrap">{r.body}</p>}
                    </div>
                ))}
                {canReview && (
                    <div className="grid gap-2 border-t border-border-100 pt-3">
                        <div className="flex gap-4 text-sm">
                            <label className="flex items-center gap-1"><input type="radio" checked={reviewState === "approved"} onChange={() => setReviewState("approved")} /> Approve</label>
                            <label className="flex items-center gap-1"><input type="radio" checked={reviewState === "changes_requested"} onChange={() => setReviewState("changes_requested")} /> Request changes</label>
                        </div>
                        <ReviewFormComponent onSubmit={(body) => review(orgId, repository.id, number, { state: reviewState, body: body || undefined })} />
                    </div>
                )}
            </section>

            <section className={panelClass + " space-y-3"}>
                <h3 className="font-semibold">Conversation</h3>
                {generalComments.map((c) => <CommentComponent key={c.id} comment={c} />)}
                {canWrite && <CommentFormComponent label="Comment" placeholder="Leave a comment" onSubmit={(body) => comment(orgId, repository.id, number, { body })} />}
            </section>

            <section className="space-y-3">
                <h3 className="font-semibold">Files changed{diff ? ` (${diff.files.length})` : ""}</h3>
                {diff?.truncated && <p className={mutedClass + " text-sm"}>This diff is large; some files are listed without their changes.</p>}
                {diff?.files.map((file) => (
                    <DiffFileComponent
                        key={file.path}
                        file={file}
                        pullRequest={current}
                        canComment={canWrite}
                        onComment={(path, line, body) => comment(orgId, repository.id, number, { body, path, line })}
                    />
                ))}
                {!diff && <p className={mutedClass + " text-sm"}>The changes can't be shown: a branch of this pull request no longer exists.</p>}
            </section>
        </div>
    );
};

// A review needs no comment, unlike a comment.
const ReviewFormComponent = (props: { onSubmit: (body: string) => Promise<void> }) => {
    const [body, setBody] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const submit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        try {
            await props.onSubmit(body.trim());
            setBody("");
        } catch (e) {
            setError(reason(e));
        } finally {
            setBusy(false);
        }
    };
    return (
        <form className="grid gap-2" onSubmit={submit}>
            {error && <p role="alert" className={alertClass}>{error}</p>}
            <textarea aria-label="Review comment" className={inputClass + " min-h-[3rem]"} value={body} placeholder="Optional comment" onChange={(e) => setBody(e.target.value)} />
            <div>
                <button className={primaryButtonClass + " text-sm"} disabled={busy}>Submit review</button>
            </div>
        </form>
    );
};

const NewPullRequestComponent = (props: { orgId: string, repository: GitRepository, onOpened: (number: number) => void, onCancel: () => void }) => {
    const { orgId, repository } = props;
    const { branches, loadBranches, openPullRequest } = pullRequestsStore(pullRequestsSelector, shallow);
    const [sourceBranch, setSourceBranch] = useState("");
    const [targetBranch, setTargetBranch] = useState(repository.defaultBranch);
    const [title, setTitle] = useState("");
    const [body, setBody] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    useEffect(() => {
        loadBranches(orgId, repository.id).then((found) => {
            setSourceBranch(found.find((branch) => branch.name !== repository.defaultBranch)?.name ?? "");
        }).catch((e) => setError(reason(e)));
    }, [orgId, repository.id, repository.defaultBranch, loadBranches]);

    const submit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        try {
            const opened = await openPullRequest(orgId, repository.id, { title: title.trim(), body: body.trim() || undefined, sourceBranch, targetBranch });
            props.onOpened(opened.number);
        } catch (e) {
            setError(reason(e));
        } finally {
            setBusy(false);
        }
    };

    return (
        <form className={panelClass + " space-y-4"} onSubmit={submit}>
            <h2 className={panelTitleClass}>New pull request</h2>
            {error && <p role="alert" className={alertClass}>{error}</p>}
            {branches.length < 2 && <p className={mutedClass + " text-sm"}>Push a branch besides {repository.defaultBranch} to open a pull request.</p>}
            <div className="flex flex-wrap gap-3">
                <label className={fieldClass}>
                    Merge
                    <select aria-label="Source branch" className={inputClass} value={sourceBranch} onChange={(e) => setSourceBranch(e.target.value)}>
                        {branches.map((branch) => <option key={branch.name}>{branch.name}</option>)}
                    </select>
                </label>
                <label className={fieldClass}>
                    into
                    <select aria-label="Target branch" className={inputClass} value={targetBranch} onChange={(e) => setTargetBranch(e.target.value)}>
                        {branches.map((branch) => <option key={branch.name}>{branch.name}</option>)}
                    </select>
                </label>
            </div>
            <label className={fieldClass}>
                Title
                <input className={inputClass} value={title} onChange={(e) => setTitle(e.target.value)} required />
            </label>
            <label className={fieldClass}>
                Description
                <textarea className={inputClass + " min-h-[6rem]"} value={body} onChange={(e) => setBody(e.target.value)} />
            </label>
            <div className="flex gap-2">
                <button className={primaryButtonClass} disabled={busy || !title.trim() || !sourceBranch || sourceBranch === targetBranch}>Open pull request</button>
                <button type="button" className={buttonClass} onClick={props.onCancel}>Cancel</button>
            </div>
        </form>
    );
};

/**
 * A repository's pull requests: the list, a new one, or one of them.
 */
export const PullRequestsComponent = (props: { orgId: string, repository: GitRepository, userId: string, canWrite: boolean, number?: number, onSelect: (number?: number) => void }) => {
    const { orgId, repository, canWrite, number } = props;
    const { pullRequests, loadPullRequests } = pullRequestsStore(pullRequestsSelector, shallow);
    const [filter, setFilter] = useState<PullRequestFilter>("open");
    const [creating, setCreating] = useState(false);
    const [error, setError] = useState("");

    useEffect(() => {
        if (number === undefined && !creating) {
            loadPullRequests(orgId, repository.id, filter).catch((e) => setError(reason(e)));
        }
    }, [orgId, repository.id, filter, number, creating, loadPullRequests]);

    if (number !== undefined) {
        return <PullRequestComponent orgId={orgId} repository={repository} number={number} userId={props.userId} canWrite={canWrite} onBack={() => props.onSelect(undefined)} />;
    }
    if (creating) {
        return (
            <NewPullRequestComponent
                orgId={orgId}
                repository={repository}
                onOpened={(opened) => {
                    setCreating(false);
                    props.onSelect(opened);
                }}
                onCancel={() => setCreating(false)}
            />
        );
    }
    return (
        <section className={panelClass + " space-y-3"}>
            <div className="flex flex-wrap items-center gap-3">
                <h2 className={panelTitleClass}>Pull requests</h2>
                <select aria-label="Show pull requests" className={inputClass + " py-1 text-sm"} value={filter} onChange={(e) => setFilter(e.target.value as PullRequestFilter)}>
                    <option value="open">Open</option>
                    <option value="merged">Merged</option>
                    <option value="closed">Closed</option>
                    <option value="all">All</option>
                </select>
                {canWrite && <button className={buttonClass + " ml-auto text-sm"} onClick={() => setCreating(true)}>New pull request</button>}
            </div>
            {error && <p role="alert" className={alertClass}>{error}</p>}
            {pullRequests.length === 0 && <p className={mutedClass + " text-sm"}>No {filter === "all" ? "" : filter + " "}pull requests.</p>}
            <ul className="grid gap-1">
                {pullRequests.map((pr) => (
                    <li key={pr.id}>
                        <button type="button" className="flex w-full flex-wrap items-baseline gap-x-2 rounded-md px-2 py-1.5 text-left hover:bg-bg-200" onClick={() => props.onSelect(pr.number)}>
                            <span className="font-medium">{pr.title}</span>
                            <span className={mutedClass + " text-xs"}>#{pr.number} · {pr.sourceBranch} → {pr.targetBranch} · {pr.authorName ?? ""}</span>
                            <span className={statusBadge(pr.status) + " ml-auto"}>{pr.status}</span>
                        </button>
                    </li>
                ))}
            </ul>
        </section>
    );
};
