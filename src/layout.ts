// Dagre auto-layout for marmerlade.
//
// Lays out the currently VISIBLE graph (collapsed subtrees are already hidden)
// so folding a group re-flows the remaining nodes sensibly. Returns new
// positions keyed by node id; the store applies them.

import Dagre from '@dagrejs/dagre';
import { DIAMOND_SIZE } from './shapes.ts';
import { childrenOf, descendants, foldEdges, groupOrigin, hiddenIds } from './fold.ts';
import { DEFAULT_IMAGE_SIZE, type DiagramEdge, type DiagramNode, type EdgeRoute, type NodeImage, type NodeShape, type Side } from './types.ts';

export type Direction = 'TB' | 'LR';

// Approximate rendered footprint per shape (see App.css / DiagramNode.tsx).
/** rendered size of the (rect) insertion ghost — matches `.mf-node`'s min box,
 *  so the canvas can centre it precisely between two nodes */
export const GHOST_SIZE = { width: 120, height: 48 };

// Dagre needs width/height to space nodes without overlap.
/** label strip under (or over) an image node's picture, padding included */
export const IMAGE_LABEL_SPACE = 34;

export function sizeFor(
  shape: NodeShape,
  icon?: string,
  image?: NodeImage,
): { width: number; height: number } {
  if (image) {
    const w = image.w ?? DEFAULT_IMAGE_SIZE;
    const h = image.h ?? DEFAULT_IMAGE_SIZE;
    return { width: Math.max(w + 16, 96), height: h + IMAGE_LABEL_SPACE };
  }
  if (icon) {
    if (shape === 'diamond') return { width: DIAMOND_SIZE, height: DIAMOND_SIZE };
    if (shape === 'circle' || shape === 'dbl-circle') return { width: 96, height: 96 };
    return { width: 96, height: 84 };
  }
  switch (shape) {
    case 'circle':
    case 'dbl-circle':
      return { width: 96, height: 96 };
    case 'diamond':
      return { width: DIAMOND_SIZE, height: DIAMOND_SIZE };
    case 'round':
      return { width: 140, height: 52 };
    case 'cylinder':
      return { width: 150, height: 64 };
    case 'hexagon':
    case 'lean-r':
    case 'lean-l':
    case 'trap-b':
    case 'trap-t':
    case 'flag':
      return { width: 170, height: 52 };
    default:
      return { width: 150, height: 52 };
  }
}

export function nodeSize(node: DiagramNode) {
  return node.size ?? sizeFor(node.shape, node.icon, node.image);
}

export function layout(
  nodes: DiagramNode[],
  edges: DiagramEdge[],
  direction: Direction = 'TB',
  sizes: Record<string, { width: number; height: number }> = {},
): Record<string, { x: number; y: number }> {
  return layoutRouted(nodes, edges, direction, sizes).positions;
}

type Point = { x: number; y: number };

/** `layout`, plus the route dagre found for each edge, keyed by edge id. */
function layoutRouted(
  nodes: DiagramNode[],
  edges: Pick<DiagramEdge, 'id' | 'source' | 'target' | 'label'>[],
  direction: Direction,
  sizes: Record<string, { width: number; height: number }>,
): { positions: Record<string, Point>; routes: Record<string, EdgeRoute> } {
  try {
    return run(nodes, edges, direction, true, sizes);
  } catch {
    // dagre's compound mode is stricter; never let a layout failure block Tidy
    return run(nodes, edges, direction, false, sizes);
  }
}

/**
 * Lay out what is on screen and return the updated nodes. Folded subtrees stay
 * hidden, but the folded card takes the creased edges of its contents, so it
 * is ranked like a connected node. A folded card is always drawn at the
 * top-left of its tucked-away contents (its stored position is unused), so
 * those contents move with it, keeping the card where the layout put it and
 * the subtree beside it for when it unfolds.
 */
export function layoutShown(
  nodes: DiagramNode[],
  edges: DiagramEdge[],
  direction: Direction = 'TB',
  sizes: Record<string, { width: number; height: number }> = {},
): { nodes: DiagramNode[]; edges: DiagramEdge[] } {
  const hidden = hiddenIds(nodes);
  const visible = nodes.filter((n) => !hidden.has(n.id));
  if (visible.length === 0) return { nodes, edges };
  const { direct, folded } = foldEdges(nodes, edges, hidden);
  const shownEdges = [...direct, ...folded.map(({ id, source, target }) => ({ id, source, target }))];
  const { positions, routes } = layoutRouted(visible, shownEdges, direction, sizes);

  const kids = childrenOf(nodes);
  const shift = new Map<string, { x: number; y: number }>();
  for (const n of visible) {
    const to = positions[n.id];
    if (!to || !n.collapsed || !kids.has(n.id)) continue;
    const from = groupOrigin(n.id, nodes, kids);
    if (!from) continue;
    const by = { x: to.x - from.x, y: to.y - from.y };
    for (const id of descendants(n.id, kids)) shift.set(id, by);
  }
  const laidOut = nodes.map((n) => {
    const at = positions[n.id];
    if (at) return { ...n, position: at };
    const by = shift.get(n.id);
    return by ? { ...n, position: { x: n.position.x + by.x, y: n.position.y + by.y } } : n;
  });
  // an edge Tidy did not route (folded away, or touching an open sheet) drops
  // any older route: its ends have moved, so it would no longer fit
  const routed = edges.map((e) => {
    const route = routes[e.id];
    if (route) return { ...e, route };
    if (!e.route) return e;
    const { route: _stale, ...rest } = e;
    return rest;
  });
  return { nodes: laidOut, edges: routed };
}

