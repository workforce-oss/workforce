import { useEffect, useState } from "react";
import type { WorkspaceChannel } from "./components/task/ChannelTree";
import App from "./App";
import { call, signInAgain, SignInRequired } from "./components/inbox/api";
import Inbox from "./components/inbox/Inbox";

export default function WorkspaceHome() {
    const [route, setRoute] = useState<{ orgId: string; channelId: string; channelName: string; canReadInbox: boolean; channel?: WorkspaceChannel }>();
    const [channels, setChannels] = useState<WorkspaceChannel[]>([]);
    const [inbox, setInbox] = useState(false);
    const [error, setError] = useState<Error>();
    useEffect(() => {
        const ctrl = new AbortController();
        async function load() {
            const query = new URLSearchParams(location.search);
            const orgs = await call<{ orgId: string; role: string }[]>("/orgs", { signal: ctrl.signal });
            const requested = query.get("orgId");
            const org = requested ? orgs.find(o => o.orgId === requested) : orgs.find(o => ["admin","maintainer"].includes(o.role)) ?? orgs[0];
            if (!org) { setInbox(true); return; }
            const explicit = query.get("channelId");
            if (explicit && !["admin","maintainer"].includes(org.role)) {
                setRoute({ orgId: org.orgId, channelId: explicit, channelName: "Workspace", canReadInbox: false }); return;
            }
            if (!["admin","maintainer"].includes(org.role)) { setInbox(true); return; }
            const channels = await call<WorkspaceChannel[]>("/orgs/" + org.orgId + "/inbox/channels", { signal: ctrl.signal });
            setChannels(channels);
            const channel = explicit ? channels.find(c => c.id === explicit) : channels.find(c => c.management && c.active) ?? channels.find(c => c.active && c.type === "native-channel") ?? channels[0];
            if (!channel) { setInbox(true); return; }
            const card = query.get("card");
            if (card) {
                const item = await call<{state?: {kind?: string}}>(`/orgs/${org.orgId}/inbox/channels/${channel.id}/cards/${encodeURIComponent(card)}`, { signal: ctrl.signal });
                if (item.state?.kind !== "coding") { setInbox(true); return; }
            }
            setRoute({ orgId: org.orgId, channelId: channel.id, channelName: channel.name, canReadInbox: true, channel });
        }
        load().catch(e => { if (!ctrl.signal.aborted) setError(e); });
        return () => ctrl.abort();
    }, []);
    useEffect(() => {
        if (!route?.canReadInbox) return;
        const ctrl = new AbortController();
        const timer = setInterval(() => { call<WorkspaceChannel[]>("/orgs/" + route.orgId + "/inbox/channels", {signal: ctrl.signal})
            .then(setChannels).catch(() => {}); }, 6000);
        return () => {ctrl.abort(); clearInterval(timer);};
    }, [route]);
    if (inbox) return <Inbox />;
    if (route) return <App {...route} channels={channels} channel={channels.find(c => c.id === route.channelId) ?? route.channel} />;
    return <main className="flex h-screen flex-col items-center justify-center gap-4 bg-bg-100 text-text-100">
        <h1 className="font-excelsior text-5xl italic">Excelsior</h1>
        {error ? <><p role="alert">{error.message}</p>{error instanceof SignInRequired && <button onClick={signInAgain}>Sign in again</button>}</> : <p role="status">Opening workspace…</p>}
    </main>;
}
