import type { ToolProps } from "./ToolProps";
import { lazy, Suspense, useEffect, useState, type ComponentType, type CSSProperties } from "react";
import { ToolOutputHeaderComponent } from "./ToolOutputHeaderComponent";
import { ToolOutputFooterComponent } from "./ToolOutputFooter";
import { HiChevronLeft } from "react-icons/hi2";
import { IframeToolComponent } from "./tools/IframeTool";
const CodingToolComponent = lazy(() => import("./tools/CodingTool").then(module => ({ default: module.CodingToolComponent })));
const WorkflowToolComponent = lazy(() => import("./tools/WorkflowTool").then(module => ({ default: module.WorkflowToolComponent })));
const PythonToolComponent = lazy(() => import("./tools/PythonTool").then(module => ({ default: module.PythonToolComponent })));
const ExcalidrawToolComponent = lazy(() => import("./tools/ExcalidrawTool").then(module => ({ default: module.ExcalidrawToolComponent })));

const toolRenderers = new Map<string, ComponentType<ToolProps>>([
    ["workforce-card", CodingToolComponent],
    ["workforce-workflow", WorkflowToolComponent],
    ["interpreter", PythonToolComponent],
    ["excalidraw", ExcalidrawToolComponent],
]);

export const ToolOutputComponent = (props: Omit<ToolProps, "output"> & {
    output?: ToolProps["output"],
    hidden: boolean,
    onToggle: () => void,
}) => {
    const { hidden, chatSocketApi } = props;
    const [width, setWidth] = useState<number>();
    const output = props.output;
    const [hasOpened, setHasOpened] = useState(!hidden);
    useEffect(() => { if (!hidden) setHasOpened(true); }, [hidden]);
    const Tool = toolRenderers.get(output?.type ?? "") ?? IframeToolComponent;
    const label = hidden ? "Expand tool panel" : "Collapse tool panel";

    return <div style={{"--panel-width": width ? width + "px" : "42vw"} as CSSProperties}
        className={hidden ? "absolute inset-y-0 right-0 z-20 w-0" :
            "absolute inset-y-2 left-8 right-2 z-20 lg:relative lg:inset-auto lg:m-2 lg:w-[clamp(18rem,var(--panel-width),55vw)] lg:shrink-0"}>
        <button type="button" aria-label={label} title={label} aria-expanded={!hidden} aria-controls="task-panel" onClick={props.onToggle}
            className="absolute right-full top-1/2 z-10 flex h-11 w-8 -translate-y-1/2 items-center justify-center rounded-l-lg border border-r-0 border-border-300 bg-bg-000 text-text-200 shadow-sm hover:bg-bg-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-main-100">
            <HiChevronLeft aria-hidden="true" size={18} className={hidden ? undefined : "rotate-180"} />
        </button>
        <aside id="task-panel" aria-label="Task panel" hidden={hidden}
            className={hidden ? "hidden" : "flex h-full min-h-0 flex-col rounded-xl border border-border-300 bg-bg-000 shadow-lg"}>
            <div className="absolute -left-2 top-0 hidden h-full w-3 touch-none cursor-ew-resize lg:block"
                onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
                onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) setWidth(window.innerWidth - e.clientX); }} />
            <ToolOutputHeaderComponent type={output?.type || "document"} outputName={output?.name || "Task panel"}/>
            <div className="relative min-h-0 flex-1 bg-bg-300">
                <Suspense fallback={<p role="status">Loading tool…</p>}>
                    {(!hidden || hasOpened) && (output
                        ? <Tool output={output} orgId={props.orgId} outputEvent={props.outputEvent} chatSocketApi={chatSocketApi} />
                        : <p className="p-5">Open a coding task in the channel tree to see its console and result.</p>)}
                </Suspense>
            </div>
            {output?.directUrl && <ToolOutputFooterComponent hidden={false} openUrl={output.directUrl}/>}
        </aside>
    </div>;
};
