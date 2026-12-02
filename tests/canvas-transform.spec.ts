import { test, expect, type Locator, type Page } from '@playwright/test';

const node = (id: string, label: string, x: number, y: number, parentId: string | null = null) => ({
  id, label, shape: 'rect', position: { x, y }, parentId, collapsed: false,
});
const source = 'sequenceDiagram\n  participant A as Alice\n  participant B as Bob\n  A->>B: First\n  B->>A: Second';
const flow = {
  id: 'flow', title: 'Flow', kind: 'flowchart', position: { x: 0, y: 0 }, size: { width: 900, height: 650 },
  nodes: [
    node('group', 'Service', 0, 0),
    node('a', 'Alpha with a longer label', 0, 0, 'group'),
    node('b', 'Beta', 320, 160, 'group'),
    node('c', 'Outside', 570, 120),
  ],
  edges: [
    { id: 'first', source: 'a', target: 'b', label: 'request', route: {
      sourceSide: 'right', targetSide: 'left', from: { x: 0, y: 0 }, to: { x: 320, y: 160 },
      points: [{ x: 220, y: 24 }, { x: 220, y: 184 }], label: { x: 220, y: 90 },
    } },
    { id: 'second', source: 'b', target: 'a', label: 'response' },
    { id: 'third', source: 'group', target: 'c', label: 'outside' },
  ],
};
const sequence = {
  id: 'seq', title: 'Sequence', kind: 'sequence', position: { x: 1020, y: 0 }, size: { width: 900, height: 650 }, source,
  styles: { 'p:A': { sloppiness: 2, stroke: '#c8442b' }, 's:2': { sloppiness: 1, stroke: '#3b5b9a' } },
};

type Box = { x: number; y: number; width: number; height: number };
async function box(locator: Locator): Promise<Box> {
  await expect(locator).toBeVisible();
  let rect: Box | null = null;
  await expect.poll(async () => {
    rect = await locator.boundingBox();
    return rect !== null;
  }).toBe(true);
  if (!rect) throw new Error('Expected visible geometry');
  return rect;
}
const center = (rect: Box) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
async function drag(page: Page, at: { x: number; y: number }, dx: number, dy: number, verify?: () => Promise<void>) {
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + dx, at.y + dy, { steps: 15 });
  await verify?.();
  await page.mouse.up();
}
function closeEnough(actual: Box, expected: Box, tolerance = 1) {
  expect(Math.abs(actual.x - expected.x)).toBeLessThan(tolerance);
  expect(Math.abs(actual.y - expected.y)).toBeLessThan(tolerance);
  expect(Math.abs(actual.width - expected.width)).toBeLessThan(tolerance);
  expect(Math.abs(actual.height - expected.height)).toBeLessThan(tolerance);
}
async function sameBox(locator: Locator, expected: Box) {
  await expect.poll(async () => {
    const actual = await locator.boundingBox();
    return actual ? Math.max(...(['x', 'y', 'width', 'height'] as const).map((key) => Math.abs(actual[key] - expected[key]))) : Infinity;
  }).toBeLessThan(1);
}
function pane(page: Page) {
  return page.locator('#workspace-flow > .react-flow__renderer > .react-flow__pane');
}
async function closeDiagram(page: Page) {
  const point = await pane(page).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    for (let y = rect.top + 100; y < rect.bottom - 100; y += 25)
      for (let x = rect.left + 8; x < rect.right - 8; x += 25)
        if (document.elementFromPoint(x, y) === element) return { x, y };
    throw new Error('No exposed workspace background');
  });
  await page.mouse.click(point.x, point.y);
  await expect(page.locator('.diagram-editor')).toHaveCount(0);
}
function frame(page: Page, id: string) {
  return page.locator(`.diagram-entity[data-diagram-id="${id}"]`);
}
function editor(page: Page, id: string) {
  return page.locator(`.diagram-editor[data-diagram-id="${id}"]`);
}
function card(root: Locator, id: string) {
  return root.locator(`.react-flow__node[data-id="${id}"] .mf-node`);
}
async function openDiagram(page: Page, id: string) {
  const point = await frame(page, id).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    for (let y = rect.top + 48; y < rect.bottom - 16; y += 20)
      for (let x = rect.left + 12; x < rect.right - 16; x += 20) {
        const hit = document.elementFromPoint(x, y);
        if (hit?.closest('.diagram-entity') === element && !hit.closest('button,input')) return { x, y };
      }
    throw new Error('No exposed diagram content');
  });
  await page.mouse.click(point.x, point.y);
  await expect(editor(page, id)).toBeVisible();
}
test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.addInitScript(({ flow, sequence }) => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.setItem('marmerlade.diagram', JSON.stringify({
      version: 5, diagram: { nodes: flow.nodes, edges: flow.edges, sequence: sequence.source, diagrams: [flow, sequence] },
    }));
  }, { flow, sequence });
  await page.goto('/');
  await expect(card(editor(page, 'flow'), 'a')).toBeVisible();
  await expect(frame(page, 'seq').locator('[data-et="participant"][data-id="A"]')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
});

