import { TaskExecutionRequest, TaskExecution, TaskExecutionResponse } from "workforce-core/model";
import { create } from "zustand";

export type TaskExecutionTreeNode = {
    data: TaskExecution;
    children: TaskExecutionTreeNode[];
}

export type TaskExecutionDataState = {
    taskExecutionTree: TaskExecutionTreeNode[];
    taskExecutions: TaskExecution[];
    selectedTaskExecutionId: string | null;
    addTaskExecutions: (taskExecutions: TaskExecution[]) => void;
    removeTaskExecutionData: (id: string) => void;
    selectTaskExecutionData: (id: string) => void;
    updateTaskExecution: (taskExecutionData: TaskExecutionRequest | TaskExecutionResponse) => void;
    updateTaskExecutionFromResponse: (response: TaskExecutionResponse) => void;
    clearTaskExecutions: () => void;
}

export function findNode(taskExecutionTree: TaskExecutionTreeNode[], id: string): TaskExecutionTreeNode | undefined {
    for (const node of taskExecutionTree) {
        if (node.data.id === id) {
            return node;
        }
        if (node.children.length > 0) {
            const found = findNode(node.children, id);
            if (found) {
                return found;
            }
        }
    }
    return undefined;
}

export function findRootNode(taskExecutionTree: TaskExecutionTreeNode[], id: string): TaskExecutionTreeNode | undefined {
    return taskExecutionTree.find((root) => root.data.id === id || findNode(root.children, id));
}


function buildTaskExecutionTree(taskExecutions: TaskExecution[]): TaskExecutionTreeNode[] {
    const taskExecutionTree: TaskExecutionTreeNode[] = [];
    const taskExecutionMap: Record<string, TaskExecutionTreeNode> = {};

    taskExecutions.forEach((taskExecution) => {
        const taskExecutionNode: TaskExecutionTreeNode = {
            data: taskExecution,
            children: [],
        };
        taskExecutionMap[taskExecution.id] = taskExecutionNode;
    });

    taskExecutions.forEach((taskExecution) => {
        const taskExecutionNode = taskExecutionMap[taskExecution.id];
        if (taskExecution.parentTaskId && taskExecution.parentTaskId !== taskExecution.id) {
            const parentTaskExecutionNode = taskExecutionMap[taskExecution.parentTaskId];
            if (parentTaskExecutionNode) {
                parentTaskExecutionNode.children.push(taskExecutionNode);
            } else {
                // Parent hasn't arrived yet; show the child as a root until it does.
                taskExecutionTree.push(taskExecutionNode);
            }
        } else {
            taskExecutionTree.push(taskExecutionNode);
        }
    });

    return taskExecutionTree;
}

function taskExecutionOutputs(result: TaskExecutionResponse["result"]): Record<string, string> {
    return typeof result === "string" ? { error: result } : result as unknown as Record<string, string>;
}

export const taskExecutionDataStore = create<TaskExecutionDataState>()(
    (set, get: () => TaskExecutionDataState) => ({
        taskExecutionTree: [],
        taskExecutions: [],
        selectedTaskExecutionId: null,
        addTaskExecutions: (taskExecutions: TaskExecution[]) => {
            // Remove duplicates, keeping the copy already in the store
            const executionsById = new Map(get().taskExecutions.map((s) => [s.id, s]));
            for (const taskExecution of taskExecutions) {
                if (executionsById.has(taskExecution.id)) {
                    continue;
                }
                // set taskName for task executions based on task.name
                const taskName = taskExecution.taskName ?? (taskExecution as TaskExecution & { task?: { name: string } }).task?.name ?? "unknown";
                executionsById.set(taskExecution.id, { ...taskExecution, taskName });
            }
            const allTaskExecutions = [...executionsById.values()];
            set({
                taskExecutionTree: buildTaskExecutionTree(allTaskExecutions),
                taskExecutions: allTaskExecutions,
            });
        },
        removeTaskExecutionData: (id: string) => {
            const taskExecutions = get().taskExecutions.filter((s) => s.id !== id);
            const selectedTaskExecutionId = get().selectedTaskExecutionId;
            set({
                taskExecutionTree: buildTaskExecutionTree(taskExecutions),
                taskExecutions,
                selectedTaskExecutionId: selectedTaskExecutionId === id ? null : selectedTaskExecutionId,
            });
        },
        selectTaskExecutionData: (id: string) => {
            set({
                selectedTaskExecutionId: id,
            });
        },
        updateTaskExecution: (taskExecutionData: TaskExecutionRequest | TaskExecutionResponse) => {
            const existing = get().taskExecutions.find((s) => s.id === taskExecutionData.taskExecutionId);
            const taskExecution: TaskExecution = {
                ...existing,
                id: taskExecutionData.taskExecutionId,
                taskId: taskExecutionData.taskId,
                orgId: taskExecutionData.orgId,
                users: taskExecutionData.users,
                timestamp: existing?.timestamp ?? Date.now(),
            };

            if ("result" in taskExecutionData) {
                taskExecution.status = typeof taskExecutionData.result === "string" ? "error" : "completed";
                taskExecution.outputs = taskExecutionOutputs(taskExecutionData.result);
            } else {
                taskExecution.status = taskExecution.status ?? "pending";
                taskExecution.inputs = taskExecutionData.inputs ?? taskExecution.inputs;
                taskExecution.taskName = taskExecutionData.taskName ?? taskExecution.taskName;
                taskExecution.parentTaskId = taskExecutionData.parentTaskExecutionId ?? taskExecution.parentTaskId;
            }

            const taskExecutions = existing
                ? get().taskExecutions.map((s) => (s.id === taskExecution.id ? taskExecution : s))
                : [...get().taskExecutions, taskExecution];

            // Follow a newly started subtask of the selected task execution
            let selectedTaskExecutionId = get().selectedTaskExecutionId ?? taskExecution.id;
            if (!existing && taskExecution.parentTaskId && taskExecution.parentTaskId === get().selectedTaskExecutionId) {
                selectedTaskExecutionId = taskExecution.id;
            }

            set({
                selectedTaskExecutionId,
                taskExecutionTree: buildTaskExecutionTree(taskExecutions),
                taskExecutions,
            });
        },
        updateTaskExecutionFromResponse: (taskExecutionData: TaskExecutionResponse) => {
            get().updateTaskExecution(taskExecutionData);
        },
        clearTaskExecutions: () => {
            set({
                taskExecutionTree: [],
                taskExecutions: [],
                selectedTaskExecutionId: null,
            });
        },
    })
);
