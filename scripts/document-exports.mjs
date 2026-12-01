// Verify each native export against a workspace containing two flowcharts, a sequence, wiki and deck.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import JSZip from 'jszip';

const directory = await mkdtemp(join(tmpdir(), 'marmerlade-exports-'));
const file = join(directory, 'workspace.marmerlade.json');
const client = new Client({ name: 'export-test', version: '1.0.0' });
const node = (id, label, x) => ({ id, label, shape: 'rect', parentId: null, collapsed: false, position: { x, y: 0 } });
const entities = [
  { id: 'first', title: 'First', kind: 'flowchart', nodes: [node('a', 'Wrong diagram', 0)], edges: [] },
  { id: 'second', title: 'Second', kind: 'flowchart', nodes: [{ ...node('b', 'Selected diagram', 0), pageIds: ['wiki'], deckIds: ['deck'] }, node('c', 'Finish', 280)], edges: [{ id: 'e', source: 'b', target: 'c' }] },
  { id: 'seq', title: 'Sequence', kind: 'sequence', source: 'sequenceDiagram\n Alice->>Bob: Hello' },
].map((entity, i) => ({ ...entity, size: { width: 900, height: 650 }, position: { x: i * 1000, y: 0 } }));
const diagram = {
  diagrams: entities, nodes: entities[0].nodes, edges: [], sequence: entities[2].source,
  pages: [{ id: 'wiki', title: 'Documentation', body: '# Introduction\n\n{{diagram}}\n\n' + Array.from({ length: 60 }, (_, i) => `Paragraph ${i}.`).join('\n\n'), updatedAt: 1 }],
  decks: [{ id: 'deck', title: 'Slides', body: '# First\n\n<!-- Presenter note -->\n\n---\n\n# Second\n\n{{diagram}}', updatedAt: 1 }],
};
async function call(name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  const data = JSON.parse(result.content.find(content => content.type === 'text').text);
  assert(!result.isError, `${name}: ${JSON.stringify(data)}`);
  return data;
}
async function finish(job) {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    const result = await call('get_render_job', { jobId: job.jobId });
    if (result.status === 'complete') return result;
    assert.notEqual(result.status, 'failed', JSON.stringify(result));
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw Error('Export did not complete');
}
try {
  await writeFile(file, JSON.stringify({ version: 5, revision: 1, diagram }));
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [resolve('dist/cli.js'), '--file', file], stderr: 'pipe' }));
  const initial = await call('get_workspace');
  for (const [view, id, expected] of [['canvas', 'second', 1], ['canvas', 'seq', 1], ['wiki', 'wiki', 3], ['slides', 'deck', 2]]) {
    let pdfPages;
    for (const format of ['pdf', 'pptx']) {
      const job = await call(`export_${format}`, { revision: initial.revision, view, id, ...(view !== 'canvas' && { nodeId: 'b' }) });
      const completed = await finish(job);
      const bytes = await readFile(completed.file);
      assert.equal(completed.revision, initial.revision);
      assert.equal(completed.bytes, bytes.length);
      if (format === 'pdf') {
        assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
        pdfPages = (bytes.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
        if (view === 'wiki') assert(pdfPages > 1);
        else assert.equal(pdfPages, expected);
      } else {
        const zip = await JSZip.loadAsync(bytes);
        assert.equal(Object.keys(zip.files).filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name)).length, pdfPages);
        if (id === 'second') {
          const slide = await zip.file('ppt/slides/slide1.xml').async('string');
          assert(slide.includes('Selected diagram'));
          assert(!slide.includes('Wrong diagram'));
        }
        if (view === 'slides') assert((await zip.file('ppt/notesSlides/notesSlide1.xml').async('string')).includes('Presenter note'));
      }
      console.log(`PASS: ${view}/${id} ${format} (${bytes.length} bytes)`);
    }
  }
  assert.deepEqual((await call('get_workspace')).diagram, initial.diagram);
  assert.equal((await call('get_workspace')).revision, initial.revision);
} finally {
  await client.close();
  if (process.argv.includes('--keep-output')) console.log('Export artifacts: ' + join(directory, 'marmerlade-output'));
  else await rm(directory, { recursive: true, force: true });
}
