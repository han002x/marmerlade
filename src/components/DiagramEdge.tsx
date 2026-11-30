import { useStyleDefaults } from '../useStyleDefaults';
import { memo, useContext, useEffect, useMemo, useState } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  useStore,
  type EdgeProps,
} from '@xyflow/react';
import { useDiagram } from '../store';
import { FlowOrderEditContext } from '../flowOrderEdit';
import { Icon } from './Icon';
import type { ElementStyle } from '../types';
import { animationClass, dashArray, flowDash, fontFamilyCss } from '../style';
import { arrowHead, ink, seedOf, type Side } from '../rough';
import { borderPoint, routedPath, type Box } from '../edgePath';

type Point = { x: number; y: number };
type NodeBox = Box & { shape?: string };

function sidePoint(box: Box, side: Side): Point {
  switch (side) {
    case 'top': return { x: box.x + box.width / 2, y: box.y };
    case 'bottom': return { x: box.x + box.width / 2, y: box.y + box.height };
    case 'left': return { x: box.x, y: box.y + box.height / 2 };
    case 'right': return { x: box.x + box.width, y: box.y + box.height / 2 };
  }
}

/** A node's drawn box and shape on the canvas, kept stable while it is unchanged. */
function useNodeBox(id: string): NodeBox | undefined {
  const key = useStore((s) => {
    const n = s.nodeLookup.get(id);
    const width = n?.measured.width ?? n?.width;
    const height = n?.measured.height ?? n?.height;
    if (!n || !width || !height) return '';
    const shape = (n.data as { shape?: string } | undefined)?.shape ?? '';
    return `${n.internals.positionAbsolute.x}|${n.internals.positionAbsolute.y}|${width}|${height}|${shape}`;
  });
  return useMemo(() => {
    if (!key) return undefined;
    const [x, y, width, height, shape] = key.split('|');
    return { x: Number(x), y: Number(y), width: Number(width), height: Number(height), shape: shape || undefined };
  }, [key]);
}

const EDGE_STYLE_BASE: React.CSSProperties = {
  transition: 'stroke 160ms ease, stroke-width 160ms ease',
};

export const DiagramEdge = memo(DiagramEdgeInner);

