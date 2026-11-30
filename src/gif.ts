// Animated-GIF export. Captures the diagram frame by frame
// over one animation cycle and encodes a size-optimised, looping GIF.
//
// Capture is DOM-based (html-to-image), so the GIF matches exactly what is on
// screen — the same node/edge motion presets the user set in the style panel.
// The loop-length/frame/scale maths lives in gifMath.ts (pure, unit-tested);
// this module holds only the browser capture + encode path.

import { getFontEmbedCSS, toCanvas } from 'html-to-image';
import GIF from 'gif.js';
import workerUrl from 'gif.js/dist/gif.worker.js?url';
import { prepareMotionSnapshot, preparePaperTexture, prepareSvgStyles } from './gifCapture';
import { COLORS } from './appearance';
import {
  GIF_DEFAULTS,
  cycleSeconds,
  exportHeight,
  fitScale,
  frameCount,
  frameDelayMs,
  gifFileName,
  loopAnimationTime,
  reservePaletteColors,
  GIF_PIXEL_BUDGET,
} from './gifMath';

export { GIF_DEFAULTS, cycleSeconds, frameCount, frameDelayMs, fitScale, gifFileName };

type CaptureTiming = {
  seconds: number;
  frame: (elapsed: number) => void;
  snapshot?: { animations: Animation[]; flow: boolean };
};

export interface GifOptions {
  fps: number;
  maxWidth: number;
  quality: number;
  stillSeconds: number;
  upscale: boolean;
  /** A fixed palette keeps colors stable, but gif.js searches it for every pixel. */
  sharedPalette: boolean;
}

/**
 * Capture the given element's animation to a looping GIF.
 * The pixels come from the DOM so the result matches the canvas.
 */
export async function captureGif(
  element: HTMLElement,
  timing: CaptureTiming,
  opts: Partial<GifOptions> = {},
  progress?: (frame: number, total: number) => void,
): Promise<Blob> {
  const { fps, maxWidth, quality, stillSeconds, sharedPalette = true } = { ...GIF_DEFAULTS, ...opts };

  const rect = element.getBoundingClientRect();
  const srcW = Math.max(1, Math.round(rect.width));
  const srcH = Math.max(1, Math.round(rect.height));
  if (srcW < 2 || srcH < 2) throw new Error('The diagram has no capture area');

  const scale = opts.upscale ? maxWidth / srcW : fitScale(srcW, maxWidth);
  const outW = Math.max(1, Math.round(srcW * scale));
  const outH = exportHeight(outW, { width: srcW, height: srcH });

  const seconds = timing.seconds || stillSeconds;
  const maxFrames = Math.floor(GIF_PIXEL_BUDGET / (outW * outH));
  const requestedFrames = timing.seconds ? frameCount(seconds, fps) : 1;
  const frames = opts.fps === undefined ? Math.min(requestedFrames, maxFrames) : requestedFrames;
  const delay = frameDelayMs(frames / seconds);
  if (frames < Math.max(1, Math.floor(seconds)) || frames > maxFrames) throw new Error('GIF exceeds the render memory budget. Reduce fps, size, or animation duration.');

  const bg = getComputedStyle(element).backgroundColor;

  const gif = new GIF({
    workers: 2,
    quality,
    width: outW,
    height: outH,
    repeat: 0, // 0 = loop forever
    background: bg,
    transparent: null,
    workerScript: workerUrl,
  });

  const paletteCanvas = document.createElement('canvas');
  paletteCanvas.width = 256;
  paletteCanvas.height = 256;
  const paletteContext = sharedPalette ? paletteCanvas.getContext('2d') : null;
  if (paletteContext) {
    paletteContext.imageSmoothingEnabled = false;
    paletteContext.fillStyle = bg;
    paletteContext.fillRect(0, 0, 256, 256);
  }
  const samples = Math.min(frames, 16);
  const columns = Math.ceil(Math.sqrt(samples));
  const tileSize = Math.floor(256 / columns);

  await document.fonts.ready;
  const captureOpts = {
    ...captureOptions(srcW, srcH, outW, outH, bg),
    fontEmbedCSS: await getFontEmbedCSS(element),
  };
  const restoreTexture = await preparePaperTexture(element);
  try {
    timing.frame(0);
    const snapshot = timing.snapshot && await prepareMotionSnapshot(element, captureOpts, timing.snapshot.animations, timing.snapshot.flow);
    const reusable = document.createElement('canvas');
    reusable.width = outW;
    reusable.height = outH;
    for (let i = 0; i < frames; i++) {
      timing.frame((i / frames) * seconds);
      const restoreStyles = snapshot ? () => {} : prepareSvgStyles(element);
      try {
        const canvas = snapshot ? reusable : await toCanvas(element, captureOpts);
        if (snapshot) await snapshot(canvas, bg);
        gif.addFrame(canvas, { delay, copy: true });
        const sample = Math.floor(i * samples / frames);
        if (paletteContext && i === Math.ceil(sample * frames / samples)) {
          paletteContext.drawImage(canvas, (sample % columns) * tileSize, Math.floor(sample / columns) * tileSize, tileSize, tileSize);
        }
        if (!snapshot) canvas.width = 0;
      } finally {
        restoreStyles();
      }
      progress?.(i + 1, frames);
    }
    reusable.width = 0;
  } finally {
    restoreTexture();
  }

  if (paletteContext) {
    const paletteEncoder = new GIF({ workers: 1, quality: 1, width: 256, height: 256, workerScript: workerUrl, globalPalette: true });
    paletteEncoder.addFrame(paletteCanvas, { copy: true });
    await new Promise<void>((resolve) => {
      paletteEncoder.on('finished', () => resolve());
      paletteEncoder.render();
    });
    const palette = paletteEncoder.options.globalPalette;
    if (!Array.isArray(palette)) throw new Error('Could not create the GIF color palette');
    const theme = getComputedStyle(element);
    gif.setOption('globalPalette', reservePaletteColors(palette, COLORS.map(color => theme.getPropertyValue(`--mf-${color}`).trim())));
  }

  return new Promise((resolve) => {
    gif.on('finished', resolve);
    gif.render();
  });
}

