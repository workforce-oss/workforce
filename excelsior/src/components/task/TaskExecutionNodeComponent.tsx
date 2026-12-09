import { TaskExecutionTreeNode, taskExecutionDataStore } from "workforce-ui-core";
import type { CodingItem } from "./TaskExecutionListComponent";

export function TaskExecutionNodeComponent({ taskExecutionTreeNode: node, selectedTaskExecutionId, cards, onOpenCoding }: {
    taskExecutionTreeNode: TaskExecutionTreeNode; selectedTaskExecutionId?: string; cards: CodingItem[]; onOpenCoding: (id: string) => void;
}) {
    const selected = node.data.id === selectedTaskExecutionId;
    const brief = node.data.inputs?.message;
    return <div className="mb-2">
        <button className="w-full rounded-lg border border-border-100 px-3 py-2 text-left text-sm" aria-pressed={selected}
            onClick={() => taskExecutionDataStore.getState().selectTaskExecutionData(node.data.id)}>
            <strong className="line-clamp-2">{node.data.taskName || brief || "Task"}</strong><span className="block text-xs text-text-400">{node.data.status}</span>
        </button>
        {cards.filter(c => c.taskExecutionId === node.data.id).map(card => card.state?.kind === "coding" &&
            <button key={card.id} className="ml-3 mt-1 rounded-lg bg-bg-200 p-2 text-left text-sm underline"
                onClick={() => { taskExecutionDataStore.getState().selectTaskExecutionData(node.data.id); onOpenCoding(card.id); }}>
                Coding task · {card.status === "waiting-for-agent" ? "Waiting for agent" : card.status}
            </button>)}
        {selected && !cards.some(c => c.taskExecutionId === node.data.id) && node.data.inputs?.message &&
            <p className="px-3 py-2 text-sm">{node.data.inputs.message}</p>}
        <div className="ml-3">{node.children.map(child => <TaskExecutionNodeComponent key={child.data.id}
            taskExecutionTreeNode={child} selectedTaskExecutionId={selectedTaskExecutionId} cards={cards} onOpenCoding={onOpenCoding} />)}</div>
    </div>;
}
