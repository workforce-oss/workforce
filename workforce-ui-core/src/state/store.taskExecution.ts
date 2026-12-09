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
    return taskExecutionTree.find(root => root.data.id === id || findNode(root.children, id));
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
            if (parentTaskExecutionNode) parentTaskExecutionNode.children.push(taskExecutionNode);
            else taskExecutionTree.push(taskExecutionNode);
        } else {
            taskExecutionTree.push(taskExecutionNode);
        }
    });

    return taskExecutionTree;
}

export const taskExecutionDataStore = create<TaskExecutionDataState>()((set, get) => ({
    taskExecutionTree: [],
    taskExecutions: [],
    selectedTaskExecutionId: null,
    addTaskExecutions(incoming) {
        const executions = new Map(get().taskExecutions.map(task => [task.id, task]));
        for (const task of incoming) {
            if (!executions.has(task.id)) {
                executions.set(task.id, { ...task, taskName: task.taskName ?? (task as TaskExecution & { task?: { name: string } }).task?.name ?? "unknown" });
            }
        }
        const taskExecutions = [...executions.values()];
        set({ taskExecutions, taskExecutionTree: buildTaskExecutionTree(taskExecutions) });
    },
    removeTaskExecutionData(id) {
        const taskExecutions = get().taskExecutions.filter(task => task.id !== id);
        set({ taskExecutions, taskExecutionTree: buildTaskExecutionTree(taskExecutions),
            selectedTaskExecutionId: get().selectedTaskExecutionId === id ? null : get().selectedTaskExecutionId });
    },
    selectTaskExecutionData(id) {
        set({ selectedTaskExecutionId: id });
    },
    updateTaskExecution(event) {
        const state = get();
        const existing = state.taskExecutions.find(task => task.id === event.taskExecutionId);
        const task: TaskExecution = { ...existing, id: event.taskExecutionId, taskId: event.taskId,
            orgId: event.orgId, users: event.users, timestamp: existing?.timestamp ?? Date.now() };
        if ("result" in event) {
            task.status = typeof event.result === "string" ? "error" : "completed";
            task.outputs = typeof event.result === "string" ? { error: event.result } : event.result as unknown as Record<string, string>;
        } else {
            task.status ??= "pending";
            task.inputs = event.inputs ?? task.inputs;
            task.taskName = event.taskName ?? task.taskName;
            task.parentTaskId = event.parentTaskExecutionId ?? task.parentTaskId;
        }
        const taskExecutions = existing ? state.taskExecutions.map(item => item.id === task.id ? task : item)
            : [...state.taskExecutions, task];
        const selectChild = !existing && task.parentTaskId && task.parentTaskId === state.selectedTaskExecutionId;
        set({ taskExecutions, taskExecutionTree: buildTaskExecutionTree(taskExecutions),
            selectedTaskExecutionId: selectChild ? task.id : state.selectedTaskExecutionId ?? task.id });
    },
    updateTaskExecutionFromResponse(response) {
        get().updateTaskExecution(response);
    },
    clearTaskExecutions() {
        set({ taskExecutions: [], taskExecutionTree: [], selectedTaskExecutionId: null });
    },
}));
