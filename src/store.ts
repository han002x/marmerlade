import { diagramEntities, projectDiagrams, uniqueTitle } from './diagramEntities.ts';
import type { DiagramEntity } from './types';
import { restyleDeck } from './slides.ts';
import { create } from 'zustand';
import { useMemo } from 'react';
import { references, retarget, type RefKind, type Reference } from './references.ts';
import { structural } from './stable.ts';
import { newNodeId } from './nodeId.ts';
import { remapSequenceStyles, type SequenceStyles } from './sequence/styleMap.ts';
import type {
  Diagram,
  FlowDirection,
  DiagramEdge,
  DiagramNode,
  Side,
  ElementStyle,
  NodeImage,
  NodeShape,
  Deck,
  Page,
  WikiFolder,
} from './types';
import { fromMermaid, mergeDiagram, mermaidDirection, parseMermaid, toMermaid } from './mermaid/io.ts';
import { layout, layoutShown, nodeSize, type Direction } from './layout.ts';
import type { NodeClipboard } from './clipboard.ts';
import { createPageFor, mergePages, newPageId, normalizeDiagram, resolveLink, type LinkKey } from './pages.ts';
import { folderTrail, placeWikiPage } from './wikiFolders.ts';
import { dropParticipantLinks, findOwner, parseParticipantOwner, setParticipantLinks, type LinkOwner } from './linkOwners.ts';
import {
  childrenOf,
  descendants,
  foldWithRoom,
  groupOrigin,
  groupPlan,
  ungroupTarget,
  hiddenIds as computeHidden,
  type Rect,
} from './fold.ts';

let idSeq = 0;
const nextId = (prefix: string) => `${prefix}${Date.now().toString(36)}${idSeq++}`;

function nextNodeId(nodes: DiagramNode[]): string {
  return newNodeId(nodes.map((node) => node.id));
}

function clearResizedRoutes(edges: DiagramEdge[], resized: (id: string) => boolean): DiagramEdge[] {
  return edges.map((edge) => {
    if (!edge.route || (!resized(edge.source) && !resized(edge.target))) return edge;
    const { route: _route, ...rest } = edge;
    return rest;
  });
}

/**
 * Whether two diagrams are equivalent for live-sync purposes: same nodes
 * (id, label, shape, icon, image, parentId, position) and same edges (source, target,
 * label), in the same order. Lets `syncMermaid` skip no-op edits so moving the
 * caret or re-typing identical text neither re-renders nor grows undo history.
 */
const imageKey = (i?: NodeImage) =>
  i ? `${i.src}\u0000${i.pos ?? ''}\u0000${i.w ?? ''}\u0000${i.h ?? ''}\u0000${i.constraint ? 1 : 0}` : '';

/**
 * A style as an order-free key. Missing fields, and the `arrowheads: 'none'`
 * a parse writes for a plain `---`, compare as equal to an absent style.
 */
const styleKey = (s?: ElementStyle) =>
  JSON.stringify(
    Object.entries(s ?? {})
      .filter(([k, v]) => v !== undefined && !(k === 'arrowheads' && v === 'none'))
      .sort(([x], [y]) => (x < y ? -1 : 1)),
  );

function unchanged(a: Diagram, b: Diagram): boolean {
  if (a.nodes.length !== b.nodes.length || a.edges.length !== b.edges.length) return false;
  for (let i = 0; i < a.nodes.length; i++) {
    const x = a.nodes[i];
    const y = b.nodes[i];
    if (
      x.id !== y.id ||
      x.label !== y.label ||
      x.shape !== y.shape ||
      x.icon !== y.icon ||
      JSON.stringify(x.pageIds ?? []) !== JSON.stringify(y.pageIds ?? []) ||
      JSON.stringify(x.deckIds ?? []) !== JSON.stringify(y.deckIds ?? []) ||
      imageKey(x.image) !== imageKey(y.image) ||
      x.parentId !== y.parentId ||
      x.position.x !== y.position.x ||
      x.position.y !== y.position.y ||
      styleKey(x.style) !== styleKey(y.style)
    )
      return false;
  }
  for (let i = 0; i < a.edges.length; i++) {
    const x = a.edges[i];
    const y = b.edges[i];
    if (x.source !== y.source || x.target !== y.target || x.label !== y.label ||
      x.sourceSide !== y.sourceSide || x.targetSide !== y.targetSide ||
      styleKey(x.style) !== styleKey(y.style)) return false;
  }
  return true;
}

export interface Highlight {
  /** 'node' or 'edge' — what kind of element is highlighted */
  kind: 'node' | 'edge';
  /** the node/edge id */
  id: string;
}

/**
 * A pending insertion point, surfaced when the user hovers the gap *between*
 * two lines of the Mermaid editor. It is a preview only (nothing is inserted
 * until committed): the editor paints a caret at the gap and the canvas paints
 * a ghost node between `afterNodeId` and `beforeNodeId`.
 */
export interface Insertion {
  /**
   * id of the node the insertion follows, or null to insert at the very top
   * (before every node). Used by the canvas to anchor the ghost.
   */
  afterNodeId: string | null;
  /**
   * id of the first node declared after the gap, or null when the gap follows
   * every node. Together with `afterNodeId` it places the ghost *between* the
   * two neighbours instead of just below one of them.
   */
  beforeNodeId: string | null;
  /** the subgraph (group node) the gap sits inside, or null at top level */
  parentId: string | null;
  /** the edge to split, when the insertion was started from that edge on the
   *  canvas; otherwise the edge between the two neighbours (if any) */
  edgeId?: string;
}

/**
 * The edge an insertion splits: one running directly between the two nodes
 * that neighbour the gap (in either direction). Inserting turns `A → B` into
 * `A → new → B`; with no such edge the new node is left unconnected.
 */
export function splitEdgeFor(
  edges: DiagramEdge[],
  insertion: Insertion | null,
): DiagramEdge | undefined {
  if (!insertion) return undefined;
  if (insertion.edgeId) return edges.find((e) => e.id === insertion.edgeId);
  const { afterNodeId: a, beforeNodeId: b } = insertion;
  if (a == null || b == null) return undefined;
  return edges.find(
    (e) => (e.source === a && e.target === b) || (e.source === b && e.target === a),
  );
}

interface Snapshot {
  nodes: DiagramNode[];
  edges: DiagramEdge[];
  direction?: FlowDirection;
}

/** `direction` as stored: TB is the default, so only LR is written. */
const dirField = (direction: FlowDirection | undefined) => (direction === 'LR' ? { direction: 'LR' as const } : {});

interface SequenceSnapshot {
  source: string | undefined;
  styles: SequenceStyles;
}

interface State {
  diagrams?: DiagramEntity[];
  activeDiagramId: string | null;
  openDiagram: (id:string|null)=>void;
  createDiagram: (content: {kind:'sequence';source:string}|{kind:'flowchart';nodes:DiagramNode[];edges:DiagramEdge[]})=>void;
  setDiagrams: (diagrams:DiagramEntity[])=>void;

