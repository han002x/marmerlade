#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { diagramEntities, projectDiagrams } from '../src/diagramEntities.ts';
import { remapSequenceStyles } from '../src/sequence/styleMap.ts';
import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import open from 'open';
import { changeSchema, parseDiagram } from '../src/workspaceSchema.ts';
import { applyChanges, openWorkspace } from './workspace.ts';
import { serveWorkspace } from './http.ts';
import { mergeDiagram, parseMermaid, toMermaid } from '../src/mermaid/io.ts';
import { layout } from '../src/layout.ts';
import { createRenderer } from './renderer.ts';
import { diagnoseEnvironment } from './environment.ts';
import { hostNames, setupProject } from './setup.ts';
import { version } from './version.ts';
import { isSequence, validateSequence } from '../src/sequence/model.ts';
import { diagramKindSchema, previewRequestSchema, gifRequestSchema, pptxRequestSchema } from '../src/renderContract.ts';
import { ICONS } from '../src/icons/catalog.ts';

const table = z.record(z.string(), z.unknown());
async function readStdin() {
  let text = '';
  for await (const chunk of process.stdin) text += String(chunk);
  return text;
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    file: { type: 'string', default: './diagram.marmerlade.json' }, help: { type: 'boolean' }, version: { type: 'boolean' },
    project: { type: 'string', default: '.' }, agent: { type: 'string', default: 'auto' }, name: { type: 'string', default: 'marmerlade' },
    'no-browser': { type: 'boolean', default: false }, 'with-browser': { type: 'boolean', default: false }, replace: { type: 'boolean', default: false }, open: { type: 'boolean', default: false },
    port: { type: 'string' }, origin: { type: 'string', multiple: true },
  } });
  if (values.help || values.version) {
    process.stderr.write(values.version ? `${version}\n` : 'Usage: marmerlade [--file ./diagram.marmerlade.json]\n       marmerlade doctor [--file path]\n       marmerlade setup --project directory [--agent codex|kiro|claude|cursor|antigravity|both] [--file path] [--with-browser] [--replace]\n       marmerlade serve --file path [--open] [--port n] [--origin url]...\n       marmerlade call [tool] [json|-] --file path\nDefault starts MCP over stdio and serves a live canvas on localhost. serve also offers MCP over HTTP at /mcp on 127.0.0.1; --origin trusts one more browser origin, such as a reverse proxy. call without a tool lists the tools.\n'); return;
  }
  if (positionals[0] === 'doctor') {
    const report = await diagnoseEnvironment(values.file);
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    if (!report.ready) process.exitCode = 1;
    return;
  }
  if (positionals[0] === 'setup') {
    const host = z.enum([...hostNames, 'both', 'auto']).parse(values.agent);
    const report = await setupProject({ project: values.project, file: values.file, host, name: values.name, browser: values['with-browser'] && !values['no-browser'], replace: values.replace });
    process.stdout.write(JSON.stringify(report, null, 2) + '\n'); return;
  }
  if (positionals.length && !['serve', 'call'].includes(positionals[0])) throw new Error('Unknown command. Use --help.');
  // call: one tool over the shell, for agents whose MCP connection is not loaded yet.
  const call = positionals[0] === 'call' ? { tool: positionals[1], input: positionals[2] === '-' ? await readStdin() : positionals[2] ?? '{}' } : undefined;
  const callInput = call && table.parse(JSON.parse(call.input));
  let workspace: Awaited<ReturnType<typeof openWorkspace>>;
  try { workspace = await openWorkspace(values.file); }
  catch (error) {
    if (call && error instanceof Error && 'code' in error && error.code === 'ELOCKED') throw new Error('A running Marmerlade server owns this file. Use its MCP tools, or stop it before using call.');
    throw error;
  }
  const serving = positionals[0] === 'serve';
  const port = values.port === undefined ? undefined : Number(values.port);
  if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535)) throw new Error('--port must be a number from 0 to 65535');
  if ((port !== undefined || values.origin?.length) && !serving) throw new Error('--port and --origin apply to serve');
  const origins = (values.origin ?? []).map(value => { const url = new URL(value); if (!/^https?:$/.test(url.protocol)) throw new Error('--origin must be an http(s) origin'); return url.origin; });
  const serveOptions = { port, origins, mcp: serving ? buildServer : undefined };
  let http: Awaited<ReturnType<typeof serveWorkspace>>;
  try { http = await serveWorkspace(workspace, serveOptions); } catch (error) { await workspace.close(); throw error; }
  const renderer = createRenderer(workspace, http.url);
  function buildServer() {
    const server = new McpServer({ name: 'marmerlade', version });
    const result = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
    const tool = (fn: () => unknown | Promise<unknown>) => Promise.resolve().then(fn).then(result).catch((error: unknown) => ({ ...result({ error: error instanceof Error ? error.message : String(error) }), isError: true }));
    server.registerTool('get_workspace', { description: 'Read the diagram, wiki pages, slide decks, current revision, file and live canvas URL.', annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } }, () => tool(() => ({ ...workspace.snapshot(), file: workspace.file, url: http.url })));
    server.registerTool('apply_changes', {
      description: 'Atomically edit a workspace. Read its revision first. put operations replace the entity with that ID; delete_node removes its subtree and incident edges, retaining documents. Document deletions unlink every node. Include all related changes in one batch. Set dryRun to validate the batch against the current revision without writing; it returns {ok, revision, counts} or the validation error.',
      inputSchema: { revision: z.number().int().nonnegative(), changes: z.array(changeSchema).min(1), dryRun: z.boolean().default(false) },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    }, ({ revision, changes, dryRun }) => tool(async () => {
      if (!dryRun) return workspace.commit(revision, d => applyChanges(d, changes));
      const checked = await workspace.check(revision, d => applyChanges(d, changes));
      const counts: Record<string, number> = {};
      for (const { kind } of changes) counts[kind] = (counts[kind] ?? 0) + 1;
      return { ...checked, counts };
    }));
    server.registerTool(
      'import_mermaid',
      {
        description:
          'Import a Mermaid sequenceDiagram into the sequence canvas, or replace a flowchart preserving existing content and styling by ID. New document references create empty pages/decks. Optional tidy repositions nodes.',
        inputSchema: {
          revision: z.number().int().nonnegative(),
          source: z.string(),
          diagramId: z.string().optional(),
          tidy: z.boolean().default(true),
        },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
      },
      ({ revision, source, diagramId, tidy }) =>
        tool(async () => {
          if (isSequence(source)) {
            try {
              await validateSequence(source);
            } catch (error) {
              // Mermaid resolves box colours and details references through browser DOM APIs.
              const needsDOM =
                (error instanceof ReferenceError && /window|document/.test(error.message)) ||
                (error instanceof TypeError && /DOMPurify/.test(error.message));
              if (!needsDOM) throw error;
              await renderer.validateSequence(revision, source);
            }
            return workspace.commit(revision, (current) => {
              if (!current.diagrams && !diagramId) return { ...current, sequence: source };
              const entities = diagramEntities(current);
              const target = diagramId
                ? entities.find((e) => e.id === diagramId)
                : entities.find((e) => e.kind === 'sequence');
              if (target && target.kind !== 'sequence') throw new Error('Diagram type does not match the source');
              const entity = {
                id: diagramId ?? target?.id ?? randomUUID(),
                title: target?.title ?? 'Sequence',
                position: target?.position ?? {
                  x: Math.max(0, ...entities.map((e) => e.position.x + e.size.width)) + 100,
                  y: 0,
                },
                size: target?.size ?? { width: 900, height: 650 },
                kind: 'sequence' as const,
                source,
                // Styles live beside the source: follow its statements through the edit.
                ...(target?.kind === 'sequence' &&
                  target.styles && { styles: remapSequenceStyles(target.source, source, target.styles) }),
              };
              return projectDiagrams(
                current,
                target ? entities.map((e) => (e.id === target.id ? entity : e)) : [...entities, entity],
              );
            });
          }
          return workspace.commit(revision, (current) => {
            const entities = current.diagrams || diagramId ? diagramEntities(current) : undefined;
            const target = diagramId
              ? entities?.find((e) => e.id === diagramId)
              : entities?.find((e) => e.kind === 'flowchart');
            if (target && target.kind !== 'flowchart') throw new Error('Diagram type does not match the source');
            const content = target?.kind === 'flowchart' ? target : current;
            const parsed = parseMermaid(source);
            if (!parsed.ok) throw new Error(parsed.error);
            const { direction: previous, ...rest } = current;
            void previous;
            const d = {
              ...rest,
              ...mergeDiagram(parsed.diagram, content),
              pages: current.pages ?? [],
              decks: current.decks ?? [],
            };
            for (const [key, list] of [
              ['pageIds', d.pages],
              ['deckIds', d.decks],
            ] as const) {
              for (const node of d.nodes)
                for (const id of node[key] ?? [])
                  if (!list.some((doc) => doc.id === id))
                    list.push({ id, title: node.label, body: '', updatedAt: Date.now() });
            }
            parseDiagram(d);
            if (tidy) {
              const positions = layout(d.nodes, d.edges, d.direction ?? 'TB');
              d.nodes = d.nodes.map((n) => ({ ...n, position: positions[n.id] ?? n.position }));
            }
            if (entities) {
              const entity = {
                id: diagramId ?? target?.id ?? randomUUID(),
                title: target?.title ?? 'Flowchart',
                position: target?.position ?? {
                  x: Math.max(0, ...entities.map((e) => e.position.x + e.size.width)) + 100,
                  y: 0,
                },
                size: target?.size ?? { width: 900, height: 650 },
                kind: 'flowchart' as const,
                nodes: d.nodes,
                edges: d.edges,
                ...(d.direction === 'LR' && { direction: 'LR' as const }),
              };
              return projectDiagrams(
                { ...current, pages: d.pages, decks: d.decks },
                target ? entities.map((e) => (e.id === target.id ? entity : e)) : [...entities, entity],
              );
            }
            return d;
          });
        }),
    );
    server.registerTool(
      'export_mermaid',
      {
        description: 'Export a flowchart or sequence diagram as Mermaid source.',
        inputSchema: { diagramKind: diagramKindSchema, diagramId: z.string().optional() },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      },
      ({ diagramKind, diagramId }) =>
        tool(() => {
          const diagram = workspace.snapshot().diagram;
          if (diagramId) {
            const entity = diagram.diagrams?.find((e) => e.id === diagramId);
            if (!entity) throw new Error('Unknown diagram ID');
            return { source: entity.kind === 'sequence' ? entity.source : toMermaid(entity) };
          }
          if (diagramKind === 'sequence' && diagram.sequence === undefined)
            throw new Error('No sequence diagram in this workspace');
          return { source: diagramKind === 'sequence' ? diagram.sequence : toMermaid(diagram) };
        }),
    );
    server.registerTool('diagnose_environment', {
      description: 'Check Node, packaged app, project access, and Chromium. Image generation belongs to the host agent, not this server.',
      inputSchema: { probe: z.boolean().default(true) },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    }, ({ probe }) => tool(() => diagnoseEnvironment(workspace.file, { probe, ownsWorkspace: true })));
    server.registerTool('list_icons', {
      description: 'Find supported icon IDs and names. Use these IDs rather than guessing Iconify names.',
      inputSchema: { query: z.string().default(''), group: z.enum(['tech', 'ai', 'brand']).optional(), offset: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(100).default(50) },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    }, ({ query, group, offset, limit }) => tool(() => {
      const matches = ICONS.filter(icon => (!group || icon.group === group) && `${icon.id} ${icon.name}`.toLowerCase().includes(query.toLowerCase()));
      return { icons: matches.slice(offset, offset + limit).map(({ id, name, group }) => ({ id, name, group })), total: matches.length, nextOffset: offset + limit < matches.length ? offset + limit : null };
    }));
    server.registerTool('import_image', {
      description: 'Normalize a project-local image and attach it to an existing node. Original files are preserved. Paths must be inside the workspace project directory. Read revision first.',
      inputSchema: { revision: z.number().int().nonnegative(), nodeId: z.string().min(1), path: z.string().min(1) },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    }, ({ revision, nodeId, path }) => tool(() => renderer.importImage(revision, nodeId, path)));
    server.registerTool('layout_diagram', {
      description: 'Measure rendered labels and arrange the expanded graph. Saves positions while preserving fold state, styling, and documents. Read revision first; inspect previews afterwards.',
      inputSchema: { revision: z.number().int().nonnegative(), direction: z.enum(['TB', 'LR']).default('TB') },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    }, ({ revision, direction }) => tool(() => renderer.layout(revision, direction)));
    server.registerTool('render_preview', {
      description: 'Render an isolated revision of the actual app as PNG with overlap, clipping, image-load, slide-overflow and browser-error diagnostics. Does not change the live workspace.',
      inputSchema: previewRequestSchema.shape,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    }, async ({ revision, ...options }) => {
      try {
        const preview = await renderer.preview(revision, options);
        return { content: [...result(preview).content, { type: 'image' as const, data: (await readFile(preview.file)).toString('base64'), mimeType: 'image/png' }] };
      } catch (error) { return { ...result({ error: error instanceof Error ? error.message : String(error) }), isError: true }; }
    });
    server.registerTool('export_gif', {
      description: 'Start native animated-GIF export from an isolated revision. Returns a job ID immediately; poll get_render_job for progress and the local output file. Does not change the workspace.',
      inputSchema: gifRequestSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    }, ({ revision, fps, maxWidth, flow, ...options }) => tool(() => renderer.exportGif(revision, options, { fps, maxWidth, flow })));
    server.registerTool('export_pptx', {
      description: 'Start PowerPoint export from an isolated revision: editable flowchart, sequence picture, paginated wiki page, or complete slide deck. Returns a job ID immediately; poll get_render_job for the local .pptx file. Does not change the workspace.',
      inputSchema: pptxRequestSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    }, ({ revision, ...options }) => tool(() => renderer.exportDocument(revision, options, 'pptx')));
    server.registerTool('export_pdf', {
      description: 'Start PDF export of a diagram, wiki page, or complete slide deck from an isolated revision. Poll get_render_job for the local PDF file. Does not change the workspace.',
      inputSchema: previewRequestSchema.shape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    }, ({ revision, ...options }) => tool(() => renderer.exportDocument(revision, options, 'pdf')));
    server.registerTool('get_render_job', {
      description: 'Read an asynchronous render job: queued, running with progress, complete with file, or failed with an error. Job IDs belong to this server session.',
      inputSchema: { jobId: z.string().uuid() },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    }, ({ jobId }) => tool(() => renderer.job(jobId)));
    server.registerTool('open_workspace', {
      description: 'Open the live browser canvas, or a node, wiki page, or slide deck.',
      inputSchema: { diagramKind: diagramKindSchema, view: z.enum(['canvas', 'node', 'wiki', 'slides']).default('canvas'), id: z.string().optional() },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, ({ view, id, diagramKind }) => tool(async () => {
      if (view === 'node' && !id) throw new Error('Node view requires an id');
      const url = `${http.url}/#/${view === 'canvas' ? (diagramKind === 'sequence' ? 'diagrams/sequence' : '') : view}${id ? '/' + encodeURIComponent(id) : ''}`;
      try { await open(url); return { url, opened: true }; }
      catch (error) { return { url, opened: false, error: error instanceof Error ? error.message : String(error) }; }
    }));
    for (const [name, filename] of [['guide', 'guide.md'], ['example', 'example.marmerlade.json']] as const) {
      server.registerResource(name, `marmerlade://${name}`, { description: name === 'guide' ? 'Document model, editing rules, wiki and slides syntax' : 'Complete example with diagram, wiki pages and slides', mimeType: name === 'guide' ? 'text/markdown' : 'application/json' }, async uri => ({ contents: [{ uri: uri.href, text: await readFile(new URL(`./${filename}`, import.meta.url), 'utf8') }] }));
    }
    const prompt = (name: string, description: string, argsSchema: Record<string, z.ZodType>, text: (args: Record<string, string | undefined>) => string) =>
      server.registerPrompt(name, { description, argsSchema }, (args) => ({ messages: [{ role: 'user' as const, content: { type: 'text' as const, text: text(args as Record<string, string | undefined>) } }] }));
    prompt('map_codebase', 'Map a codebase into a foldable Marmerlade diagram with wiki pages.',
      { path: z.string().describe('Directory to map'), focus: z.string().optional().describe('Subsystem or question to emphasize') },
      ({ path, focus }) => `Use marmerlade-codebase-map to map ${path}${focus ? `, focusing on ${focus}` : ''}.\nStart with get_workspace and keep its revision. Dry-run each apply_changes batch before committing it.\nFinish with layout_diagram and render_preview, and fix every reported diagnostic.`);
    prompt('refresh_diagram', 'Update an existing Marmerlade diagram after the code changed.',
      { scope: z.string().optional().describe('Path or subsystem that changed') },
      ({ scope }) => `Use marmerlade-codebase-map to refresh the existing diagram${scope ? ` for ${scope}` : ''}.\nStart with get_workspace. Change only entities whose code changed, keep IDs, dry-run, then commit and render_preview.`);
    return server;
  }
  const server = buildServer();
  let closing = false;
  async function close() { if (closing) return; closing = true; await renderer.close(); await server.close(); await http.close(); await workspace.close(); }
  process.once('SIGINT', () => { void close(); }); process.once('SIGTERM', () => { void close(); });
  if (call) {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'marmerlade-call', version });
    try {
      await server.connect(serverSide); await client.connect(clientSide);
      if (!call.tool) {
        const { tools } = await client.listTools();
        process.stdout.write(JSON.stringify(tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })), null, 2) + '\n'); return;
      }
      // The live canvas ends with this process; a lasting one needs serve.
      if (call.tool === 'open_workspace') throw new Error(`call exits immediately. Run: marmerlade serve --file ${workspace.file} --open`);
      const invoke = async (name: string, args: Record<string, unknown>) => {
        const reply = await client.callTool({ name, arguments: args });
        const text = z.array(z.object({ type: z.string(), text: z.string().optional() })).parse(reply.content).find(item => item.type === 'text')?.text ?? 'null';
        let data: unknown;
        try { data = JSON.parse(text); } catch { data = { error: text }; }
        return { error: reply.isError === true, data };
      };
      let reply = await invoke(call.tool, callInput ?? {});
      // Render jobs die with the process, so wait for them here.
      const job = z.object({ jobId: z.string() }).safeParse(reply.data);
      while (!reply.error && job.success && !['complete', 'failed'].includes(String(table.safeParse(reply.data).data?.status))) {
        await new Promise(done => setTimeout(done, 500));
        reply = await invoke('get_render_job', { jobId: job.data.jobId });
      }
      process.stdout.write(JSON.stringify(reply.data, null, 2) + '\n');
      if (reply.error || table.safeParse(reply.data).data?.status === 'failed') process.exitCode = 1;
    } finally { await client.close(); await close(); }
    return;
  }
  if (positionals[0] !== 'serve') {
    process.stdin.once('end', () => { void close(); });
    try { await server.connect(new StdioServerTransport()); } catch (error) { await close(); throw error; }
  }
  if (values.open) { try { await open(http.url); } catch { process.stderr.write(`Open ${http.url} in your browser.\n`); } }
  process.stderr.write(`Marmerlade: ${http.url}\nWorkspace: ${workspace.file}\n`);
}
main().catch((error: unknown) => { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; });
