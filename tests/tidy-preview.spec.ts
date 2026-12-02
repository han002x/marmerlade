import { test, expect, type Page } from '@playwright/test';

// A pasted flowchart is tidied into the layout its preview shows, so opening a
// diagram looks like the diagram did on the board.
const source = [
  'flowchart LR',
  '  user([User]) -->|HTTPS| lb{Balancer}',
  '  subgraph web [Web]',
  '    w1[Web 1]',
  '    w2[Web 2]',
  '  end',
  '  lb --> w1',
  '  lb -->|spare| w2',
  '  w1 --> db[(Database)]',
  '  w2 --> db',
  '  db -.->|replicate| replica[(Replica)]',
  '  replica --> lb',
].join('\n');
const ids = ['user', 'lb', 'w1', 'w2', 'db', 'replica'];

type Centres = Record<string, { x: number; y: number }>;

async function centres(page: Page, scope: string): Promise<Centres> {
  return page.evaluate(({ ids, scope }) => {
    const out: Centres = {};
    for (const id of ids) {
      const element = document.querySelector(`${scope} .react-flow__node[data-id="${id}"]`);
      if (!element) continue;
      const r = element.getBoundingClientRect();
      out[id] = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }
    return out;
  }, { ids, scope });
}

test('a pasted flowchart opens laid out as its preview shows it', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /paste mermaid/i }).first().click();
  const box = page.locator('.mf-mermaid-text').first();
  await box.focus();
  await page.evaluate((text) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  }, source);
  await expect(page.locator('.diagram-editor .react-flow__node[data-id="replica"]')).toBeVisible();
  await expect(box).toHaveValue(/^flowchart LR/);
  // the preview layout lands once Mermaid has drawn: nodes then take its sizes
  await expect(page.locator('.diagram-editor .react-flow__node[data-id="user"] .mf-node.is-sized')).toBeVisible();
  await page.evaluate(async () => {
    await document.fonts.ready;
    let last = '', stable = 0;
    for (let i = 0; i < 120 && stable < 4; i++) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      const current = [...document.querySelectorAll('.diagram-editor .react-flow__node')]
        .map(el => JSON.stringify(el.getBoundingClientRect())).join('|');
      stable = current === last ? stable + 1 : 0;
      last = current;
    }
  });
  const editor = await centres(page, '.diagram-editor');

  // close the diagram: the board draws its preview
  await page.mouse.click(40, 500);
  await expect(page.locator('.diagram-editor')).toHaveCount(0);
  await expect.poll(async () => Object.keys(await centres(page, '.diagram-preview')).length).toBe(ids.length);
  const preview = await centres(page, '.diagram-preview');

  for (const id of ids) {
    expect(Math.abs(editor[id].x - preview[id].x), `${id} x`).toBeLessThan(1);
    expect(Math.abs(editor[id].y - preview[id].y), `${id} y`).toBeLessThan(1);
  }
});