test('opening and closing a flowchart preserves cards, group bounds, and labels', async ({ page }) => {
  const root = editor(page, 'flow');
  const active = await Promise.all([
    box(card(root, 'a')), box(card(root, 'b')), box(root.locator('.mf-sheet')),
    box(root.getByText('request', { exact: true })), box(root.getByText('response', { exact: true })),
  ]);
  const outer = await box(frame(page, 'flow'));
  await closeDiagram(page);
  const preview = frame(page, 'flow');
  for (const [index, locator] of [
    card(preview, 'a'), card(preview, 'b'), preview.locator('.mf-sheet'),
    preview.getByText('request', { exact: true }), preview.getByText('response', { exact: true }),
  ].entries()) await sameBox(locator, active[index]);
  await openDiagram(page, 'flow');
  await sameBox(frame(page, 'flow'), outer);
  await sameBox(card(root, 'a'), active[0]);
});

test('frame dragging and resizing carry the active editor and preserve the resulting drawing on deselect', async ({ page }) => {
  const outer = frame(page, 'flow');
  const root = editor(page, 'flow');
  const before = await box(outer);
  const alpha = await box(card(root, 'a'));
  await drag(page, { x: before.x + before.width - 22, y: before.y + 12 }, 62, 47, async () => {
    const moved = await box(outer);
    const movedAlpha = await box(card(root, 'a'));
    expect(moved.x - before.x).toBeGreaterThan(45);
    closeEnough(movedAlpha, { ...alpha, x: alpha.x + moved.x - before.x, y: alpha.y + moved.y - before.y });
  });
  const moved = await box(outer);
  const handle = page.locator('.diagram-board > .mf-transforms').getByRole('button', { name: 'Resize bottom right' });
  await drag(page, center(await box(handle)), 55, 40);
  await expect.poll(async () => (await box(outer)).width).toBeGreaterThan(moved.width + 40);
  const after = await box(card(root, 'a'));
  expect(after.width).toBeGreaterThan(alpha.width);
  await closeDiagram(page);
  await sameBox(card(outer, 'a'), after);
  await openDiagram(page, 'flow');
  await sameBox(card(root, 'a'), after);
});

test('moving and resizing elements holds the camera, preserves the preview, and undoes each move independently', async ({ page }) => {
  const root = editor(page, 'flow');
  const a = card(root, 'a');
  const b = card(root, 'b');
  const before = await box(a);
  const fixed = await box(b);
  await drag(page, center(before), 44, 28);
  const once = await box(a);
  expect(once.x - before.x).toBeGreaterThan(30);
  await sameBox(b, fixed);
  await drag(page, center(once), 33, 25);
  await expect.poll(async () => (await box(a)).x).toBeGreaterThan(once.x + 20);
  await page.keyboard.press('ControlOrMeta+z');
  await sameBox(a, once);
  await page.keyboard.press('ControlOrMeta+z');
  await sameBox(a, before);
  await drag(page, center(before), 44, 28);
  const afterMove = await box(a);
  const handle = root.getByRole('button', { name: 'Resize bottom right' });
  await drag(page, center(await box(handle)), 24, 18);
  await expect.poll(async () => (await box(a)).width).toBeGreaterThan(afterMove.width + 15);
  const resized = await box(a);
  await closeDiagram(page);
  await sameBox(card(frame(page, 'flow'), 'a'), resized);
  await openDiagram(page, 'flow');
  await sameBox(a, resized);

  await expect.poll(async () => page.evaluate(() => {
    const raw = localStorage.getItem('marmerlade.diagram');
    return raw && JSON.parse(raw).diagram.diagrams.find((d: { id: string }) => d.id === 'flow')?.camera?.zoom;
  })).toBeGreaterThan(0);
  const readModel = () => page.evaluate(() => {
    const raw = localStorage.getItem('marmerlade.diagram');
    return raw && JSON.parse(raw).diagram.diagrams.find((d: { id: string }) => d.id === 'flow').nodes.find((n: { id: string }) => n.id === 'a');
  });
  await expect.poll(async () => (await readModel())?.size?.width ?? 0).toBeGreaterThan(120);
  expect((await readModel()).position.x).toBeGreaterThan(30);
  await page.reload();
  await expect(a).toBeVisible();
  await sameBox(a, resized);
});

