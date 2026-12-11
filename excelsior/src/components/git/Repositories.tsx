import { FormEvent, useEffect, useState } from "react";
import { HiChevronLeft, HiPlus } from "react-icons/hi2";
import type { GitRepository, UserAccessTokenCreated, WorkforceOrgUserRelation } from "workforce-core/model";
import { shallow } from "zustand/shallow";
import { RepositoriesState, repositoriesStore } from "../../state/store.repositories";
import { SessionState, sessionStore } from "../../state/store.session";
import { workspaceStore } from "../../state/store.workspace";
import { alertClass, buttonClass, inputClass, linkClass, mutedClass, navLinkClass, panelClass, panelTitleClass, primaryButtonClass, sidebarClass, sidebarItemClass, sidebarTitleClass } from "../_layout/classes";
import { CopyableComponent } from "../_layout/Copyable";
import { PageStatusComponent, TopBarComponent } from "../_layout/TopBar";
import { PullRequestsComponent } from "./PullRequests";
import { ChecksComponent } from "./Checks";

const fieldClass = "grid gap-1 text-sm font-medium";

const sessionSelector = (state: SessionState) => {
    return {
        userId: state.userId,
        error: state.error,
        signIn: state.signIn,
    };
};

const repositoriesSelector = (state: RepositoriesState) => {
    return {
        repositories: state.repositories,
        tokens: state.tokens,
        loaded: state.loaded,
        loadRepositories: state.loadRepositories,
        createRepository: state.createRepository,
        updateRepository: state.updateRepository,
        deleteRepository: state.deleteRepository,
        createToken: state.createToken,
        revokeToken: state.revokeToken,
    };
};

const writeRoles = ["admin", "maintainer", "developer"];

// The repository and pull request shown are in the URL, so they can be linked to.
const urlState = (): { repositoryId?: string, number?: number } => {
    const query = new URLSearchParams(window.location.search);
    const number = parseInt(query.get("pr") ?? "", 10);
    return {
        repositoryId: query.get("repositoryId") ?? undefined,
        number: Number.isInteger(number) && number > 0 ? number : undefined,
    };
};

const setUrlState = (orgId: string, repositoryId?: string, number?: number): void => {
    const query = new URLSearchParams({ view: "repositories", orgId });
    if (repositoryId) {
        query.set("repositoryId", repositoryId);
    }
    if (number) {
        query.set("pr", `${number}`);
    }
    window.history.replaceState(null, "", "?" + query.toString());
};

const formatDate = (time: number): string => {
    return new Date(time).toLocaleDateString();
};

const NewRepositoryComponent = (props: { orgId: string, onCreated: (repository: GitRepository) => void }) => {
    const createRepository = repositoriesStore((state) => state.createRepository);
    const [name, setName] = useState("");
    const [description, setDescription] = useState("");
    const [defaultBranch, setDefaultBranch] = useState("main");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    const submit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        try {
            const created = await createRepository(props.orgId, {
                name: name.trim(),
                description: description.trim() || undefined,
                defaultBranch: defaultBranch.trim(),
            });
            props.onCreated(created);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <form className={panelClass + " max-w-3xl space-y-4"} onSubmit={submit}>
            <h2 className={panelTitleClass}>New repository</h2>
            {error && <p role="alert" className={alertClass}>{error}</p>}
            <label className={fieldClass}>
                Name
                <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="app" required />
            </label>
            <label className={fieldClass}>
                Description
                <input className={inputClass} value={description} onChange={(e) => setDescription(e.target.value)} />
            </label>
            <label className={fieldClass}>
                Default branch
                <input className={inputClass} value={defaultBranch} onChange={(e) => setDefaultBranch(e.target.value)} required />
            </label>
            <button className={primaryButtonClass} disabled={busy || !name.trim()}>Create repository</button>
        </form>
    );
};

