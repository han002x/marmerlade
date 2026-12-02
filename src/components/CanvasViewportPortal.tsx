import { useStore } from '@xyflow/react';
import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';

export function CanvasViewportPortal({ children }: { children: ReactNode }) {
  const host = useStore((state) => state.domNode?.querySelector(
    ':scope > .react-flow__renderer > .react-flow__pane > .react-flow__viewport > .react-flow__viewport-portal',
  ));
  return host ? createPortal(children, host) : null;
}