/**
 * The side of a node centred at `c` that a route end `p` sits on. Every edge
 * spans at least one rank, so it leaves and arrives across the rank axis:
 * top or bottom when ranks run down, left or right when they run across.
 */
function sideOf(c: Point, p: Point, direction: Direction): Side {
  if (direction === 'LR') return p.x < c.x ? 'left' : 'right';
  return p.y < c.y ? 'top' : 'bottom';
}

/** Approximate box of an edge label pill (13px text, see `.mf-edge-text`). */
function labelSize(label: string) {
  return { width: label.length * 7 + 18, height: 22 };
}

const sheetId = (groupId: string) => `__sheet__${groupId}`;

function run(
  nodes: DiagramNode[],
  edges: Pick<DiagramEdge, 'id' | 'source' | 'target' | 'label'>[],
  direction: Direction,
  compound: boolean,
  sizes: Record<string, { width: number; height: number }>,
): { positions: Record<string, Point>; routes: Record<string, EdgeRoute> } {
  const visible = new Set(nodes.map((n) => n.id));
  // Each unfolded group becomes a cluster holding its visible children, so the
  // paper sheet drawn around them never overlaps others.
  const unfolded = new Set(
    nodes
      .filter((n) => !n.collapsed && nodes.some((c) => c.parentId === n.id && visible.has(c.id)))
      .map((n) => n.id),
  );
  const open = compound ? unfolded : new Set<string>();

  const g = new Dagre.graphlib.Graph({ compound: open.size > 0 });
  g.setGraph({
    rankdir: direction,
    nodesep: 60,
    // clusters add border ranks; a third of ranksep keeps visible spacing flat
    ranksep: open.size > 0 ? 30 : 90,
    marginx: 20,
    marginy: 20,
  });
  g.setDefaultEdgeLabel(() => ({}));

  // an unfolded group has no card, only its sheet (cluster)
  for (const n of nodes) if (!unfolded.has(n.id)) g.setNode(n.id, { ...(sizes[n.id] ?? nodeSize(n)) });
  for (const id of open) g.setNode(sheetId(id), {});
  for (const n of nodes) {
    if (open.has(n.id)) {
      if (n.parentId && open.has(n.parentId)) g.setParent(sheetId(n.id), sheetId(n.parentId));
    } else if (n.parentId && open.has(n.parentId)) {
      g.setParent(n.id, sheetId(n.parentId));
    }
  }

  for (const e of edges) {
    if (g.hasNode(e.source) && g.hasNode(e.target)) {
      // a labelled edge gets room for its label, as Mermaid's own layout does
      g.setEdge(e.source, e.target, e.label ? { ...labelSize(e.label), labelpos: 'c' } : {});
    }
  }

  Dagre.layout(g);

  const positions: Record<string, { x: number; y: number }> = {};
  for (const n of nodes) {
    const p = g.node(n.id);
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    // dagre gives node centers; React Flow positions are top-left
    const { width, height } = sizes[n.id] ?? nodeSize(n);
    positions[n.id] = { x: p.x - width / 2, y: p.y - height / 2 };
  }

  // dagre routes each edge around the nodes between its ends; keep the bends
  // and the sides its ends sit on. Its end points lie on the estimated box, so
  // the drawn edge starts from the real handle instead.
  const routes: Record<string, EdgeRoute> = {};
  for (const e of edges) {
    if (e.source === e.target) continue;
    const from = positions[e.source];
    const to = positions[e.target];
    const points = g.edge(e.source, e.target)?.points as Point[] | undefined;
    if (!from || !to || !points || points.length < 2) continue;
    if (!points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) continue;
    const placed = g.edge(e.source, e.target);
    const label = e.label && Number.isFinite(placed.x) && Number.isFinite(placed.y) ? { x: placed.x, y: placed.y } : undefined;
    routes[e.id] = {
      ...(label && { label }),
      sourceSide: sideOf(g.node(e.source), points[0], direction),
      targetSide: sideOf(g.node(e.target), points[points.length - 1], direction),
      points: points.slice(1, -1).map(({ x, y }) => ({ x, y })),
      from,
      to,
    };
  }
  return { positions, routes };
}