  sequence?: string;
  /** per-element styles of the open sequence, keyed as in sequence/styleMap.ts */
  sequenceStyles: SequenceStyles;
  sequenceHistory: SequenceSnapshot[];
  setSequence: (source: string) => void;
  /** Merge `patch` into the style of each keyed sequence element; undoable with undoSequence. */
  updateSequenceStyle: (keys: string[], patch: Partial<ElementStyle>) => void;
  undoSequence: () => void;
  nodes: DiagramNode[];
  edges: DiagramEdge[];
  /** which way the open flowchart runs, as its Mermaid header says */
  direction: FlowDirection;
  /** wiki pages; not part of undo history */
  pages: Page[];
  wikiFolders: WikiFolder[];
  /** slide decks; not part of undo history */
  decks: Deck[];

  /** element currently hovered/focused anywhere (canvas or mermaid editor) */
  highlight: Highlight | null;

  /** pending insertion point previewed while hovering between editor lines */
  insertion: Insertion | null;
  /** where the canvas is drawing the insertion ghost (flow coords), so a
   *  committed insertion lands exactly where it was previewed */
  ghostAt: { x: number; y: number } | null;

  /** ids of the currently selected nodes/edges (drives the style panel) */
  selectedNodeIds: string[];
  selectedEdgeIds: string[];

  /** past diagram states, oldest first; the tail is the most recent undo target */
  history: Snapshot[];

  // derived helpers
  isGroup: (id: string) => boolean;
  hiddenNodeIds: () => Set<string>;

  restyleAppearance: () => void;

  // history
  canUndo: () => boolean;
  undo: () => void;

  // highlight sync
  setHighlight: (h: Highlight | null) => void;

  // insertion preview sync (mermaid editor <-> canvas)
  setInsertion: (i: Insertion | null) => void;
  setGhostAt: (p: { x: number; y: number } | null) => void;
  /** turn the previewed insertion into a real node; returns its id */
  commitInsertion: (shape?: NodeShape) => string | null;

  // selection
  setSelection: (nodeIds: string[], edgeIds: string[]) => void;

  // wiki: `nodeId` below is a link owner id, a flowchart node's or a sequence participant's (linkOwners.ts)
  /** Open a linked page or the default, creating missing content on first call. */
  openPage: (nodeId: string, pageId?: string) => string | null;
  createPageForNode: (nodeId: string) => string | null;
  /** a free-standing page (no node yet) */
  createPage: (title: string, folderId?: string) => string;
  createFolder: (name: string, parentId: string | null) => void;
  renameFolder: (id: string, name: string) => void;
  moveFolder: (id: string, parentId: string | null) => void;
  deleteFolder: (id: string) => void;
  movePageToFolder: (id: string, folderId: string | null) => void;
  /** drop a page and unlink any node that pointed at it */
  deletePage: (id: string) => void;
  /** Attach an existing page without changing its other links. */
  linkPage: (pageId: string, nodeId: string) => void;
  unlinkPage: (pageId: string, nodeId: string) => void;
  makeDefaultPage: (pageId: string, nodeId: string) => void;
  updatePage: (id: string, patch: Partial<Pick<Page, 'title' | 'body'>>) => void;

  // slides: the same actions over decks
  openDeck: (nodeId: string, deckId?: string) => string | null;
  createDeckForNode: (nodeId: string) => string | null;
  createDeck: (title: string) => string;
  deleteDeck: (id: string) => void;
  linkDeck: (deckId: string, nodeId: string) => void;
  unlinkDeck: (deckId: string, nodeId: string) => void;
  makeDefaultDeck: (deckId: string, nodeId: string) => void;
  updateDeck: (id: string, patch: Partial<Pick<Deck, 'title' | 'body'>>) => void;
  /** after a rename from `from`, point every page and deck link at the new title */
  retitle: (kind: RefKind, id: string, from: string) => void;

  // mutations
  addNode: (
    shape: NodeShape,
    position: { x: number; y: number },
    extra?: { icon?: string; image?: NodeImage; label?: string },
  ) => string;
  pasteNodes: (fragment: NodeClipboard, center: DiagramNode['position']) => void;
  updateLabel: (id: string, label: string) => void;
  /** patch a node's image (`null` turns it back into a plain node) */
  updateNodeImage: (id: string, patch: Partial<NodeImage> | null) => void;
  updateNodeIcon: (id: string, icon: string) => void;
  updateNodeStyle: (ids: string[], patch: Partial<ElementStyle>) => void;
  updateEdgeStyle: (ids: string[], patch: Partial<ElementStyle>) => void;
  /** set (or, with undefined, clear) the flow step of several edges */
  setEdgeOrder: (ids: string[], order: number | undefined, options?: { coalesce?: boolean }) => void;
  setEdgeOrders: (orders: ReadonlyMap<string, number | undefined>) => void;
  moveNode: (id: string, position: { x: number; y: number }) => void;
  resizeNodes: (before: DiagramNode[], rects: ReadonlyMap<string, Rect>) => void;
  /** Enlarge a node so its text fits; never shrinks and records no history. */
  growNode: (id: string, size: { width?: number; height?: number }) => void;
  removeNode: (id: string) => void;
  connect: (source: string, target: string, sourceSide?: Side, targetSide?: Side) => void;
  /** Move an edge's ends: to another node, or to another side of the same one. */
  reconnectEdge: (id: string, ends: { source: string; target: string; sourceSide?: Side; targetSide?: Side }) => void;
  /** Pin an edge's ends to sides; null unpins (the end faces the other node). */
  setEdgeSides: (id: string, sides: { sourceSide?: Side | null; targetSide?: Side | null }) => void;
  updateEdgeLabel: (id: string, label: string) => void;
  removeEdge: (id: string) => void;
  /** fold (true) or unfold (false) several groups as one undo step */
  setCollapsed: (
    ids: string[],
    collapsed: boolean,
    /** drawn size of a node, so neighbours make exactly enough room */
    sizeOf?: (n: DiagramNode) => { width: number; height: number },
  ) => void;
  nestInto: (childId: string, groupId: string | null) => void;
  /** wrap the given nodes in a new untitled group (a sheet, no card of its own),
   *  or move them into the one group already among them; returns its id */
  groupNodes: (ids: string[]) => string | null;
  ungroupNodes: (ids: string[]) => void;
  autoLayout: (direction?: Direction) => void;
  /** Take a finished layout (see tidyAsPreview): positions, sizes, routes and direction. */
  applyLayout: (nodes: DiagramNode[], edges: DiagramEdge[], direction: FlowDirection, undoable: boolean) => void;

  // interop
  loadMermaid: (src: string) => void;
  /**
   * Live sync from the Mermaid editor: parse `src`, and on a clean parse merge
   * it into the current diagram (preserving positions/styles/collapse by id),
   * laying out only genuinely new nodes. Invalid or empty text is a no-op and
   * returns a readable error so the editor can hold the last good canvas.
   * A run of rapid edits coalesces into a single undo step.
   *
   * With `tidy` (an import: pasted text), the whole visible diagram is laid out
   * as Tidy would, in the direction the header names, and the import is its
   * own undo step.
   */
  syncMermaid: (src: string, opts?: { tidy?: boolean }) => { ok: true } | { ok: false; error: string };
  exportMermaid: () => string;
  load: (d: Diagram) => void;
  /**
   * Take on another window's saved diagram without touching undo history or
   * selection. Pages and decks merge by `updatedAt`; a no-op when nothing differs.
   */
  applyRemote: (d: Diagram) => void;
}

