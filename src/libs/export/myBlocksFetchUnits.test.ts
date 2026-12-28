// mine-blokke-valg-02: a block fetched from a file of another unit keeps its real size. A block that says its own unit
// (a gear is drawn in mm) keeps its numbers, and the copies of it get the scale; a block without a unit is converted.
import { describe, expect, it } from 'vitest';
import { createBlankDocument, type BlockDefinition, type CadDocument, type CadEntity, type CadUnit } from '@core/types';
import { blockInsertScale } from '@core/v4SymbolLibrary';
import { insertStandardPartInDocument } from '@niche/standardParts';
import { fetchUnits, planBlockImport, prepareInsert, type MyBlockEntry } from './myBlocks';

const MM: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
const gear = { kind: 'din867-gear' as const, size: 'M8' as const, view: 'top' as const, gearModule: 2, gearTeeth: 20, boreDiameter: 10, includeKeyway: true };
const pitchRadius = (def: BlockDefinition) =>
  (def.entities.find((e) => e.type === 'circle' && e.linetype === 'CENTER') as Extract<CadEntity, { type: 'circle' }>).radius;
const firstLine = (def: BlockDefinition) => def.entities.find((e) => e.type === 'line') as Extract<CadEntity, { type: 'line' }>;
const firstInsert = (def: BlockDefinition) => def.entities.find((e) => e.type === 'insert') as Extract<CadEntity, { type: 'insert' }>;

/** A drawing in `unit` with a gear, a 2-unit line block PLATE without a unit, and FRAME: a line and a gear copy inside. */
function source(unit: CadUnit): { doc: CadDocument; gearName: string } {
  const g = insertStandardPartInDocument(createBlankDocument('S', unit), gear);
  const copy = g.doc.entities.find((e) => e.id === g.insertId)!;
  const line = (id: string): CadEntity => ({ id, type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 2, y: 0 } }) as CadEntity;
  const doc: CadDocument = {
    ...g.doc,
    blocks: {
      ...g.doc.blocks,
      PLATE: { name: 'PLATE', basePoint: { x: 0, y: 0 }, entities: [line('p1')] },
      FRAME: { name: 'FRAME', basePoint: { x: 0, y: 0 }, entities: [line('f1'), { ...copy, id: 'f2' }] },
    },
  };
  return { doc, gearName: g.blockName };
}

function fetchInto(from: CadUnit, to: CadUnit, name: (s: ReturnType<typeof source>) => string) {
  const s = source(from);
  const doc = createBlankDocument('T', to);
  const u = fetchUnits(doc, s.doc);
  const plan = planBlockImport(doc, s.doc, [name(s)], 'keep', u.factor);
  return { plan, def: plan.defs[plan.roots[0]], to };
}

const directions: [CadUnit, CadUnit][] = [['in', 'mm'], ['mm', 'in'], ['cm', 'in'], ['mm', 'mm']];

describe('fetching blocks from a file of another unit keeps their real size', () => {
  it.each(directions)('gear: %s file into %s drawing, INSERT by name gives Ø40 mm', (from, to) => {
    const { def } = fetchInto(from, to, (s) => s.gearName);
    expect(def.units).toBe('mm');
    expect(2 * pitchRadius(def)).toBeCloseTo(40, 9); // its own numbers, not converted a second time
    expect(2 * pitchRadius(def) * blockInsertScale(def, to) * MM[to]).toBeCloseTo(40, 6);
  });

  it.each(directions)('block without a unit: %s file into %s drawing, converted, INSERT by name scale 1', (from, to) => {
    const { def } = fetchInto(from, to, () => 'PLATE');
    expect(def.units).toBeUndefined();
    expect(blockInsertScale(def, to)).toBe(1);
    const l = firstLine(def);
    expect((l.p2.x - l.p1.x) * MM[to]).toBeCloseTo(2 * MM[from], 6);
  });

  it.each(directions)('nested: FRAME with a gear inside, %s file into %s drawing, both keep their size', (from, to) => {
    const { plan, def } = fetchInto(from, to, () => 'FRAME');
    const inner = firstInsert(def);
    const g = plan.defs[inner.blockName];
    expect(g.units).toBe('mm');
    const l = firstLine(def);
    expect((l.p2.x - l.p1.x) * MM[to]).toBeCloseTo(2 * MM[from], 6);
    expect(2 * pitchRadius(g) * Math.abs(inner.scaleX) * MM[to]).toBeCloseTo(40, 6);
    expect(2 * pitchRadius(g) * blockInsertScale(g, to) * MM[to]).toBeCloseTo(40, 6); // and INSERT by name of the gear
  });

  it('an entry saved in My Blocks before this change (no unit on the block) still places at its real size', () => {
    const plate: BlockDefinition = { name: 'OLDPLATE', basePoint: { x: 0, y: 0 }, entities: [{ id: 'o1', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 2, y: 0 } } as CadEntity] };
    const entry: MyBlockEntry = { id: 'old', name: 'OLDPLATE', unit: 'in', savedAt: '2026-12-20T00:00:00.000Z', block: plate, nested: {}, layers: [] };
    const doc = createBlankDocument('T', 'mm');
    const def = prepareInsert(doc, entry, 'keep').defs.OLDPLATE;
    const l = firstLine(def);
    expect((l.p2.x - l.p1.x) * blockInsertScale(def, 'mm')).toBeCloseTo(50.8, 6);
  });
});
