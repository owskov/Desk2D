import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity, type CadUnit, type InsertEntity } from '@core/types';
import { clipboardUnitsOf, planPasteUnits, scaleBlockForUnits, scalePayloadForUnits } from '@core/pasteUnits';
import { addPastedTables, collectCopyTables } from '@core/pasteTables';
import { fitIncomingTableNames } from '@core/tableNames';
import { insertStandardPartInDocument } from './standardParts';

// indsaet-tommer-rest-01 (finde-fejl-20261226-0600 nr. 7): after COPYCLIP of GEAR m2 z20 from an inch drawing and
// PASTEORIG into an mm drawing, the next GEAR with the same numbers came out Ø1016 instead of Ø40, because the pasted
// definition (converted to the new units) was reused by name. A gear m2 z20 has a 40 mm pitch circle in every drawing.

const MM: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

/** The paste of App.tsx (pasteClipboardPayload) without the UI: same functions, same order. */
function paste(source: CadDocument, target: CadDocument): CadDocument {
  const ents = source.entities;
  const payload = { entities: ents, ...collectCopyTables(source, ents), units: clipboardUnitsOf(source.settings, 'src') };
  const plan = planPasteUnits(payload.units, target.settings, 'dst');
  const incoming = fitIncomingTableNames(target, scalePayloadForUnits(payload, plan.factor)).incoming;
  return { ...target, ...addPastedTables(target, incoming), entities: [...target.entities, ...incoming.entities] };
}

describe('the next standard part after a paste from a drawing with other units has its own size', () => {
  const gear = { kind: 'din867-gear' as const, size: 'M8' as const, view: 'top' as const, gearModule: 2, gearTeeth: 20, boreDiameter: 10, includeKeyway: true };
  const pitchDiameter = (doc: CadDocument, ins: InsertEntity) => {
    const pitch = doc.blocks[ins.blockName].entities.find((e) => e.type === 'circle' && e.linetype === 'CENTER') as Extract<CadEntity, { type: 'circle' }>;
    return 2 * pitch.radius * ins.scaleX;
  };
  const inserts = (doc: CadDocument) => doc.entities.filter((e): e is InsertEntity => e.type === 'insert');

  it('reproduces the finding: GEAR m2 z20 after the paste is Ø40, not Ø1016', () => {
    const inch = insertStandardPartInDocument(createBlankDocument('Imp', 'in'), gear).doc;
    const metric = paste(inch, createBlankDocument('Metric1', 'mm'));
    expect(pitchDiameter(metric, inserts(metric)[0])).toBeCloseTo(40, 9);
    const next = insertStandardPartInDocument(metric, gear);
    const ins = inserts(next.doc);
    expect(pitchDiameter(next.doc, ins[1])).toBeCloseTo(40, 9);
    // The pasted copy is untouched and stays Ø40; its definition kept its mm numbers, so both share it.
    expect(pitchDiameter(next.doc, ins[0])).toBeCloseTo(40, 9);
    expect(next.blockName).toBe(ins[0].blockName);
    expect(ins.map((i) => i.scaleX)).toEqual([1, 1]);
  });

  /** The mm drawing as a paste before this fix left it: definition × 25.4 without a unit, copy at 1/25.4. */
  const pastedBeforeFix = () => {
    const inch = insertStandardPartInDocument(createBlankDocument('Imp', 'in'), gear);
    const { units: _u, ...old } = inch.doc.blocks[inch.blockName];
    const ins = inserts(inch.doc)[0];
    const metric = createBlankDocument('Metric1', 'mm');
    return {
      ...metric,
      blocks: { ...metric.blocks, [inch.blockName]: scaleBlockForUnits(old, 25.4) },
      entities: [{ ...ins, position: { x: ins.position.x * 25.4, y: ins.position.y * 25.4 } }],
    } as CadDocument;
  };

  it('a definition pasted before this fix (converted × 25.4) is not reused: the next gear gets its own block', () => {
    const metric = pastedBeforeFix();
    expect(pitchDiameter(metric, inserts(metric)[0])).toBeCloseTo(40, 9);
    const next = insertStandardPartInDocument(metric, gear);
    const ins = inserts(next.doc);
    expect(pitchDiameter(next.doc, ins[1])).toBeCloseTo(40, 9);
    expect(pitchDiameter(next.doc, ins[0])).toBeCloseTo(40, 9);
    expect(next.blockName).toBe(`${ins[0].blockName}_2`);
    // The old definition is left exactly as it was.
    expect(next.doc.blocks[ins[0].blockName]).toBe(metric.blocks[ins[0].blockName]);
  });

  it.each<[CadUnit, CadUnit]>([['mm', 'in'], ['in', 'cm'], ['cm', 'm'], ['m', 'mm'], ['ft', 'mm']])('%s → %s: the next gear is Ø40 mm in the receiving unit', (from, to) => {
    const src = insertStandardPartInDocument(createBlankDocument('S', from), gear).doc;
    const next = insertStandardPartInDocument(paste(src, createBlankDocument('T', to)), gear);
    for (const ins of inserts(next.doc)) expect(pitchDiameter(next.doc, ins) * MM[to]).toBeCloseTo(40, 6);
  });

  it('a right block is still reused: two gears in one drawing share one definition', () => {
    for (const units of ['mm', 'in'] as const) {
      const one = insertStandardPartInDocument(createBlankDocument('T', units), gear);
      const two = insertStandardPartInDocument(one.doc, gear);
      expect(two.blockName).toBe(one.blockName);
      expect(Object.keys(two.doc.blocks).filter((n) => n.startsWith('DIN867'))).toEqual([one.blockName]);
    }
  });

  it('a pasted copy from a drawing with the same units is reused as before', () => {
    const src = insertStandardPartInDocument(createBlankDocument('S', 'mm'), gear).doc;
    const target = paste(src, createBlankDocument('T', 'mm'));
    const next = insertStandardPartInDocument(target, gear);
    expect(next.blockName).toBe(inserts(target)[0].blockName);
  });

  it('a second wrong-size copy is not reused either, and a right _2 is', () => {
    const metric = pastedBeforeFix();
    const a = insertStandardPartInDocument(metric, gear);
    const b = insertStandardPartInDocument(a.doc, gear);
    expect(b.blockName).toBe(a.blockName);
    expect(pitchDiameter(b.doc, inserts(b.doc)[2])).toBeCloseTo(40, 9);
  });

  it('a bolt from STDPART follows the same rule', () => {
    const bolt = { kind: 'iso4017-bolt' as const, size: 'M8' as const, view: 'top' as const };
    const inch = insertStandardPartInDocument(createBlankDocument('Imp', 'in'), bolt).doc;
    const metric = paste(inch, createBlankDocument('Metric1', 'mm'));
    const next = insertStandardPartInDocument(metric, bolt);
    const [first, second] = inserts(next.doc);
    const width = (ins: InsertEntity) => {
      const xs = next.doc.blocks[ins.blockName].entities.flatMap((e) => (e.type === 'polyline' ? e.vertices.map((v) => v.x) : []));
      return (Math.max(...xs) - Math.min(...xs)) * ins.scaleX;
    };
    expect(width(second)).toBeCloseTo(width(first), 9);
  });
});
