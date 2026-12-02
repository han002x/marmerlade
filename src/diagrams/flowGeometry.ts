import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useStoreApi, type Edge } from '@xyflow/react';
import { nodeSize } from '../layout';
import type { DiagramNode } from '../types';
import type { Size } from '../fold';

const sizeKeySelector = (s: { nodeLookup: Map<string, { type?: string; width?: number; measured: { width?: number; height?: number } }> }) => {
  let key = '';
  for (const [id, node] of s.nodeLookup) {
    if (node.type === 'diagram' && node.width === undefined && node.measured.width && node.measured.height)
      key += `${id}|${node.measured.width}|${node.measured.height}\n`;
  }
  return key;
};

/** Retain actual card measurements in both the read-only and editable graph. */
export function useFlowSizes() {
  const cache = useRef(new Map<string, Size>());
  const store = useStoreApi();
  const [key, setKey] = useState(() => sizeKeySelector(store.getState()));
  useLayoutEffect(() => {
    let frame = 0;
    let previous = key;
    const read = (state: ReturnType<typeof store.getState>) => {
      const next = sizeKeySelector(state);
      if (next === previous) return;
      previous = next;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => flushSync(() => setKey(next)));
    };
    read(store.getState());
    const unsubscribe = store.subscribe(read);
    return () => { unsubscribe(); cancelAnimationFrame(frame); };
  }, [store, key]);
  return useMemo(() => {
    for (const line of key.split('\n')) {
      const [id, width, height] = line.split('|');
      if (id) cache.current.set(id, { width: Number(width), height: Number(height) });
    }
    const measured = new Map(cache.current);
    return { measured, sizeOf: (node: DiagramNode) => node.size ?? measured.get(node.id) ?? nodeSize(node) };
  }, [key]);
}

/** Opposite connections share a midpoint, so their labels occupy separate rows. */
export function staggerLabels(edges: Edge[], flowOrdering = false) {
  const groups = new Map<string, Edge[]>();
  for (const edge of edges) {
    if (edge.data?.preview || (!edge.label && !(edge.data?.folded && Number(edge.data.count) > 1) && !(flowOrdering && edge.data?.flowBadgeStep !== undefined))) continue;
    const key = JSON.stringify([edge.source, edge.target].sort());
    const group = groups.get(key) ?? [];
    group.push(edge);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.forEach((edge, index) => {
      edge.data = { ...edge.data, labelOffsetY: (index - (group.length - 1) / 2) * (flowOrdering ? 56 : 32) };
    });
  }
}
