import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { WebSocket } from 'ws';

// serve owns the workspace file and offers the editor and MCP over HTTP behind a trusted origin.
const proxy = 'http://marmerlade.apps.localhost:5476';
const dir = await mkdtemp(join(tmpdir(), 'marmerlade-serve-'));
const file = join(dir, 'workspace.marmerlade.json');
const cli = resolve(process.argv[2] ?? 'dist/cli.js');
const free = await new Promise(done => { const probe = createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)); }); });
const child = spawn(process.execPath, [cli, 'serve', '--file', file, '--port', String(free), '--origin', proxy], { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
let stderr = '';
child.stderr.on('data', data => { stderr += data; });
const base = `http://127.0.0.1:${free}`;
const status = async (path, init = {}) => (await fetch(base + path, init)).status;
// fetch refuses to override Host, so unusual Host values go through a raw request.
const raw = (path, headers) => new Promise((done, fail) => import('node:http').then(({ request }) => { const req = request(base + path, { headers }, res => { res.resume(); done(res.statusCode); }); req.on('error', fail); req.end(); }));
try {
  for (let tries = 0; tries < 100 && !stderr.includes('Marmerlade:'); tries++) await new Promise(done => setTimeout(done, 100));
  assert.ok(stderr.includes(base), `serve listens on the requested port: ${stderr}`);

  assert.equal(await status('/api/bootstrap'), 200);
  assert.equal(await raw('/api/bootstrap', { Host: 'marmerlade.apps.localhost:5476' }), 200, 'trusted origin host');
  assert.equal(await raw('/api/bootstrap', { Host: 'evil.example' }), 403, 'unknown host');
  assert.equal(await status('/api/workspace', { method: 'PUT', headers: { Origin: 'http://evil.example', 'X-Marmerlade-Token': 'x' }, body: '{}' }), 403, 'unknown origin cannot save');
  const socket = (origin) => new Promise(done => { const ws = new WebSocket(`ws://127.0.0.1:${free}/events?token=x`, { origin }); ws.on('open', () => { ws.close(); done('open'); }); ws.on('error', () => done('refused')); ws.on('unexpected-response', () => done('refused')); });
  assert.equal(await socket('http://evil.example'), 'refused', 'unknown origin cannot subscribe');

  // MCP over HTTP: loopback only, never from a browser.
  assert.equal(await status('/mcp'), 405, 'GET is not offered');
  assert.equal(await status('/mcp', { method: 'POST', headers: { Origin: 'http://evil.example', 'Content-Type': 'application/json' }, body: '{}' }), 403, 'a browser origin is refused');
  assert.equal(await status('/mcp', { method: 'POST', headers: { Origin: proxy, 'Content-Type': 'application/json' }, body: '{}' }), 403, 'the trusted origin is refused too');
  assert.equal(await raw('/mcp', { Host: 'marmerlade.apps.localhost:5476' }), 403, 'only the loopback host reaches MCP');

  const connect = async () => { const client = new Client({ name: 'serve-integration', version: '1.0.0' }); await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', base))); return client; };
  const [first, second] = [await connect(), await connect()];
  const names = (await first.listTools()).tools.map(tool => tool.name);
  assert.ok(names.includes('get_workspace') && names.includes('apply_changes'), names.join());
  const read = async client => JSON.parse((await client.callTool({ name: 'get_workspace', arguments: {} })).content[0].text);
  const initial = await read(first);
  assert.equal(initial.url, base);
  const node = { id: 'n', label: 'From session one', shape: 'rect', parentId: null, collapsed: false, position: { x: 0, y: 0 } };
  const commit = await first.callTool({ name: 'apply_changes', arguments: { revision: initial.revision, changes: [{ kind: 'put_node', node }] } });
  assert.ok(!commit.isError, JSON.stringify(commit));
  assert.equal((await read(second)).diagram.nodes[0]?.label, 'From session one', 'two sessions share one workspace');
  assert.equal(JSON.parse(await readFile(file, 'utf8')).diagram.nodes[0].label, 'From session one');
  assert.ok((await second.listResources()).resources.length === 2 && (await second.listPrompts()).prompts.length === 2);
  await Promise.all([first.close(), second.close()]);
  console.log('serve integration passed');
} finally {
  child.kill('SIGTERM');
  await new Promise(done => child.once('exit', done));
  await rm(dir, { recursive: true, force: true });
}
