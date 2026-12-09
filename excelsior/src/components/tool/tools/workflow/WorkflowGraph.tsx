import { useId, useMemo } from "react";
import dagre from "dagre";
import type { BaseConfig, FlowConfig } from "workforce-core/model";

type NodeLabel = { name: string; kind: string };

function layout(flow: FlowConfig) {
    const graph = new dagre.graphlib.Graph<NodeLabel>();
    graph.setGraph({ rankdir: "LR", ranksep: 60, nodesep: 20, marginx: 16, marginy: 16 });
    const objects = new Map<BaseConfig, string>();
    const ids = new Map<string, string>();
    const names = new Map<string, string[]>();
    function node(name: string, kind: string) {
        const key = String(graph.nodeCount());
        graph.setNode(key, { name, kind, width: 190, height: 74 });
        return key;
    }
    function add(group: BaseConfig[] = [], kind: string) {
        for (const object of group) {
            const key = node(object.name, kind);
            objects.set(object, key);
            if (object.id) ids.set(object.id, key);
            names.set(object.name, [...(names.get(object.name) ?? []), key]);
        }
    }
    add(flow.tasks, "Task");
    add(flow.channels, "Channel");
    add(flow.resources, "Resource");
    add(flow.tools, "Tool");
    add(flow.trackers, "Tracker");
    add(flow.documentation, "Documentation");

    const missing = new Map<string, string>();
    function resolve(ref?: string, kind?: string) {
        if (!ref) return undefined;
        const id = ids.get(ref);
        if (id !== undefined) return id;
        const matches = names.get(ref)?.filter(key => !kind || graph.node(key).kind === kind);
        if (matches?.length === 1) return matches[0];
        const key = JSON.stringify([kind, ref]);
        if (!missing.has(key)) missing.set(key, node(ref, "Unresolved reference"));
        return missing.get(key);
    }
    function connect(from: string | undefined, to: string | undefined, relation: string) {
        if (from === undefined || to === undefined) return;
        const relations: Set<string> = graph.edge(from, to)?.relations ?? new Set();
        graph.setEdge(from, to, { relations: relations.add(relation) });
    }
    for (const task of flow.tasks ?? []) {
        const key = objects.get(task);
        for (const trigger of task.triggers ?? []) connect(resolve(trigger), key, "Trigger");
        for (const [input, sources] of Object.entries(task.inputs ?? {})) {
            for (const source of [sources].flat()) connect(resolve(source), key, "Input · " + input);
        }
        for (const child of task.subtasks ?? []) connect(key, resolve(child.id || child.name, "Task"), "Subtask");
        for (const output of task.outputs ?? []) connect(key, resolve(output), "Output");
        connect(resolve(task.defaultChannel, "Channel"), key, "Default channel");
        connect(resolve(task.tracker, "Tracker"), key, "Tracker");
        for (const doc of task.documentation ?? []) connect(resolve(doc, "Documentation"), key, "Documentation");
        for (const tool of task.tools ?? []) {
            const source = resolve(tool.id || tool.name, "Tool");
            connect(source, key, "Tool");
            connect(source, resolve(tool.output, "Resource"), "Tool output");
        }
    }
    for (const tool of flow.tools ?? []) connect(resolve(tool.channel, "Channel"), objects.get(tool), "Channel");
    if (graph.nodeCount()) dagre.layout(graph);
    return graph;
}

export default function WorkflowGraph({ flow }: { flow: FlowConfig }) {
    const arrow = useId();
    const graph = useMemo(() => {
        try { return layout(flow); }
        catch { return undefined; }
    }, [flow]);
    if (!graph) return <p role="alert">Could not draw this graph. Open Stored spec to inspect its connections.</p>;
    if (!graph.nodeCount()) return <p>No steps or objects in this workflow.</p>;
    const edges = graph.edges().map(edge => {
        const { points, relations } = graph.edge(edge);
        return {
            key: edge.v + "-" + edge.w,
            points: points.map(p => p.x + "," + p.y).join(" "),
            label: graph.node(edge.v).name + " → " + graph.node(edge.w).name + " (" + [...relations].join(", ") + ")",
        };
    });
    return <>
        {!flow.tasks?.length && <p>No tasks in this workflow.</p>}
        <div className="workflow-canvas" tabIndex={0} role="region" aria-label="Scrollable workflow graph">
            <svg role="img" aria-label={flow.name + " workflow graph"} aria-describedby={arrow + "-nodes"}
                width={graph.graph().width} height={graph.graph().height}>
                <desc id={arrow + "-nodes"}>{graph.nodes().map(key => graph.node(key).name).join(", ")}</desc>
                <defs><marker id={arrow} viewBox="0 0 10 10" refX="10" refY="5" markerWidth="5" markerHeight="5" orient="auto">
                    <path d="M0 0 L10 5 L0 10 Z" fill="currentColor" /></marker></defs>
                {edges.map(edge => <polyline key={edge.key} points={edge.points} markerEnd={'url(#' + arrow + ')'}>
                    <title>{edge.label}</title></polyline>)}
                {graph.nodes().map(key => {
                    const n = graph.node(key);
                    return <foreignObject key={key} x={n.x - n.width / 2} y={n.y - n.height / 2} width={n.width} height={n.height}>
                        <div className="workflow-node" data-kind={n.kind} title={n.name}>
                            <small>{n.kind}</small><strong>{n.name}</strong>
                        </div>
                    </foreignObject>;
                })}
            </svg>
        </div>
        {edges.length ? <details className="workflow-connections"><summary>Connections ({edges.length})</summary>
            <ul>{edges.map(edge => <li key={edge.key}>{edge.label}</li>)}</ul></details> : <p>No connections defined.</p>}
    </>;
}
