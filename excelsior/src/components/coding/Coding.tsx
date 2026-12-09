import { useEffect, useState } from "react";
import { shallow } from "zustand/shallow";
import { SessionState, sessionStore } from "../../state/store.session";
import { codingRoles, workspaceStore } from "../../state/store.workspace";
import { inputClass, linkClass } from "../_layout/classes";
import { PageStatusComponent, TopBarComponent } from "../_layout/TopBar";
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
        <div className="flex min-h-[100dvh] w-full min-w-0 flex-col bg-bg-100 text-text-100">
            <TopBarComponent title={<h1 className="inline">Coding sessions</h1>}>
                {orgIds.length > 1 && (
                    <select
                        aria-label="Organization"
                        value={orgId}
                        className={inputClass + " max-w-[40vw] py-1"}
                        onChange={(e) => {
                            window.location.search = new URLSearchParams({ view: "coding", orgId: e.target.value }).toString();
                        }}
                    >
                        <option hidden value="">Select organization</option>
                        {orgIds.map((id) => <option key={id}>{id}</option>)}
                    </select>
                )}
            </TopBarComponent>
            {orgId ? (
                <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[clamp(220px,22vw,300px)_minmax(0,1fr)]">
                    <MachinesComponent key={orgId} orgId={orgId} />
                </div>
            ) : (
                <PageStatusComponent error={!!shownError} message={shownError || "Loading organizations…"}>
                    <a className={linkClass} href="?">Back to workspace</a>
                </PageStatusComponent>
            )}
        </div>
    );
};
