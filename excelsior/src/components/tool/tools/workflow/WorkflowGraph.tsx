import dagre from "dagre";
import { useId, useMemo } from "react";
import type { BaseConfig, FlowConfig } from "workforce-core/model";
import { alertClass } from "../../../_layout/classes";

type NodeLabel = { name: string, kind: string };
type EdgeLabel = { relations: Set<string> };
type WorkflowGraph = dagre.graphlib.Graph<NodeLabel>;

const nodeWidth = 190;
const nodeHeight = 74;

/**
 * Lays out a flow's objects and the references between them. References are
 * names (the flow is read with replaceIdsWithNames) or ids.
 */
class WorkflowGraphBuilder {
    graph: WorkflowGraph = new dagre.graphlib.Graph<NodeLabel>();
    private objects = new Map<BaseConfig, string>();
    private ids = new Map<string, string>();
    private names = new Map<string, string[]>();
    private missing = new Map<string, string>();

    constructor() {
        this.graph.setGraph({
            rankdir: "LR",
            ranksep: 60,
            nodesep: 20,
            marginx: 16,
            marginy: 16,
        });
    }

    build(flow: FlowConfig): WorkflowGraph {
        this.add(flow.tasks, "Task");
        this.add(flow.channels, "Channel");
        this.add(flow.resources, "Resource");
        this.add(flow.tools, "Tool");
        this.add(flow.trackers, "Tracker");
        this.add(flow.documentation, "Documentation");

        for (const task of flow.tasks ?? []) {
            const key = this.objects.get(task);
            for (const trigger of task.triggers ?? []) {
                this.connect(this.resolve(trigger), key, "Trigger");
            }
            for (const [input, sources] of Object.entries(task.inputs ?? {})) {
                for (const source of [sources].flat()) {
                    this.connect(this.resolve(source), key, "Input · " + input);
                }
            }
            for (const child of task.subtasks ?? []) {
                this.connect(key, this.resolve(child.id || child.name, "Task"), "Subtask");
            }
            for (const output of task.outputs ?? []) {
                this.connect(key, this.resolve(output), "Output");
            }
            this.connect(this.resolve(task.defaultChannel, "Channel"), key, "Default channel");
            this.connect(this.resolve(task.tracker, "Tracker"), key, "Tracker");
            for (const doc of task.documentation ?? []) {
                this.connect(this.resolve(doc, "Documentation"), key, "Documentation");
            }
            for (const tool of task.tools ?? []) {
                const source = this.resolve(tool.id || tool.name, "Tool");
                this.connect(source, key, "Tool");
                this.connect(source, this.resolve(tool.output, "Resource"), "Tool output");
            }
        }
        for (const tool of flow.tools ?? []) {
            this.connect(this.resolve(tool.channel, "Channel"), this.objects.get(tool), "Channel");
        }
        if (this.graph.nodeCount()) {
            dagre.layout(this.graph);
        }
        return this.graph;
    }

    private node(name: string, kind: string): string {
        const key = String(this.graph.nodeCount());
        this.graph.setNode(key, {
            name,
            kind,
            width: nodeWidth,
            height: nodeHeight,
        });
        return key;
    }

    private add(group: BaseConfig[] = [], kind: string): void {
        for (const object of group) {
            const key = this.node(object.name, kind);
            this.objects.set(object, key);
            if (object.id) {
                this.ids.set(object.id, key);
            }
            this.names.set(object.name, [...(this.names.get(object.name) ?? []), key]);
        }
    }

    private resolve(ref?: string, kind?: string): string | undefined {
        if (!ref) {
            return undefined;
        }
        const byId = this.ids.get(ref);
        if (byId !== undefined) {
            return byId;
        }
        const matches = this.names.get(ref)?.filter((key) => !kind || this.graph.node(key).kind === kind);
        if (matches?.length === 1) {
            return matches[0];
        }
        const missingKey = JSON.stringify([kind, ref]);
        if (!this.missing.has(missingKey)) {
            this.missing.set(missingKey, this.node(ref, "Unresolved reference"));
        }
        return this.missing.get(missingKey);
    }

