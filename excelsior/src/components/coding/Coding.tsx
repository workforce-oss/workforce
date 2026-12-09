import { useEffect, useState } from "react";
import { shallow } from "zustand/shallow";
import { SessionState, sessionStore } from "../../state/store.session";
import { codingRoles, workspaceStore } from "../../state/store.workspace";
import { alertClass, inputClass, linkClass, panelClass } from "../_layout/classes";
import { MachinesComponent } from "./Machines";

const sessionSelector = (state: SessionState) => {
    return {
        userId: state.userId,
        error: state.error,
        signIn: state.signIn,
    };
};

export const CodingComponent = () => {
    const { userId, error: sessionError, signIn } = sessionStore(sessionSelector, shallow);
    const loadOrgs = workspaceStore((state) => state.loadOrgs);
    const [orgIds, setOrgIds] = useState<string[]>([]);
    const [orgId, setOrgId] = useState("");
    const [error, setError] = useState("");

    useEffect(() => {
        signIn().catch((e: Error) => console.error(e));
    }, [signIn]);

    useEffect(() => {
        if (!userId) {
            return;
        }
        loadOrgs(userId).then((orgs) => {
            const allowed = [...new Set(orgs.filter((org) => codingRoles.includes(org.role)).map((org) => org.orgId))];
            setOrgIds(allowed);
            const requested = new URLSearchParams(window.location.search).get("orgId");
            const initial = requested ? allowed.find((id) => id === requested) : allowed[0];
            if (initial) {
                setOrgId(initial);
            } else {
                setError("Choose an organization where you have developer, maintainer or admin access.");
            }
        }).catch((e: Error) => setError(e.message));
    }, [userId, loadOrgs]);

    const shownError = error || sessionError;

    return (
        <div className="min-h-[100dvh] w-full min-w-0 bg-bg-100 text-text-100">
            <header className="flex items-center justify-between gap-3 border-b border-border-100 bg-bg-000 px-[clamp(18px,3vw,44px)] py-4">
                <div>
                    <span className="font-excelsior text-lg italic text-text-400">Excelsior</span>
                    <h1 className="font-excelsior text-3xl">Coding sessions</h1>
                </div>
                {orgIds.length > 1 && (
                    <select
                        aria-label="Organization"
                        value={orgId}
                        className={inputClass + " max-w-[40vw]"}
                        onChange={(e) => {
                            window.location.search = new URLSearchParams({ view: "coding", orgId: e.target.value }).toString();
                        }}
                    >
                        <option hidden value="">Select organization</option>
                        {orgIds.map((id) => <option key={id}>{id}</option>)}
                    </select>
                )}
            </header>
            {orgId ? (
                <div className="grid min-h-[calc(100dvh-102px)] grid-cols-1 md:grid-cols-[clamp(220px,25vw,330px)_minmax(0,1fr)]">
                    <MachinesComponent key={orgId} orgId={orgId} />
                </div>
            ) : (
                <main className={panelClass + " m-6"}>
                    {shownError ? <p role="alert" className={alertClass}>{shownError}</p> : <p>Loading organizations…</p>}
                    <a className={linkClass} href="?">Channel inbox</a>
                </main>
            )}
        </div>
    );
};
