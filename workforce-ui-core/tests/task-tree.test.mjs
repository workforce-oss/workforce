import test from "node:test";
import assert from "node:assert/strict";
import { taskExecutionDataStore, findRootNode } from "../dist/state/store.taskExecution.js";

test("reparents out-of-order tasks and updates the status displayed in the tree", () => {
    const state = () => taskExecutionDataStore.getState();
    state().clearTaskExecutions();
    state().updateTaskExecution({ taskExecutionId: "child", parentTaskExecutionId: "parent", taskId: "write", users: [] });
    assert.equal(state().taskExecutionTree[0].data.id, "child");
    state().updateTaskExecution({ taskExecutionId: "parent", taskId: "coordinate", users: [] });
    state().updateTaskExecution({ taskExecutionId: "child", taskId: "write", users: [], result: { name: "complete_task", arguments: {} } });
    const root = findRootNode(state().taskExecutionTree, "child");
    assert.equal(root.data.id, "parent");
    assert.equal(root.children[0].data.status, "completed");
    state().clearTaskExecutions();
    assert.equal(state().selectedTaskExecutionId, null);
});
