import { diagramEntities } from '../diagramEntities';
import { useDiagram, workspaceDiagram } from '../store';

/** Grow the open frame to accommodate the natural size of an imported diagram. */
export function growForImport(id: string | null, svg: string) {
  if (!id) return;
  const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
  const viewBox = root.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
  if (!viewBox || viewBox.length !== 4 || !viewBox.every(Number.isFinite)) return;
  const state = useDiagram.getState();
  if (state.activeDiagramId !== id) return;
  const diagrams = diagramEntities(workspaceDiagram(state));
  state.setDiagrams(diagrams.map((diagram) => diagram.id === id ? {
    ...diagram,
    size: {
      width: Math.max(diagram.size.width, Math.ceil(viewBox[2] + 160)),
      height: Math.max(diagram.size.height, Math.ceil(viewBox[3] + 200)),
    },
  } : diagram));
}