// Custom edge: renders the bezier path plus an editable label. Double-click the
// label (or the pill shown when empty) to rename inline, matching node rename.
function DiagramEdgeInner({
  id,
  source,
  target,
  sourceX: handleSourceX,
  sourceY: handleSourceY,
  targetX: handleTargetX,
  targetY: handleTargetY,
  sourcePosition,
  targetPosition,
  label,
  selected,
  data,
}: EdgeProps) {
  const STYLE_DEFAULTS = useStyleDefaults();
  const updateEdgeLabel = useDiagram((s) => s.updateEdgeLabel);
  const setHighlight = useDiagram((s) => s.setHighlight);
  const highlighted = useDiagram(
    (s) => s.highlight?.kind === 'edge' && s.highlight.id === id,
  );
  const [editing, setEditing] = useState(false);
  const setInsertion = useDiagram((s) => s.setInsertion);
  const commitInsertion = useDiagram((s) => s.commitInsertion);
  const setSelection = useDiagram((s) => s.setSelection);
  // this edge is the one a pending insertion would split (A → new → B)
  const splittingMe = useDiagram((s) => s.insertion?.edgeId === id);

  // preview a node inserted on this edge: ghost midway between the two ends,
  // dashed legs A → ghost → B. The new node joins whichever group both ends
  // share (or the group one end *is*, when the edge runs group → child).
  const previewInsert = () => {
    const byId = new Map(useDiagram.getState().nodes.map((n) => [n.id, n]));
    const a = byId.get(source);
    const b = byId.get(target);
    let parentId: string | null = null;
    if (a && b) {
      if (b.parentId === a.id) parentId = a.id;
      else if (a.parentId === b.id) parentId = b.id;
      else if (a.parentId === b.parentId) parentId = a.parentId;
    }
    setInsertion({ afterNodeId: source, beforeNodeId: target, parentId, edgeId: id });
  };
  // keep the button up briefly after the edge loses hover, so the pointer can
  // travel from the line onto it without the button vanishing on the way
  const [lingering, setLingering] = useState(false);
  const [wasHighlighted, setWasHighlighted] = useState(highlighted);
  if (wasHighlighted !== highlighted) {
    setWasHighlighted(highlighted);
    if (!highlighted) setLingering(true);
  }
  useEffect(() => {
    if (!lingering) return;
    const t = window.setTimeout(() => setLingering(false), 300);
    return () => window.clearTimeout(t);
  }, [lingering]);

  const insertHere = (e: React.MouseEvent) => {
    e.stopPropagation();
    const nid = commitInsertion();
    if (nid) {
      setSelection([nid], []);
      setHighlight({ kind: 'node', id: nid });
    }
  };
  const [draft, setDraft] = useState(typeof label === 'string' ? label : '');

  // a route from Tidy bends around the nodes in between and meets each end on
  // its outline, where the route points; otherwise a plain curve between handles
  const bends = Array.isArray(data?.points) ? (data.points as Point[]) : null;
  const labelAt = data?.labelAt as Point | undefined;
  const sourceBox = useNodeBox(source);
  const targetBox = useNodeBox(target);
  const { x: sourceX, y: sourceY } = sourceBox ? sidePoint(sourceBox, sourcePosition) : { x: handleSourceX, y: handleSourceY };
  const { x: targetX, y: targetY } = targetBox ? sidePoint(targetBox, targetPosition) : { x: handleTargetX, y: handleTargetY };
  const routed = useMemo(() => {
    if (!bends || !sourceBox || !targetBox) return null;
    const centre = (b: NodeBox) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
    const start = borderPoint(sourceBox, sourceBox.shape, bends[0] ?? centre(targetBox));
    const end = borderPoint(targetBox, targetBox.shape, bends.at(-1) ?? centre(sourceBox));
    const [d, lx, ly] = routedPath(start, bends, end);
    return { d, lx: labelAt?.x ?? lx, ly: labelAt?.y ?? ly, start, end, out: bends[0] ?? end, into: bends.at(-1) ?? start };
  }, [bends, labelAt, sourceBox, targetBox]);
  const [path, labelX, labelY] = useMemo(
    () =>
      routed
        ? [routed.d, routed.lx, routed.ly]
        : getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition }),
    [routed, sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition],
  );
  const labelOffsetY = typeof data?.labelOffsetY === 'number' ? data.labelOffsetY : 0;

  const commit = () => {
    updateEdgeLabel(id, draft);
    setEditing(false);
  };

  // a crease stands in for edges folded inside a card: drawn dashed, merged
  // with a count, and read-only until the card is unfolded
  const folded = data?.folded === true;
  // a preview leg of an edge an insertion would split: drawn, never edited
  const preview = data?.preview === true;
  const inert = folded || preview;
  const count = typeof data?.count === 'number' ? data.count : 1;
  const text = typeof label === 'string' ? label : folded && count > 1 ? `×${count}` : '';

  // concrete CSS from the optional per-edge overrides (unset => theme default)
  const st = (data?.style as ElementStyle | undefined) ?? undefined;
  const strokeWidth = st?.strokeWidth ?? STYLE_DEFAULTS.strokeWidth;
  const ownStyle: React.CSSProperties = { ...EDGE_STYLE_BASE };
  if (st?.stroke) ownStyle.stroke = st.stroke;
  ownStyle.strokeWidth = strokeWidth;
  const dash = dashArray(st?.strokeStyle ?? STYLE_DEFAULTS.strokeStyle, strokeWidth);
  if (dash) ownStyle.strokeDasharray = dash;
  if (st?.opacity != null) ownStyle.opacity = st.opacity;

  // the flow preset marches dashes along the line: force a dash pattern (so the
  // motion reads even on a solid edge) and drive the cycle from the speed
  const flowing = !inert && st?.animation === 'flow';
  if (flowing) {
    const fd = flowDash(st?.strokeStyle ?? STYLE_DEFAULTS.strokeStyle, strokeWidth);
    ownStyle.strokeDasharray = fd.array;
    (ownStyle as Record<string, string | number>)['--mf-flow-period'] = `${fd.period}px`;
    ownStyle.animationDuration = `${st?.animationSpeed ?? STYLE_DEFAULTS.animationSpeed}s`;
  }
  const edgeAnimCls = flowing ? animationClass('flow') : null;

  if (folded) {
    ownStyle.strokeDasharray = '5 5';
    ownStyle.opacity = 0.7;
  }

  // the visible line is ink over the clean bezier (which stays the hitbox),
  // ending in a hand-drawn chevron; dashes need one continuous pass
  const sloppiness = st?.sloppiness ?? STYLE_DEFAULTS.sloppiness;
  const seed = useMemo(() => seedOf(id), [id]);
  const continuous = ownStyle.strokeDasharray != null;
  const inkPath = useMemo(
    () => ink(path, { sloppiness, seed, continuous, pinEnds: true }),
    [path, sloppiness, seed, continuous],
  );
  const arrowheads = st?.arrowheads ?? STYLE_DEFAULTS.arrowheads;
  const startArrow = useMemo(
    () =>
      routed
        ? arrowHead(routed.start.x, routed.start.y, routed.out, { sloppiness, seed: seed + 4, size: 6 + strokeWidth * 2 })
        : arrowHead(sourceX, sourceY, sourcePosition as Side, { sloppiness, seed: seed + 4, size: 6 + strokeWidth * 2 }),
    [routed, sourceX, sourceY, sourcePosition, sloppiness, seed, strokeWidth],
  );
  const arrow = useMemo(
    () =>
      routed
        ? arrowHead(routed.end.x, routed.end.y, routed.into, { sloppiness, seed: seed + 3, size: 6 + strokeWidth * 2 })
        : arrowHead(targetX, targetY, targetPosition as Side, { sloppiness, seed: seed + 3, size: 6 + strokeWidth * 2 }),
    [routed, targetX, targetY, targetPosition, sloppiness, seed, strokeWidth],
  );

  // the sequenced flow draws an accent trace over the line as the clock passes
  // this edge's step (see .mf-flow-trace); one continuous pass so it can grow
  const flowStep = !preview && typeof data?.flowStep === 'number' ? data.flowStep : null;
  const flowDirection = data?.flowDirection;
  const traceD = useMemo(
    () => (flowStep == null ? null : ink(path, { sloppiness, seed, continuous: true, pinEnds: true })),
    [flowStep, path, sloppiness, seed],
  );
  const traceStyle = flowStep == null
    ? undefined
    : ({ '--mf-flow-s': flowStep, strokeWidth: Math.max(2.5, strokeWidth) + 0.5 } as React.CSSProperties);

  const edgeStyle: React.CSSProperties = (highlighted || selected) && !folded
    ? {
        ...ownStyle,
        stroke: 'var(--mf-accent)',
        strokeWidth: Math.max(2.5, strokeWidth),
        filter: 'drop-shadow(0 0 4px var(--mf-glow))',
      }
    : ownStyle;

  // label typography follows the edge's font style when set
  const labelFont: React.CSSProperties = {};
  if (st?.fontFamily) labelFont.fontFamily = fontFamilyCss(st.fontFamily);
  if (st?.fontSize != null) labelFont.fontSize = st.fontSize;
  if (st?.opacity != null) labelFont.opacity = st.opacity;

  return (
    <>
      {/* wide transparent hitbox so hovering anywhere along the edge syncs */}
      <path
        d={path}
        fill="none"
        stroke="transparent"
        strokeWidth={18}
        style={{ cursor: 'pointer' }}
        onPointerEnter={inert ? undefined : () => setHighlight({ kind: 'edge', id })}
        onPointerLeave={inert ? undefined : () => setHighlight(null)}
      />
      <BaseEdge id={id} path={inkPath} style={edgeStyle} className={edgeAnimCls ?? undefined} />
      {[
        ...(arrowheads === 'start' || arrowheads === 'both' ? [startArrow] : []),
        ...(arrowheads === 'end' || arrowheads === 'both' ? [arrow] : []),
      ].map((d, i) => (
        <path key={i} className="mf-edge-arrow" d={d} style={{
          stroke: edgeStyle.stroke, strokeWidth: edgeStyle.strokeWidth,
          opacity: edgeStyle.opacity, filter: edgeStyle.filter, transition: EDGE_STYLE_BASE.transition,
        }} />
      ))}
      {traceD && (
        <>
          {(flowDirection === 'end' || flowDirection === 'both') && <path className="mf-flow-trace" d={traceD} pathLength={1} style={traceStyle} />}
          {(flowDirection === 'start' || flowDirection === 'both') && <path className="mf-flow-trace mf-flow-reverse" d={traceD} pathLength={1} style={traceStyle} />}
          {(flowDirection === 'start' || flowDirection === 'both') && <path className="mf-flow-arrow" d={startArrow} style={traceStyle} />}
          {(flowDirection === 'end' || flowDirection === 'both') && <path className="mf-flow-arrow" d={arrow} style={traceStyle} />}
        </>
      )}
      <EdgeLabelRenderer>
        {data?.flowOrdering === true && typeof data.flowBadgeStep === 'number' ? (
          <div className="mf-edge-label mf-flow-order-label nodrag nopan"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY + labelOffsetY}px)` }}>
            <FlowStepBadge id={id} step={data.flowBadgeStep}
              order={typeof data.flowOrder === 'number' ? data.flowOrder : undefined}
              name={typeof data.flowName === 'string' ? data.flowName : id} folded={folded} />
            {text && <span className="mf-edge-text" style={{ ...labelFont, color: st?.fontColor }}>{text}</span>}
          </div>
        ) : inert ? (
          text && (
            <div
              className="mf-edge-label is-crease nodrag nopan"
              style={{
                transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY + labelOffsetY}px)`,
                ...labelFont,
              }}
            >
              <span className="mf-edge-text" style={{ color: st?.fontColor }}>{text}</span>
            </div>
          )
        ) : (
        <div
          className={`mf-edge-label nodrag nopan${highlighted || selected ? ' mf-linked' : ''}${selected ? ' is-selected' : ''}`}
          style={{
            transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY + labelOffsetY}px)`,
            ...labelFont,
          }}
          onPointerEnter={() => setHighlight({ kind: 'edge', id })}
          onPointerLeave={() => setHighlight(null)}
          onDoubleClick={(e) => {
            e.stopPropagation();
            setDraft(text);
            setEditing(true);
          }}
        >
          {editing ? (
            <input
              autoFocus
              className="mf-edge-input"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commit();
                if (e.key === 'Escape') setEditing(false);
              }}
            />
          ) : text ? (
            <span className="mf-edge-text" style={{ color: st?.fontColor }}>{text}</span>
          ) : (
            <span className="mf-edge-add" title="Double-click to label">
              +
            </span>
          )}
          {!editing && (highlighted || lingering || splittingMe || selected) && (
            <div className="mf-edge-actions nodrag nopan">
              <button
                className="mf-edge-action"
                aria-label="Add a node on this connection"
                title="Add node"
                onPointerEnter={previewInsert}
                onPointerLeave={() => setInsertion(null)}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={insertHere}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                <Icon name="plus" size={11} />
                <span className="mf-edge-action-text">Node</span>
              </button>
              {!text && (
                <button
                  className="mf-edge-action"
                  aria-label="Add an inline label on this connection"
                  title="Add inline label"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    setDraft(text);
                    setEditing(true);
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  <Icon name="plus" size={11} />
                  <span className="mf-edge-action-text">Inline</span>
                </button>
              )}
            </div>
          )}
        </div>
        )}
      </EdgeLabelRenderer>
    </>
  );
}

function FlowStepBadge({ id, step, order, name, folded }: {
  id: string; step: number; order?: number; name: string; folded: boolean;
}) {
  const editor = useContext(FlowOrderEditContext);
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft?.trim();
  const valid = value === '' || (value != null && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)));
  const label = `Flow step for ${name}`;
  const status = step === 0 ? 'not in use' : order == null ? 'automatic' : 'manual';
  const attributes = {
    'data-flow-edge-id': id,
    className: `mf-flow-order-badge${order != null ? ' is-manual' : ''}${step === 0 ? ' is-unused' : ''}`,
  };
  if (folded) return <span {...attributes} title="Unfold to edit the connections" aria-label={`${label}: ${step} (folded)`}>{step}</span>;
  if (draft === null) return (
    <button {...attributes} type="button"
      aria-label={`${label}: ${step} (${status})`}
      title={`Step ${step} · ${status} · Click to edit`}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => { event.stopPropagation(); setDraft(order == null ? '' : String(order)); }}>
      {step}
    </button>
  );
  return (
    <input {...attributes} className={`${attributes.className} mf-flow-order-input nowheel`}
      autoFocus type="text" inputMode="numeric" aria-label={label} aria-invalid={!valid}
      title="0 = not in use. Clear for automatic ordering."
      value={draft} placeholder={String(step)}
      onFocus={(event) => event.currentTarget.select()}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        if (valid) editor?.change(id, value === '' ? undefined : Number(value));
        setDraft(null);
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Enter' && valid) {
          event.preventDefault();
          event.currentTarget.blur();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          editor?.cancel();
        }
      }}
    />
  );
}
