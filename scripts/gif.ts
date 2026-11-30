// GIF export maths check: the loop length tracks the slowest animated element,
// frame counts/delays follow the fps, and frames downscale to the width cap.
// Run with: node --experimental-strip-types scripts/gif.ts
import {
  GIF_DEFAULTS,
  cycleSeconds,
  fitScale,
  frameCount,
  frameDelayMs,
  gifFileName,
  loopAnimationTime,
} from '../src/gifMath.ts';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { prepareSvgStyles } from '../src/gifCapture.ts';

let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (!ok) {
    failed++;
    console.error(`FAIL: ${name}`, detail ?? '');
  }
};

check('no animation => 0 cycle', cycleSeconds([]) === 0);
check('longest visible period wins', cycleSeconds([0.8, 3]) === 3);
check('flow takes priority', cycleSeconds([6], 4.05) === 4.05);

// frameCount / frameDelayMs: follow fps, never below 1
check('frames round to nearest', frameCount(1.6, 12) === 19, frameCount(1.6, 12));
check('at least one frame', frameCount(0, 12) === 1);
check('delay from fps', frameDelayMs(12) === 83, frameDelayMs(12));
check('delay never zero', frameDelayMs(10000) === 1);
check('mixed animation cycles meet at loop boundary', Math.abs(loopAnimationTime(6, 6, 1.6) - 6.4) < 1e-9);
check('mixed animation cycles advance evenly', Math.abs(loopAnimationTime(3, 6, 1.6) - 3.2) < 1e-9);
check('long animation completes at least one cycle', loopAnimationTime(2, 2, 3) === 3);

// fitScale: cap the longest side, never upscale
check('wide source scales down', fitScale(1800, 900) === 0.5);
check('small source stays 1:1', fitScale(400, 900) === 1);
check('exact cap stays 1:1', fitScale(900, 900) === 1);
check('zero width is safe', fitScale(0, 900) === 1);

// defaults + filename sanity
check('defaults are size-conscious', GIF_DEFAULTS.maxWidth === 900 && GIF_DEFAULTS.fps === 12);
check('filename', gifFileName() === 'diagram.gif');

// A standalone SVG clone must retain the stylesheet's node fills and edge ink.
const dom = new JSDOM(`<!doctype html><style>
  .fill { fill: #ffffff; stroke: none; }
  .edge { fill: none; stroke: #3a352e; stroke-width: 2px; stroke-dasharray: 5 5; }
</style><div id="diagram"><svg>
  <g><path class="fill" d="M0 0h20v20H0z" /></g>
  <path class="edge" style="opacity: 0.7" d="M0 0L20 20" />
</svg></div>`);
const element = dom.window.document.getElementById('diagram');
assert.ok(element);
Object.assign(globalThis, { getComputedStyle: dom.window.getComputedStyle.bind(dom.window) });
const original = element.innerHTML;
const restoreStyles = prepareSvgStyles(element);
try {
  const clone = element.cloneNode(true);
  assert.ok(clone instanceof dom.window.HTMLElement);
  const fill = clone.querySelector('.fill');
  assert.ok(fill instanceof dom.window.SVGElement);
  assert.equal(fill.style.fill, 'rgb(255, 255, 255)');
  const edge = clone.querySelector('.edge');
  assert.ok(edge instanceof dom.window.SVGElement);
  assert.equal(edge.style.fill, 'rgba(0, 0, 0, 0)');
  assert.equal(edge.style.stroke, 'rgb(58, 53, 46)');
  assert.equal(edge.style.strokeWidth, '2px');
  assert.equal(edge.style.strokeDasharray, '5 5');
  assert.equal(edge.style.opacity, '0.7');
} finally {
  restoreStyles();
}
assert.equal(element.innerHTML, original, 'capture must restore the original inline styles');
dom.window.close();

if (failed) process.exit(1);
console.log('PASS: gif cycle length, frame maths, scaling and SVG capture styles');
