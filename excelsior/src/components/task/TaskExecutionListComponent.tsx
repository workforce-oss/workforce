import { useEffect, useState } from "react";
import type { CodingRun } from "workforce-core/model";
import { taskExecutionDataStore } from "workforce-ui-core";
import { codingStore } from "../../state/store.coding";
import { alertClass, mutedClass, sidebarClass, sidebarTitleClass } from "../_layout/classes";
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
        <aside aria-label="Task tracking" className={sidebarClass + " max-h-[30vh] border-b px-2 py-3 lg:max-h-full lg:w-72 lg:shrink-0 lg:border-b-0 lg:border-r"}>
            <h2 className={sidebarTitleClass}>Tasks</h2>
            {error && <p role="alert" className={"px-2 text-xs " + alertClass}>{error}</p>}
            {sorted.map((root) => (
                <TaskExecutionNodeComponent
                    key={root.data.id}
                    taskExecutionTreeNode={root}
                    selectedTaskExecutionId={selectedTaskExecutionId}
                    runs={runs}
                    onOpenCoding={onOpenCoding}
                />
            ))}
            {!roots.length && <p className={"px-2 " + mutedClass}>Tasks appear here when you send a request.</p>}
        </aside>
    );
};
