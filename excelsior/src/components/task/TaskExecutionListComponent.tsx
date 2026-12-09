import { useEffect, useState } from "react";
import type { CodingRun } from "workforce-core/model";
import { taskExecutionDataStore } from "workforce-ui-core";
import { codingStore } from "../../state/store.coding";
import { alertClass } from "../_layout/classes";
import { TaskExecutionNodeComponent } from "./TaskExecutionNodeComponent";

const noRuns: CodingRun[] = [];

export const TaskExecutionListComponent = (props: {
    canReadInbox: boolean,
    onOpenCoding: (runId: string) => void,
    selectedTaskExecutionId?: string,
    orgId: string,
    channelId: string,
}) => {
    const { canReadInbox, onOpenCoding, selectedTaskExecutionId, orgId, channelId } = props;
    const roots = taskExecutionDataStore((state) => state.taskExecutionTree);
    const taskExecutions = taskExecutionDataStore((state) => state.taskExecutions);
    const runs = codingStore((state) => state.runs[channelId] ?? noRuns);
    const loadRuns = codingStore((state) => state.loadRuns);
    const [error, setError] = useState("");
    const sorted = [...roots].sort((a, b) => Number(b.data.timestamp) - Number(a.data.timestamp));

    // Coding runs change as task executions progress, so re-read them on each update.
    useEffect(() => {
        if (!canReadInbox) {
            return;
        }
        loadRuns(orgId, channelId).then(() => {
            setError("");
        }).catch((e: Error) => {
            setError(e.message);
        });
    }, [orgId, channelId, canReadInbox, loadRuns, taskExecutions]);

    return (
        <aside aria-label="Task tracking" className="max-h-[30vh] overflow-auto border-border-100 bg-bg-100 px-3 py-4 lg:max-h-full lg:w-72 lg:shrink-0 lg:border-r">
            <h2 className="mb-2 text-lg font-medium">Tasks</h2>
            {error && <p role="alert" className={alertClass}>{error}</p>}
            {sorted.map((root) => (
                <TaskExecutionNodeComponent
                    key={root.data.id}
                    taskExecutionTreeNode={root}
                    selectedTaskExecutionId={selectedTaskExecutionId}
                    runs={runs}
                    onOpenCoding={onOpenCoding}
                />
            ))}
            {!roots.length && <p className="text-sm">Tasks appear here when you send a request.</p>}
        </aside>
    );
};
