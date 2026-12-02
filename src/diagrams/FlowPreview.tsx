import { useMemo, useRef } from 'react';
import { ConnectionMode, ReactFlow, ReactFlowProvider, type Edge, type Node } from '@xyflow/react';
import { DiagramNode } from '../components/DiagramNode';
import { SheetNode } from '../components/SheetNode';
import { DiagramEdge } from '../components/DiagramEdge';
import { childrenOf, groupOrigin, sheets, visibleGraph } from '../fold';
import { staggerLabels, useFlowSizes } from './flowGeometry';
import { reuse } from '../stable';
import { autoSides } from '../edgePath';
import type { DiagramEntity } from '../types';
import { useFrameBounds, useFrameViewport, type FrameView } from './frameViewport';
import { flowSchedule } from '../flow';
import { useTheme } from '../theme';

const nodeTypes = { diagram: DiagramNode, sheet: SheetNode };
const edgeTypes = { diagram: DiagramEdge };
const sheetPrefix = '__sheet__';

type FlowEntity = Extract<DiagramEntity, { kind: 'flowchart' }>;

export function FlowPreview({ entity, frame }: { entity: FlowEntity; frame: FrameView }) {
  return <ReactFlowProvider><PreviewCanvas entity={entity} frame={frame} /></ReactFlowProvider>;
}

function PreviewCanvas({ entity, frame }: { entity: FlowEntity; frame: FrameView }) {
  const theme = useTheme();
  const { measured, sizeOf } = useFlowSizes();
  const nodeCache = useRef(new Map<string, Node>());
  const edgeCache = useRef(new Map<string, Edge>());
  const { nodes, edges, direction } = entity;
  const graph = useMemo(() => {
    const visible = visibleGraph(nodes, edges);
    const children = childrenOf(nodes);
    const end = (id: string) => visible.offscreen.has(id) ? sheetPrefix + id : id;
    const visibleEdges = [...visible.placed, ...visible.folded].map((edge) => ({ ...edge, source: end(edge.source), target: end(edge.target) }));
    const flow = flowSchedule(visibleEdges);
    const position = (node: typeof nodes[number]) => groupOrigin(node.id, nodes, children) ?? node.position;
    const sheetNodes: Node[] = sheets(nodes, visible.hidden, position, sizeOf).map(({ groupId, rect, depth }) => ({
      id: sheetPrefix + groupId, type: 'sheet', position: { x: rect.x, y: rect.y },
      width: rect.width, height: rect.height, measured: { width: rect.width, height: rect.height }, zIndex: depth - nodes.length - 1,
      data: { groupId, width: rect.width, height: rect.height, depth, title: nodes.find((n) => n.id === groupId)?.label ?? '' },
    }));
    const cards: Node[] = nodes.filter((node) => !visible.offscreen.has(node.id)).map((node) => ({
      id: node.id, type: 'diagram', position: position(node), ...node.size, measured: node.size ?? measured.get(node.id),
      data: { label: node.label, shape: node.shape, icon: node.icon, image: node.image,
        isGroup: children.has(node.id), collapsed: node.collapsed, style: node.style, sized: !!node.size, flowAt: flow.nodeAt.get(node.id) },
    }));
    const drawnNodes = [...sheetNodes, ...cards];
    const rects = new Map(drawnNodes.map((node) => {
      const original = nodes.find((n) => n.id === node.id);
      const size = original ? sizeOf(original) : { width: node.width ?? 0, height: node.height ?? 0 };
      return [node.id, { ...node.position, ...size }];
    }));
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const still = (id: string, at: { x: number; y: number }) => {
      const node = byId.get(id);
      return !!node && Math.abs(node.position.x - at.x) < 0.5 && Math.abs(node.position.y - at.y) < 0.5;
    };
    const drawnEdges: Edge[] = visibleEdges.map((edge) => {
      const folded = 'count' in edge;
      const { source, target } = edge;
      const a = rects.get(source), b = rects.get(target);
      const [from, to] = a && b ? autoSides(a, b, direction) : ['bottom', 'top'];
      const route = !folded && edge.route && !edge.sourceSide && !edge.targetSide && still(edge.source, edge.route.from) && still(edge.target, edge.route.to) ? edge.route : undefined;
      return { id: edge.id, type: 'diagram', source, target, zIndex: 0, label: edge.label,
        sourceHandle: route?.sourceSide ?? (!folded && edge.sourceSide || from),
        targetHandle: route?.targetSide ?? (!folded && edge.targetSide || to),
        data: { style: edge.style, folded, count: folded ? edge.count : undefined, points: route?.points, labelAt: route?.label, flowStep: flow.edgeStep.get(edge.id), flowDirection: flow.edgeDirection.get(edge.id) } };
    });
    staggerLabels(drawnEdges);
    return { nodes: reuse(nodeCache.current, drawnNodes), edges: reuse(edgeCache.current, drawnEdges) };
  }, [nodes, edges, direction, measured, sizeOf]);
  const bounds = useFrameBounds(!frame.camera.current);
  const view = useFrameViewport(frame, bounds, !nodes.length);
  return <div className="flow-preview-container" style={{ position: 'absolute', inset: 0 }}><ReactFlow id={`preview-${entity.id}`} nodes={graph.nodes} edges={graph.edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
    {...view} colorMode={theme} minZoom={0.05 * frame.workspaceZoom} maxZoom={Math.max(8, frame.workspaceZoom)} connectionMode={ConnectionMode.Loose} nodesDraggable={false} nodesConnectable={false}
    elementsSelectable={false} nodesFocusable={false} edgesFocusable={false} panOnDrag={false} zoomOnScroll={false} zoomOnPinch={false} zoomOnDoubleClick={false} /></div>;
}
