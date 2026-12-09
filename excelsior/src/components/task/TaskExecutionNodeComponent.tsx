import type { CodingRun } from "workforce-core/model";
import { TaskExecutionTreeNode, taskExecutionDataStore } from "workforce-ui-core";

const runStatusLabel = (run: CodingRun): string => {
    if (run.status === "queued") {
        return "Waiting for agent";
    }
    return run.status;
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
        <div className="mb-2">
            <button className="w-full rounded-lg border border-border-100 px-3 py-2 text-left text-sm" aria-pressed={selected} onClick={select}>
                <strong className="line-clamp-2">{node.data.taskName || brief || "Task"}</strong>
                <span className="block text-xs text-text-400">{node.data.status}</span>
            </button>
            {nodeRuns.map((run) => (
                <button
                    key={run.id}
                    className="ml-3 mt-1 rounded-lg bg-bg-200 p-2 text-left text-sm underline"
                    onClick={() => {
                        select();
                        onOpenCoding(run.id);
                    }}
                >
                    Coding task · {runStatusLabel(run)}
                </button>
            ))}
            {selected && !nodeRuns.length && brief && <p className="px-3 py-2 text-sm">{brief}</p>}
            <div className="ml-3">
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
        </div>
    );
};