const HISTORY_LIMIT = 100;

export const useDiagram = create<State>((set, get) => {
  /** id of the node in an in-progress drag, so a drag coalesces to one undo */
  let lastMoveId: string | null = null;

  /** key of the last style edit, so a slider/color drag coalesces to one undo */
  let lastStyleKey: string | null = null;

  /** true while a run of live mermaid edits is coalescing into one undo step */
  let syncing = false;

  /** key of the last sequence style edit, so a slider/color drag coalesces to one undo */
  let lastSequenceStyleKey: string | null = null;

  /** Snapshot the current diagram onto the undo stack before a mutation. */
  const snapshot = (): Pick<State, 'history'> => {
    lastMoveId = null; // any snapshotted change ends a drag-coalescing run
    lastStyleKey = null; // ...and ends a style-coalescing run
    syncing = false; // ...and ends a live-mermaid-sync run
    const { nodes, edges, direction, history } = get();
    const next = [...history, { nodes, edges, direction }];
    if (next.length > HISTORY_LIMIT) next.shift();
    return { history: next };
  };

  /**
   * Snapshot unless this style edit continues the previous one (same elements +
   * same property), so dragging a slider or scrubbing a color is one undo step.
   */
  const styleSnapshot = (key: string): Pick<State, 'history'> | null => {
    const coalesce = lastStyleKey === key && get().history.length > 0;
    lastStyleKey = key;
    lastMoveId = null;
    syncing = false;
    if (coalesce) return null;
    const { nodes, edges, direction, history } = get();
    const next = [...history, { nodes, edges, direction }];
    if (next.length > HISTORY_LIMIT) next.shift();
    return { history: next };
  };

  const applyEdgeOrders = (orders: ReadonlyMap<string, number | undefined>, coalesceKey?: string) =>
    set((s) => {
      if ([...orders.values()].some((order) => order != null && (!Number.isSafeInteger(order) || order < 0))) return s;
      if (!s.edges.some((e) => orders.has(e.id) && e.order !== orders.get(e.id))) return s;
      return {
        ...(coalesceKey ? styleSnapshot(coalesceKey) : snapshot()),
        edges: s.edges.map((e) => {
          if (!orders.has(e.id)) return e;
          const order = orders.get(e.id);
          const next = { ...e };
          delete next.order;
          return order == null ? next : { ...next, order };
        }),
      };
    });

  /**
   * Pages and decks are the same thing to the store: documents that nodes and
   * sequence participants link to in order, the first being the default. One
   * set of actions serves both.
   */
  const linked = (list: 'pages' | 'decks', key: LinkKey) => {
    const prefix = key === 'deckIds' ? 'deck' : 'page';
    const relink = (nodes: DiagramNode[], match: (n: DiagramNode) => boolean, ids: (old: string[]) => string[]) =>
      nodes.map((n) => (match(n) ? { ...n, [key]: ids(n[key] ?? []) } : n));
    const has = (id: string) => (n: Partial<Record<LinkKey, string[]>>) => !!n[key]?.includes(id);
    /** Rewrite the list of one owner, a node or a sequence participant, when `when` holds for it. */
    const relinkOwner = (
      s: State,
      ownerId: string,
      ids: (old: string[]) => string[],
      when: (owner: LinkOwner) => boolean = () => true,
    ): Partial<State> => {
      const participant = parseParticipantOwner(ownerId);
      if (!participant) return { nodes: relink(s.nodes, (n) => n.id === ownerId && when(n), ids) };
      // Participant links live on the sequence entity, so the workspace keeps its entities from here on.
      const entities = s.diagrams ?? diagramEntities(workspaceDiagram(s));
      const owner = findOwner(ownerId, s.nodes, entities);
      if (!owner || !when(owner)) return {};
      return {
        diagrams: entities.map((e) =>
          e.id === participant.diagramId && e.kind === 'sequence'
            ? setParticipantLinks(e, participant.actor, key, ids(owner[key] ?? []))
            : e,
        ),
      };
    };
    const ownerOf = (s: State, ownerId: string) => findOwner(ownerId, s.nodes, diagramEntities(workspaceDiagram(s)));
    return {
      open: (nodeId: string, docId?: string): string | null => {
        const s = get();
        const node = ownerOf(s, nodeId);
        if (!node) return null;
        if (docId && !node[key]?.includes(docId)) return null;
        const target = docId ? { ...node, [key]: [docId] } : node;
        const doc = createPageFor(target, s[list], Date.now(), key);
        if (doc) {
          set({
            [list]: [...s[list], doc],
            ...relinkOwner(s, nodeId, () => [doc.id], (n) => !n[key]?.length),
          } as Partial<State>);
        }
        return doc?.id ?? target[key]?.[0] ?? null;
      },
      createFor: (nodeId: string): string | null => {
        const s = get();
        const node = ownerOf(s, nodeId);
        if (!node) return null;
        const id = newPageId(s[list], prefix);
        set({
          [list]: [...s[list], { id, title: node.label, body: '', updatedAt: Date.now() }],
          ...relinkOwner(s, nodeId, (old) => [...old, id]),
        } as Partial<State>);
        return id;
      },
      /** a free-standing document (no node yet) */
      create: (title: string, folderId?: string): string => {
        const id = newPageId(get()[list], prefix);
        set((s) => ({
          [list]: [...s[list], { id, title, body: '', updatedAt: Date.now() }],
          wikiFolders: list === 'pages' && folderId ? placeWikiPage(s.wikiFolders, id, folderId) : s.wikiFolders,
        }) as Partial<State>);
        return id;
      },
      remove: (id: string) =>
        set((s) => ({
          [list]: s[list].filter((p) => p.id !== id),
          wikiFolders: list === 'pages' ? placeWikiPage(s.wikiFolders, id, null) : s.wikiFolders,
          nodes: relink(s.nodes, has(id), (old) => old.filter((p) => p !== id)),
          diagrams: s.diagrams?.map((e) => (e.kind === 'sequence' ? dropParticipantLinks(e, key, id) : e)),
          // Undo can restore deleted nodes, but must not revive links to deleted documents.
          history: s.history.map((h) => ({ ...h, nodes: relink(h.nodes, has(id), (old) => old.filter((p) => p !== id)) })),
        }) as Partial<State>),
      link: (id: string, nodeId: string) =>
        set((s) => {
          if (!s[list].some((p) => p.id === id)) return s;
          return relinkOwner(s, nodeId, (old) => [...old, id], (n) => !has(id)(n));
        }),
      unlink: (id: string, nodeId: string) =>
        set((s) => relinkOwner(s, nodeId, (old) => old.filter((p) => p !== id), has(id))),
      makeDefault: (id: string, nodeId: string) =>
        set((s) => relinkOwner(s, nodeId, (old) => [id, ...old.filter((p) => p !== id)], has(id))),
      update: (id: string, patch: Partial<Pick<Page, 'title' | 'body'>>) =>
        set((s) => ({
          [list]: s[list].map((p) => (p.id === id ? { ...p, ...patch, updatedAt: Date.now() } : p)),
        }) as Partial<State>),
    };
  };
  const pages = linked('pages', 'pageIds');
  const decks = linked('decks', 'deckIds');

  return {
  nodes: [],
  edges: [],
  pages: [],
  wikiFolders: [],
  decks: [],
  highlight: null,
  insertion: null,
  ghostAt: null,
  selectedNodeIds: [],
  selectedEdgeIds: [],
  history: [],
  direction: 'TB',

  activeDiagramId: null,
  diagrams: undefined,
  setDiagrams: (diagrams) =>
    set((state) => {
      if (state.activeDiagramId) return { diagrams };
      const flow = diagrams.find((e) => e.kind === 'flowchart');
      const sequence = diagrams.find((e) => e.kind === 'sequence');
      return {
        diagrams,
        nodes: flow?.nodes ?? [],
        edges: flow?.edges ?? [],
        direction: flow?.direction ?? 'TB',
        sequence: sequence?.source,
        sequenceStyles: sequence?.styles ?? {},
      };
    }),
  createDiagram: (content) => {
    const entities = diagramEntities(workspaceDiagram(get()));
    const entity: DiagramEntity = {
      ...content,
      id: crypto.randomUUID(),
      title: uniqueTitle(entities, '', content.kind === 'sequence' ? 'Sequence' : 'Flowchart'),
      position: { x: Math.max(0, ...entities.map((e) => e.position.x + e.size.width)) + 100, y: 0 },
      size: { width: 900, height: 650 },
    };
    set({ diagrams: [...entities, entity] });
    get().openDiagram(entity.id);
  },
  openDiagram: (id) => {
    const current = get();
    const diagrams = workspaceDiagram(current).diagrams ?? diagramEntities(current);
    const entity = diagrams.find((item) => item.id === id);
    const flow = entity?.kind === 'flowchart' ? entity : diagrams.find((item) => item.kind === 'flowchart');
    const sequence = entity?.kind === 'sequence' ? entity : diagrams.find((item) => item.kind === 'sequence');
    lastMoveId = null;
    lastStyleKey = null;
    syncing = false;
    set({
      diagrams: current.diagrams ? diagrams : undefined,
      activeDiagramId: entity?.id ?? null,
      nodes: flow?.nodes ?? [],
      edges: flow?.edges ?? [],
      direction: flow?.direction ?? 'TB',
      sequence: sequence?.source,
      sequenceStyles: sequence?.styles ?? {},
      history: [],
      sequenceHistory: [],
      selectedNodeIds: [],
      selectedEdgeIds: [],
      insertion: null,
      ghostAt: null,
      highlight: null,
    });
  },
  sequenceStyles: {},
  sequenceHistory: [],
  setSequence: (sequence) =>
    set((s) => {
      if (s.sequence === sequence) return s;
      lastSequenceStyleKey = null;
      return {
        sequence,
        sequenceStyles: remapSequenceStyles(s.sequence, sequence, s.sequenceStyles),
        sequenceHistory: [...s.sequenceHistory.slice(-99), { source: s.sequence, styles: s.sequenceStyles }],
      };
    }),
  updateSequenceStyle: (keys, patch) =>
    set((s) => {
      if (!keys.length) return s;
      // A slider drag or color scrub on the same elements is one undo step.
      const key = Object.keys(patch).join(',') + ':' + keys.join(',');
      const coalesce = lastSequenceStyleKey === key && s.sequenceHistory.length > 0;
      lastSequenceStyleKey = key;
      const sequenceStyles = { ...s.sequenceStyles };
      for (const k of keys) {
        const next: ElementStyle = { ...sequenceStyles[k], ...patch };
        for (const name of Object.keys(next) as (keyof ElementStyle)[]) if (next[name] === undefined) delete next[name];
        if (Object.keys(next).length) sequenceStyles[k] = next;
        else delete sequenceStyles[k];
      }
      return {
        sequenceStyles,
        ...(!coalesce && {
          sequenceHistory: [...s.sequenceHistory.slice(-99), { source: s.sequence, styles: s.sequenceStyles }],
        }),
      };
    }),
  undoSequence: () =>
    set((s) => {
      const last = s.sequenceHistory.at(-1);
      if (!last) return s;
      lastSequenceStyleKey = null;
      return {
        sequence: last.source,
        sequenceStyles: last.styles,
        sequenceHistory: s.sequenceHistory.slice(0, -1),
      };
    }),

  isGroup: (id) => get().nodes.some((n) => n.parentId === id),

  hiddenNodeIds: () => computeHidden(get().nodes),

  canUndo: () => get().history.length > 0,

  restyleAppearance: () =>
    set((state) => {
    const clear = (style: ElementStyle | undefined): ElementStyle | undefined => {
      if (!style) return style;
      const kept = { ...style };
        delete kept.stroke;
        delete kept.background;
        delete kept.fontFamily;
        delete kept.sloppiness;
        delete kept.edges;
      return kept;
    };
    return {
      ...snapshot(),
      nodes: state.nodes.map((node) => ({ ...node, style: clear(node.style) })),
      edges: state.edges.map((edge) => ({ ...edge, style: clear(edge.style) })),
      decks: state.decks.map((deck) => {
        const body = restyleDeck(deck.body);
        return body === deck.body ? deck : { ...deck, body, updatedAt: Date.now() };
      }),
    };
  }),

  undo: () =>
    set((s) => {
      if (s.history.length === 0) return s;
      const prev = s.history[s.history.length - 1];
      return {
        nodes: prev.nodes,
        edges: prev.edges,
        direction: prev.direction ?? s.direction,
        history: s.history.slice(0, -1),
        selectedNodeIds: s.selectedNodeIds.filter((id) => prev.nodes.some((node) => node.id === id)),
        selectedEdgeIds: s.selectedEdgeIds.filter((id) => prev.edges.some((edge) => edge.id === id)),
      };
    }),

  setHighlight: (highlight) =>
    set((s) => {
      // avoid a pointless re-render when nothing changed
      const cur = s.highlight;
      if (cur === highlight) return s;
      if (cur && highlight && cur.kind === highlight.kind && cur.id === highlight.id) return s;
      return { highlight };
    }),

  setInsertion: (insertion) =>
    set((s) => {
      // skip no-op updates so pointer moves within one gap don't re-render
      const cur = s.insertion;
      if (cur === insertion) return s;
      if (
        cur &&
        insertion &&
        cur.afterNodeId === insertion.afterNodeId &&
        cur.beforeNodeId === insertion.beforeNodeId &&
        cur.parentId === insertion.parentId &&
        cur.edgeId === insertion.edgeId
      )
        return s;
      return { insertion };
    }),

  setGhostAt: (ghostAt) =>
    set((s) =>
      s.ghostAt === ghostAt ||
      (s.ghostAt && ghostAt && s.ghostAt.x === ghostAt.x && s.ghostAt.y === ghostAt.y)
        ? s
        : { ghostAt },
    ),

  commitInsertion: (shape = 'rect') => {
    const { insertion, ghostAt, nodes, edges } = get();
    if (!insertion || !ghostAt) return null;
    const { parentId, beforeNodeId } = insertion;
    const id = nextNodeId(get().nodes);
    const node: DiagramNode = {
      id,
      label: '',
      shape,
      parentId,
      collapsed: false,
      position: ghostAt,
    };
    // Mermaid emits siblings in array order, so the array slot decides where
    // the new line appears: just before the next sibling, else after the last
    let at = beforeNodeId ? nodes.findIndex((n) => n.id === beforeNodeId) : -1;
    if (at < 0 || nodes[at].parentId !== parentId) {
      at = nodes.length;
      for (let i = nodes.length - 1; i >= 0; i--) {
        if (nodes[i].parentId === parentId) {
          at = i + 1;
          break;
        }
      }
    }
    const next = [...nodes.slice(0, at), node, ...nodes.slice(at)];

    // A → B becomes A → new → B, in the split edge's slot so the Mermaid edge
    // order is kept; the label stays on the first leg, the style on both
    const split = splitEdgeFor(edges, insertion);
    const nextEdges = split
      ? edges.flatMap((e) =>
          e.id !== split.id
            ? [e]
            : [
                { ...e, id: nextId('e'), target: id },
                { id: nextId('e'), source: id, target: e.target, style: e.style },
              ],
        )
      : edges;

    set({ ...snapshot(), nodes: next, edges: nextEdges, insertion: null, ghostAt: null });
    return id;
  },

  setSelection: (nodeIds, edgeIds) =>
    set((s) => {
      const same =
        s.selectedNodeIds.length === nodeIds.length &&
        s.selectedEdgeIds.length === edgeIds.length &&
        s.selectedNodeIds.every((id, i) => id === nodeIds[i]) &&
        s.selectedEdgeIds.every((id, i) => id === edgeIds[i]);
      if (same) return s;
      return { selectedNodeIds: nodeIds, selectedEdgeIds: edgeIds };
    }),

  addNode: (shape, position, { icon, image, label = '' } = {}) => {
    const id = nextNodeId(get().nodes);
    const node: DiagramNode = {
      id,
      label,
      shape,
      parentId: null,
      collapsed: false,
      position,
      ...(icon && { icon }),
      ...(image && { image }),
    };
    set((s) => ({ ...snapshot(), nodes: [...s.nodes, node] }));
    return id;
  },

  pasteNodes: (fragment, center) =>
    set((s) => {
    if (fragment.nodes.length === 0) return s;

    const kids = childrenOf(fragment.nodes);
    const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    for (const node of fragment.nodes) {
      // A group's stored position does not describe where its contents are drawn.
      if (kids.has(node.id)) continue;
      const { x, y } = node.position;
      const { width, height } = nodeSize(node);
      bounds.left = Math.min(bounds.left, x);
      bounds.top = Math.min(bounds.top, y);
      bounds.right = Math.max(bounds.right, x + width);
      bounds.bottom = Math.max(bounds.bottom, y + height);
    }
    const dx = center.x - (bounds.left + bounds.right) / 2;
    const dy = center.y - (bounds.top + bounds.bottom) / 2;

    const ids = new Map<string, string>();
    const usedNodes = [...s.nodes];
    const copies = fragment.nodes.map((node) => {
      const copy = { ...node, id: nextNodeId(usedNodes) };
      usedNodes.push(copy);
      ids.set(node.id, copy.id);
      return copy;
    });
    const pageIds = new Set(s.pages.map((page) => page.id));
    const deckIds = new Set(s.decks.map((deck) => deck.id));
    const pasted = copies.map((node) => ({
      ...node,
        parentId: node.parentId === null ? null : (ids.get(node.parentId) ?? null),
      position: { x: node.position.x + dx, y: node.position.y + dy },
      pageIds: node.pageIds && [...new Set(node.pageIds)].filter((id) => pageIds.has(id)),
      deckIds: node.deckIds && [...new Set(node.deckIds)].filter((id) => deckIds.has(id)),
    }));
    const usedEdges = new Set(s.edges.map((edge) => edge.id));
    const edges = fragment.edges.flatMap((edge) => {
      const source = ids.get(edge.source);
      const target = ids.get(edge.target);
      if (source === undefined || target === undefined) return [];
      let id = nextId('e');
      while (usedEdges.has(id)) id = nextId('e');
      usedEdges.add(id);
      return [{ ...edge, id, source, target }];
    });
    return {
      ...snapshot(),
      nodes: [...s.nodes, ...pasted],
      edges: [...s.edges, ...edges],
      selectedNodeIds: pasted.filter((node) => node.parentId === null).map((node) => node.id),
      selectedEdgeIds: [],
    };
  }),

  updateLabel: (id, label) =>
    set((s) => {
      const nodes = s.nodes.map((n) => (n.id === id ? { ...n, label } : n));
      return {
        ...snapshot(),
        nodes,
      };
    }),

  openPage: pages.open,
  createPageForNode: pages.createFor,
  createPage: pages.create,
  createFolder: (name, parentId) =>
    set((state) => {
    const label = name.trim();
      if (!label || (parentId !== null && !state.wikiFolders.some((folder) => folder.id === parentId)))
        return state;
    let id: string;
      do {
        id = `folder${Math.random().toString(36).slice(2)}`;
      } while (state.wikiFolders.some((folder) => folder.id === id));
    return { wikiFolders: [...state.wikiFolders, { id, name: label, parentId, pageIds: [] }] };
  }),
  renameFolder: (id, name) =>
    set((state) => {
    const label = name.trim();
      if (!label || !state.wikiFolders.some((folder) => folder.id === id && folder.name !== label))
        return state;
      return {
        wikiFolders: state.wikiFolders.map((folder) =>
          folder.id === id ? { ...folder, name: label } : folder,
        ),
      };
  }),
  moveFolder: (id, parentId) =>
    set((state) => {
      const byId = new Map(state.wikiFolders.map((folder) => [folder.id, folder]));
    const folder = byId.get(id);
    if (!folder || folder.parentId === parentId || (parentId !== null && !byId.has(parentId))) return state;
      if (folderTrail(byId, parentId).some((ancestor) => ancestor.id === id)) return state;
      return {
        wikiFolders: state.wikiFolders.map((entry) => (entry.id === id ? { ...entry, parentId } : entry)),
      };
  }),
  deleteFolder: (id) =>
    set((state) => {
      const removed = state.wikiFolders.find((folder) => folder.id === id);
    if (!removed) return state;
      const wikiFolders = state.wikiFolders
        .filter((folder) => folder.id !== id)
        .map((folder) => {
          if (folder.id === removed.parentId)
            return { ...folder, pageIds: [...folder.pageIds, ...removed.pageIds] };
      if (folder.parentId === id) return { ...folder, parentId: removed.parentId };
      return folder;
    });
    return { wikiFolders };
  }),
  movePageToFolder: (id, folderId) =>
    set((state) => {
      if (!state.pages.some((page) => page.id === id)) return state;
    const wikiFolders = placeWikiPage(state.wikiFolders, id, folderId);
    return wikiFolders === state.wikiFolders ? state : { wikiFolders };
  }),
  deletePage: pages.remove,
  linkPage: pages.link,
  unlinkPage: pages.unlink,
  makeDefaultPage: pages.makeDefault,
  updatePage: pages.update,

  openDeck: decks.open,
  createDeckForNode: decks.createFor,
  createDeck: decks.create,
  deleteDeck: decks.remove,
  linkDeck: decks.link,
  unlinkDeck: decks.unlink,
  makeDefaultDeck: decks.makeDefault,
  updateDeck: decks.update,
  retitle: (kind, id, from) =>
    set((s) => {
      const list: { id: string; title: string }[] =
        kind === 'page' ? s.pages : kind === 'deck' ? s.decks : diagramEntities(workspaceDiagram(s));
      const to = list.find((item) => item.id === id)?.title ?? '';
      const taken = (title: string) =>
        list.some((item) => item.id !== id && item.title.trim().toLowerCase() === title.trim().toLowerCase());
      // a clash would merge links to two things into one; leave them alone
      if (!from.trim() || !to.trim() || from.trim() === to.trim() || taken(from) || taken(to)) return s;
      const fix = <T extends Page>(docs: T[]) =>
        docs.map((doc) => {
          const body = retarget(doc.body, kind, from, to);
          return body === doc.body ? doc : { ...doc, body, updatedAt: Date.now() };
        });
      return { pages: fix(s.pages), decks: fix(s.decks) };
    }),

  updateNodeIcon: (id, icon) =>
    set((s) => {
      const node = s.nodes.find((n) => n.id === id);
      if (!node || node.image || node.icon === icon) return s;
      return { ...snapshot(), nodes: s.nodes.map((n) => n.id === id ? { ...n, icon } : n) };
    }),

  updateNodeImage: (id, patch) =>
    set((s) => {
      const node = s.nodes.find((n) => n.id === id);
      if (!node || (!node.image && !patch?.src)) return s;
      return {
        ...snapshot(),
        nodes: s.nodes.map((n) => {
          if (n.id !== id) return n;
          if (!patch) {
            const rest = { ...n };
            delete rest.image;
            return rest;
          }
          const image = { ...n.image, ...patch } as NodeImage;
          // `undefined` in a patch clears that option rather than storing it
          for (const k of Object.keys(image) as (keyof NodeImage)[]) {
            if (image[k] === undefined || image[k] === false) delete image[k];
          }
          return { ...n, image };
        }),
      };
    }),

  updateNodeStyle: (ids, patch) =>
    set((s) => {
      if (ids.length === 0) return s;
      const key = `node:${patch ? Object.keys(patch).join(',') : ''}:${ids.join(',')}`;
      const set$ = new Set(ids);
      return {
        ...styleSnapshot(key),
        nodes: s.nodes.map((n) => (set$.has(n.id) ? { ...n, style: { ...n.style, ...patch } } : n)),
      };
    }),

  updateEdgeStyle: (ids, patch) =>
    set((s) => {
      if (ids.length === 0) return s;
      const key = `edge:${patch ? Object.keys(patch).join(',') : ''}:${ids.join(',')}`;
      const set$ = new Set(ids);
      return {
        ...styleSnapshot(key),
        edges: s.edges.map((e) => (set$.has(e.id) ? { ...e, style: { ...e.style, ...patch } } : e)),
      };
    }),

  setEdgeOrder: (ids, order, options) =>
    applyEdgeOrders(new Map(ids.map((id) => [id, order])), options?.coalesce ? `order:${ids.join(',')}` : undefined),

  setEdgeOrders: (orders) => applyEdgeOrders(orders),

  moveNode: (id, position) =>
    set((s) => {
      // coalesce a continuous drag of one node into a single history entry:
      // only snapshot when the move starts on a different node than last time
      const coalesce = lastMoveId === id && s.history.length > 0;
      const hist = coalesce ? null : snapshot();
      lastMoveId = id;
      const kids = childrenOf(s.nodes);
      if (kids.has(id)) {
        // a group's card sits on its contents: dragging it carries them along
        const from = groupOrigin(id, s.nodes, kids);
        if (!from) return s;
        const dx = position.x - from.x;
        const dy = position.y - from.y;
        const inside = new Set(descendants(id, kids));
        return {
          ...hist,
          nodes: s.nodes.map((n) =>
            inside.has(n.id) ? { ...n, position: { x: n.position.x + dx, y: n.position.y + dy } } : n,
          ),
        };
      }
      return {
        ...hist,
        nodes: s.nodes.map((n) => (n.id === id ? { ...n, position } : n)),
      };
    }),

  resizeNodes: (before, rects) =>
    set((s) => {
      if (s.nodes !== before || rects.size === 0) return s;
      const kids = childrenOf(s.nodes);
      const positions = new Map<string, DiagramNode['position']>();
      for (const [id, rect] of rects) {
        if (!kids.has(id)) {
          positions.set(id, { x: rect.x, y: rect.y });
          continue;
        }
        const origin = groupOrigin(id, s.nodes, kids);
        if (!origin) continue;
        const dx = rect.x - origin.x;
        const dy = rect.y - origin.y;
        if (!dx && !dy) continue;
        const inside = new Set(descendants(id, kids));
        for (const node of s.nodes) {
          if (inside.has(node.id))
            positions.set(node.id, { x: node.position.x + dx, y: node.position.y + dy });
        }
      }
      return {
        ...snapshot(),
        edges: clearResizedRoutes(s.edges, (id) => rects.has(id)),
        nodes: s.nodes.map((node) => {
          const rect = rects.get(node.id);
          const position = positions.get(node.id);
          if (rect)
            return {
              ...node,
              position: position ?? node.position,
              size: { width: rect.width, height: rect.height },
            };
          return position ? { ...node, position } : node;
        }),
      };
    }),

  growNode: (id, size) =>
    set((s) => {
      const node = s.nodes.find((n) => n.id === id);
      if (!node) return s;
      const width = Math.max(size.width ?? 0, node.size?.width ?? 0);
      const height = Math.max(size.height ?? 0, node.size?.height ?? 0);
      if (!width || !height) return s;
      if (node.size && width === node.size.width && height === node.size.height) return s;
      return { nodes: s.nodes.map((n) => (n.id === id ? { ...n, size: { width, height } } : n)),
        edges: clearResizedRoutes(s.edges, (end) => end === id) };
    }),

  removeNode: (id) =>
    set((s) => {
      // remove node, its descendants, and touching edges
      const toRemove = new Set<string>([id]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const n of s.nodes) {
          if (n.parentId && toRemove.has(n.parentId) && !toRemove.has(n.id)) {
            toRemove.add(n.id);
            changed = true;
          }
        }
      }
      return {
        ...snapshot(),
        nodes: s.nodes.filter((n) => !toRemove.has(n.id)),
        edges: s.edges.filter((e) => !toRemove.has(e.source) && !toRemove.has(e.target)),
      };
    }),

  connect: (source, target, sourceSide, targetSide) =>
    set((s) => {
      if (source === target) return s;
      const exists = s.edges.some((e) => e.source === source && e.target === target);
      if (exists) return s;
      return {
        ...snapshot(),
        edges: [
          ...s.edges,
          {
            id: nextId('e'),
            source,
            target,
            ...(sourceSide && { sourceSide }),
            ...(targetSide && { targetSide }),
          },
        ],
      };
    }),

  reconnectEdge: (id, { source, target, sourceSide, targetSide }) =>
    set((s) => {
      const edge = s.edges.find((e) => e.id === id);
      if (!edge || source === target) return s;
      if (s.edges.some((e) => e.id !== id && e.source === source && e.target === target)) return s;
      if (edge.source === source && edge.target === target && edge.sourceSide === sourceSide && edge.targetSide === targetSide) return s;
      const { route: _route, sourceSide: _s, targetSide: _t, ...rest } = edge;
      return {
        ...snapshot(),
        edges: s.edges.map((e) =>
          e.id === id ? { ...rest, source, target, ...(sourceSide && { sourceSide }), ...(targetSide && { targetSide }) } : e,
        ),
      };
    }),

  setEdgeSides: (id, sides) =>
    set((s) => {
      const edge = s.edges.find((e) => e.id === id);
      if (!edge) return s;
      const next = { ...edge };
      for (const key of ['sourceSide', 'targetSide'] as const) {
        const side = sides[key];
        if (side === undefined) continue;
        if (side === null) delete next[key];
        else next[key] = side;
      }
      if (next.sourceSide === edge.sourceSide && next.targetSide === edge.targetSide) return s;
      delete next.route;
      return { ...snapshot(), edges: s.edges.map((e) => (e.id === id ? next : e)) };
    }),

  updateEdgeLabel: (id, label) =>
    set((s) => ({
      ...snapshot(),
      edges: s.edges.map((e) => (e.id === id ? { ...e, label: label.trim() || undefined } : e)),
    })),

  removeEdge: (id) => set((s) => ({ ...snapshot(), edges: s.edges.filter((e) => e.id !== id) })),

  setCollapsed: (ids, collapsed, sizeOf = nodeSize) =>
    set((s) => {
      const target = new Set(ids);
      if (!s.nodes.some((n) => target.has(n.id) && n.collapsed !== collapsed)) return s;
      // the neighbours slide to fit the card or sheet, in the same undo step
      const nodes = foldWithRoom(s.nodes, ids, collapsed, sizeOf).map((n) =>
        target.has(n.id) && n.collapsed !== collapsed ? { ...n, collapsed } : n,
      );
      return { ...snapshot(), nodes };
    }),

  nestInto: (childId, groupId) =>
    set((s) => {
      if (childId === groupId) return s;
      return {
        ...snapshot(),
        nodes: s.nodes.map((n) => (n.id === childId ? { ...n, parentId: groupId } : n)),
      };
    }),

  groupNodes: (ids) => {
    const plan = groupPlan(get().nodes, ids);
    if (!plan) return null;
    const members = new Set(plan.members);
    if (plan.kind === 'join') {
      // a group is already selected: the rest move into it, no new card
      const into = plan.groupId;
      set((s) => ({
        ...snapshot(),
        nodes: s.nodes.map((n) => (members.has(n.id) ? { ...n, parentId: into } : n)),
        selectedNodeIds: [into],
        selectedEdgeIds: [],
      }));
      return into;
    }
    const id = nextNodeId(get().nodes);
    const nodesAfter = get().nodes.map((n) => (members.has(n.id) ? { ...n, parentId: id } : n));
    const group: DiagramNode = {
      id,
      label: '',
      shape: 'rect',
      parentId: plan.parentId,
      collapsed: false,
      // unused: a group's position is always derived from its contents
      position: groupOrigin(id, nodesAfter) ?? { x: 0, y: 0 },
    };
    set(() => ({
      ...snapshot(),
      nodes: [...nodesAfter, group],
      // the new group has nothing on screen to select: keep its members selected
      selectedNodeIds: plan.members,
      selectedEdgeIds: [],
    }));
    return id;
  },

  ungroupNodes: (ids) =>
    set((s) => {
    const id = ungroupTarget(s.nodes, ids);
    const group = s.nodes.find((node) => node.id === id);
    if (!group) return s;
    const members = s.nodes.filter((node) => node.parentId === id);
      const preserve = !!(
        group.label ||
        group.icon ||
        group.image ||
        group.style ||
        group.pageIds?.length ||
        group.deckIds?.length ||
        s.edges.some((edge) => edge.source === id || edge.target === id)
      );
    const position = groupOrigin(group.id, s.nodes) ?? group.position;
    return {
      ...snapshot(),
        nodes: s.nodes
          .filter((node) => preserve || node.id !== id)
          .map((node) => {
        if (node.id === id) return { ...node, position, collapsed: false };
        return node.parentId === id ? { ...node, parentId: group.parentId } : node;
      }),
      selectedNodeIds: members.map((node) => node.id),
      selectedEdgeIds: [],
    };
  }),

  autoLayout: (direction = 'TB') =>
    set((s) => {
      // only lay out what's on screen; folded contents travel with their card
      const { nodes, edges } = layoutShown(s.nodes, s.edges, direction);
      if (nodes === s.nodes && direction === s.direction) return s;
      return { ...snapshot(), nodes, edges, direction };
    }),

  applyLayout: (nodes, edges, direction, undoable) =>
    set(() => ({ ...(undoable ? snapshot() : {}), nodes, edges, direction })),

  loadMermaid: (src) => {
    const d = fromMermaid(src);
    set({ ...snapshot(), nodes: d.nodes, edges: d.edges, direction: mermaidDirection(src) });
  },

  syncMermaid: (src, opts) => {
    const result = parseMermaid(src);
    if (!result.ok) return result; // hold the last good canvas

    const { nodes: curNodes, edges: curEdges, direction: curDirection } = get();
    const merged = mergeDiagram(result.diagram, { nodes: curNodes, edges: curEdges });
    const direction = merged.direction ?? 'TB';

    // bail out when the merge changed nothing structural or textual, so moving
    // the caret or a no-op re-sync neither re-renders nor touches undo history
    if (direction === curDirection && unchanged(merged, { nodes: curNodes, edges: curEdges })) return { ok: true };

    // lay out only genuinely new nodes (absent from the current diagram), so
    // existing nodes keep the positions the merge preserved
    const curIds = new Set(curNodes.map((n) => n.id));
    const isNew = (n: DiagramNode) => !curIds.has(n.id);
    let laidOut = merged.nodes;
    let routed = merged.edges;
    if (opts?.tidy) {
      ({ nodes: laidOut, edges: routed } = layoutShown(merged.nodes, merged.edges, direction));
    } else if (merged.nodes.some(isNew)) {
      const positions = layout(merged.nodes, merged.edges, 'TB');
      laidOut = merged.nodes.map((n) =>
        isNew(n) && positions[n.id] ? { ...n, position: positions[n.id] } : n,
      );
    }

    // coalesce a run of live edits into one undo entry: snapshot only the
    // first edit of the run, then keep extending it until another mutation
    // (drag, delete, style, undo) ends the run via snapshot()/styleSnapshot()
    const coalesce = !opts?.tidy && syncing && get().history.length > 0;
    const hist = coalesce ? null : snapshot();
    syncing = true;

    set({ ...hist, nodes: laidOut, edges: routed, direction });
    return { ok: true };
  },

  exportMermaid: () => toMermaid({ nodes: get().nodes, edges: get().edges, ...dirField(get().direction) }),

  applyRemote: (incoming) => {
    const d = normalizeDiagram(incoming);
    set((s) => {
      const pages = mergePages(s.pages, d.pages ?? []);
      const decks = mergePages(s.decks, d.decks ?? []);
      const remoteFolders = d.wikiFolders ?? [];
      const wikiFolders =
        JSON.stringify(s.wikiFolders) === JSON.stringify(remoteFolders) ? s.wikiFolders : remoteFolders;
      if (d.diagrams) {
        const entity = d.diagrams.find((item) => item.id === s.activeDiagramId);
        const flow =
          entity?.kind === 'flowchart' ? entity : d.diagrams.find((item) => item.kind === 'flowchart');
        const sequence =
          entity?.kind === 'sequence' ? entity : d.diagrams.find((item) => item.kind === 'sequence');
        return {
          diagrams: d.diagrams,
          activeDiagramId: entity?.id ?? null,
          nodes: flow?.nodes ?? [],
          edges: flow?.edges ?? [],
          direction: flow?.direction ?? 'TB',
          sequence: sequence?.source,
          sequenceStyles: sequence?.styles ?? {},
          pages,
          decks,
          wikiFolders,
          history: [],
          sequenceHistory: [],
        };
      }
      const sequenceState = d.sequence === s.sequence ? {} : { sequence: d.sequence, sequenceHistory: [] };
      const same =
        JSON.stringify([s.nodes, s.edges, s.direction]) === JSON.stringify([d.nodes, d.edges, d.direction ?? 'TB']);
      if (
        same &&
        d.sequence === s.sequence &&
        pages === s.pages &&
        decks === s.decks &&
        wikiFolders === s.wikiFolders
      )
        return s;
      return {
        ...sequenceState,
        ...(same ? {} : { nodes: d.nodes, edges: d.edges, direction: d.direction ?? 'TB' }),
        pages,
        decks,
        wikiFolders,
      };
    });
  },

  // Loading a whole new document (startup restore, file import, clear) starts
  // a fresh editing session — reset undo history rather than making it undoable.
  load: (incoming) => {
    const d = normalizeDiagram(incoming);
    lastMoveId = null;
    lastStyleKey = null;
    set({
      diagrams: d.diagrams,
      activeDiagramId: null,
      history: [],
      sequenceHistory: [],
      sequence: d.sequence,
      sequenceStyles: d.diagrams?.find((item) => item.kind === 'sequence')?.styles ?? {},
      nodes: d.nodes,
      edges: d.edges,
      direction: d.direction ?? 'TB',
      pages: d.pages ?? [],
      decks: d.decks ?? [],
      wikiFolders: d.wikiFolders ?? [],
      selectedNodeIds: [],
      selectedEdgeIds: [],
    });
  },
  };
});

