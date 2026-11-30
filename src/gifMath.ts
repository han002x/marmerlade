// Pure maths for GIF export, kept free of any browser/DOM imports so it can be
// unit-tested under `node --experimental-strip-types` (scripts/gif.ts).

// gif.js keeps an RGBA copy of every frame until encoding finishes.
export const GIF_PIXEL_BUDGET = 64_000_000;

/** Fixed, size-conscious defaults — no dialog (zero-config export). */
export const GIF_DEFAULTS = {
  /** frames per second of the captured animation */
  fps: 12,
  /** longest side of the output, in px (frames are downscaled to fit) */
  maxWidth: 900,
  /** gif.js quality: lower is better/slower; 10 keeps files small and sharp */
  quality: 10,
  /** seconds a still (no animation) GIF should last */
  stillSeconds: 1,
} as const;

/** Use the recorded flow's loop, or the longest visible animation period. */
export function cycleSeconds(periods: number[], flowSeconds = 0): number {
  return flowSeconds || Math.max(0, ...periods);
}

/** Number of frames to capture for a cycle of `seconds` at `fps` (>= 1). */
export function frameCount(seconds: number, fps: number): number {
  return Math.max(1, Math.round(seconds * fps));
}

/** Per-frame delay in ms from an fps (gif.js wants whole milliseconds). */
export function frameDelayMs(fps: number): number {
  return Math.max(1, Math.round(1000 / fps));
}

/** Seek an animation through a whole number of cycles over the GIF loop. */
export function loopAnimationTime(elapsed: number, loop: number, period: number): number {
  return elapsed * Math.max(1, Math.round(loop / period)) * period / loop;
}

/** Keep exact theme colors by replacing the least distinct unreserved entries. */
export function reservePaletteColors(palette: number[], colors: string[]): number[] {
  const result = palette.slice();
  const reserved = new Set<number>();
  const distance = (a: number, b: number) =>
    (result[a] - result[b]) ** 2 +
    (result[a + 1] - result[b + 1]) ** 2 +
    (result[a + 2] - result[b + 2]) ** 2;
  for (const color of colors) {
    if (!/^#[\da-f]{6}$/i.test(color)) continue;
    const rgb = [1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16));
    let slot = -1;
    for (let i = 0; i < result.length; i += 3) {
      if (rgb.every((value, channel) => result[i + channel] === value)) {
        slot = i;
        break;
      }
    }
    if (slot < 0) {
      let best = Infinity;
      for (let i = 0; i < result.length; i += 3) {
        if (reserved.has(i)) continue;
        for (let j = 0; j < result.length; j += 3) {
          if (i === j) continue;
          const d = distance(i, j);
          if (d < best) {
            best = d;
            slot = i;
          }
        }
      }
      if (slot < 0) break;
      result.splice(slot, 3, ...rgb);
    }
    reserved.add(slot);
  }
  return result;
}

/**
 * Scale factor (<= 1) that fits a source width into `maxWidth`. A source at or
 * below the cap is captured 1:1.
 */
export function fitScale(sourceWidth: number, maxWidth: number): number {
  if (sourceWidth <= 0) return 1;
  return Math.min(1, maxWidth / sourceWidth);
}

export function exportHeight(width: number, source: { width: number; height: number }): number {
  return Math.max(1, Math.round(Math.round(source.height) * width / Math.max(1, Math.round(source.width))));
}

/** The download filename for the exported GIF. */
export function gifFileName(): string {
  return 'diagram.gif';
}
