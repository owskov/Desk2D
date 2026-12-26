import type { BlockDefinition, CadDocument, CadEntity } from './types';
import { remapDynamicVisibilityIndices } from './blockOps';
import { isSurfaceFinish } from './surfaceFinish';

// Older copies have no attributes. Match the original triangle and shelf as well as the name
// so an unrelated user part called SURFACE-FINISH is not silently discarded.
function legacyFinish(b: BlockDefinition): boolean {
  if (!/^SURFACE-FINISH(?:_\d+)?$/i.test(b.name) || b.attDefs?.length || b.entities.length !== 2) return false;
  const [a, s] = b.entities;
  if (a.type !== 'polyline' || !a.closed || s.type !== 'polyline' || s.closed) return false;
  return [a, s].every((p, i) => p.vertices.length === 3 && p.vertices.every(({ x, y }, j) => {
    const target = (i ? [[5, 8.6603], [10, 17.3205], [24, 17.3205]] : [[0, 0], [-5, 8.6603], [5, 8.6603]])[j];
    return Math.hypot(x - target[0], y - target[1]) < 1e-4;
  }));
}

/** Strip before flattening and before writing even unused BLOCK records. Never edit the drawing. */
export function withoutSurfaceMarks(doc: CadDocument): CadDocument {
  const names = new Set(Object.keys(doc.blocks).filter(k => isSurfaceFinish(doc.blocks[k]) || legacyFinish(doc.blocks[k])));
  if (!names.size) return doc;
  const strip = (list: CadEntity[], depth = 0): CadEntity[] => list
    .filter(e => e.type !== 'insert' || !names.has(e.blockName))
    .map(e => e.type === 'xref' && depth < 16 ? { ...e, entities: strip(e.entities, depth + 1) } : e);
  const blocks = { ...doc.blocks };
  for (const name of names) delete blocks[name];
  for (const [name, b] of Object.entries(blocks)) {
    const entities = strip(b.entities);
    blocks[name] = { ...b, entities, dynamicParams: remapDynamicVisibilityIndices(b.entities, entities, b.dynamicParams) };
  }
  return {
    ...doc, blocks, entities: strip(doc.entities),
    layouts: doc.layouts.map(l => l.paperEntities ? { ...l, paperEntities: strip(l.paperEntities) } : l),
  };
}