/** The node or sequence participant an owner id names, as it stands now. */
export function linkOwner(id: string, s: State = useDiagram.getState()): LinkOwner | undefined {
  return findOwner(id, s.nodes, diagramEntities(workspaceDiagram(s)));
}

/** The pages or decks an owner links to, cheap enough for a per-button selector. */
export function ownerLinks(s: State, id: string, key: LinkKey): string[] | undefined {
  const participant = parseParticipantOwner(id);
  if (!participant) return s.nodes.find((n) => n.id === id)?.[key];
  const entity = s.diagrams?.find((e) => e.id === participant.diagramId);
  return entity?.kind === 'sequence' ? entity.links?.[participant.actor]?.[key] : undefined;
}

/** The node or sequence participant `id` names, live. */
export function useLinkOwner(id: string | null | undefined): LinkOwner | undefined {
  const nodes = useDiagram((s) => s.nodes);
  const diagrams = useDiagram((s) => s.diagrams);
  const sequence = useDiagram((s) => s.sequence);
  return useMemo(
    () => (id ? linkOwner(id) : undefined),
    // linkOwner reads these through the store
    [id, nodes, diagrams, sequence],
  );
}

/** Everything a `[[link]]` can name in the workspace right now. */
export function workspaceReferences(): Reference[] {
  const s = useDiagram.getState();
  return references({ nodes: s.nodes, pages: s.pages, decks: s.decks, diagrams: diagramEntities(workspaceDiagram(s)) });
}