test('moving an expanded group translates its children by the same amount and keeps the group drawing intact', async ({ page }) => {
  const root = editor(page, 'flow');
  const a = card(root, 'a'), b = card(root, 'b'), c = card(root, 'c');
  const beforeA = await box(a), beforeB = await box(b), beforeC = await box(c);
  const route = root.locator('.react-flow__edge[data-id="first"] .react-flow__edge-path');
  const beforeRoute = await box(route);
  const title = await box(root.locator('.mf-sheet-title'));
  await drag(page, center(title), 37, 30);
  const afterA = await box(a), afterB = await box(b);
  expect(afterA.x - beforeA.x).toBeGreaterThan(24);
  closeEnough(afterB, { ...beforeB, x: beforeB.x + afterA.x - beforeA.x, y: beforeB.y + afterA.y - beforeA.y });
  await sameBox(c, beforeC);
  await sameBox(route, { ...beforeRoute, x: beforeRoute.x + afterA.x - beforeA.x, y: beforeRoute.y + afterA.y - beforeA.y });
  await closeDiagram(page);
  await sameBox(card(frame(page, 'flow'), 'a'), afterA);
  await sameBox(card(frame(page, 'flow'), 'b'), afterB);
});

test('sequence preview and editor share geometry before and after lane and message reordering', async ({ page }) => {
  const outer = frame(page, 'seq');
  const root = editor(page, 'seq');
  const participant = (scope: Locator, id: string) => scope.locator(`[data-et="participant"][data-id="${id}"]`);
  const before = await box(participant(outer, 'A'));
  const beforeB = await box(participant(outer, 'B'));
  await openDiagram(page, 'seq');
  await sameBox(participant(root, 'A'), before);
  await sameBox(participant(root, 'B'), beforeB);
  const grab = center(await box(root.locator('.react-flow__node[data-id="actor:A"]')));
  const target = center(await box(root.locator('.react-flow__node[data-id="actor:B"]')));
  await drag(page, grab, target.x - grab.x, 0, async () => {
    const line = root.locator('line[data-et="message"]').first();
    const original = await line.getAttribute('x1');
    const ink = line.locator('xpath=following-sibling::*[1]');
    await expect(ink).toHaveAttribute('data-sq-ink', '');
    expect(Number(original)).toBeGreaterThan(200);
  });
  await expect.poll(async () => (await box(participant(root, 'A'))).x).toBeGreaterThan(before.x + 30);
  const first = root.locator('.messageText').filter({ hasText: 'First' });
  const second = root.locator('.messageText').filter({ hasText: 'Second' });
  const one = center(await box(first));
  const two = center(await box(second));
  await drag(page, one, 0, two.y - one.y);
  await expect.poll(async () => (await box(first)).y).toBeGreaterThan((await box(second)).y);
  const after = await box(participant(root, 'A'));
  const afterFirst = await box(first);
  await closeDiagram(page);
  await sameBox(participant(outer, 'A'), after);
  await sameBox(outer.locator('.messageText').filter({ hasText: 'First' }), afterFirst);
  await expect(outer.locator('[data-et="participant"][data-id="A"] path[data-sq-ink]')).toHaveCSS('stroke', 'rgb(200, 68, 43)');
});

test('selection does not resize auto-sized cards, and both diagram modes stay aligned at another zoom', async ({ page }) => {
  const root = editor(page, 'flow');
  const a = card(root, 'a');
  const original = await box(a);
  await a.click();
  await sameBox(a, original);
  await closeDiagram(page);
  await sameBox(card(frame(page, 'flow'), 'a'), original);

  await page.locator('#workspace-flow > .react-flow__controls .react-flow__controls-zoomout').click();
  await expect.poll(async () => (await box(card(frame(page, 'flow'), 'a'))).width).toBeLessThan(original.width - 5);
  const zoomed = await box(card(frame(page, 'flow'), 'a'));
  const seqPreview = frame(page, 'seq').locator('[data-et="participant"][data-id="A"]');
  const zoomedSequence = await box(seqPreview);
  await openDiagram(page, 'flow');
  await sameBox(a, zoomed);
  await drag(page, center(zoomed), 33, 29);
  const moved = await box(a);
  expect(moved.x - zoomed.x).toBeGreaterThan(20);
  expect(moved.y - zoomed.y).toBeGreaterThan(18);
  await closeDiagram(page);
  await sameBox(card(frame(page, 'flow'), 'a'), moved);
  await openDiagram(page, 'seq');
  await sameBox(editor(page, 'seq').locator('[data-et="participant"][data-id="A"]'), zoomedSequence);
});

