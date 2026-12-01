import { useEffect, useRef, useState } from 'react';
import { useDiagram } from '../store';
import { parseMermaid } from '../mermaid/io';
import { isSequence, statements, validateSequence } from '../sequence/model';
import { diagramSvg } from '../mermaid/svg';
import { activeAppearance } from '../theme';
import { tidyAsPreview } from '../tidy';
import { growForImport } from '../diagrams/growForImport';

/**
 * Source box for a workspace with no diagram open. Pasted Mermaid creates a
 * flowchart or a sequence diagram, whichever the text says it is.
 */
export function PasteSource({ onImport }: { onImport: (id: string | null) => void }) {
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  const latest = useRef('');

  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
  }, []);

  async function create(src: string) {
    if (!src.trim()) return setErr(null);
    const store = useDiagram.getState();
    try {
      if (isSequence(src)) {
        const svg = statements(src).length ? await diagramSvg(src, activeAppearance()) : (await validateSequence(src), null);
        if (latest.current !== src) return;
        store.createDiagram({ kind: 'sequence', source: src });
        if (svg) growForImport(useDiagram.getState().activeDiagramId, svg);
        onImport(useDiagram.getState().activeDiagramId);
        return;
      }
      const parsed = parseMermaid(src);
      if (!parsed.ok) return setErr(parsed.error);
      store.createDiagram({ kind: 'flowchart', nodes: [], edges: [] });
      if (store.syncMermaid(src, { tidy: true }).ok) {
        const id = useDiagram.getState().activeDiagramId;
        await tidyAsPreview(undefined, { undoable: false, fitText: true });
        const { nodes, edges } = useDiagram.getState();
        const unchanged = () => {
          const current = useDiagram.getState();
          return current.activeDiagramId === id && current.nodes === nodes && current.edges === edges;
        };
        try {
          const svg = await diagramSvg(src, activeAppearance());
          if (unchanged()) growForImport(id, svg);
        } finally {
          if (unchanged()) onImport(id);
        }
      }
    } catch (error) {
      if (latest.current === src) setErr(String(error));
    }
  }

  function change(src: string, immediate = false) {
    setText(src);
    latest.current = src;
    if (timer.current !== null) window.clearTimeout(timer.current);
    if (immediate) {
      timer.current = null;
      void create(src);
      return;
    }
    timer.current = window.setTimeout(() => {
      timer.current = null;
      void create(src);
    }, 400);
  }

  return (
    <>
      <div className="mf-mermaid-wrap">
        <textarea
          className="mf-mermaid-text"
          value={text}
          spellCheck={false}
          placeholder="Paste Mermaid"
          aria-label="Mermaid source"
          onPaste={(event) => {
            const incoming = event.clipboardData.getData('text/plain');
            if (!incoming) return;
            event.preventDefault();
            const { selectionStart, selectionEnd } = event.currentTarget;
            change(text.slice(0, selectionStart) + incoming + text.slice(selectionEnd), true);
          }}
          onChange={(event) => change(event.target.value)}
        />
      </div>
      {err && <div className="mf-err">{err}</div>}
    </>
  );
}
