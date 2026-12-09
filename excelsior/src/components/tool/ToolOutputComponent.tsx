import { lazy, Suspense, useEffect, useState, type ComponentType, type CSSProperties } from "react";
import { HiChevronLeft } from "react-icons/hi2";
import { ToolOutputFooterComponent } from "./ToolOutputFooter";
import { ToolOutputHeaderComponent } from "./ToolOutputHeaderComponent";
import type { ToolProps } from "./ToolProps";
import { IframeToolComponent } from "./tools/IframeTool";

const CodingToolComponent = lazy(() => import("./tools/CodingTool").then((module) => ({ default: module.CodingToolComponent })));
const FormToolComponent = lazy(() => import("./tools/FormTool").then((module) => ({ default: module.FormToolComponent })));
const WorkflowToolComponent = lazy(() => import("./tools/WorkflowTool").then((module) => ({ default: module.WorkflowToolComponent })));
const PythonToolComponent = lazy(() => import("./tools/PythonTool").then((module) => ({ default: module.PythonToolComponent })));
const ExcalidrawToolComponent = lazy(() => import("./tools/ExcalidrawTool").then((module) => ({ default: module.ExcalidrawToolComponent })));

// Keyed by the tool output's human_state type.
const toolRenderers = new Map<string, ComponentType<ToolProps>>([
    ["workforce-form", FormToolComponent],
    ["workforce-workflow", WorkflowToolComponent],
    ["workforce-coding-run", CodingToolComponent],
    ["interpreter", PythonToolComponent],
    ["excalidraw", ExcalidrawToolComponent],
]);

const handleClass = "absolute right-full top-1/2 z-10 flex h-11 w-6 -translate-y-1/2 items-center justify-center rounded-l-lg border border-r-0 border-border-100 bg-bg-000 text-text-400 hover:bg-bg-200 hover:text-text-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-main-100";
const openPanelClass = "absolute inset-y-2 left-8 right-2 z-20 lg:relative lg:inset-auto lg:m-2 lg:w-[clamp(18rem,var(--panel-width),55vw)] lg:shrink-0";
const hiddenPanelClass = "absolute inset-y-0 right-0 z-20 w-0";

export const ToolOutputComponent = (props: Omit<ToolProps, "output"> & {
    output?: ToolProps["output"],
    hidden: boolean,
    onToggle: () => void,
}) => {
    const { hidden, output, orgId, outputEvent, chatSocketApi } = props;
    const [width, setWidth] = useState<number>();
    // Keep the tool mounted after the first open so collapsing keeps its state.
    const [hasOpened, setHasOpened] = useState(!hidden);

    useEffect(() => {
        if (!hidden) {
            setHasOpened(true);
        }
    }, [hidden]);

    const Tool = toolRenderers.get(output?.type ?? "") ?? IframeToolComponent;
    const label = hidden ? "Expand tool panel" : "Collapse tool panel";
    const style = { "--panel-width": width ? width + "px" : "42vw" } as CSSProperties;

    return (
        <div style={style} className={hidden ? hiddenPanelClass : openPanelClass}>
            <button
                type="button"
                aria-label={label}
                title={label}
                aria-expanded={!hidden}
                aria-controls="task-panel"
                onClick={props.onToggle}
                className={handleClass}
            >
                <HiChevronLeft aria-hidden="true" size={18} className={hidden ? undefined : "rotate-180"} />
            </button>
            <aside
                id="task-panel"
                aria-label="Task panel"
                hidden={hidden}
                className={hidden ? "hidden" : "flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-border-100 bg-bg-000 shadow-lg"}
            >
                <div
                    className="absolute -left-2 top-0 hidden h-full w-3 cursor-ew-resize touch-none lg:block"
                    onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
                    onPointerMove={(e) => {
                        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                            setWidth(window.innerWidth - e.clientX);
                        }
                    }}
                />
                <ToolOutputHeaderComponent outputName={output?.name || "Task panel"} />
                <div className="relative min-h-0 flex-1 bg-bg-300">
                    <Suspense fallback={<p role="status" className="p-5 text-text-400">Loading…</p>}>
                        {(!hidden || hasOpened) && output && (
                            <Tool output={output} orgId={orgId} outputEvent={outputEvent} chatSocketApi={chatSocketApi} />
                        )}
                        {(!hidden || hasOpened) && !output && (
                            <p className="p-5 text-sm text-text-400">Open a coding task from the sidebar to see its console and result here.</p>
                        )}
                    </Suspense>
                </div>
                {output?.directUrl && <ToolOutputFooterComponent openUrl={output.directUrl} />}
            </aside>
        </div>
    );
};
