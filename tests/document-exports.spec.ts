import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { test, expect, type Page } from '@playwright/test';

const wikiBody = '# Introduction\n\n```mermaid\nflowchart TD\n A[Start] --> B[Finish]\n```\n\n' +
  Array.from({ length: 60 }, (_, i) => `Paragraph ${i} with readable content.`).join('\n\n');
const deckBody = '# First slide\n\n<!-- Presenter note -->\n\n---\n\n# Second slide\n\n```mermaid\nflowchart TD\n A --> B\n```';

async function seed(page: Page, route: string, body = wikiBody) {
  await page.addInitScript(({ wikiBody, deckBody }) => {
    localStorage.setItem('marmerlade.welcomed', '1');
    localStorage.setItem('marmerlade.appearance', JSON.stringify({ selected: 'paper', custom: null }));
    localStorage.setItem('marmerlade.diagram', JSON.stringify({ version: 4, diagram: {
      nodes: [{ id: 'a', label: 'Start', shape: 'rect', parentId: null, collapsed: false, position: { x: 0, y: 0 } }],
      edges: [],
      sequence: 'sequenceDiagram\n Alice->>Bob: Hello',
      pages: [{ id: 'w', title: 'Wiki export', body: wikiBody, updatedAt: 1 }],
      decks: [{ id: 'd', title: 'Deck export', body: deckBody, updatedAt: 1 }],
    } }));
  }, { wikiBody: body, deckBody });
  await page.goto(route);
}

async function exportFile(page: Page, menu: string, format: 'pdf' | 'pptx', filename: string) {
  await page.getByRole('button', { name: menu, exact: true }).click();
  const item = page.getByRole(menu === 'Export' ? 'button' : 'menuitem', { name: format === 'pdf' ? 'Export PDF' : 'Export PowerPoint', exact: true });
  const [download] = await Promise.all([page.waitForEvent('download'), item.click()]);
  expect(download.suggestedFilename()).toBe(filename + '.' + format);
  return readFile(await download.path());
}

function pdfPages(bytes: Buffer) {
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  return bytes.toString('latin1').match(/\/Type \/Page\b/g)?.length;
}

async function pptxPages(bytes: Buffer) {
  const zip = await JSZip.loadAsync(bytes);
  const slides = Object.keys(zip.files).filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n));
  const images = Object.keys(zip.files).filter(n => /^ppt\/media\/.*\.png$/.test(n));
  expect(images).toHaveLength(slides.length);
  return { zip, slides, images };
}

test('wiki exports a long rendered page with a diagram, in PDF and PowerPoint', async ({ page }) => {
  await seed(page, '/#/wiki/w');
  const pdf = await exportFile(page, 'Page actions', 'pdf', 'Wiki export');
  const count = pdfPages(pdf);
  expect(count).toBeGreaterThan(1);
  const { slides } = await pptxPages(await exportFile(page, 'Page actions', 'pptx', 'Wiki export'));
  expect(slides).toHaveLength(count!);
  await expect(page.locator('.document-export-stage')).toHaveCount(0);
  await expect(page.getByLabel('Page title')).toHaveValue('Wiki export');
});

test('deck exports every slide and retains speaker notes in PowerPoint', async ({ page }) => {
  await seed(page, '/#/slides/d');
  expect(pdfPages(await exportFile(page, 'Deck actions', 'pdf', 'Deck export'))).toBe(2);
  const { zip, slides, images } = await pptxPages(await exportFile(page, 'Deck actions', 'pptx', 'Deck export'));
  expect(slides).toHaveLength(2);
  const notes = await zip.file('ppt/notesSlides/notesSlide1.xml')?.async('string');
  expect(notes).toContain('Presenter note');
  for (const name of images) {
    const png = await zip.file(name)!.async('nodebuffer');
    expect(png.readUInt32BE(16)).toBe(2560);
    expect(png.readUInt32BE(20)).toBe(1440);
    expect(png.length).toBeGreaterThan(15000);
  }
  await expect(page.locator('.document-export-stage')).toHaveCount(0);
});

test('both diagram types download a single-page PDF', async ({ page }) => {
  await seed(page, '/');
  await expect(page.locator('.react-flow__node-diagram[data-id="a"]')).toBeVisible();
  expect(pdfPages(await exportFile(page, 'Export', 'pdf', 'diagram'))).toBe(1);
  await page.locator('[data-diagram-id]').filter({ hasText: /Alice/ }).first().click();
  await expect(page.locator('.sq-drawing svg').first()).toBeVisible();
  expect(pdfPages(await exportFile(page, 'Export', 'pdf', 'diagram'))).toBe(1);
});


test('wiki pagination keeps an image together when it fits a sheet', async ({ page }) => {
  const red = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 500;
    canvas.height = 850;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'red';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL();
  });
  const body = Array.from({ length: 8 }, (_, i) => `Paragraph ${i}.`).join('\n\n') +
    `\n\n<img src="${red}" alt="Large picture" style="width:500px;height:850px">\n\nAfter the image.`;
  await seed(page, '/#/wiki/w', body);
  const { zip, images } = await pptxPages(await exportFile(page, 'Page actions', 'pptx', 'Wiki export'));
  const redCounts = await Promise.all(images.map(async name => {
    const data = await zip.file(name)!.async('base64');
    return page.evaluate(async src => {
      const picture = new Image();
      picture.src = 'data:image/png;base64,' + src;
      await picture.decode();
      const canvas = document.createElement('canvas');
      canvas.width = picture.width;
      canvas.height = picture.height;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(picture, 0, 0);
      const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let pixels = 0;
      for (let i = 0; i < rgba.length; i += 4) if (rgba[i] > 220 && rgba[i + 1] < 30 && rgba[i + 2] < 30) pixels++;
      return pixels;
    }, data);
  }));
  expect(redCounts.filter(count => count > 1000)).toHaveLength(1);
  expect(Math.max(...redCounts)).toBeGreaterThan(500 * 850 * 3);
});