/** The RefCard key for a link target, resolved against the live workspace; null for a page yet to be created. */
export function linkRefKey(target: string): string | null {
  const s = useDiagram.getState();
  const r = resolveLink(target, s.nodes, s.pages, { decks: s.decks, diagrams: diagramEntities(workspaceDiagram(s)) });
  if (r.kind === 'page') return `page:${r.page.id}`;
  if (r.kind === 'deck') return `deck:${r.deck.id}`;
  if (r.kind === 'diagram') return `diagram:${r.entity.id}`;
  if (r.kind === 'node') return `node:${r.node.id}`;
  return /^(deck|diagram):\S/.test(target.trim()) ? `missing:${target.trim()}` : null;
}

/** Every diagram on the canvas, live: the open one carries the store's current content. */
export function useEntities(): DiagramEntity[] {
  const diagrams = useDiagram((s) => s.diagrams);
  const nodes = useDiagram((s) => s.nodes);
  const edges = useDiagram((s) => s.edges);
  const sequence = useDiagram((s) => s.sequence);
  const active = useDiagram((s) => s.activeDiagramId);
  return useMemo(
    () => diagramEntities(workspaceDiagram({ ...useDiagram.getState(), diagrams, nodes, edges, sequence, activeDiagramId: active } as State)),
    [diagrams, nodes, edges, sequence, active],
  );
}

