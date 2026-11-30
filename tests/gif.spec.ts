import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const node = (id: string, x: number, style = {}) => ({
  id, label: id, shape: 'rect', parentId: null, collapsed: false, position: { x, y: 0 }, style,
});

async function decodeGif(data: string) {
  const decoder = new ImageDecoder({ type: 'image/gif', data: Uint8Array.from(atob(data), c => c.charCodeAt(0)) });
  await decoder.tracks.ready;
  const frames = decoder.tracks.selectedTrack!.frameCount;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  const pixels: Uint8ClampedArray[] = [];
  for (let frameIndex = 0; frameIndex < frames; frameIndex++) {
    const { image } = await decoder.decode({ frameIndex });
    canvas.width = image.displayWidth;
    canvas.height = image.displayHeight;
    context.drawImage(image, 0, 0);
    pixels.push(context.getImageData(0, 0, canvas.width, canvas.height).data);
    image.close();
  }
  decoder.close();
  const difference = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
    let total = 0;
    for (let i = 0; i < a.length; i++) total += Math.abs(a[i] - b[i]);
    return total / a.length;
  };
  const changes = pixels.map((frame, i) => difference(pixels[(i + frames - 1) % frames], frame));
  const corner = (5 * canvas.width + 5) * 4;
  const backgrounds = pixels.map(frame => Array.from(frame.slice(corner, corner + 3)));
  return { frames, changes, width: canvas.width, backgrounds };
}

async function readPngColor(data: string) {
  const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type: 'image/png' }));
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(image, 0, 0);
  image.close();
  return Array.from(ctx.getImageData(5, 5, 1, 1).data.slice(0, 3));
}

function expectSmoothLoop(changes: number[]) {
  const normal = changes.slice(2);
  expect(Math.max(...normal)).toBeGreaterThan(0.05);
  expect(changes[0]).toBeLessThanOrEqual(Math.max(...normal));
  expect(changes[1]).toBeLessThanOrEqual(Math.max(...normal));
}

test('flowchart GIF starts with settled geometry and loops without a reset flash', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1000, height: 720 });
  await page.addInitScript(diagram => {
    window.__marmerladeRender = true;
    localStorage.setItem('marmerlade.welcomed', '1');
    localStorage.setItem('marmerlade.diagram', JSON.stringify({ version: 3, diagram }));
  }, {
    nodes: [node('Alpha', 0, { animation: 'draw', animationSpeed: 1.6 }), node('Beta', 300, { animation: 'fade', animationSpeed: 0.8 })],
    edges: [{ id: 'ab', source: 'Alpha', target: 'Beta', style: { arrowheads: 'end', animation: 'flow', animationSpeed: 1.6 } }],
  });
  await page.goto('/');
  await expect(page.locator('.react-flow__node-diagram')).toHaveCount(2);
  await page.waitForFunction(() => !!window.marmerladeRenderer);
  const result = await page.evaluate(async () => {
    const renderer = window.marmerladeRenderer!;
    await renderer.fit();
    // Start an in-flight layout transition before asking the exporter to capture.
    const node = document.querySelector<HTMLElement>('.react-flow__node-diagram')!;
    const original = node.style.transform;
    node.style.transform = 'translate(20px, 20px)';
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const moving = node.getAnimations().some(animation => animation.playState === 'running');
    const encoded = await renderer.gif({ flow: true, fps: 12, maxWidth: 600 });
    const settled = getComputedStyle(node).transform === 'matrix(1, 0, 0, 1, 20, 20)';
    node.style.transform = original;
    return { encoded, moving, settled, restored: !document.querySelector('[data-mf-gif-capture]') };
  });
  const gif = await page.evaluate(decodeGif, result.encoded);
  expect(gif.frames).toBe(27);
  expect(result.moving).toBe(true);
  expect(result.settled).toBe(true);
  expect(result.restored).toBe(true);
  expectSmoothLoop(gif.changes);
});

