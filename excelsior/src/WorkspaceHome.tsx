import { useEffect, useState } from "react";
import type { ToolCall } from "workforce-core/model";
import { shallow } from "zustand/shallow";
import App from "./App";
import { PageStatusComponent } from "./components/_layout/TopBar";
import { InboxComponent } from "./components/inbox/Inbox";
import { workforceOutput } from "./components/tool/tools/workforceLink";
import { SessionState, sessionStore } from "./state/store.session";
import { workersStore } from "./state/store.workers";
import { inboxRoles, WorkspaceChannel, WorkspaceState, workspaceStore } from "./state/store.workspace";

type HumanState = NonNullable<ToolCall["humanState"]>;

type WorkspaceRoute = {
    orgId: string,
    channelId: string,
    channelName: string,
    canReadInbox: boolean,
    initialOutput?: HumanState,
};

const sessionSelector = (state: SessionState) => {
    return {
        userId: state.userId,
        error: state.error,
        signIn: state.signIn,
    };
};

const workspaceSelector = (state: WorkspaceState) => {
    return {
        loadOrgs: state.loadOrgs,
        loadFlows: state.loadFlows,
    };
};

/**
 * Opens the tool panel a tool's directUrl points at (formId, workflowId or runId).
 */
const deepLinkOutput = (query: URLSearchParams, orgId: string, channelId: string): HumanState | undefined => {
    const params = {
        orgId,
        flowId: query.get("flowId") ?? undefined,
        channelId,
        threadId: query.get("threadId") ?? undefined,
    };
    const formId = query.get("formId");
    if (formId) {
        return workforceOutput("workforce-form", { ...params, formId });
    }
    const runId = query.get("runId");
    if (runId) {
        return workforceOutput("workforce-coding-run", { ...params, runId });
    }
    const workflowId = query.get("workflowId");
    if (workflowId) {
        return workforceOutput("workforce-workflow", { ...params, workflowId });
    }
    return undefined;
};

const defaultChannel = (channels: WorkspaceChannel[]): WorkspaceChannel | undefined => {
    return channels.find((c) => c.management && c.active)
        ?? channels.find((c) => c.active && c.type === "native-channel")
        ?? channels[0];
};

export const WorkspaceHomeComponent = () => {
    const { userId, error: sessionError, signIn } = sessionStore(sessionSelector, shallow);
    const { loadOrgs, loadFlows } = workspaceStore(workspaceSelector, shallow);
    const [route, setRoute] = useState<WorkspaceRoute>();
    const [inbox, setInbox] = useState(false);
    const [error, setError] = useState("");

    useEffect(() => {
        signIn().catch((e: Error) => console.error(e));
    }, [signIn]);

    useEffect(() => {
        if (!userId) {
            return;
        }
        let cancelled = false;
        const load = async () => {
            const query = new URLSearchParams(window.location.search);
            const orgs = await loadOrgs(userId);
            const requested = query.get("orgId");
            const org = requested
                ? orgs.find((o) => o.orgId === requested)
                : orgs.find((o) => inboxRoles.includes(o.role)) ?? orgs[0];
            if (!org) {
                setInbox(true);
                return;
            }
            const explicit = query.get("channelId");
            const canReadInbox = inboxRoles.includes(org.role);
            if (explicit && !canReadInbox) {
                setRoute({
                    orgId: org.orgId,
                    channelId: explicit,
                    channelName: "Workspace",
                    canReadInbox: false,
                    initialOutput: deepLinkOutput(query, org.orgId, explicit),
                });
                return;
            }
            if (!canReadInbox) {
                setInbox(true);
                return;
            }
            // Nothing runs without a worker, so setting one up comes first.
            const workers = await workersStore.getState().loadWorkers(org.orgId);
            if (!workers.length && !explicit) {
                window.location.replace("?" + new URLSearchParams({ view: "workers", orgId: org.orgId }).toString());
                return;
            }
            await loadFlows(org.orgId);
            const channels = workspaceStore.getState().channels;
            const channel = explicit ? channels.find((c) => c.id === explicit) : defaultChannel(channels);
            if (!channel) {
                setInbox(true);
                return;
            }
            if (cancelled) {
                return;
            }
            setRoute({
                orgId: org.orgId,
                channelId: channel.id,
                channelName: channel.name,
                canReadInbox: true,
                initialOutput: deepLinkOutput(query, org.orgId, channel.id),
            });
        };
        load().catch((e: Error) => {
            if (!cancelled) {
                setError(e.message);
            }
        });
        return () => {
            cancelled = true;
        };
    }, [userId, loadOrgs, loadFlows]);

    if (inbox) {
        return <InboxComponent />;
    }
    if (route) {
        return <App {...route} />;
    }
    const shownError = error || sessionError;
    if (shownError) {
        return <PageStatusComponent error message={shownError} />;
    }
    return <PageStatusComponent message="Opening workspace…" />;
};