export function workspaceDiagram(state: Diagram = useDiagram.getState()): Diagram {
  const { nodes, edges, pages, decks, wikiFolders } = state;
  const base: Diagram = {
    nodes,
    edges,
    ...dirField(state.direction),
    pages,
    decks,
    ...(state.sequence !== undefined && { sequence: state.sequence }),
    ...(wikiFolders?.length && { wikiFolders }),
  };
  const sequenceStyles = 'sequenceStyles' in state ? (state.sequenceStyles as SequenceStyles) : undefined;
  if (!state.diagrams) {
    // Older documents keep only the source; styles need the sequence entity to live on.
    if (!sequenceStyles || !Object.keys(sequenceStyles).length) return base;
    return projectDiagrams(
      base,
      diagramEntities(base).map((entity) => (entity.kind === 'sequence' ? { ...entity, styles: sequenceStyles } : entity)),
    );
  }
  const active = 'activeDiagramId' in state ? state.activeDiagramId : null;
  const diagrams = state.diagrams.map((entity) => {
    if (entity.id !== active) return entity;
    if (entity.kind === 'flowchart') {
      const { direction: was, ...rest } = entity;
      void was;
      return { ...rest, nodes, edges, ...dirField(state.direction) };
    }
    // The store keeps the open sequence's styles beside its source.
    const styles = sequenceStyles ?? entity.styles;
    const { styles: previous, ...rest } = entity;
    void previous;
    return {
      ...rest,
      source: state.sequence ?? 'sequenceDiagram',
      ...(styles && Object.keys(styles).length > 0 && { styles }),
    };
  });
  return projectDiagrams(base, diagrams);
}

const structuralNodes = structural<DiagramNode>();

/** The nodes, for readers that ignore position: unchanged while nodes only move. */
export const useStructure = () => useDiagram((s) => structuralNodes(s.nodes));
