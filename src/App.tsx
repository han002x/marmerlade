import { createPortal } from 'react-dom';
import type { EditorSlots } from './diagrams/editorSlots';
import DiagramBoard from './diagrams/DiagramBoard';
import { embeddedFitOptions, useFrameBounds, useFrameViewport } from './diagrams/frameViewport';
import { staggerLabels, useFlowSizes } from './diagrams/flowGeometry';
import { ToolButton } from './components/ToolButton';
import { ExportMenu, type ExportFormat } from './components/ExportMenu';
import { Activity, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  ConnectionMode,
  MiniMap,
  NodeToolbar,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useStoreApi,
  useStore,
  useUpdateNodeInternals,
  type Connection,
  type Edge,
  type EdgeChange,
  type EdgeTypes,
  type Node,
  type NodeChange,
  type NodeTypes,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import { splitEdgeFor, useDiagram } from './store';
import { reuse } from './stable';
import { DiagramNode, NodeImg, type NodeData } from './components/DiagramNode';
import { GhostNode, type GhostData } from './components/GhostNode';
import { SheetNode, type SheetData } from './components/SheetNode';
import { NodeTransforms, type ResizePreview } from './components/NodeTransforms';
import { boundsOf, snapMove, type Guide } from './canvasTransform';
import {
  childrenOf,
  translateGraph,
  descendants,
  type Rect,
  groupOrigin,
  groupPlan,
  ungroupTarget,
  isOpenGroup,
  nextFoldLevel,
  nextUnfoldLevel,
  sheets,
  visibleGraph,
} from './fold';
import { setFoldSizes, settleFoldMotion, useFoldMotion } from './foldMotion';
import { GHOST_SIZE, IMAGE_LABEL_SPACE, sizeFor } from './layout';
import { DiagramEdge } from './components/DiagramEdge';
import { JoinPreview } from './components/JoinPreview';
import { MermaidPanel } from './components/MermaidPanel';
import { StylePanel } from './components/StylePanel';
import ProductNav from './components/ProductNav';
import { Icon } from './components/Icon';
import { Welcome, WELCOME_EVENT, FIRST_RUN_FIT, isFirstRun } from './components/Welcome';
import { ShapePicker, type Placement } from './components/ShapePicker';
import { ImagePicker } from './components/ImagePicker';
import { CatalogIcon, ShapeOutline } from './components/ShapeOutline';
import { useTheme, activeAppearance } from './theme';
import { foldedAncestors, pageOf } from './pages.ts';
import { deckHref, openDocs, parseRoute, useHash } from './route';
import { showDeck, showPage, useDock } from './dock';
import { isTyping, useHotkeys } from './useHotkeys';
import { copyNodes, imagesFromClipboard, nodesFromClipboard, snapshotClipboard } from './clipboard';
import { importFile, saveForNavigation } from './persist';
import { tidyAsPreview } from './tidy';
import { captureFlowGif, captureImage, download, exportImage } from './gif';
import { gifFileName } from './gifMath';
import { FLOW_LEAD, flowCycle, flowSchedule, flowSeconds } from './flow';
import { clock, seek, usePlayer } from './flowPlayer';
import { FlowControls } from './components/FlowControls';
import { FlowOrderEditContext } from './flowOrderEdit';
import type { DiagramEdge as DEdge, DiagramNode as DNode, Side } from './types';
import { autoSides } from './edgePath';
import { hasOutline, shapeDef } from './shapes';
import { installRenderBridge } from './renderBridge';
import './App.css';

const GHOST_ID = '__mf_ghost__';
const nodeTypes: NodeTypes = { diagram: DiagramNode, ghost: GhostNode, sheet: SheetNode };

const SHEET_PREFIX = '__sheet__';

const edgeTypes: EdgeTypes = { diagram: DiagramEdge };

/** half the rendered size of a freshly placed node (see `.mf-place-ghost`) */
function placeHalf({ shape, icon, image }: Placement): { x: number; y: number } {
  if (image) {
    const { width, height } = sizeFor(shape, undefined, image);
    return { x: width / 2, y: (height - IMAGE_LABEL_SPACE) / 2 + 8 };
  }
  if (icon) return shape === 'circle' ? { x: 45, y: 45 } : { x: 48, y: 42 };
  const side = shapeDef(shape).square;
  return side ? { x: side / 2, y: side / 2 } : { x: 60, y: 24 };
}

function openAppearancePanel() {
  useDock.setState({ open: true, view: 'appearance' });
  requestAnimationFrame(() => document.getElementById('mf-tab-appearance')?.focus());
}

function Canvas({ onTogglePanel, exporting, setExporting, welcome, slots }: {
  slots?: EditorSlots;
  onTogglePanel: () => void;
  exporting: ExportFormat | null;
  setExporting: (format: ExportFormat | null) => void;
  welcome: boolean;
}) {
  const storedNodes = useDiagram((s) => s.nodes);
  const storedEdges = useDiagram((s) => s.edges);
  const [dragGraph, setDragGraph] = useState<ReturnType<typeof translateGraph> | null>(null);
  const nodes = dragGraph?.nodes ?? storedNodes;
  const edges = dragGraph?.edges ?? storedEdges;
  const addNode = useDiagram((s) => s.addNode);
  const moveNodes = useDiagram((s) => s.moveNodes);
  const removeNode = useDiagram((s) => s.removeNode);
  const removeEdge = useDiagram((s) => s.removeEdge);
  const connect = useDiagram((s) => s.connect);
  const reconnectEdge = useDiagram((s) => s.reconnectEdge);
  const direction = useDiagram((s) => s.direction);
  const isGroup = useDiagram((s) => s.isGroup);
  const hiddenNodeIds = useDiagram((s) => s.hiddenNodeIds);
  const insertion = useDiagram((s) => s.insertion);
  const undo = useDiagram((s) => s.undo);
  const { fitView, screenToFlowPosition, getZoom, setViewport } = useReactFlow();
  const frameBounds = useFrameBounds(Boolean(slots && !slots.frame.camera.current));
  const frameViewport = useFrameViewport(slots?.frame, frameBounds, storedNodes.length === 0);
  const saveView = slots?.saveView;
  const embedded = Boolean(slots);
  const canvasRef = useRef<HTMLDivElement>(null);
  const flowStore = useStoreApi();
  const selectionRect = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
  const selectingBox = useRef(false);
  useEffect(() => flowStore.subscribe((state) => {
    if (state.userSelectionRect) selectionRect.current = state.userSelectionRect;
  }), [flowStore]);
  // Keep the canvas centered on the same point as the dock opens, resizes, or closes.
  useEffect(() => {
    if (embedded) return;
    return flowStore.subscribe((state, previous) => {
      if (state.width === previous.width && state.height === previous.height) return;
      if (!previous.width || !previous.height || !state.width || !state.height) return;
      const [x, y, zoom] = state.transform;
      void setViewport({
        x: x + (state.width - previous.width) / 2,
        y: y + (state.height - previous.height) / 2,
        zoom,
      });
    });
  }, [flowStore, setViewport, embedded]);
  useEffect(() => installRenderBridge(async () => {
    await document.fonts.ready;
    if (!useDiagram.getState().nodes.length) return;
    let previous = '';
    let stable = 0;
    for (let frame = 0; frame < 120 && stable < 3; frame++) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      const current = Array.from(document.querySelectorAll('.react-flow__node'), node => {
        const rect = node.getBoundingClientRect();
        return `${rect.x},${rect.y},${rect.width},${rect.height}`;
      }).join('|');
      stable = current === previous ? stable + 1 : 0;
      previous = current;
    }
    await fitView({ padding: 0.25, duration: 0 });
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  }), [fitView]);
  const theme = useTheme();
  const selected = useDiagram((s) => s.selectedNodeIds);
  const selectedEdges = useDiagram((s) => s.selectedEdgeIds);
  const single = selected.length === 1 && !selectedEdges.length ? nodes.find((n) => n.id === selected[0]) : undefined;
  const linkedDeck = useDiagram((s) => pageOf(single, s.decks, 'deckIds'));
  const setSelection = useDiagram((s) => s.setSelection);
  const groupNodes = useDiagram((s) => s.groupNodes);
  const ungroupNodes = useDiagram((s) => s.ungroupNodes);
  const fileInput = useRef<HTMLInputElement>(null);

  // a new user's demo diagram is framed below the first-run notes
  useEffect(() => {
    if (!welcome) return;
    const t = window.setTimeout(() => fitView(FIRST_RUN_FIT), 80);
    return () => window.clearTimeout(t);
  }, [welcome, fitView]);

  /** shape awaiting placement, and the live cursor position for its preview */
  const [pending, setPending] = useState<Placement | null>(null);
  /** the shape + icon library popover */
  const [pickerOpen, setPickerOpen] = useState(false);
  const [iconsOpen, setIconsOpen] = useState(false);
  /** the image (URL / upload / clipboard) popover */
  const [imageOpen, setImageOpen] = useState(false);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  /** last pointer position over the canvas: where pasted nodes land */
  const pointer = useRef<{ x: number; y: number } | null>(null);
  /** a short-lived message, e.g. why a paste was refused */
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<number | undefined>(undefined);
  const flash = useCallback((msg: string) => {
    window.clearTimeout(noticeTimer.current);
    setNotice(msg);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 3500);
  }, []);

  /** the overflow (3-dot) menu: open state and its anchor for click-outside */
  const [menuOpen, setMenuOpen] = useState(false);
  const [flowDraft, setFlowDraft] = useState<ReadonlyMap<string, number | undefined> | null>(null);
  const flowOrdering = flowDraft !== null;
  const cancelFlowOrder = useCallback(() => setFlowDraft(null), []);
  const changeFlowOrder = useCallback((id: string, order: number | undefined) => {
    setFlowDraft((draft) => draft && new Map(draft).set(id, order));
  }, []);
  const flowOrderEditor = useMemo(() => ({ change: changeFlowOrder, cancel: cancelFlowOrder }), [changeFlowOrder, cancelFlowOrder]);
  const applyFlowOrder = () => {
    if (flowDraft) useDiagram.getState().setEdgeOrders(flowDraft);
    cancelFlowOrder();
  };
  const menuRef = useRef<HTMLDivElement>(null);
  const canvasWidth = useStore((state) => state.width);
  const canvasHeight = useStore((state) => state.height);
  const compactToolbar = canvasWidth < 600;

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (e.target instanceof globalThis.Node && !menuRef.current?.contains(e.target)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        menuRef.current?.querySelector('button')?.focus();
        setMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const onPickFile = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = ''; // allow re-importing the same file
      if (!file) return;
      try {
        await importFile(file);
        window.requestAnimationFrame(() => fitView({ padding: 0.2, duration: 300 }));
      } catch {
        // ignore malformed files; a real validation UI can come later
      }
    },
    [fitView],
  );

  const tidy = useCallback(
    (direction: 'TB' | 'LR') => {
      // lay out as the preview draws it, then frame the result once it commits
      void tidyAsPreview(direction).then(() =>
        window.requestAnimationFrame(() => void fitView({ padding: 0.2, duration: 300 }).then(() => saveView?.())),
      );
    },
    [fitView, saveView],
  );

  // Export an animated GIF of the whole diagram: frame it, drop the live
  // selection so no outline bleeds into the capture, then record the viewport.
  const saveExport = useCallback(async (format: ExportFormat, exportWidth: number) => {
    if (exporting) return;
    const el = canvasRef.current;
    if (!el) return;
    cancelFlowOrder();
    setExporting(format);
    if (format === 'pptx') {
      try {
        const { nodes: ns, edges: es, direction: dir } = useDiagram.getState();
        const { exportDiagramPptx } = await import('./pptx/export.ts');
        await exportDiagramPptx(ns, es, dir);
      } catch (error) {
        flash(`Couldn't export PowerPoint: ${error instanceof Error ? error.message : 'Unknown error'}`);
      } finally {
        setExporting(null);
      }
      return;
    }
    try {
      setSelection([], []);
      settleFoldMotion();
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      await fitView({ padding: 0.2, duration: 0 });
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      if (format === 'pdf') {
        const { exportDiagramPdf } = await import('./export/pictures');
        const png = await captureImage(el, exportWidth);
        const rect = el.getBoundingClientRect();
        await exportDiagramPdf(png, rect.width, rect.height);
        return;
      }
      if (format === 'png') {
        await exportImage(el, exportWidth);
        return;
      }
      // a sequence that is playing or stepped into is recorded as one loop,
      // each frame taken at a fixed clock reading
      const { steps, speed, playing: wasPlaying, lit: wasLit } = usePlayer.getState();
      const recordFlow = steps > 0 && (wasPlaying || wasLit);
      const was = clock();
      if (recordFlow) usePlayer.getState().pause();
      const loop = recordFlow ? flowSeconds(steps, speed) : 0;
      try {
        download(await captureFlowGif(
          el,
          loop,
          recordFlow ? (t) => seek(-FLOW_LEAD + (((t / loop) % 1) * flowCycle(steps))) : undefined,
          { maxWidth: exportWidth, upscale: true },
        ), gifFileName());
      } finally {
        if (recordFlow) {
          if (wasPlaying) usePlayer.getState().toggle();
          seek(was);
        }
      }
    } catch (error) {
      flash(`Couldn't export ${format.toUpperCase()}: ${error instanceof Error ? error.message : 'Unknown error'}`);
    } finally {
      setExporting(null);
    }
  }, [exporting, fitView, setSelection, flash, setExporting, cancelFlowOrder]);

  const hidden = useMemo(() => hiddenNodeIds(), [hiddenNodeIds, nodes]);
  // not drawn as a node: folded away, or an unfolded group (just a sheet)
  const offscreen = useMemo(() => {
    const kids = childrenOf(nodes);
    const out = new Set(hidden);
    for (const n of nodes) if (isOpenGroup(n, kids)) out.add(n.id);
    return out;
  }, [nodes, hidden]);

  // the edges on screen: those into a folded card crease onto the card instead
  // of vanishing, and ones on an unfolded group land on its sheet, as in Mermaid
  const shown = useMemo(() => {
    const ordered = flowDraft ? edges.map((e) => flowDraft.has(e.id) ? { ...e, order: flowDraft.get(e.id) } : e) : edges;
    const graph = visibleGraph(nodes, ordered);
    const endOf = (id: string) => (offscreen.has(id) ? SHEET_PREFIX + id : id);
    const placed = graph.placed.map((e) => ({ ...e, source: endOf(e.source), target: endOf(e.target) }));
    const folded = graph.folded.map((e) => ({ ...e, source: endOf(e.source), target: endOf(e.target) }));
    return { direct: graph.direct, placed, folded, endOf };
  }, [nodes, edges, offscreen, flowDraft]);

  // the order the sequenced flow travels them
  const flow = useMemo(
    () => flowSchedule([...shown.placed, ...shown.folded]),
    [shown],
  );
  const flowOrderAvailable = [...shown.placed, ...shown.folded].some((edge) => edge.style?.arrowheads && edge.style.arrowheads !== 'none');
  // fold choreography: nodes mid-fold are drawn on the card they fold into
  const foldPhase = useFoldMotion((s) => s.phase);
  const foldAnchor = useFoldMotion((s) => s.anchor);
  const fold = useFoldMotion((s) => s.fold);
  const unfold = useFoldMotion((s) => s.unfold);
  const updateNodeInternals = useUpdateNodeInternals();
  const foldMeasurements = useRef(new Set<string>());
  useEffect(() => {
    if (foldPhase) {
      for (const id of [...foldAnchor.keys(), ...foldAnchor.values()]) {
        foldMeasurements.current.add(id);
        foldMeasurements.current.add(SHEET_PREFIX + id);
      }
    } else if (foldMeasurements.current.size) {
      updateNodeInternals([...foldMeasurements.current]);
      foldMeasurements.current.clear();
    }
  }, [foldPhase, foldAnchor, updateNodeInternals]);
  const [resizePreview, setResizePreview] = useState<ResizePreview | null>(null);
  const importFit = slots?.importFit;
  const lastImport = useRef(importFit);
  useEffect(() => {
    if (lastImport.current === importFit) return;
    lastImport.current = importFit;
    if (!slots || !importFit) return;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        void fitView(embeddedFitOptions(slots.frame.workspaceZoom)).then(() => saveView?.());
      });
    });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
  }, [importFit, fitView, saveView, slots?.frame.workspaceZoom]);
  const commitResize = useCallback((rects: ResizePreview['rects']) => {
    useDiagram.getState().resizeNodes(storedNodes, rects);
    if (rects.size) saveView?.();
  }, [storedNodes, saveView]);
  const [moveGuides, setMoveGuides] = useState<Guide[] | null>(null);
  const dragGesture = useRef<{ before: DNode[]; rects: Map<string, Rect> } | null>(null);

  const { measured, sizeOf } = useFlowSizes();
  useEffect(() => setFoldSizes(sizeOf), [sizeOf]);

  const positionOf = useMemo(() => {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const kids = childrenOf(nodes);
    // a group's card (shown once folded) sits at the top-left of its contents
    const groupPos = new Map<string, { x: number; y: number }>();
    for (const n of nodes) {
      const o = kids.has(n.id) ? groupOrigin(n.id, nodes, kids) : null;
      if (o) groupPos.set(n.id, o);
    }
    const base = (n: DNode) => groupPos.get(n.id) ?? n.position;
    return (n: DNode) => {
      const into = foldPhase && foldPhase !== 'unfolding' ? foldAnchor.get(n.id) : undefined;
      const card = into ? byId.get(into) : undefined;
      if (!card) return base(n);
      // center the node on the card it is tucked under
      const a = sizeOf(card);
      const b = sizeOf(n);
      const at = base(card);
      return {
        x: at.x + (a.width - b.width) / 2,
        y: at.y + (a.height - b.height) / 2,
      };
    };
  }, [nodes, foldPhase, foldAnchor, sizeOf]);

  const nodeRects = useMemo(() => new Map(nodes.filter((n) => !offscreen.has(n.id))
    .map((n) => [n.id, { ...positionOf(n), ...sizeOf(n) }])), [nodes, offscreen, positionOf, sizeOf]);
  const transformIds = useMemo(() => {
    const kids = childrenOf(nodes);
    const result = new Set<string>();
    for (const id of selected) {
      if (nodeRects.has(id)) result.add(id);
      else for (const child of descendants(id, kids)) if (nodeRects.has(child)) result.add(child);
    }
    return [...result];
  }, [selected, nodes, nodeRects]);
  const previewRects = resizePreview?.rects;

  const nodeCache = useRef(new Map<string, Node<NodeData>>());
  const sheetCache = useRef(new Map<string, Node<SheetData>>());
  const edgeCache = useRef(new Map<string, Edge>());
  const rfNodes: Node<NodeData>[] = useMemo(() => {
    const motionClass =
      foldPhase === 'folding' ? 'mf-folding' : foldPhase === 'unfold-start' ? 'mf-unfold-start' : 'mf-unfolding';
    const cards = new Set(foldAnchor.values());
    // selection is owned by the store: passing it down keeps React Flow in step
    // when code selects a node (e.g. one just inserted), so a pane click still
    // deselects it
    const sel = new Set(selected);
    const list = nodes.filter((n) => !offscreen.has(n.id)).map((n) => {
      const preview = previewRects?.get(n.id);
      const size = preview ? { width: preview.width, height: preview.height } : n.size;
      return {
        id: n.id,
        selected: sel.has(n.id),
        type: 'diagram',
        position: preview ? { x: preview.x, y: preview.y } : positionOf(n),
        ...size,
        measured: size ?? measured.get(n.id),
        className: foldAnchor.has(n.id)
          ? motionClass
          : foldPhase && cards.has(n.id)
            ? 'mf-fold-card'
            : undefined,
        data: {
          label: n.label,
          shape: n.shape,
          icon: n.icon,
          image: n.image,
          isGroup: isGroup(n.id),
          collapsed: n.collapsed,
          style: n.style,
          sized: !!size,
          flowAt: flow.nodeAt.get(n.id),
        },
      };
    });
    return reuse(nodeCache.current, list);
  }, [nodes, offscreen, isGroup, positionOf, foldPhase, foldAnchor, selected, flow, previewRects, measured]);

  // a sheet of paper behind every unfolded group, under edges and nodes
  const sheetNodes: Node<SheetData>[] = useMemo(() => {
    const moving = new Set([...foldAnchor.keys(), ...foldAnchor.values()]);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const list = sheets(nodes, hidden, (n) => previewRects?.get(n.id) ?? positionOf(n),
      (n) => previewRects?.get(n.id) ?? sizeOf(n)).map((sh) => ({
      id: SHEET_PREFIX + sh.groupId,
      type: 'sheet',
      position: { x: sh.rect.x, y: sh.rect.y },
      width: sh.rect.width,
      height: sh.rect.height,
      // without `measured`, React Flow drops the sheet's handle bounds on every
      // rebuild, and a node without them counts as inside any selection box
      measured: { width: sh.rect.width, height: sh.rect.height },
      zIndex: sh.depth - nodes.length - 1,
      draggable: true,
      selected: selected.includes(sh.groupId),
      selectable: true,
      focusable: false,
      deletable: false,
      className: foldPhase && moving.has(sh.groupId) ? `mf-sheet-${foldPhase}` : undefined,
      data: {
        groupId: sh.groupId,
        width: sh.rect.width,
        height: sh.rect.height,
        depth: sh.depth,
        // a group has no card while unfolded, so its sheet carries the title
        title: byId.get(sh.groupId)?.label ?? '',
      },
    }));
    return reuse(sheetCache.current, list);
  }, [nodes, hidden, positionOf, sizeOf, foldPhase, foldAnchor, previewRects, selected]);

  // folding a group hides its subtree: drop it from the selection so a later
  // delete never removes something the user can no longer see
  useEffect(() => {
    const { selectedNodeIds, selectedEdgeIds } = useDiagram.getState();
    const kept = selectedNodeIds.filter((id) => !hidden.has(id));
    if (kept.length !== selectedNodeIds.length) setSelection(kept, selectedEdgeIds);
  }, [hidden, setSelection]);

  // A non-interactive ghost node mirrors the Mermaid editor's insertion gap.
  // It sits midway between the nodes declared just above and just below the
  // gap; at either end of the document it sits beyond the single neighbour.
  // It is then nudged off any visible node so it never hides one.
  const ghostNode: Node<GhostData> | null = useMemo(() => {
    if (!insertion) return null;
    const visible = nodes.filter((n) => !offscreen.has(n.id));
    const find = (id: string | null) => (id == null ? undefined : visible.find((n) => n.id === id));
    const prev = find(insertion.afterNodeId);
    const next = find(insertion.beforeNodeId);

    const g = GHOST_SIZE;
    const GAP = 40;
    const rect = (n: DNode) => ({ ...positionOf(n), ...sizeOf(n) });
    const center = (n: DNode) => {
      const r = rect(n);
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    };

    let c: { x: number; y: number };
    if (prev && next) {
      const a = center(prev);
      const b = center(next);
      c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    } else if (prev) {
      const r = rect(prev);
      c = { x: r.x + r.width / 2, y: r.y + r.height + GAP + g.height / 2 };
    } else if (next) {
      const r = rect(next);
      c = { x: r.x + r.width / 2, y: r.y - GAP - g.height / 2 };
    } else {
      c = { x: 40 + g.width / 2, y: 40 + g.height / 2 };
    }
    let pos = { x: c.x - g.width / 2, y: c.y - g.height / 2 };

    // step downward until the ghost clears every visible node (sheets are
    // separate nodes, so the ghost may still sit on a group's sheet)
    const solid = visible.map(rect);
    const PAD = 12;
    const hits = (p: { x: number; y: number }) =>
      solid.some(
        (r) =>
          p.x < r.x + r.width + PAD &&
          p.x + g.width + PAD > r.x &&
          p.y < r.y + r.height + PAD &&
          p.y + g.height + PAD > r.y,
      );
    for (let i = 0; i < 24 && hits(pos); i++) pos = { x: pos.x, y: pos.y + g.height / 2 };

    return {
      id: GHOST_ID,
      type: 'ghost',
      position: pos,
      // paint above nodes and edge labels so the preview is never covered
      zIndex: 1000,
      draggable: false,
      selectable: false,
      focusable: false,
      deletable: false,
      data: { shape: 'rect' },
    };
  }, [insertion, nodes, offscreen, positionOf, sizeOf]);

  // share where the ghost is drawn so clicking the editor gap commits a node
  // at exactly the previewed spot
  const setGhostAt = useDiagram((s) => s.setGhostAt);
  useEffect(() => setGhostAt(ghostNode ? ghostNode.position : null), [ghostNode, setGhostAt]);

  const rfNodesWithGhost = useMemo(
    () => [
      ...(sheetNodes as Node[]),
      ...(rfNodes as Node[]),
      ...(ghostNode ? [ghostNode as Node] : []),
    ],
    [sheetNodes, rfNodes, ghostNode],
  );

  const rfEdges: Edge[] = useMemo(() => {
    const selEdge = new Set(selectedEdges);
    const { direct, placed, folded, endOf } = shown;
    // an end with no side pinned faces the other end, so a moved node or an
    // LR flow is joined by the sides that point at each other
    const rects = new Map(rfNodesWithGhost.map((n) => {
      const size = n.measured ?? n;
      return [n.id, { ...n.position, width: size.width ?? GHOST_SIZE.width, height: size.height ?? GHOST_SIZE.height }];
    }));
    const sidesOf = (source: string, target: string, pinned: { sourceSide?: Side; targetSide?: Side } = {}) => {
      const a = rects.get(source);
      const b = rects.get(target);
      const [from, to] = a && b ? autoSides(a, b, direction) : ['bottom', 'top'];
      return { sourceHandle: pinned.sourceSide ?? from, targetHandle: pinned.targetSide ?? to };
    };
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const still = (id: string, at: { x: number; y: number }) => {
      const n = byId.get(id);
      return !!n && Math.abs(n.position.x - at.x) < 0.5 && Math.abs(n.position.y - at.y) < 0.5;
    };
    const nodeName = (id: string) => {
      const nodeId = id.startsWith(SHEET_PREFIX) ? id.slice(SHEET_PREFIX.length) : id;
      return byId.get(nodeId)?.label || nodeId;
    };
    // Tidy's route, while it still fits: the user has not picked sides and
    // neither end has moved since (an end drawn on a sheet is never found)
    const routeOf = (e: DEdge) =>
      e.route && !e.sourceSide && !e.targetSide && !previewRects?.has(e.source) && !previewRects?.has(e.target)
        && still(e.source, e.route.from) && still(e.target, e.route.to)
        ? e.route
        : undefined;
    // while previewing an insertion that splits A → B, draw A → ghost → B as
    // dashed preview legs in place of the edge it would replace
    const split = ghostNode ? splitEdgeFor(edges, insertion) : undefined;
    const splitting = split && direct.some((e) => e.id === split.id) ? split : undefined;
    const previewLegs: Edge[] = splitting
      ? [
          { source: splitting.source, target: GHOST_ID },
          { source: GHOST_ID, target: splitting.target },
        ].map((leg, i) => ({
          id: `__mf_ghost_edge_${i}__`,
          type: 'diagram',
          zIndex: 0,
          source: endOf(leg.source),
          target: endOf(leg.target),
          ...sidesOf(endOf(leg.source), endOf(leg.target)),
          className: 'mf-ghost-edge',
          selectable: false,
          focusable: false,
          deletable: false,
          data: { style: splitting.style, preview: true },
        }))
      : [];
    const renderedEdges: Edge[] = [
      ...previewLegs,
      // the split edge stays mounted (faded) so its label and insert button
      // keep the pointer, otherwise the preview would end the hover it came from
      ...placed.map((e) => {
        const route = routeOf(e);
        const isSelected = selEdge.has(e.id);
        return {
          id: e.id,
          className: [
            e.id === splitting?.id && 'mf-edge-splitting',
            e.sourceSide && 'mf-pin-source',
            e.targetSide && 'mf-pin-target',
          ].filter(Boolean).join(' ') || undefined,
          type: 'diagram',
          selected: isSelected,
          reconnectable: isSelected,
          zIndex: isSelected ? 1 : 0,
          source: e.source,
          target: e.target,
          ...(route
            ? { sourceHandle: route.sourceSide, targetHandle: route.targetSide }
            : sidesOf(e.source, e.target, e)),
          label: e.label,
          animated: false,
          data: { style: e.style, flowStep: flow.edgeStep.get(e.id), flowDirection: flow.edgeDirection.get(e.id), points: route?.points, labelAt: route?.label,
            flowOrdering, flowOrder: e.order, flowBadgeStep: e.style?.arrowheads && e.style.arrowheads !== 'none' ? (flow.edgeStep.get(e.id) ?? -1) + 1 : undefined,
            flowName: flowOrdering ? `${nodeName(e.source)} to ${nodeName(e.target)}` : undefined },
        };
      }),
      ...folded.map((f) => ({
        id: f.id,
        type: 'diagram',
        zIndex: 0,
        source: f.source,
        target: f.target,
        ...sidesOf(f.source, f.target),
        label: f.label,
        selectable: false,
        focusable: false,
        deletable: false,
        data: { folded: true, count: f.count, style: f.style, flowStep: flow.edgeStep.get(f.id), flowDirection: flow.edgeDirection.get(f.id),
          flowOrdering, flowBadgeStep: f.style?.arrowheads && f.style.arrowheads !== 'none' ? (flow.edgeStep.get(f.id) ?? -1) + 1 : undefined,
          flowName: flowOrdering ? `${nodeName(f.source)} to ${nodeName(f.target)}` : undefined },
      })),
    ];
    staggerLabels(renderedEdges, flowOrdering);
    return reuse(edgeCache.current, renderedEdges);
  }, [shown, flow, flowOrdering, edges, nodes, ghostNode, insertion, selectedEdges, rfNodesWithGhost, direction, previewRects]);

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      let nextSel: string[] | null = null;
      const positions = changes.flatMap((change) =>
        change.type === 'position' && change.position && change.id !== GHOST_ID
          ? [{ id: change.id, position: change.position, dragging: change.dragging }]
          : []);
      if (positions.length && !foldPhase) {
        const dragging = positions.some((item) => item.dragging);
        const gesture = dragGesture.current ?? {
          before: useDiagram.getState().nodes,
          rects: new Map([
            ...nodeRects,
            ...sheetNodes.map((sheet): [string, Rect] => [sheet.id, { ...sheet.position, width: sheet.data.width, height: sheet.data.height }]),
          ]),
        };
        const kids = childrenOf(gesture.before);
        const realId = (id: string) => id.startsWith(SHEET_PREFIX) ? id.slice(SHEET_PREFIX.length) : id;
        const moving = new Set(positions.map((item) => realId(item.id)));
        for (const id of [...moving]) for (const child of descendants(id, kids)) moving.add(child);
        const movingRects = positions.flatMap((item) => {
          const rect = gesture.rects.get(item.id);
          return rect ? [{ ...rect, ...item.position }] : [];
        });
        const ancestors = new Set<string>();
        const byId = new Map(gesture.before.map((item) => [item.id, item]));
        for (const node of gesture.before) {
          if (!moving.has(node.id)) continue;
          let parent = node.parentId;
          while (parent) {
            ancestors.add(parent);
            parent = byId.get(parent)?.parentId ?? null;
          }
        }
        const others = [...gesture.rects]
          .filter(([id]) => !moving.has(realId(id)) && !(id.startsWith(SHEET_PREFIX) && ancestors.has(realId(id))))
          .map(([, rect]) => rect);
        const bounds = boundsOf(movingRects);
        const snap = bounds && (dragging || dragGesture.current)
          ? snapMove(bounds, others, getZoom()) : undefined;
        const offset = snap?.offset ?? { x: 0, y: 0 };
        const deltas = new Map(positions.flatMap((item) => {
          const rect = gesture.rects.get(item.id);
          return rect ? [[realId(item.id), { x: item.position.x - rect.x + offset.x, y: item.position.y - rect.y + offset.y }] as const] : [];
        }));
        if (dragging) {
          dragGesture.current = gesture;
          setMoveGuides(snap?.guides ?? []);
          setDragGraph(translateGraph(gesture.before, useDiagram.getState().edges, deltas));
        } else {
          dragGesture.current = null;
          setMoveGuides(null);
          setDragGraph(null);
          moveNodes(gesture.before, deltas);
          saveView?.();
        }
      }
      for (const change of changes) {
        if (change.type !== 'select' || change.id === GHOST_ID) continue;
        const id = change.id.startsWith(SHEET_PREFIX) ? change.id.slice(SHEET_PREFIX.length) : change.id;
        const base: string[] = nextSel ?? useDiagram.getState().selectedNodeIds;
        nextSel = change.selected ? [...new Set([...base, id])] : base.filter((item) => item !== id);
      }
      if (nextSel) setSelection(nextSel, useDiagram.getState().selectedEdgeIds);
    },
    [moveNodes, setSelection, sheetNodes, nodeRects, foldPhase, getZoom, saveView],
  );

  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      let nextSel: string[] | null = null;
      for (const c of changes) {
        if (c.type === 'select') {
          if (selectingBox.current) continue;
          const base: string[] = nextSel ?? useDiagram.getState().selectedEdgeIds;
          nextSel = c.selected
            ? [...new Set([...base, c.id])]
            : base.filter((id: string) => id !== c.id);
        }
      }
      if (nextSel) {
        setSelection(useDiagram.getState().selectedNodeIds, nextSel);
      }
    },
    [setSelection],
  );

  const asSide = (h?: string | null): Side | undefined =>
    h === 'top' || h === 'right' || h === 'bottom' || h === 'left' ? h : undefined;
  const dragFrom = useRef<string | null>(null);

  const onConnect = useCallback(
    (c: Connection) => {
      const real = (id: string) => (id.startsWith(SHEET_PREFIX) ? id.slice(SHEET_PREFIX.length) : id);
      if (!c.source || !c.target) return;
      // Direction follows the drag, whichever side of the node it started from.
      const from = dragFrom.current;
      const flip = from === c.target && from !== c.source;
      const [a, b] = flip ? [c.target, c.source] : [c.source, c.target];
      const [sa, sb] = flip ? [c.targetHandle, c.sourceHandle] : [c.sourceHandle, c.targetHandle];
      connect(real(a), real(b), asSide(sa), asSide(sb));
    },
    [connect],
  );

  // dragging a selected edge's grip: drop it on a side of the same node to pin
  // that side, or on another node to move the end there
  const onReconnect = useCallback(
    (old: Edge, c: Connection) => {
      const real = (id: string) => (id.startsWith(SHEET_PREFIX) ? id.slice(SHEET_PREFIX.length) : id);
      if (!c.source || !c.target) return;
      const edge = useDiagram.getState().edges.find((e) => e.id === old.id);
      if (!edge) return;
      // the end that was not dragged keeps whatever it had, pinned or auto
      const movedSource = c.source !== old.source || c.sourceHandle !== old.sourceHandle;
      const movedTarget = c.target !== old.target || c.targetHandle !== old.targetHandle;
      reconnectEdge(edge.id, {
        source: real(c.source),
        target: real(c.target),
        sourceSide: movedSource ? asSide(c.sourceHandle) : edge.sourceSide,
        targetSide: movedTarget ? asSide(c.targetHandle) : edge.targetSide,
      });
    },
    [reconnectEdge],
  );

  const [connecting, setConnecting] = useState(false);

  // Arm a shape for placement: the next left-click on the canvas drops it at
  // the cursor. A preview ghost follows the pointer until then.
  const arm = useCallback((p: Placement) => {
    setPending(p.image ? { shape: p.shape, image: p.image } : p.icon ? { shape: p.shape, icon: p.icon } : { shape: p.shape });
    setCursor(null);
  }, []);

  const cancelPending = useCallback(() => {
    setPending(null);
    setCursor(null);
  }, []);

  const onPaneMouseMove = useCallback(
    (e: React.MouseEvent) => {
      const bounds = canvasRef.current?.getBoundingClientRect();
      if (!pending || !bounds) return;
      setCursor({ x: e.clientX - bounds.left, y: e.clientY - bounds.top });
    },
    [pending],
  );

  // Place the armed shape at the clicked point (centered on the cursor).
  const onPaneClick = useCallback(
    (e: React.MouseEvent) => {
      if (!pending) return;
      const flow = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      const half = placeHalf(pending);
      addNode(pending.shape, { x: flow.x - half.x, y: flow.y - half.y }, pending);
      saveView?.();
      cancelPending();
    },
    [pending, screenToFlowPosition, addNode, cancelPending, saveView],
  );

  const deleteSelected = useCallback(() => {
    selected.forEach((id) => removeNode(id));
    selectedEdges.forEach((id) => removeEdge(id));
    setSelection([], []);
  }, [selected, selectedEdges, removeNode, removeEdge, setSelection]);

  // F: fold the selected groups (or the sheet a selected node sits on);
  // unfold them instead when they are all already folded
  const foldSelection = useCallback(() => {
    const { nodes: all, selectedNodeIds } = useDiagram.getState();
    const kids = childrenOf(all);
    const byId = new Map(all.map((n) => [n.id, n]));
    const targets = new Set<string>();
    for (const id of selectedNodeIds) {
      const n = byId.get(id);
      if (!n) continue;
      if (kids.has(id)) targets.add(id);
      else if (n.parentId) targets.add(n.parentId);
    }
    const ids = [...targets];
    if (ids.length === 0) return;
    if (ids.every((id) => byId.get(id)?.collapsed)) unfold(ids);
    else fold(ids.filter((id) => !byId.get(id)?.collapsed));
  }, [fold, unfold]);

  const ungroupId = useMemo(() => ungroupTarget(nodes, selected), [nodes, selected]);
  const groupAction = useMemo(() => ungroupId ? 'ungroup' : groupPlan(nodes, selected)?.kind ?? null, [nodes, selected, ungroupId]);

  const groupSelection = useCallback(() => {
    const { nodes: all, selectedNodeIds } = useDiagram.getState();
    if (ungroupTarget(all, selectedNodeIds)) ungroupNodes(selectedNodeIds);
    else groupNodes(selectedNodeIds);
  }, [groupNodes, ungroupNodes]);

  // [ / ]: fold or unfold the whole diagram one crease at a time, then frame it
  const foldLevel = useCallback(
    (dir: 'fold' | 'unfold') => {
      const all = useDiagram.getState().nodes;
      const ids = dir === 'fold' ? nextFoldLevel(all) : nextUnfoldLevel(all);
      if (ids.length === 0) return;
      if (dir === 'fold') fold(ids);
      else unfold(ids);
      window.setTimeout(() => fitView({ padding: 0.2, duration: 400 }), 280);
    },
    [fold, unfold, fitView],
  );

  const groupIds = useMemo(() => new Set(nodes.flatMap((node) => node.parentId ? [node.parentId] : [])), [nodes]);
  const allGroupsFolded = groupIds.size > 0 && nodes.filter((node) => groupIds.has(node.id)).every((node) => node.collapsed);
  const toggleAllGroups = useCallback(() => {
    settleFoldMotion();
    const all = useDiagram.getState().nodes;
    const ids = new Set(all.flatMap((node) => node.parentId ? [node.parentId] : []));
    const groups = all.filter((node) => ids.has(node.id));
    if (!groups.length) return;
    if (groups.every((node) => node.collapsed)) unfold(groups.map((node) => node.id));
    else fold(groups.map((node) => node.id));
    window.setTimeout(() => fitView({ padding: 0.2, duration: 400 }), 280);
  }, [fold, unfold, fitView]);

  // Shift+W: drill down into the selected node's page
  const openSelectedPage = useCallback(() => {
    const id = useDiagram.getState().selectedNodeIds[0];
    if (id) showPage(id);
  }, []);

  // K: the Slides tab, on the selected node's deck (or every deck when nothing is selected)
  const openSelectedDeck = useCallback(() => {
    const id = useDiagram.getState().selectedNodeIds[0];
    if (id) showDeck(id);
    else useDock.setState({ open: true, view: 'slides' });
  }, []);

  // Shift+E: flip the page tab between Markdown and Preview
  const toggleMode = useCallback(() => {
    const { view, mode, setMode } = useDock.getState();
    if (view === 'page') setMode(mode === 'read' ? 'edit' : 'read');
  }, []);

  // #/node/<id> (from the wiki): unfold what hides the node, select it, frame it
  useEffect(() => {
    let frameTimer: number;
    const goto = () => {
      const route = parseRoute(window.location.hash);
      if (route.kind !== 'node') return;
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      const { nodes: all } = useDiagram.getState();
      const node = all.find((n) => n.id === route.id);
      if (!node) return;
      const closed = foldedAncestors(all, node.id);
      if (closed.length) unfold(closed);
      setSelection([node.id], []);
      const sheet = !node.collapsed && all.some((n) => n.parentId === node.id);
      const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      window.clearTimeout(frameTimer);
      frameTimer = window.setTimeout(
        () =>
          fitView({
            nodes: [{ id: sheet ? `${SHEET_PREFIX}${node.id}` : node.id }],
            padding: 0.6,
            maxZoom: 1.2,
            duration: calm ? 0 : 400,
          }),
        closed.length ? 320 : 60,
      );
    };
    const first = window.setTimeout(goto, 0);
    window.addEventListener('hashchange', goto);
    return () => {
      window.clearTimeout(first);
      window.clearTimeout(frameTimer);
      window.removeEventListener('hashchange', goto);
    };
  }, [unfold, setSelection, fitView]);

  useHotkeys(
    useMemo(
      () => [
        { key: 'v', run: cancelPending },
        { key: 'q', run: () => arm({ shape: 'rect' }) },
        { key: 'o', run: () => arm({ shape: 'round' }) },
        { key: 'w', run: () => arm({ shape: 'diamond' }) },
        { key: 'e', run: () => arm({ shape: 'circle' }) },
        { key: 'r', run: () => (setPickerOpen(false), setImageOpen(false), setIconsOpen((v) => !v)) },
        { key: 't', run: () => (setPickerOpen(false), setIconsOpen(false), setImageOpen((v) => !v)) },
        { key: 'y', run: () => (setImageOpen(false), setIconsOpen(false), setPickerOpen((v) => !v)) },
        { key: 'l', run: () => tidy('TB') },
        { key: 'l', shift: true, run: () => tidy('LR') },
        { key: 'k', run: () => tidy('LR') },
        { key: 't', shift: true, run: openAppearancePanel },
        { key: 'f', run: foldSelection },
        { key: 'w', shift: true, run: openSelectedPage },
        { key: 'k', shift: true, run: openSelectedDeck },
        { key: 'e', shift: true, run: toggleMode },
        { key: '[', run: () => foldLevel('fold') },
        { key: ']', run: () => foldLevel('unfold') },
        { key: ' ', run: onTogglePanel },
        { key: 'z', meta: true, run: undo },
        { key: 'b', run: groupSelection },
        { key: 'g', run: toggleAllGroups },
        { key: 'escape', run: cancelPending },
        { key: 'backspace', run: deleteSelected },
        { key: 'delete', run: deleteSelected },
      ],
      [arm, tidy, onTogglePanel, deleteSelected, undo, cancelPending, foldSelection, foldLevel, groupSelection, toggleAllGroups, openSelectedPage, openSelectedDeck, toggleMode],
    ),
  );

  // Use native clipboard events so text fields and external images keep working.
  useEffect(() => {
    const isEditing = (e: ClipboardEvent) =>
      e.defaultPrevented || isTyping(e.target) || isTyping(document.activeElement) || document.querySelector('dialog[open]') !== null;
    const onCopy = (e: ClipboardEvent) => {
      if (isEditing(e) || window.getSelection()?.toString()) return;
      const diagram = useDiagram.getState();
      copyNodes(e, diagram, diagram.selectedNodeIds);
    };
    let lastPaste: { x: number; y: number; n: number } | null = null;
    const onPaste = async (e: ClipboardEvent) => {
      if (isEditing(e) || !e.clipboardData) return;
      const readNodes = nodesFromClipboard(e.clipboardData.getData('text/html'));
      const clip = snapshotClipboard(e.clipboardData);
      if (!readNodes && !clip) return;
      e.preventDefault();
      // at the pointer when it is over the canvas, else the middle of the view
      const pane = canvasRef.current?.getBoundingClientRect();
      const p = pointer.current;
      const inside = p && pane && p.x >= pane.left && p.x <= pane.right && p.y >= pane.top && p.y <= pane.bottom;
      const screen = inside ? p : pane ? { x: pane.left + pane.width / 2, y: pane.top + pane.height / 2 } : { x: 0, y: 0 };
      const at = screenToFlowPosition(screen);
      // pasting again at the same spot cascades instead of stacking exactly
      const n = lastPaste && Math.hypot(lastPaste.x - at.x, lastPaste.y - at.y) < 1 ? lastPaste.n + 1 : 0;
      lastPaste = { ...at, n };
      const fragment = readNodes && await readNodes.catch(() => null);
      if (fragment) {
        const offset = (n + 1) * 24;
        useDiagram.getState().pasteNodes(fragment, { x: at.x + offset, y: at.y + offset });
        return;
      }
      if (!clip) return;
      imagesFromClipboard(clip)
        .then((items) => {
          if (items.length === 0) return;
          const ids = items.map(({ image, label }, i) => {
            const half = placeHalf({ shape: 'rect', image });
            const off = (n + i) * 24;
            return addNode('rect', { x: at.x - half.x + off, y: at.y - half.y + off }, { image, label });
          });
          setSelection(ids, []);
        })
        .catch((err: Error) => flash(`Couldn't paste the image: ${err.message}`));
    };
    document.addEventListener('copy', onCopy);
    document.addEventListener('paste', onPaste);
    return () => {
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('paste', onPaste);
    };
  }, [addNode, screenToFlowPosition, setSelection, flash]);

  const toolbar=(
    <>
        <div className="mf-group-btns">
          <ToolButton label="Rectangle" hotkey="Q" onClick={() => arm({ shape: 'rect' })}>
            <Icon name="rect" />
          </ToolButton>
          <ToolButton label="Diamond" hotkey="W" onClick={() => arm({ shape: 'diamond' })}>
            <Icon name="diamond" />
          </ToolButton>
          <ToolButton label="Circle" hotkey="E" onClick={() => arm({ shape: 'circle' })}>
            <Icon name="circle" />
          </ToolButton>
          <ShapePicker kind="icons" open={iconsOpen} onOpenChange={(open) => { setIconsOpen(open); if (open) { setPickerOpen(false); setImageOpen(false); } }} onPick={(p) => {
            if (p.icon && single && !single.image && !isGroup(single.id)) {
              useDiagram.getState().updateNodeIcon(single.id, p.icon);
              cancelPending();
            } else arm(p);
          }} />
          <ImagePicker open={imageOpen} onOpenChange={(open) => { setImageOpen(open); if (open) { setPickerOpen(false); setIconsOpen(false); } }} onPick={arm} />
          <ShapePicker open={pickerOpen} onOpenChange={(open) => { setPickerOpen(open); if (open) { setIconsOpen(false); setImageOpen(false); } }} onPick={arm} />
        </div>
        <span className="mf-sep" />
        <div className="mf-group-btns">
          <ToolButton label="Tidy down" hotkey="L" onClick={() => tidy('TB')}>
            <Icon name="layout-arrow-down" />
          </ToolButton>
          <ToolButton label="Tidy left to right" hotkey="K" onClick={() => tidy('LR')}>
            <Icon name="layout-arrow-right" />
          </ToolButton>
          <ToolButton label={allGroupsFolded ? 'Unfold all groups' : 'Fold all groups'} hotkey="G" disabled={!groupIds.size} onClick={toggleAllGroups}>
            <Icon name="fold-all" />
          </ToolButton>
          <FlowControls sig={flow.sig} steps={flow.steps} order={{ available: flowOrderAvailable, editing: flowOrdering,
            begin: () => setFlowDraft(new Map()), apply: applyFlowOrder, cancel: cancelFlowOrder }} />
        </div>
        <span className="mf-sep" />
        <ExportMenu size={{ width: canvasWidth, height: canvasHeight }} exporting={exporting} onExport={saveExport} />
        <div className="mf-menu-wrap" ref={menuRef}>
          <ToolButton label="More actions" expanded={menuOpen} onClick={() => setMenuOpen((v) => !v)}>
            <Icon name="more" />
          </ToolButton>
          {menuOpen && (
            <div className="mf-menu" role="menu">
              <button
                className="mf-menu-item"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  if(slots)slots.onImport();
                  else fileInput.current?.click();
                }}
              >
                <Icon name="import" />
                <span>Import file</span>
              </button>
              <button
                className="mf-menu-item"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  menuRef.current?.querySelector('button')?.focus();
                  openAppearancePanel();
                }}
              >
                <Icon name={'shapes'} />
                <span>Appearance</span>
              </button>
              <button
                className="mf-menu-item"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  openDocs();
                }}
              >
                <Icon name="book" />
                <span>Docs</span>
              </button>
              {slots && <div onClick={()=>setMenuOpen(false)}>{slots.workspaceActions}</div>}
            </div>
          )}
        </div>
        {!slots && <ProductNav current="canvas" iconOnly={compactToolbar} />}
        {!slots && (
          <input ref={fileInput} type="file" accept=".json,application/json" hidden onChange={onPickFile} />
        )}
    </>
  );

  return (
    <div
      className={`mf-canvas${connecting ? ' is-connecting' : ''}${pending ? ' is-placing' : ''}${resizePreview || moveGuides ? ' is-transforming' : ''}`}
      onPointerDownCapture={() => {
        if (!dragGesture.current) return;
        dragGesture.current = null;
        setDragGraph(null);
        setMoveGuides(null);
      }}
      onPointerMove={(e) => {
        pointer.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerLeave={() => {
        pointer.current = null;
      }}
    >
      {slots ? (slots.toolbar && createPortal(toolbar,slots.toolbar)) : (
        <div className={compactToolbar ? 'mf-toolbar is-compact' : 'mf-toolbar'}>{toolbar}</div>
      )}
      <FlowOrderEditContext.Provider value={flowOrderEditor}>
      <ReactFlow ref={canvasRef}
        id={slots ? `editor-${slots.diagramId}` : "flowchart-editor"}
        {...frameViewport}
        nodes={rfNodesWithGhost}
        edges={rfEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onSelectionStart={() => {
          selectingBox.current = true;
          selectionRect.current = null;
        }}
        onSelectionEnd={() => {
          selectingBox.current = false;
          const rect = selectionRect.current;
          const pane = flowStore.getState().domNode;
          if (!rect || !pane) return;
          const bounds = pane.getBoundingClientRect();
          const left = bounds.left + rect.x;
          const top = bounds.top + rect.y;
          const right = left + rect.width;
          const bottom = top + rect.height;
          const ids: string[] = [];
          for (const edge of pane.querySelectorAll<SVGGElement>('.react-flow__edge[data-id]')) {
            const path = edge.querySelector<SVGPathElement>('.react-flow__edge-path');
            const matrix = path?.getScreenCTM();
            const id = edge.dataset.id;
            if (!path || !matrix || !id) continue;
            const length = path.getTotalLength();
            const steps = Math.max(1, Math.ceil(length * Math.hypot(matrix.a, matrix.b) / 4));
            let previous = path.getPointAtLength(0).matrixTransform(matrix);
            for (let i = 1; i <= steps; i++) {
              const point = path.getPointAtLength(length * i / steps).matrixTransform(matrix);
              const dx = point.x - previous.x;
              const dy = point.y - previous.y;
              let start = 0;
              let end = 1;
              for (const [p, q] of [[-dx, previous.x - left], [dx, right - previous.x], [-dy, previous.y - top], [dy, bottom - previous.y]]) {
                if (p === 0) { if (q < 0) end = -1; }
                else if (p < 0) start = Math.max(start, q / p);
                else end = Math.min(end, q / p);
              }
              if (start <= end) { ids.push(id); break; }
              previous = point;
            }
          }
          setSelection(useDiagram.getState().selectedNodeIds, ids);
        }}
        onConnect={onConnect}
        connectionMode={ConnectionMode.Loose}
        onConnectStart={(_, p) => {
          dragFrom.current = p.nodeId;
          setConnecting(true);
        }}
        onConnectEnd={() => setConnecting(false)}
        onReconnect={onReconnect}
        onReconnectStart={() => setConnecting(true)}
        onReconnectEnd={() => setConnecting(false)}
        reconnectRadius={7}
        connectionLineComponent={JoinPreview}
        elevateNodesOnSelect={false}
        colorMode={theme}
        deleteKeyCode={null}
        // Drag on empty canvas selects; middle/right drag or Space + drag pans.
        selectionOnDrag
        panOnDrag={slots ? false : [1, 2]}
        panActivationKeyCode={slots ? null : 'Space'}
        zoomOnScroll={!slots}
        zoomOnPinch={!slots}
        zoomOnDoubleClick={!slots}
        zoomActivationKeyCode={slots ? null : undefined}
        preventScrolling={!slots}
        autoPanOnNodeFocus={!slots}
        autoPanOnNodeDrag={!slots}
        autoPanOnConnect={!slots}
        minZoom={slots ? embeddedFitOptions(slots.frame.workspaceZoom).minZoom : undefined}
        maxZoom={slots ? Math.max(8, slots.frame.workspaceZoom) : 8}
        fitView={!slots}
      >
        <NodeToolbar
          nodeId={selected.map(shown.endOf)}
          isVisible={!!single && !!linkedDeck}
          position={Position.Top}
          offset={30}
        >
          <div className="mf-selbar">
            {single && linkedDeck && <button className="mf-selbar-btn" title={`Present ${linkedDeck.title}`} onClick={() => {
              saveForNavigation();
              window.location.hash = deckHref(linkedDeck.id, single.id, 1);
            }}><Icon name="play" size={14} /><span>{linkedDeck.title || 'Untitled deck'}</span></button>}
          </div>
        </NodeToolbar>
        <NodeToolbar
          nodeId={ungroupId ? shown.endOf(ungroupId) : selected.map(shown.endOf)}
          isVisible={groupAction !== null}
          position={Position.Left}
          align="start"
          offset={16}
        >
          <div className="mf-selbar mf-group-selbar">
            {groupAction && <button
              className={`mf-selbar-btn${groupAction === 'ungroup' ? ' mf-selbar-btn-compact' : ''}`}
              title={`${groupAction === 'ungroup' ? 'Ungroup' : groupAction === 'join' ? 'Add to group' : 'Group'}  ·  B`}
              onClick={groupSelection}
            >
              <Icon name="group" size={groupAction === 'ungroup' ? 12 : undefined} />
              <span>{groupAction === 'ungroup' ? 'Ungroup' : groupAction === 'join' ? 'Add to group' : 'Group'}</span>
              <kbd className="mf-tool-key" aria-hidden="true">B</kbd>
            </button>}
          </div>
        </NodeToolbar>
        {!embedded && (
          <>
            <Background
              gap={activeAppearance().texture === 'grid' ? 24 : 18}
              variant={activeAppearance().texture === 'grid' ? BackgroundVariant.Lines : BackgroundVariant.Dots}
            />
            <Controls />
            <MiniMap pannable zoomable style={{ width: 130, height: 90 }} />
          </>
        )}
      </ReactFlow>
      </FlowOrderEditContext.Provider>

      <NodeTransforms nodes={nodeRects} selected={transformIds} preview={resizePreview} moveGuides={moveGuides ?? []}
        disabled={Boolean(pending || connecting || foldPhase || moveGuides)} onPreview={setResizePreview}
        onCommit={commitResize} />

      {pending && (
        <div
          className="mf-place-overlay"
          onMouseMove={onPaneMouseMove}
          onClick={onPaneClick}
          onContextMenu={(e) => {
            e.preventDefault();
            cancelPending();
          }}
        >
          {cursor && (
            <div
              className={[
                'mf-place-ghost',
                `mf-place-${pending.image ? 'image' : pending.icon ? 'icon' : pending.shape}`,
                !pending.icon && !pending.image && hasOutline(pending.shape) ? 'is-outline' : '',
              ].join(' ')}
              style={{ left: cursor.x, top: cursor.y }}
            >
              {pending.image ? (
                <NodeImg image={pending.image} />
              ) : pending.icon ? (
                <CatalogIcon id={pending.icon} />
              ) : (
                hasOutline(pending.shape) && <ShapeOutline shape={pending.shape} style={{ sloppiness: 0 }} />
              )}
            </div>
          )}
        </div>
      )}
      {slots ? slots.stylePanel && createPortal(<StylePanel showFlowStep={!flowOrdering} />, slots.stylePanel) : <StylePanel showFlowStep={!flowOrdering} />}
      {notice && (
        <div className="mf-notice" role="status">
          {notice}
        </div>
      )}
    </div>
  );
}

const SequenceEditor = lazy(() => import('./sequence/SequenceEditor'));
const AppearanceDialog = lazy(() => import('./components/AppearanceDialog'));

function DiagramEditor({ showWelcome, diagramKind, slots }: { showWelcome: boolean; diagramKind?:'flowchart'|'sequence'; slots?:EditorSlots }) {
  const panelOpen = useDock((s) => s.open);
  const setPanelOpen = useDock((s) => s.setOpen);
  const hash=useHash();
  const sequenceView = diagramKind ? diagramKind==='sequence' : hash === '#/diagrams/sequence';
  const [visited, setVisited] = useState(sequenceView);
  if (sequenceView && !visited) setVisited(true);
  const [panelWidth, setPanelWidth] = useState(360);
  const [exporting, setExporting] = useState<ExportFormat | null>(null);

  useEffect(() => {
    if (exporting !== 'gif') return;
    const block = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    for (const type of ['keydown', 'keyup', 'copy', 'cut', 'paste']) window.addEventListener(type, block, true);
    return () => {
      for (const type of ['keydown', 'keyup', 'copy', 'cut', 'paste']) window.removeEventListener(type, block, true);
    };
  }, [exporting]);
  const [welcome, setWelcome] = useState(() => showWelcome && isFirstRun());

  // Clear canvas returns to the first-run view
  useEffect(() => {
    const show = () => setWelcome(true);
    window.addEventListener(WELCOME_EVENT, show);
    return () => window.removeEventListener(WELCOME_EVENT, show);
  }, []);

  return (
    <ReactFlowProvider>
      <Activity mode={sequenceView ? 'hidden' : 'visible'}>
        {welcome && <Welcome onDone={() => setWelcome(false)} />}
        <div className={slots ? 'mf-frame-editor' : 'mf-app'} inert={exporting === 'gif'}>
          <Canvas slots={slots} welcome={welcome} onTogglePanel={() => setPanelOpen(!useDock.getState().open)} exporting={exporting} setExporting={setExporting} />
          {!slots && (panelOpen ? (
            <MermaidPanel
              width={panelWidth}
              onWidthChange={setPanelWidth}
              onClose={() => setPanelOpen(false)}
            />
          ) : (
            <button
              className="mf-reopen"
              title="Open panel  ·  Space"
              aria-label="Open right panel"
              onClick={() => setPanelOpen(true)}
            >
              <Icon name="tree" />
              <kbd className="mf-tool-key mf-space-key" aria-hidden="true">␣</kbd>
            </button>
          ))}
        </div>
        {exporting === 'gif' && (
          <div className="mf-export-overlay" role="status" aria-live="polite">
            <span>Exporting GIF…</span>
          </div>
        )}
      </Activity>
      {(sequenceView || visited) && <Activity mode={sequenceView ? 'visible' : 'hidden'}>
        <Suspense fallback={null}><SequenceEditor /><AppearanceDialog /></Suspense>
      </Activity>}
    </ReactFlowProvider>
  );
}

export default function App({showWelcome}:{showWelcome:boolean}) {
  if(window.__marmerladeRender)return <DiagramEditor showWelcome={showWelcome}/>;
  return <DiagramBoard Editor={DiagramEditor} showWelcome={showWelcome}/>;
}
