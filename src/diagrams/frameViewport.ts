import { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import { getNodesBounds, getViewportForBounds, useStore, type Viewport } from '@xyflow/react';
import type { Rect } from '../fold';
import type { DiagramCamera } from '../types';

export type FrameCamera = { current?: DiagramCamera; persisted?: DiagramCamera };
export type FrameView = {
  width: number;
  height: number;
  frameHeight: number;
  workspaceZoom: number;
  camera: FrameCamera;
};

export function embeddedFitOptions(workspaceZoom = 1) {
  return { minZoom: 0.05 * workspaceZoom, maxZoom: workspaceZoom, padding: 0.18 };
}

function fitFrame(frame: FrameView, bounds: Rect): Viewport {
  const { workspaceZoom: zoom, width, height } = frame;
  const options = embeddedFitOptions(zoom);
  return getViewportForBounds(bounds, width * zoom, height * zoom, options.minZoom, options.maxZoom, options.padding);
}

function remember(frame: FrameView, view: Viewport): DiagramCamera {
  const { workspaceZoom, width, height } = frame;
  return {
    center: { x: (width * workspaceZoom / 2 - view.x) / view.zoom, y: (height * workspaceZoom / 2 - view.y) / view.zoom },
    zoom: view.zoom / workspaceZoom,
    width,
    height: frame.frameHeight,
  };
}

function restore(frame: FrameView): Viewport | undefined {
  const saved = frame.camera.current;
  if (!saved) return;
  const { workspaceZoom, width, height } = frame;
  const ratio = Math.min(width / saved.width, frame.frameHeight / saved.height);
  const zoom = saved.zoom * ratio * workspaceZoom;
  return { x: width * workspaceZoom / 2 - saved.center.x * zoom, y: height * workspaceZoom / 2 - saved.center.y * zoom, zoom };
}

function sameRect(a: Rect | undefined, b: Rect | undefined) {
  return a === b || !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/** Use actual rendered card and sheet dimensions for the first fit. */
export function useFrameBounds(enabled: boolean) {
  return useStore((state) => {
    if (!enabled || !state.nodes.length || !state.nodesInitialized) return undefined;
    return getNodesBounds(state.nodes, { nodeLookup: state.nodeLookup, nodeOrigin: state.nodeOrigin });
  }, sameRect);
}

/** Preview and editor share a camera in frame coordinates. Workspace zoom only
 * changes its screen representation, never its center or its stored scale. */
export function useFrameViewport(frame?: FrameView, bounds?: Rect, empty = false) {
  const [, refresh] = useState(0);
  const computed = frame ? restore(frame) ?? (bounds ? fitFrame(frame, bounds) : empty ? { x: 0, y: 0, zoom: frame.workspaceZoom } : undefined) : undefined;
  // React Flow synchronizes controlled viewports by object identity.
  const viewport = useMemo(() => computed, [computed?.x, computed?.y, computed?.zoom]);
  useLayoutEffect(() => {
    if (frame && viewport && !frame.camera.current) frame.camera.current = remember(frame, viewport);
  }, [frame, viewport]);
  const onViewportChange = useCallback((view: Viewport) => {
    if (!frame || !frame.camera.current) return;
    const current = restore(frame);
    if (current && Math.abs(current.x - view.x) < 0.001 && Math.abs(current.y - view.y) < 0.001 && Math.abs(current.zoom - view.zoom) < 0.000001) return;
    frame.camera.current = remember(frame, view);
    refresh((value) => value + 1);
  }, [frame?.width, frame?.height, frame?.frameHeight, frame?.workspaceZoom, frame?.camera]);
  return { viewport, onViewportChange: frame ? onViewportChange : undefined };
}