const RepositoryComponent = (props: { orgId: string, repository: GitRepository, admin: boolean, onDeleted: () => void }) => {
    const { orgId, repository, admin } = props;
    const { updateRepository, deleteRepository } = repositoriesStore(repositoriesSelector, shallow);
    const [description, setDescription] = useState(repository.description ?? "");
    const [defaultBranch, setDefaultBranch] = useState(repository.defaultBranch);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");

    const save = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        setNotice("");
        try {
            await updateRepository(orgId, repository.id, {
                name: repository.name,
                description: description.trim(),
                defaultBranch: defaultBranch.trim(),
            });
            setNotice("Saved.");
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };

    const remove = async () => {
        if (!window.confirm(`Delete ${repository.name} and everything in it? This can't be undone.`)) {
            return;
        }
        setBusy(true);
        setError("");
        try {
            await deleteRepository(orgId, repository.id);
            props.onDeleted();
        } catch (e) {
            setError((e as Error).message);
            setBusy(false);
        }
    };

    return (
        <section className={panelClass + " max-w-3xl space-y-4"}>
            <div>
                <h2 className={panelTitleClass}>{repository.name}</h2>
                {repository.description && <p className={mutedClass}>{repository.description}</p>}
            </div>
            {error && <p role="alert" className={alertClass}>{error}</p>}
            <div className="space-y-2">
                <p className="text-sm font-medium">Clone URL</p>
                <CopyableComponent label="clone URL" text={repository.cloneUrl} />
                <p className={mutedClass + " text-sm"}>On a registered machine, add it so coding tasks can use it; the machine signs in with its own registration:</p>
                <CopyableComponent label="add repository command" text={`workforce-agent repo add ${repository.cloneUrl}`} />
                <p className={mutedClass + " text-sm"}>Anywhere else, clone it with Git and enter a personal access token, below, as the password.</p>
            </div>
            {admin && (
                <form className="space-y-3 border-t border-border-100 pt-4" onSubmit={save}>
                    <label className={fieldClass}>
                        Description
                        <input className={inputClass} value={description} onChange={(e) => setDescription(e.target.value)} />
                    </label>
                    <label className={fieldClass}>
                        Default branch
                        <input className={inputClass} value={defaultBranch} onChange={(e) => setDefaultBranch(e.target.value)} required />
                    </label>
                    <div className="flex flex-wrap items-center gap-3">
                        <button className={primaryButtonClass} disabled={busy}>Save</button>
                        {notice && <span role="status" className="text-sm text-text-300">{notice}</span>}
                        <button type="button" className={buttonClass + " ml-auto text-sm text-danger-100"} disabled={busy} onClick={remove}>Delete repository</button>
                    </div>
                </form>
            )}
        </section>
    );
};

/**
 * The signed-in user's personal access tokens, which Git clients use as passwords.
 */
const AccessTokensComponent = (props: { orgId: string }) => {
    const { tokens, createToken, revokeToken } = repositoriesStore(repositoriesSelector, shallow);
    const [name, setName] = useState("");
    const [days, setDays] = useState("90");
    const [created, setCreated] = useState<UserAccessTokenCreated | undefined>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    const submit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        try {
            setCreated(await createToken(props.orgId, { name: name.trim(), expiresInDays: Number(days) }));
            setName("");
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };

    const revoke = async (id: string, tokenName: string) => {
        if (!window.confirm(`Revoke ${tokenName}? Git clients using it will stop working.`)) {
            return;
        }
        setError("");
        try {
            await revokeToken(props.orgId, id);
            if (created?.id === id) {
                setCreated(undefined);
            }
        } catch (e) {
            setError((e as Error).message);
        }
    };

    return (
        <section className={panelClass + " max-w-3xl space-y-4"}>
            <h2 className={panelTitleClass}>Personal access tokens</h2>
            <p className={mutedClass + " text-sm"}>A token lets Git sign in as you in this organization. Use it as the password; any user name works.</p>
            {error && <p role="alert" className={alertClass}>{error}</p>}
            {created && (
                <div className="space-y-2">
                    <p className="text-sm font-medium">Copy {created.name} now. It won't be shown again.</p>
                    <CopyableComponent label="access token" text={created.token} />
                </div>
            )}
            {tokens.length > 0 && (
                <ul className="grid gap-1">
                    {tokens.map((token) => (
                        <li key={token.id} className="flex flex-wrap items-center gap-x-3">
                            <span className="text-sm font-medium">{token.name}</span>
                            <span className={mutedClass + " text-xs"}>
                                expires {formatDate(token.expiresAt)}{token.lastUsedAt ? ` · last used ${formatDate(token.lastUsedAt)}` : ""}
                            </span>
                            <button type="button" className={buttonClass + " ml-auto text-xs"} onClick={() => revoke(token.id, token.name)}>Revoke</button>
                        </li>
                    ))}
                </ul>
            )}
            <form className="flex flex-wrap items-end gap-3" onSubmit={submit}>
                <label className={fieldClass + " min-w-[12rem] flex-1"}>
                    Token name
                    <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="laptop git" required />
                </label>
                <label className={fieldClass}>
                    Expires in
                    <select className={inputClass} value={days} onChange={(e) => setDays(e.target.value)}>
                        <option value="30">30 days</option>
                        <option value="90">90 days</option>
                        <option value="365">1 year</option>
                    </select>
                </label>
                <button className={primaryButtonClass} disabled={busy || !name.trim()}>Create token</button>
            </form>
        </section>
    );
};

/**
 * The organization's Git repositories, and the signed-in user's tokens for cloning them.
 */
