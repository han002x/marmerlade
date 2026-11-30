import { toSvg } from 'html-to-image';

/** Rasterize the paper's SVG filter before nesting it inside the capture SVG. */
export async function preparePaperTexture(element: HTMLElement): Promise<() => void> {
  const grain = getComputedStyle(element).getPropertyValue('--mf-grain').trim();
  const url = grain.match(/^url\((['"]?)(.*?)\1\)$/)?.[2];
  if (!url) return () => {};

  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Cannot create the GIF texture canvas');
  context.drawImage(image, 0, 0);

  const original = element.style.getPropertyValue('--mf-grain');
  const priority = element.style.getPropertyPriority('--mf-grain');
  element.style.setProperty('--mf-grain', `url("${canvas.toDataURL()}")`);
  return () => {
    if (original) element.style.setProperty('--mf-grain', original, priority);
    else element.style.removeProperty('--mf-grain');
  };
}

// SVG descendants are deep-cloned by html-to-image. Keep their paint and
// geometry without multiplying hundreds of unrelated CSS properties per path.
const SVG_PROPERTIES = [
  'alignment-baseline', 'baseline-shift', 'clip-path', 'clip-rule', 'color',
  'color-interpolation', 'color-interpolation-filters', 'color-rendering',
  'direction', 'display', 'dominant-baseline', 'fill', 'fill-opacity',
  'fill-rule', 'filter', 'flood-color', 'flood-opacity', 'font-family',
  'font-size', 'font-stretch', 'font-style', 'font-variant', 'font-weight',
  'image-rendering', 'letter-spacing', 'lighting-color', 'marker-end',
  'marker-mid', 'marker-start', 'mask', 'opacity', 'overflow', 'paint-order',
  'shape-rendering', 'stop-color', 'stop-opacity', 'stroke', 'stroke-dasharray',
  'stroke-dashoffset', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit',
  'stroke-opacity', 'stroke-width', 'text-anchor', 'text-decoration',
  'text-rendering', 'transform', 'transform-box', 'transform-origin',
  'unicode-bidi', 'vector-effect', 'visibility', 'white-space', 'word-spacing',
];

/** Preserve SVG descendant styles that html-to-image's deep SVG clone skips. */
export function prepareSvgStyles(element: HTMLElement): () => void {
  // Read first so writing an ancestor's styles cannot change a child's snapshot.
  const snapshots = Array.from(element.querySelectorAll<SVGElement>('svg *'), (node) => {
    const computed = getComputedStyle(node);
    return {
      node,
      original: node.getAttribute('style'),
      properties: SVG_PROPERTIES.map((name) => [name, computed.getPropertyValue(name)] as const),
    };
  });
  for (const { node, properties } of snapshots) {
    for (const [name, value] of properties) node.style.setProperty(name, value);
  }
  return () => {
    for (const { node, original } of snapshots) {
      if (original === null) node.removeAttribute('style');
      else node.setAttribute('style', original);
    }
  };
}

type MotionTarget = HTMLElement | SVGElement;

/** Freeze geometry and embedded resources once; only repaint animated properties. */
export async function prepareMotionSnapshot(
  element: HTMLElement,
  options: Parameters<typeof toSvg>[1],
  animations: Animation[],
  flow: boolean,
) {
  const properties = new Map<MotionTarget, Set<string>>();
  const track = (target: MotionTarget, names: string[]) => {
    const set = properties.get(target) ?? new Set<string>();
    names.forEach(name => set.add(name));
    properties.set(target, set);
  };
  for (const animation of animations) {
    const effect = animation.effect;
    if (!(effect instanceof KeyframeEffect)) continue;
    const target = effect.target;
    if (!(target instanceof HTMLElement || target instanceof SVGElement)) continue;
    track(target, effect.getKeyframes().flatMap(keyframe => Object.keys(keyframe))
      .filter(name => !['offset', 'computedOffset', 'easing', 'composite'].includes(name))
      .map(name => name.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase())));
  }
  if (flow) {
    for (const target of element.querySelectorAll<MotionTarget>('.mf-flow-node, .mf-flow-trace, .mf-flow-arrow')) {
      track(target, ['filter', 'stroke-dashoffset', 'opacity']);
    }
  }
  const attribute = 'data-mf-gif-target';
  const targets = Array.from(properties, ([target, names], index) => ({
    target, names, id: String(index), original: target.getAttribute(attribute),
  }));
  for (const { target, id } of targets) target.setAttribute(attribute, id);
  const restoreStyles = prepareSvgStyles(element);
  let svg: string;
  try {
    svg = await toSvg(element, options);
  } finally {
    restoreStyles();
    for (const { target, original } of targets) {
      if (original === null) target.removeAttribute(attribute);
      else target.setAttribute(attribute, original);
    }
  }
  const document = new DOMParser().parseFromString(decodeURIComponent(svg.slice(svg.indexOf(',') + 1)), 'image/svg+xml');
  if (document.querySelector('parsererror')) throw new Error('Could not parse the GIF snapshot');
  const updates = targets.flatMap(({ target, names, id }) => {
    const clone = document.querySelector<MotionTarget>(`[${attribute}="${id}"]`);
    return clone ? [{ target, names, clone }] : [];
  });
  const serializer = new XMLSerializer();
  return async (canvas: HTMLCanvasElement, background: string) => {
    for (const { target, names, clone } of updates) {
      const style = getComputedStyle(target);
      for (const name of names) clone.style.setProperty(name, style.getPropertyValue(name));
    }
    const image = new Image();
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(serializer.serializeToString(document));
    await image.decode();
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Cannot create the GIF capture canvas');
    context.fillStyle = background;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
  };
}
