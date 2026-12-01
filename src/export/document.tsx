import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { captureImage } from '../gif';
import Slide from '../slides/Slide';
import type { Slide as SlideData } from '../slides';
import Preview from '../wiki/Preview';
import { readPicture, savePictures } from './pictures';
import type { DocumentFormat, PicturePage } from './types';
import '../slides/slides.css';
import '../wiki/wiki.css';
import './document.css';

type DocumentExport =
  | { kind: 'wiki'; title: string; body: string; nodeId?: string }
  | { kind: 'slides'; title: string; slides: SlideData[]; nodeId?: string };

const WIKI_WIDTH = 794;
const WIKI_HEIGHT = 1123;
const SLIDE_WIDTH = 1280;
const SLIDE_HEIGHT = 720;
const MARGIN = 48;

async function ready(stage: HTMLElement) {
  const end = performance.now() + 30000;
  while (stage.querySelector('.embed:is([data-embed],[data-sequence],[data-mermaid]):not([data-shown])')) {
    if (performance.now() > end) throw new Error('Timed out waiting for embedded diagrams');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  await document.fonts.ready;
  await Promise.all(Array.from(stage.querySelectorAll('img'), img => img.decode()));
}

function pageBreaks(content: HTMLElement, capacity: number): number[] {
  const top = content.getBoundingClientRect().top;
  const height = Math.ceil(content.getBoundingClientRect().height);
  const bounds = (element: Element) => {
    const rect = element.getBoundingClientRect();
    return { start: Math.floor(rect.top - top), end: Math.ceil(rect.bottom - top) };
  };
  // Keep diagrams, images and table rows together when they fit on a sheet.
  const atomic = Array.from(content.querySelectorAll('.embed, img, tr, pre'), bounds)
    .filter(rect => rect.end > rect.start && rect.end - rect.start <= capacity);
  const boundaries = Array.from(content.querySelectorAll('.wk-prose > *, h1, li, tr, pre, p'), bounds)
    .flatMap(rect => [rect.start, rect.end]);
  const lines: { start: number; end: number }[] = [];
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (walker.nextNode()) {
    if (walker.currentNode.parentElement?.closest('svg, .embed')) continue;
    range.selectNodeContents(walker.currentNode);
    for (const rect of range.getClientRects()) {
      if (rect.height > 0) lines.push({ start: Math.floor(rect.top - top), end: Math.ceil(rect.bottom - top) });
    }
  }
  const inside = (y: number, rect: { start: number; end: number }) => rect.start < y && y < rect.end;
  const safe = (y: number) => !atomic.some(rect => inside(y, rect)) && !lines.some(rect => inside(y, rect));
  const candidates = [...new Set([...boundaries, ...atomic.flatMap(rect => [rect.start, rect.end]), ...lines.map(rect => rect.end)])]
    .sort((a, b) => b - a);
  const cuts = [0];
  while (cuts[cuts.length - 1] < height) {
    const start = cuts[cuts.length - 1];
    const limit = Math.min(start + capacity, height);
    const breakAt = candidates.find(y => y > start && y <= limit && safe(y));
    cuts.push(limit === height ? height : breakAt ?? limit);
  }
  return cuts.length === 1 ? [0, 0] : cuts;
}

export async function exportDocument(target: DocumentExport, format: DocumentFormat) {
  const stage = document.createElement('div');
  stage.className = 'document-export-stage';
  stage.inert = true;
  stage.setAttribute('aria-hidden', 'true');
  document.body.append(stage);
  const root = createRoot(stage);
  try {
    const pages: PicturePage[] = [];
    const picture = async (element: HTMLElement, width: number, height: number, notes?: string[]) => {
      pages.push({ data: await readPicture(await captureImage(element, width * 2)), width, height, notes });
    };
    if (target.kind === 'slides') {
      for (const slide of target.slides) {
        flushSync(() => root.render(<div className="document-export-slide" key={pages.length}><Slide slide={slide} nodeId={target.nodeId} /></div>));
        await ready(stage);
        const sheet = stage.querySelector<HTMLElement>('.sl-slide');
        if (!sheet) throw new Error('Slide did not render');
        await picture(sheet, SLIDE_WIDTH, SLIDE_HEIGHT, slide.notes);
      }
    } else {
      flushSync(() => root.render(<div className="document-export-paper"><div className="document-export-window"><article className="document-export-article">
        <h1 className="document-export-title">{target.title || 'Untitled'}</h1>
        <Preview body={target.body} nodeId={target.nodeId} />
      </article></div></div>));
      await ready(stage);
      const sheet = stage.querySelector<HTMLElement>('.document-export-paper');
      const viewport = stage.querySelector<HTMLElement>('.document-export-window');
      const article = stage.querySelector<HTMLElement>('.document-export-article');
      if (!sheet || !viewport || !article) throw new Error('Page did not render');
      const cuts = pageBreaks(article, WIKI_HEIGHT - MARGIN * 2);
      for (let index = 1; index < cuts.length; index++) {
        viewport.style.height = (cuts[index] - cuts[index - 1]) + 'px';
        article.style.transform = `translateY(-${cuts[index - 1]}px)`;
        await picture(sheet, WIKI_WIDTH, WIKI_HEIGHT);
      }
    }
    await savePictures(pages, format, target.title || 'Untitled');
  } finally {
    root.unmount();
    stage.remove();
  }
}