/** Capture flowchart CSS motion at deterministic times, restoring the live animations afterwards. */
export async function captureFlowGif(
  element: HTMLElement,
  flowSeconds: number,
  frame: ((elapsed: number) => void) | undefined,
  opts: Partial<GifOptions> = {},
  progress?: (frame: number, total: number) => void,
): Promise<Blob> {
  await document.fonts.ready;
  // Finish in-flight layout and selection transitions before taking the snapshot.
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  for (const animation of element.getAnimations({ subtree: true })) {
    const timing = animation.effect?.getTiming();
    if (timing && timing.iterations !== Infinity && animation.playState === 'running') animation.finish();
  }
  await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  const animations = element.getAnimations({ subtree: true }).flatMap(animation => {
    const timing = animation.effect?.getTiming();
    if (!timing || timing.iterations !== Infinity || typeof timing.duration !== 'number' || timing.duration <= 0) return [];
    const period = timing.duration * (timing.direction?.startsWith('alternate') ? 2 : 1) / 1000;
    return [{ animation, period, time: animation.currentTime, state: animation.playState }];
  });
  const seconds = cycleSeconds(animations.map(item => item.period), flowSeconds);
  if (seconds > 30) throw new Error('Animation exceeds the 30 second export limit');
  const flowOpacity = element.style.getPropertyValue('--mf-flow-opacity');
  const flowOpacityPriority = element.style.getPropertyPriority('--mf-flow-opacity');
  const captureAttribute = 'data-mf-gif-capture';
  const originalCaptureAttribute = element.getAttribute(captureAttribute);
  try {
    element.setAttribute(captureAttribute, '');
    for (const { animation } of animations) animation.pause();
    await Promise.all(animations.map(({ animation }) => animation.ready));
    return await captureGif(element, {
      seconds,
      snapshot: { animations: animations.map(item => item.animation), flow: !!frame },
      frame: elapsed => {
        for (const { animation, period } of animations) animation.currentTime = loopAnimationTime(elapsed, seconds, period) * 1000;
        if (frame && flowSeconds) {
          const fade = Math.min(0.35, flowSeconds * 0.15);
          element.style.setProperty('--mf-flow-opacity', String(Math.min(1, (flowSeconds - elapsed) / fade)));
        }
        frame?.(elapsed);
      },
    }, opts, progress);
  } finally {
    if (originalCaptureAttribute === null) element.removeAttribute(captureAttribute);
    else element.setAttribute(captureAttribute, originalCaptureAttribute);
    if (flowOpacity) element.style.setProperty('--mf-flow-opacity', flowOpacity, flowOpacityPriority);
    else element.style.removeProperty('--mf-flow-opacity');
    for (const { animation, time, state } of animations) {
      animation.currentTime = time;
      if (state === 'running') animation.play();
    }
  }
}


function captureOptions(srcW: number, srcH: number, outW: number, outH: number, bg: string) {
  return {
    width: srcW,
    height: srcH,
    canvasWidth: outW,
    canvasHeight: outH,
    backgroundColor: bg,
    pixelRatio: 1,
    skipAutoScale: true,
    // a remote image node whose host refuses CORS can't be inlined; draw it
    // blank instead of failing the frame (embedded data: images always work)
    imagePlaceholder: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
    // skip the transient overlays so the GIF is just the diagram
    filter: (node: HTMLElement) => {
      const cls = typeof node.className === 'string' ? node.className : '';
      return !(
        cls.includes('react-flow__minimap') ||
        cls.includes('react-flow__controls') ||
        cls.includes('react-flow__panel') ||
        cls.includes('mf-flow-order-badge')
      );
    },
  };
}

/** Capture `element` as a PNG `width` px wide. */
export async function captureImage(element: HTMLElement, width: number): Promise<Blob> {
  const rect = element.getBoundingClientRect();
  const srcW = Math.round(rect.width);
  const srcH = Math.round(rect.height);
  if (srcW < 2 || srcH < 2) throw new Error('The diagram has no capture area');
  const bg = getComputedStyle(element).backgroundColor;
  await document.fonts.ready;
  const restoreTexture = await preparePaperTexture(element);
  const restoreStyles = prepareSvgStyles(element);
  try {
    const canvas = await toCanvas(element, captureOptions(srcW, srcH, width, exportHeight(width, rect), bg));
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('Could not encode PNG')), 'image/png'));
  } finally {
    restoreStyles();
    restoreTexture();
  }
}

export async function exportImage(element: HTMLElement, width: number): Promise<void> {
  download(await captureImage(element, width), 'diagram.png');
}

export function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export async function exportGif(
  element: HTMLElement,
  timing: CaptureTiming,
  opts: Partial<GifOptions> = {},
): Promise<void> {
  const blob = await captureGif(element, timing, opts);
  download(blob, gifFileName());
}