    private connect(from: string | undefined, to: string | undefined, relation: string): void {
        if (from === undefined || to === undefined) {
            return;
        }
        const existing = this.graph.edge(from, to) as (dagre.GraphEdge & EdgeLabel) | undefined;
        const relations = existing?.relations ?? new Set<string>();
        relations.add(relation);
        this.graph.setEdge(from, to, { relations });
    }
}

const layout = (flow: FlowConfig): WorkflowGraph | undefined => {
    try {
        return new WorkflowGraphBuilder().build(flow);
    } catch {
        return undefined;
    }
};

export const WorkflowGraphComponent = (props: { flow: FlowConfig }) => {
    const { flow } = props;
    const arrow = useId();
    const graph = useMemo(() => layout(flow), [flow]);

    if (!graph) {
        return <p role="alert" className={alertClass}>Could not draw this graph. Open Stored spec to inspect its connections.</p>;
    }
    if (!graph.nodeCount()) {
        return <p>No steps or objects in this workflow.</p>;
    }

    const edges = graph.edges().map((edge) => {
        const { points, relations } = graph.edge(edge) as dagre.GraphEdge & EdgeLabel;
        return {
            key: edge.v + "-" + edge.w,
            points: points.map((point) => point.x + "," + point.y).join(" "),
            label: graph.node(edge.v).name + " → " + graph.node(edge.w).name + " (" + [...relations].join(", ") + ")",
        };
    });

    return (
        <>
            {!flow.tasks?.length && <p>No tasks in this workflow.</p>}
            <div
                tabIndex={0}
                role="region"
                aria-label="Scrollable workflow graph"
                className="max-h-[54dvh] overflow-auto rounded-lg border border-border-100 bg-bg-200"
            >
                <svg
                    role="img"
                    aria-label={flow.name + " workflow graph"}
                    aria-describedby={arrow + "-nodes"}
                    width={graph.graph().width}
                    height={graph.graph().height}
                    className="m-auto block max-w-none text-text-300"
                >
                    <desc id={arrow + "-nodes"}>{graph.nodes().map((key) => graph.node(key).name).join(", ")}</desc>
                    <defs>
                        <marker id={arrow} viewBox="0 0 10 10" refX="10" refY="5" markerWidth="5" markerHeight="5" orient="auto">
                            <path d="M0 0 L10 5 L0 10 Z" fill="currentColor" />
                        </marker>
                    </defs>
                    {edges.map((edge) => (
                        <polyline
                            key={edge.key}
                            points={edge.points}
                            markerEnd={"url(#" + arrow + ")"}
                            fill="none"
                            stroke="currentColor"
                            strokeWidth={2}
                        >
                            <title>{edge.label}</title>
                        </polyline>
                    ))}
                    {graph.nodes().map((key) => {
                        const node = graph.node(key);
                        const taskBorder = node.kind === "Task" ? " border-l-4 border-l-accent-secondary-000" : "";
                        return (
                            <foreignObject key={key} x={node.x - node.width / 2} y={node.y - node.height / 2} width={node.width} height={node.height}>
                                <div title={node.name} className={"h-full rounded-lg border border-border-100 bg-bg-000 px-2.5 py-1.5 text-text-100" + taskBorder}>
                                    <small className="block text-[11px] text-text-400">{node.kind}</small>
                                    <strong className="line-clamp-2 break-words text-sm">{node.name}</strong>
                                </div>
                            </foreignObject>
                        );
                    })}
                </svg>
            </div>
            {edges.length ? (
                <details className="mt-3 break-words text-sm">
                    <summary className="cursor-pointer">Connections ({edges.length})</summary>
                    <ul>
                        {edges.map((edge) => <li key={edge.key} className="mt-1">{edge.label}</li>)}
                    </ul>
                </details>
            ) : <p>No connections defined.</p>}
        </>
    );
};