test('moving multiple selected frames translates each frame and its contents together', async ({ page }) => {
  const flowFrame = frame(page, 'flow'), seqFrame = frame(page, 'seq');
  const flowBefore = await box(flowFrame), seqBefore = await box(seqFrame);
  const alpha = await box(card(editor(page, 'flow'), 'a'));
  const alice = await box(seqFrame.locator('[data-et="participant"][data-id="A"]'));
  const seqGrab = { x: seqBefore.x + seqBefore.width - 35, y: seqBefore.y + 12 };
  await page.keyboard.down('Control');
  await page.mouse.click(seqGrab.x, seqGrab.y);
  await page.keyboard.up('Control');
  await expect(page.locator('#workspace-flow > .react-flow__renderer > .react-flow__pane > .react-flow__viewport > .react-flow__nodes > .react-flow__node.selected')).toHaveCount(2);
  await drag(page, { x: flowBefore.x + flowBefore.width - 35, y: flowBefore.y + 12 }, 35, 37);
  const flowAfter = await box(flowFrame);
  const dx = flowAfter.x - flowBefore.x, dy = flowAfter.y - flowBefore.y;
  expect(dx).toBeGreaterThan(20);
  expect(dy).toBeGreaterThan(20);
  closeEnough(await box(seqFrame), { ...seqBefore, x: seqBefore.x + dx, y: seqBefore.y + dy });
  closeEnough(await box(card(editor(page, 'flow'), 'a')), { ...alpha, x: alpha.x + dx, y: alpha.y + dy });
  closeEnough(await box(seqFrame.locator('[data-et="participant"][data-id="A"]')), { ...alice, x: alice.x + dx, y: alice.y + dy });
  await closeDiagram(page);
  await sameBox(card(flowFrame, 'a'), { ...alpha, x: alpha.x + dx, y: alpha.y + dy });
});

test('an expanded group and its selected child move only once when dragged together', async ({ page }) => {
  const root = editor(page, 'flow');
  const a = card(root, 'a'), b = card(root, 'b');
  const beforeA = await box(a), beforeB = await box(b);
  await root.locator('.mf-sheet-title').click();
  await a.click({ modifiers: ['Control'] });
  await expect(root.locator('.react-flow__node.selected')).toHaveCount(2);
  await drag(page, center(beforeA), 40, 42);
  const afterA = await box(a), afterB = await box(b);
  expect(afterA.x - beforeA.x).toBeGreaterThan(25);
  closeEnough(afterB, { ...beforeB, x: beforeB.x + afterA.x - beforeA.x, y: beforeB.y + afterA.y - beforeA.y });
  await page.keyboard.press('ControlOrMeta+z');
  await sameBox(a, beforeA);
  await sameBox(b, beforeB);
});

test('resizing from the top-left keeps the opposite edge fixed and Escape cancels a resize', async ({ page }) => {
  const outer = frame(page, 'flow');
  const before = await box(outer);
  const handles = page.locator('.diagram-board > .mf-transforms');
  const handle = handles.getByRole('button', { name: 'Resize top left' });
  const corner = center(await box(handle));
  await page.mouse.move(corner.x, corner.y);
  await page.mouse.down();
  await page.mouse.move(corner.x - 45, corner.y - 30, { steps: 10 });
  await expect.poll(async () => (await box(outer)).width).toBeGreaterThan(before.width + 30);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await sameBox(outer, before);

  await drag(page, center(await box(handle)), -45, -30);
  const after = await box(outer);
  expect(after.width).toBeGreaterThan(before.width + 30);
  expect(Math.abs(after.x + after.width - before.x - before.width)).toBeLessThan(1);
  expect(Math.abs(after.y + after.height - before.y - before.height)).toBeLessThan(1);
  await page.keyboard.press('ControlOrMeta+z');
  await sameBox(outer, before);
});
