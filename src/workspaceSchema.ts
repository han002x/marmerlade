import { isSequence } from './sequence/model.ts';
import { z } from 'zod';
import { normalizeDiagram } from './pages.ts';
import type { Diagram, DocumentLinks } from './types.ts';
import { wikiFoldersSchema } from './wikiFolders.ts';

const id = z.string().min(1);
const style = z.object({
  stroke: z.string().optional(), background: z.string().optional(), strokeWidth: z.number().nonnegative().optional(),
  arrowheads: z.enum(['none', 'start', 'end', 'both']).optional(),
  strokeStyle: z.enum(['solid', 'dashed', 'dotted']).optional(), sloppiness: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
  edges: z.enum(['sharp', 'round']).optional(), fontFamily: z.enum(['sans', 'serif', 'mono', 'hand']).optional(),
  fontSize: z.number().positive().optional(), fontColor: z.string().optional(), opacity: z.number().min(0).max(1).optional(),
  animation: z.enum(['none', 'pulse', 'fade', 'draw', 'flow']).optional(), animationSpeed: z.number().positive().optional(),
});
export const nodeSchema = z.object({
  id: id.regex(/^[A-Za-z0-9_]+$/), label: z.string(),
  shape: z.enum(['rect', 'round', 'stadium', 'subroutine', 'cylinder', 'circle', 'dbl-circle', 'diamond', 'hexagon', 'lean-r', 'lean-l', 'trap-b', 'trap-t', 'flag']),
  parentId: id.nullable(), collapsed: z.boolean(), position: z.object({ x: z.number(), y: z.number() }),
  size: z.object({ width: z.number().positive(), height: z.number().positive() }).optional(),
  icon: z.string().optional(), pageIds: z.array(id).optional(), deckIds: z.array(id).optional(), pageId: id.optional(),
  image: z.object({ src: z.string(), pos: z.enum(['t', 'b']).optional(), w: z.number().positive().optional(), h: z.number().positive().optional(), constraint: z.boolean().optional() }).optional(),
  style: style.optional(),
});
const side = z.enum(['top', 'right', 'bottom', 'left']);
const point = z.object({ x: z.number().finite(), y: z.number().finite() });
const route = z.object({ sourceSide: side, targetSide: side, points: z.array(point), from: point, to: point, label: point.optional() });
export const edgeSchema = z.object({ id, source: id, target: id, label: z.string().optional(), sourceSide: side.optional(), targetSide: side.optional(), order: z.number().int().nonnegative().optional(), route: route.optional(), style: style.optional() });
export const documentSchema = z.object({ id: id.regex(/^[A-Za-z0-9_-]+$/), title: z.string(), body: z.string(), updatedAt: z.number().nonnegative() });
const entityBase = {
  id,
  title: z.string(),
  position: z.object({ x: z.number(), y: z.number() }),
  size: z.object({ width: z.number().min(400), height: z.number().min(300) }),
  camera: z.object({ center: point, zoom: z.number().positive(), width: z.number().positive(), height: z.number().positive() }).optional(),
};
export const diagramEntitySchema = z.discriminatedUnion('kind', [
  z.object({
    ...entityBase,
    kind: z.literal('flowchart'),
    nodes: z.array(nodeSchema),
    edges: z.array(edgeSchema),
    direction: z.enum(['TB', 'LR']).optional(),
  }),
  z.object({
    ...entityBase,
    kind: z.literal('sequence'),
    source: z.string().refine(isSequence, 'Expected a Mermaid sequenceDiagram'),
    styles: z.record(z.string(), style).optional(),
    links: z.record(z.string(), z.object({ pageIds: z.array(id).optional(), deckIds: z.array(id).optional() })).optional(),
  }),
]);
export const diagramSchema = z.object({ diagrams:z.array(diagramEntitySchema).optional(), direction: z.enum(['TB', 'LR']).optional(), sequence: z.string().refine(isSequence, 'Expected a Mermaid sequenceDiagram').optional(), nodes: z.array(nodeSchema), edges: z.array(edgeSchema), pages: z.array(documentSchema).default([]), decks: z.array(documentSchema).default([]), wikiFolders: wikiFoldersSchema.optional() });
export const snapshotSchema = z.object({ revision: z.number().int().nonnegative(), diagram: diagramSchema });
export const bootstrapSchema = snapshotSchema.extend({ token: z.string().min(1) });
export const changeSchema = z.discriminatedUnion('kind', [
  z.object({kind:z.literal('put_diagram'),diagram:diagramEntitySchema}),
  z.object({kind:z.literal('delete_diagram'),id}),
  z.object({ kind: z.literal('put_node'), node: nodeSchema }),
  z.object({ kind: z.literal('put_edge'), edge: edgeSchema }),
  z.object({ kind: z.literal('put_page'), document: documentSchema.omit({ updatedAt: true }) }),
  z.object({ kind: z.literal('put_deck'), document: documentSchema.omit({ updatedAt: true }) }),
  z.object({ kind: z.literal('delete_node'), id }), z.object({ kind: z.literal('delete_edge'), id }),
  z.object({ kind: z.literal('delete_page'), id }), z.object({ kind: z.literal('delete_deck'), id }),
]);
export type Change = z.infer<typeof changeSchema>;

function checkLinks(owner: DocumentLinks, d: Diagram) {
  for (const [links, docs] of [[owner.pageIds, d.pages], [owner.deckIds, d.decks]] as const) {
    if (new Set(links).size !== (links?.length ?? 0)) throw new Error('Duplicate document links');
    if (links?.some(link => !docs?.some(doc => doc.id === link))) throw new Error('Missing linked document');
  }
}

export function parseDiagram(value: unknown): Diagram {
  const d = normalizeDiagram(diagramSchema.parse(value));
  // Legacy operations address the first diagram of each kind.
  const firstFlow=d.diagrams?.find(e=>e.kind==='flowchart')?.id;
  const firstSequence=d.diagrams?.find(e=>e.kind==='sequence')?.id;
  if(d.diagrams)d.diagrams=d.diagrams.map(entity=>{
    if(entity.kind==='flowchart' && entity.id===firstFlow)return {...entity,nodes:d.nodes,edges:d.edges};
    if(entity.kind==='sequence' && entity.id===firstSequence && d.sequence!==undefined)return {...entity,source:d.sequence};
    return entity;
  });
  for(const entity of d.diagrams ?? []) {
    if(entity.kind==='flowchart') parseDiagram({nodes:entity.nodes,edges:entity.edges,pages:d.pages,decks:d.decks});
    // Participant links follow the node rules.
    if(entity.kind==='sequence') for(const entry of Object.values(entity.links ?? {})) checkLinks(entry, d);
  }
  for (const list of [d.diagrams ?? [],d.nodes, d.edges, d.pages ?? [], d.decks ?? []]) {
    if (new Set(list.map(x => x.id)).size !== list.length) throw new Error('Duplicate IDs');
  }
  const nodes = new Map(d.nodes.map(n => [n.id, n]));
  for (const node of d.nodes) {
    const seen = new Set([node.id]);
    let parent = node.parentId;
    while (parent !== null) {
      if (seen.has(parent)) throw new Error('Parent cycle');
      seen.add(parent);
      const target = nodes.get(parent);
      if (!target) throw new Error(`Missing parent: ${parent}`);
      parent = target.parentId;
    }
    checkLinks(node, d);
  }
  if (d.edges.some(e => !nodes.has(e.source) || !nodes.has(e.target))) throw new Error('Missing edge endpoint');
  return d;
}
