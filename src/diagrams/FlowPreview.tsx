import { useEffect, useMemo, useRef } from 'react';
import { ConnectionMode, ReactFlow, ReactFlowProvider, useNodesInitialized, useNodesState, useReactFlow, type Edge, type Node } from '@xyflow/react';
import { DiagramNode } from '../components/DiagramNode';
import { SheetNode } from '../components/SheetNode';
import { DiagramEdge } from '../components/DiagramEdge';
import { childrenOf, groupOrigin, sheets, visibleGraph } from '../fold';
import { nodeSize } from '../layout';
import { autoSides } from '../edgePath';
import type { DiagramEntity } from '../types';
import { embeddedFitOptions } from './useWorkspaceZoom';

const fitOptions = embeddedFitOptions();

const nodeTypes = { diagram: DiagramNode, sheet: SheetNode };
const edgeTypes = { diagram: DiagramEdge };
const sheetPrefix = '__sheet__';

type FlowEntity = Extract<DiagramEntity, { kind: 'flowchart' }>;

export function FlowPreview({ entity }: { entity: FlowEntity }) {
  const graph = useMemo(() => {
    const { nodes, edges, direction } = entity;
    const visible = visibleGraph(nodes, edges);
    const children = childrenOf(nodes);
    const position = (node: typeof nodes[number]) => groupOrigin(node.id, nodes, children) ?? node.position;
    const sheetNodes: Node[] = sheets(nodes, visible.hidden, position, nodeSize).map(({ groupId, rect, depth }) => ({
      id: sheetPrefix + groupId, type: 'sheet', position: { x: rect.x, y: rect.y },
      width: rect.width, height: rect.height, zIndex: depth - nodes.length - 1,
      data: { groupId, width: rect.width, height: rect.height, depth, title: nodes.find((n) => n.id === groupId)?.label ?? '' },
    }));
    const cards: Node[] = nodes.filter((node) => !visible.offscreen.has(node.id)).map((node) => ({
      id: node.id, type: 'diagram', position: position(node), ...node.size,
      data: { label: node.label, shape: node.shape, icon: node.icon, image: node.image,
        isGroup: children.has(node.id), collapsed: node.collapsed, style: node.style, sized: !!node.size },
    }));
    const drawnNodes = [...sheetNodes, ...cards];
    const rects = new Map(drawnNodes.map((node) => {
      const original = nodes.find((n) => n.id === node.id);
      const size = original ? nodeSize(original) : { width: node.width ?? 0, height: node.height ?? 0 };
      return [node.id, { ...node.position, ...size }];
    }));
    const end = (id: string) => visible.offscreen.has(id) ? sheetPrefix + id : id;
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const still = (id: string, at: { x: number; y: number }) => {
      const node = byId.get(id);
      return !!node && Math.abs(node.position.x - at.x) < 0.5 && Math.abs(node.position.y - at.y) < 0.5;
    };
    const drawnEdges: Edge[] = [...visible.placed, ...visible.folded].map((edge) => {
      const folded = 'count' in edge;
      const source = end(edge.source), target = end(edge.target);
      const a = rects.get(source), b = rects.get(target);
      const [from, to] = a && b ? autoSides(a, b, direction) : ['bottom', 'top'];
      const route = !folded && edge.route && !edge.sourceSide && !edge.targetSide && still(edge.source, edge.route.from) && still(edge.target, edge.route.to) ? edge.route : undefined;
      return { id: edge.id, type: 'diagram', source, target, zIndex: 0, label: edge.label,
        sourceHandle: route?.sourceSide ?? (!folded && edge.sourceSide || from),
        targetHandle: route?.targetSide ?? (!folded && edge.targetSide || to),
        data: { style: edge.style, folded, count: folded ? edge.count : undefined, points: route?.points, labelAt: route?.label } };
    });
    return { nodes: drawnNodes, edges: drawnEdges };
  }, [entity]);
  return <ReactFlowProvider><PreviewCanvas graph={graph} /></ReactFlowProvider>;
}

function PreviewCanvas({ graph }: { graph: { nodes: Node[]; edges: Edge[] } }) {
  const [nodes, setNodes, onNodesChange] = useNodesState(graph.nodes);
  const container = useRef<HTMLDivElement>(null);
  const initialized = useNodesInitialized();
  const { fitView } = useReactFlow();
  useEffect(() => setNodes(graph.nodes), [graph.nodes, setNodes]);
  useEffect(() => {
    if (!initialized || !container.current) return;
    let frame = 0;
    const fit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { void fitView(fitOptions); });
    };
    const observer = new ResizeObserver(fit);
    observer.observe(container.current);
    fit();
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [initialized, graph, fitView]);
  return <div className="flow-preview-container" ref={container} style={{ position: 'absolute', inset: 0 }}><ReactFlow nodes={nodes} onNodesChange={onNodesChange} edges={graph.edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
    fitView fitViewOptions={fitOptions} minZoom={fitOptions.minZoom} connectionMode={ConnectionMode.Loose} nodesDraggable={false} nodesConnectable={false}
    elementsSelectable={false} panOnDrag={false} zoomOnScroll={false} zoomOnPinch={false} zoomOnDoubleClick={false} /></div>;
}