export const RepositoriesComponent = () => {
    const { userId, error: sessionError, signIn } = sessionStore(sessionSelector, shallow);
    const loadOrgs = workspaceStore((state) => state.loadOrgs);
    const { repositories, loaded, loadRepositories } = repositoriesStore(repositoriesSelector, shallow);
    const [orgs, setOrgs] = useState<WorkforceOrgUserRelation[]>([]);
    const [orgId, setOrgId] = useState("");
    const [selected, setSelected] = useState(urlState().repositoryId ?? "");
    const [pullRequest, setPullRequest] = useState<number | undefined>(urlState().number);
    const [error, setError] = useState("");

    useEffect(() => {
        signIn().catch((e: Error) => console.error(e));
    }, [signIn]);

    useEffect(() => {
        if (!userId) {
            return;
        }
        loadOrgs(userId).then((relations) => {
            setOrgs(relations);
            const ids = [...new Set(relations.map((relation) => relation.orgId))];
            const requested = new URLSearchParams(window.location.search).get("orgId");
            const initial = requested ? ids.find((id) => id === requested) : ids[0];
            if (initial) {
                setOrgId(initial);
            } else {
                setError("You aren't a member of an organization.");
            }
        }).catch((e: Error) => setError(e.message));
    }, [userId, loadOrgs]);

    useEffect(() => {
        if (!orgId) {
            return;
        }
        loadRepositories(orgId).catch((e: Error) => setError(e.message));
    }, [orgId, loadRepositories]);

    const admin = orgs.some((relation) => relation.orgId === orgId && relation.role === "admin");
    const canWrite = orgs.some((relation) => relation.orgId === orgId && writeRoles.includes(relation.role));
    const orgIds = [...new Set(orgs.map((relation) => relation.orgId))];
    const shownError = error || sessionError;
    const home = orgId ? "?orgId=" + encodeURIComponent(orgId) : "?";
    const shown = selected || repositories[0]?.id || (admin ? "new" : "");
    const repository = repositories.find((r) => r.id === shown);
    const select = (id: string) => {
        setSelected(id);
        setPullRequest(undefined);
        setUrlState(orgId, id === "new" ? undefined : id);
    };

    return (
        <div className="flex min-h-[100dvh] w-full min-w-0 flex-col bg-bg-100 text-text-100">
            <TopBarComponent home={home} title={<h1 className="inline">Repositories</h1>}>
                {orgIds.length > 1 && (
                    <select
                        aria-label="Organization"
                        value={orgId}
                        className={inputClass + " max-w-[40vw] py-1"}
                        onChange={(e) => {
                            window.location.search = new URLSearchParams({ view: "repositories", orgId: e.target.value }).toString();
                        }}
                    >
                        {orgIds.map((id) => <option key={id}>{id}</option>)}
                    </select>
                )}
            </TopBarComponent>
            {orgId && userId && loaded ? (
                <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[clamp(220px,22vw,300px)_minmax(0,1fr)]">
                    <aside className={sidebarClass + " border-b px-3 py-4 md:border-b-0 md:border-r"}>
                        <a className={navLinkClass + " -ml-1 mb-5 inline-flex items-center gap-1 text-sm"} href={home}>
                            <HiChevronLeft aria-hidden="true" size={14} />
                            Back to workspace
                        </a>
                        <h2 className={sidebarTitleClass}>Repositories</h2>
                        <nav aria-label="Repositories" className="grid gap-0.5">
                            {repositories.map((r) => (
                                <button key={r.id} aria-current={shown === r.id ? "page" : undefined} onClick={() => select(r.id)} className={sidebarItemClass}>
                                    <span className="truncate text-sm font-medium">{r.name}</span>
                                    <span className="truncate text-xs text-text-400">{r.description ?? r.defaultBranch}</span>
                                </button>
                            ))}
                        </nav>
                        {admin && (
                            <button className={buttonClass + " mt-2 inline-flex items-center gap-1.5 text-sm"} onClick={() => select("new")}>
                                <HiPlus aria-hidden="true" size={14} />
                                New repository
                            </button>
                        )}
                    </aside>
                    <main className="min-w-0 space-y-4 p-[clamp(15px,3vw,32px)]">
                        {error && <p role="alert" className={alertClass}>{error}</p>}
                        {shown === "new" && admin && <NewRepositoryComponent orgId={orgId} onCreated={(created) => select(created.id)} />}
                        {repository && pullRequest === undefined && <RepositoryComponent key={repository.id} orgId={orgId} repository={repository} admin={admin} onDeleted={() => select("")} />}
                        {repository && pullRequest === undefined && (
                            <ChecksComponent
                                key={`checks-${repository.id}`}
                                orgId={orgId}
                                repository={repository}
                                title="Recent checks"
                                query={{ limit: 20 }}
                                canWrite={canWrite}
                                empty="No checks yet. Jobs in the repository's .workforce/ci.yaml run on pushes and pull requests."
                            />
                        )}
                        {repository && (
                            <PullRequestsComponent
                                key={repository.id}
                                orgId={orgId}
                                repository={repository}
                                userId={userId}
                                canWrite={canWrite}
                                number={pullRequest}
                                onSelect={(number) => {
                                    setPullRequest(number);
                                    setUrlState(orgId, repository.id, number);
                                }}
                            />
                        )}
                        {!repository && shown !== "new" && <p className={mutedClass}>No repositories yet. An admin can create one.</p>}
                        {pullRequest === undefined && <AccessTokensComponent orgId={orgId} />}
                    </main>
                </div>
            ) : (
                <PageStatusComponent error={!!shownError} message={shownError || "Loading repositories…"}>
                    <a className={linkClass} href="?">Back to workspace</a>
                </PageStatusComponent>
            )}
        </div>
    );
};
