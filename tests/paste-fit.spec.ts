import { test, expect, type Page } from '@playwright/test';

// Pasted Mermaid opens framed: whatever its shape, the whole diagram sits inside
// its frame's boundaries once the import settles (DEVH-94).

async function paste(page: Page, text: string) {
  await page.goto('/');
  await page.getByRole('button', { name: /paste mermaid/i }).first().click();
  const box = page.locator('.mf-mermaid-text').first();
  await box.focus();
  await page.evaluate((text) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  }, text);
}

async function settle(page: Page, content: string) {
  await page.evaluate(async (content) => {
    await document.fonts.ready;
    let last = '', stable = 0;
    for (let i = 0; i < 240 && stable < 10; i++) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      const current = [...document.querySelectorAll(`.diagram-editor, ${content}`)]
        .map(el => JSON.stringify(el.getBoundingClientRect())).join('|');
      stable = current === last ? stable + 1 : 0;
      last = current;
    }
  }, content);
}

async function expectInsideFrame(page: Page, content: string) {
  await settle(page, content);
  const { frame, rects } = await page.evaluate((content) => ({
    frame: document.querySelector('.diagram-editor')!.getBoundingClientRect().toJSON(),
    rects: [...document.querySelectorAll(content)].map(el => el.getBoundingClientRect().toJSON()),
  }), content);
  expect(rects.length).toBeGreaterThan(0);
  for (const r of rects) {
    expect(r.left).toBeGreaterThanOrEqual(frame.left - 1);
    expect(r.top).toBeGreaterThanOrEqual(frame.top - 1);
    expect(r.right).toBeLessThanOrEqual(frame.right + 1);
    expect(r.bottom).toBeLessThanOrEqual(frame.bottom + 1);
  }
}

const chain = (direction: string) =>
  [`flowchart ${direction}`, ...Array.from({ length: 14 }, (_, i) => `  n${i}[Step number ${i}] --> n${i + 1}[Step number ${i + 1}]`)].join('\n');
const flowcharts = { tall: chain('TD'), wide: chain('LR'), small: 'flowchart LR\n  a[Start] --> b[End]' };
const flowNodes = '.diagram-editor .react-flow__node';

for (const [name, source] of Object.entries(flowcharts)) {
  test(`a pasted ${name} flowchart fits inside its diagram frame`, async ({ page }) => {
    await paste(page, source);
    // the import is done once Mermaid has drawn: nodes take its sizes and the frame grows to fit
    await expect(page.locator(`${flowNodes} .mf-node.is-sized`).first()).toBeVisible();
    await expectInsideFrame(page, flowNodes);
  });
}

test('the fitted view of a pasted flowchart is kept when it is reopened', async ({ page }) => {
  await paste(page, flowcharts.wide);
  await expect(page.locator(`${flowNodes} .mf-node.is-sized`).first()).toBeVisible();
  await expectInsideFrame(page, flowNodes);
  await page.mouse.click(40, 500);
  await expect(page.locator('.diagram-editor')).toHaveCount(0);
  await page.locator('.diagram-preview').first().dblclick();
  await expect(page.locator(flowNodes).first()).toBeVisible();
  await expectInsideFrame(page, flowNodes);
});

test('a pasted long sequence diagram fits inside its diagram frame', async ({ page }) => {
  const steps = Array.from({ length: 16 }, (_, i) => `  ${i % 2 ? 'B->>A' : 'A->>B'}: message number ${i}`);
  await paste(page, ['sequenceDiagram', '  participant A as Client', '  participant B as Server', ...steps].join('\n'));
  const drawing = '.diagram-editor .sq-drawing svg';
  await expect(page.locator(drawing).first()).toBeVisible();
  await expectInsideFrame(page, drawing);
});
