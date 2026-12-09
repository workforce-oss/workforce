import { HiCommandLine } from "react-icons/hi2";
import type { CodingRun } from "workforce-core/model";
import { TaskExecutionTreeNode, taskExecutionDataStore } from "workforce-ui-core";

const runStatusLabel = (run: CodingRun): string => {
    if (run.status === "queued") {
        return "waiting for agent";
    }
    return run.status;
};

// Task executions are "started", "complete" or "error".
const statusDotClass = (status?: string): string => {
    switch (status) {
        case "started":
            return "animate-pulse bg-accent-secondary-000";
        case "error":
            return "bg-danger-100";
        default:
            return "bg-text-500";
    }
};

export const TaskExecutionNodeComponent = (props: {
    taskExecutionTreeNode: TaskExecutionTreeNode,
    selectedTaskExecutionId?: string,
    runs: CodingRun[],
    onOpenCoding: (runId: string) => void,
}) => {
    const { taskExecutionTreeNode: node, selectedTaskExecutionId, runs, onOpenCoding } = props;
    const selected = node.data.id === selectedTaskExecutionId;
    const brief = node.data.inputs?.message;
    const nodeRuns = runs.filter((run) => run.taskExecutionId === node.data.id);
    const select = () => taskExecutionDataStore.getState().selectTaskExecutionData(node.data.id);

    return (
        <div className="mb-0.5">
            <button
                className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-bg-000 aria-pressed:bg-bg-000"
                aria-pressed={selected}
                onClick={select}
            >
                <span aria-hidden="true" className={"mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full " + statusDotClass(node.data.status)} />
                <span className="min-w-0">
                    <span className="line-clamp-2 font-medium">{node.data.taskName || brief || "Task"}</span>
                    <span className="block text-xs text-text-500">{node.data.status}</span>
                </span>
            </button>
            {nodeRuns.map((run) => (
                <button
                    key={run.id}
                    className="ml-5 mt-0.5 flex items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs text-accent-main-000 hover:bg-bg-000"
                    onClick={() => {
                        select();
                        onOpenCoding(run.id);
                    }}
                >
                    <HiCommandLine aria-hidden="true" size={14} />
                    Coding task · {runStatusLabel(run)}
                </button>
            ))}
            {selected && !nodeRuns.length && brief && <p className="ml-5 px-2 py-1 text-xs text-text-300">{brief}</p>}
            {node.children.length > 0 && (
                <div className="ml-3 border-l border-border-100 pl-1">
                    {node.children.map((child) => (
                        <TaskExecutionNodeComponent
                            key={child.data.id}
                            taskExecutionTreeNode={child}
                            selectedTaskExecutionId={selectedTaskExecutionId}
                            runs={runs}
                            onOpenCoding={onOpenCoding}
                        />
                    ))}
                </div>
            )}
        </div>
    );
};