test('browser exports a still diagram as a single GIF frame with the canvas color', async ({ page }) => {
  await page.addInitScript(diagram => {
    localStorage.setItem('marmerlade.welcomed', '1');
    localStorage.setItem('marmerlade.appearance', JSON.stringify({ selected: 'paper', custom: null }));
    localStorage.setItem('marmerlade.diagram', JSON.stringify({ version: 3, diagram }));
  }, { nodes: [node('Still', 0)], edges: [] });
  await page.goto('/#/diagrams/flowchart');
  await expect(page.getByText('Still', { exact: true }).first()).toBeVisible();
  const canvas = page.locator('.diagram-editor .mf-canvas > .react-flow');
  const screenshot = await canvas.screenshot({ animations: 'disabled' });
  const liveColor = await page.evaluate(readPngColor, screenshot.toString('base64'));
  expect(liveColor).toEqual([246, 242, 234]);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export GIF', exact: true }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('diagram.gif');
  const bytes = await readFile((await file.path())!);
  const info = await page.evaluate(decodeGif, bytes.toString('base64'));
  expect(info.frames).toBe(1);
  expect(info.width).toBe(900);
  expect(info.backgrounds).toEqual([liveColor]);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const pngDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export PNG', exact: true }).click();
  const png = await readFile((await (await pngDownload).path())!);
  expect(await page.evaluate(readPngColor, png.toString('base64'))).toEqual(liveColor);
});

test('browser animated export fits the canvas and preserves flow playback', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1000, height: 720 });
  await page.addInitScript(diagram => {
    localStorage.setItem('marmerlade.welcomed', '1');
    localStorage.setItem('marmerlade.appearance', JSON.stringify({ selected: 'halloween', custom: null }));
    localStorage.setItem('marmerlade.diagram', JSON.stringify({ version: 3, diagram }));
  }, {
    nodes: [node('Alpha', 0, { animation: 'draw', animationSpeed: 1.6 }), node('Beta', 300, { animation: 'fade', animationSpeed: 0.8 })],
    edges: [{ id: 'ab', source: 'Alpha', target: 'Beta', style: { arrowheads: 'end', animation: 'flow', animationSpeed: 1.6 } }],
  });
  await page.goto('/#/diagrams/flowchart');
  await page.getByRole('button', { name: 'Zoom In', exact: true }).click();
  await page.getByRole('button', { name: 'Play flow', exact: true }).click();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export GIF', exact: true }).click();
  const file = await download;
  const bytes = await readFile((await file.path())!);
  const gif = await page.evaluate(decodeGif, bytes.toString('base64'));
  expect(gif.width).toBe(900);
  expect(gif.frames).toBe(27);
  expect(gif.backgrounds).toEqual(Array.from({ length: 27 }, () => [52, 35, 60]));
  expectSmoothLoop(gif.changes);
  await expect(page.getByRole('button', { name: 'Stop flow', exact: true })).toBeVisible();
});

test('GIF preserves the live flow accent on thin edges', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1000, height: 720 });
  await page.addInitScript(diagram => {
    window.__marmerladeRender = true;
    localStorage.setItem('marmerlade.appearance', JSON.stringify({ selected: 'halloween', custom: null }));
    localStorage.setItem('marmerlade.diagram', JSON.stringify({ version: 3, diagram }));
  }, {
    nodes: [node('Alpha', 0), node('Beta', 300)],
    edges: [{ id: 'ab', source: 'Alpha', target: 'Beta', style: { arrowheads: 'end' } }],
  });
  await page.goto('/');
  await page.waitForFunction(() => !!window.marmerladeRenderer && !!document.querySelector('.mf-flow-trace'));
  const colors = await page.evaluate(async () => {
    const renderer = window.marmerladeRenderer!;
    await renderer.fit();
    const stroke = getComputedStyle(document.querySelector('.mf-flow-trace')!).stroke;
    const encoded = await renderer.gif({ flow: true, fps: 12, maxWidth: 600 });
    const decoder = new ImageDecoder({ type: 'image/gif', data: Uint8Array.from(atob(encoded), c => c.charCodeAt(0)) });
    await decoder.tracks.ready;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    const countAccent = async (frameIndex: number) => {
      const { image } = await decoder.decode({ frameIndex });
      canvas.width = image.displayWidth;
      canvas.height = image.displayHeight;
      context.drawImage(image, 0, 0);
      image.close();
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let count = 0;
      for (let offset = 0; offset < pixels.length; offset += 4) {
        if (pixels[offset] === 255 && pixels[offset + 1] === 150 && pixels[offset + 2] === 63) count++;
      }
      return count;
    };
    const initial = await countAccent(0);
    const lit = await countAccent(19);
    decoder.close();
    return { stroke, initial, lit };
  });
  expect(colors.stroke).toBe('rgb(255, 150, 63)');
  expect(colors.lit - colors.initial).toBeGreaterThan(100);
});
