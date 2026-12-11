import { taskExecutionDataStore } from "workforce-ui-core";
import { mutedClass, sidebarClass, sidebarTitleClass } from "../_layout/classes";
import { TaskExecutionNodeComponent } from "./TaskExecutionNodeComponent";

export const TaskExecutionListComponent = (props: {
    canReadInbox: boolean,
    selectedTaskExecutionId?: string,
    orgId: string,
    channelId: string,
}) => {
    const { selectedTaskExecutionId } = props;
    const roots = taskExecutionDataStore((state) => state.taskExecutionTree);
    const sorted = [...roots].sort((a, b) => Number(b.data.timestamp) - Number(a.data.timestamp));

    return (
        <aside aria-label="Task tracking" className={sidebarClass + " max-h-[30vh] border-b px-2 py-3 lg:max-h-full lg:w-72 lg:shrink-0 lg:border-b-0 lg:border-r"}>
            <h2 className={sidebarTitleClass}>Tasks</h2>
            {sorted.map((root) => (
                <TaskExecutionNodeComponent
                    key={root.data.id}
                    taskExecutionTreeNode={root}
                    selectedTaskExecutionId={selectedTaskExecutionId}
                />
            ))}
            {!roots.length && <p className={"px-2 " + mutedClass}>Tasks appear here when you send a request.</p>}
        </aside>
    );
};
