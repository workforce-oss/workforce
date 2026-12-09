import type { ToolCall } from "workforce-core/model";
import { CodingTaskOutput } from "./CodingTaskOutput";
import { lazy, Suspense, useState, type CSSProperties } from "react";
import testCode from "./tools/pythonTest";
import { ToolOutputHeaderComponent } from "./ToolOutputHeaderComponent";
import { ToolOutputFooterComponent } from "./ToolOutputFooter";
import { IframeToolComponent } from "./tools/IframeTool";
import { ToolState, toolStore } from "workforce-ui-core";
import { NativeChatSocketAPI } from "workforce-api-client";
const PythonToolComponent = lazy(() => import("./tools/PythonTool").then(module => ({ default: module.PythonToolComponent })));
const ExcalidrawToolComponent = lazy(() => import("./tools/ExcalidrawTool").then(module => ({ default: module.ExcalidrawToolComponent })));

const toolStateSelector = (state: ToolState) => {
    return {
        selectedToolSessionId: state.selectedToolSessionId,
        selectedToolCalls: state.selectedToolCalls,
    };
}

export const ToolOutputComponent = (props: {
    // toolOutputs: ToolCall[],
    codingUrl?: string,
    hidden: boolean,
    onHideClick: () => void,
    chatSocketApi: NativeChatSocketAPI
}) => {
    const { hidden, chatSocketApi } = props;
    const [width, setWidth] = useState<number>();
    const { selectedToolCalls } = toolStore(toolStateSelector);
    const toolCall = props.codingUrl
        ? {humanState: {name: "Coding task", type: "workforce-card", directUrl: props.codingUrl}}
        : selectedToolCalls[0];
    if (hidden) return null;

    return <aside id="task-panel" aria-label="Task panel"
        style={{"--panel-width": width ? width + "px" : "42vw"} as CSSProperties}
        className="absolute inset-2 z-20 flex min-h-0 flex-col rounded-xl border border-border-300 bg-bg-000 shadow-lg lg:relative lg:inset-auto lg:m-2 lg:w-[clamp(18rem,var(--panel-width),55vw)] lg:shrink-0">
        <div className="absolute -left-2 top-0 hidden h-full w-3 touch-none cursor-ew-resize lg:block"
            onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
            onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) setWidth(window.innerWidth - e.clientX); }} />
        <ToolOutputHeaderComponent type={toolCall?.humanState?.type || "document"} outputName={toolCall?.humanState?.name || "Task panel"} onHideClick={props.onHideClick}/>
        <div className="relative min-h-0 flex-1 bg-bg-300">
            <Suspense fallback={<p role="status">Loading tool…</p>}>
                {toolCall?.humanState ? getToolComponent({toolCall, chatSocketApi})
                    : <p className="p-5">Open a coding task in the channel tree to see its console and result.</p>}
            </Suspense>
        </div>
        {toolCall?.humanState?.directUrl && <ToolOutputFooterComponent hidden={false} openUrl={toolCall.humanState.directUrl}/>}
    </aside>;
};

function getToolComponent(args: {toolCall?: Pick<ToolCall, "humanState">, chatSocketApi: NativeChatSocketAPI}) {
    const { toolCall, chatSocketApi } = args;
    switch (toolCall?.humanState?.type) {
        case "workforce-card": {
            const link = new URL(toolCall.humanState.directUrl || "/excelsior/", window.location.href);
            if (link.origin !== window.location.origin || link.pathname !== "/excelsior/") return null;
            const ids = ["orgId", "channelId", "card"].map(key => link.searchParams.get(key));
            if (toolCall.humanState.name === "Coding task" && ids.every(id => id && /^[a-f0-9-]{36}$/i.test(id))) {
                const path = `/orgs/${ids[0]}/inbox/channels/${ids[1]}/cards/${ids[2]}`;
                return <CodingTaskOutput key={path} path={path} />;
            }
            link.searchParams.set("view", "inbox");
            return <a className="block p-4 underline" href={link.href}>View {toolCall.humanState.name || "card"}</a>;
        }
        case "interpreter":
            return <PythonToolComponent codeText={testCode} index={0} />;
        case "excalidraw":
            return <ExcalidrawToolComponent chatSocketAPI={chatSocketApi}/>;
        default:
            return <IframeToolComponent src={toolCall?.humanState?.embed ?? ""} />;
    }
}
