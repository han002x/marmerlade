import { download } from '../gif';
import { PPTX_MIME, writePictureDeck } from '../pptx/write';

import type { PicturePage, DocumentFormat } from './types';

export function readPicture(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read the picture'));
    reader.readAsDataURL(blob);
  });
}

export async function writePdf(pages: PicturePage[]): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const first = pages[0];
  if (!first) throw new Error('Nothing to export');
  const size = (page: PicturePage): [number, number] => [page.width * 0.75, page.height * 0.75];
  const orientation = (page: PicturePage) => page.width > page.height ? 'landscape' : 'portrait';
  const pdf = new jsPDF({ unit: 'pt', format: size(first), orientation: orientation(first), compress: true });
  for (const [index, page] of pages.entries()) {
    if (index) pdf.addPage(size(page), orientation(page));
    const [w, h] = size(page);
    pdf.addImage(page.data, 'PNG', 0, 0, w, h, undefined, 'FAST');
  }
  return pdf.output('blob');
}

export async function savePictures(pages: PicturePage[], format: DocumentFormat, title: string) {
  const filename = title.trim().replace(/[\\/:*?"<>|]/g, '_') || 'Untitled';
  const blob = format === 'pdf' ? await writePdf(pages)
    : new Blob([await writePictureDeck(pages, title)], { type: PPTX_MIME });
  download(blob, filename + '.' + format);
}

export async function exportDiagramPdf(png: Blob, width: number, height: number) {
  await savePictures([{ data: await readPicture(png), width, height }], 'pdf', 'diagram');
}
