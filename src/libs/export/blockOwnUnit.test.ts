import { describe, expect, it } from 'vitest';
import { createBlankDocument, type BlockDefinition, type CadDocument, type CadEntity, type CadUnit, type InsertEntity } from '@core/types';
import { clipboardUnitsOf, planPasteUnits, scalePayloadForUnits } from '@core/pasteUnits';
import { addPastedTables, collectCopyTables } from '@core/pasteTables';
import { fitIncomingTableNames } from '@core/tableNames';
import { blockInsertScale, sharedCopyScale, symbolUnitScale } from '@core/v4SymbolLibrary';
import { switchDocumentUnits } from '@core/v4BlockAndDataOps';
import { insertStandardPartInDocument } from '@niche/standardParts';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg } from '@dwg/index';
import { serializeDrawingDwg } from './drawingDwg';
import { deserializeProject, serializeProject } from './projectIO';
import { entryFromDrawing, insertConflicts, prepareInsert } from './myBlocks';

// indsaet-tommer-rest-01, point 3: STDPART and GEAR draw their blocks in mm in every drawing and insert them with a
// unit scale. INSERT of such a block by name used scale 1, so in an inch drawing a gear m2 z20 came out Ø40 in instead
// of Ø40 mm (25.4 times too large); a gear saved in My Blocks from an inch drawing came out Ø1016 mm in an mm drawing.
// The answer key: a gear m2 z20 has a 40 mm pitch circle in every drawing, whatever path put it there.

const MM: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
const gear = { kind: 'din867-gear' as const, size: 'M8' as const, view: 'top' as const, gearModule: 2, gearTeeth: 20, boreDiameter: 10, includeKeyway: true };
const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 } as const;

const inserts = (doc: CadDocument) => doc.entities.filter((e): e is InsertEntity => e.type === 'insert');
const pitchRadius = (def: BlockDefinition) =>
  (def.entities.find((e) => e.type === 'circle' && e.linetype === 'CENTER') as Extract<CadEntity, { type: 'circle' }>).radius;
/** The pitch diameter of a copy, in mm. */
const pitchMm = (doc: CadDocument, ins: InsertEntity) => 2 * pitchRadius(doc.blocks[ins.blockName]) * ins.scaleX * MM[doc.settings.units];

/** INSERT by name with the scale the dialog proposes (Dialogs.tsx BlockInsertModal). */
function insertByName(doc: CadDocument, name: string, scale = blockInsertScale(doc.blocks[name], doc.settings.units)): CadDocument {
  const ins: InsertEntity = { ...base, id: `i${doc.entities.length}`, type: 'insert', blockName: name, position: { x: 0, y: 0 }, scaleX: scale, scaleY: scale, rotation: 0 } as InsertEntity;
  return { ...doc, entities: [...doc.entities, ins] };
}

function paste(source: CadDocument, target: CadDocument): CadDocument {
  const ents = source.entities;
  const payload = { entities: ents, ...collectCopyTables(source, ents), units: clipboardUnitsOf(source.settings, 'src') };
  const plan = planPasteUnits(payload.units, target.settings, 'dst');
  const incoming = fitIncomingTableNames(target, scalePayloadForUnits(payload, plan.factor, target)).incoming;
  return { ...target, ...addPastedTables(target, incoming), entities: [...target.entities, ...incoming.entities] };
}

describe('INSERT of a standard part by name gives its real size', () => {
  it.each<CadUnit>(['mm', 'cm', 'm', 'in', 'ft'])('%s drawing: the proposed scale makes the gear Ø40 mm', (units) => {
    const made = insertStandardPartInDocument(createBlankDocument('T', units), gear);
    expect(made.doc.blocks[made.blockName].units).toBe('mm');
    const again = insertByName(made.doc, made.blockName);
    for (const ins of inserts(again)) expect(pitchMm(again, ins)).toBeCloseTo(40, 6);
    expect(blockInsertScale(made.doc.blocks[made.blockName], units)).toBe(symbolUnitScale('mm', units));
  });

  it('a scale the user types is used as typed', () => {
    const made = insertStandardPartInDocument(createBlankDocument('T', 'in'), gear);
    const typed = insertByName(made.doc, made.blockName, 2);
    expect(inserts(typed)[1].scaleX).toBe(2);
  });

  it('blocks without a unit start at 1 as before: own blocks, and a part saved before blocks kept their unit', () => {
    const doc = createBlankDocument('T', 'in');
    const own: BlockDefinition = { name: 'PLATE', basePoint: { x: 0, y: 0 }, entities: [] };
    expect(blockInsertScale(own, 'in')).toBe(1);
    const made = insertStandardPartInDocument(doc, gear);
    const { units: _u, ...old } = made.doc.blocks[made.blockName];
    expect(blockInsertScale(old as BlockDefinition, 'in')).toBe(1);
  });

  it('a part saved before blocks kept their unit is reused by GEAR at its size and then says it is in mm', () => {
    const made = insertStandardPartInDocument(createBlankDocument('T', 'in'), gear);
    const { units: _u, ...old } = made.doc.blocks[made.blockName];
    const oldDoc = { ...made.doc, blocks: { ...made.doc.blocks, [made.blockName]: old } };
    const next = insertStandardPartInDocument(oldDoc, gear);
    expect(next.blockName).toBe(made.blockName);
    expect(next.doc.blocks[made.blockName]).toEqual({ ...old, units: 'mm' });
    for (const ins of inserts(next.doc)) expect(pitchMm(next.doc, ins)).toBeCloseTo(40, 9);
  });

  // Seen on the /app build: a gear from a file saved before blocks kept their unit, pasted into a cm, m or mm drawing,
  // has its numbers converted with the objects, so it is no longer drawn in mm. INSERT keeps 1 and names the scale its
  // copies already have, which gives Ø40 mm; the scale a part drawn in mm needs would not.
  it.each<CadUnit>(['mm', 'cm', 'm'])('an old gear pasted from an inch drawing into %s: its copies name the scale that gives Ø40 mm', (to) => {
    const made = insertStandardPartInDocument(createBlankDocument('S', 'in'), gear);
    const { units: _u, ...old } = made.doc.blocks[made.blockName];
    const oldSrc = { ...made.doc, blocks: { [made.blockName]: old as BlockDefinition } };
    const out = paste(oldSrc, createBlankDocument('T', to));
    expect(out.blocks[made.blockName].units).toBeUndefined();
    expect(blockInsertScale(out.blocks[made.blockName], to)).toBe(1);
    const shared = sharedCopyScale(out.entities, made.blockName)!;
    const again = insertByName(out, made.blockName, shared);
    for (const ins of inserts(again)) expect(pitchMm(again, ins)).toBeCloseTo(40, 6);
    const mmAdvice = insertByName(out, made.blockName, symbolUnitScale('mm', to));
    expect(pitchMm(mmAdvice, inserts(mmAdvice).at(-1)!)).not.toBeCloseTo(40, 3);
  });

  it('sharedCopyScale: one scale for all copies, else nothing', () => {
    const ins = (blockName: string, sx: number, sy = sx) => ({ ...base, id: blockName + sx + sy, type: 'insert', blockName, position: { x: 0, y: 0 }, scaleX: sx, scaleY: sy, rotation: 0 }) as InsertEntity;
    expect(sharedCopyScale([], 'G')).toBeUndefined();
    expect(sharedCopyScale([ins('G', 0.5), ins('G', -0.5, 0.5), ins('H', 2)], 'G')).toBe(0.5);
    expect(sharedCopyScale([ins('G', 0.5), ins('G', 1)], 'G')).toBeUndefined();
    expect(sharedCopyScale([ins('G', 0.5, 1)], 'G')).toBeUndefined();
  });
});

describe('Paste and UNITSWITCH keep a definition in its own unit and change the copies instead', () => {
  it.each<[CadUnit, CadUnit]>([['in', 'mm'], ['mm', 'in'], ['in', 'cm'], ['m', 'in'], ['cm', 'ft']])('paste %s → %s: the definition keeps its mm numbers, the copy is Ø40 mm, INSERT by name too', (from, to) => {
    const src = insertStandardPartInDocument(createBlankDocument('S', from), gear);
    const out = paste(src.doc, createBlankDocument('T', to));
    expect(out.blocks[src.blockName]).toEqual(src.doc.blocks[src.blockName]);
    expect(pitchMm(out, inserts(out)[0])).toBeCloseTo(40, 9);
    const byName = insertByName(out, src.blockName);
    expect(pitchMm(byName, inserts(byName)[1])).toBeCloseTo(40, 9);
  });

  it('pasting a gear into a drawing that has it already (also from before blocks kept their unit) gives Ø40 mm', () => {
    const src = insertStandardPartInDocument(createBlankDocument('S', 'in'), gear);
    const target = insertStandardPartInDocument(createBlankDocument('T', 'mm'), gear).doc;
    const out = paste(src.doc, target);
    expect(Object.keys(out.blocks).filter((n) => n.startsWith('DIN867'))).toEqual([src.blockName]);
    for (const ins of inserts(out)) expect(pitchMm(out, ins)).toBeCloseTo(40, 9);
    const { units: _u, ...old } = target.blocks[src.blockName];
    const oldTarget = { ...target, blocks: { ...target.blocks, [src.blockName]: old } };
    const out2 = paste(src.doc, oldTarget);
    for (const ins of inserts(out2)) expect(pitchMm(out2, ins)).toBeCloseTo(40, 9);
  });

  it('own blocks without a unit paste exactly as before (definition converted, scale kept)', () => {
    const src = createBlankDocument('S', 'in');
    const line = { ...base, id: 'l', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 4, y: 0 } } as CadEntity;
    const doc: CadDocument = {
      ...src,
      blocks: { PLATE: { name: 'PLATE', basePoint: { x: 0, y: 0 }, entities: [line] } },
      entities: [{ ...base, id: 'i', type: 'insert', blockName: 'PLATE', position: { x: 1, y: 1 }, scaleX: 2, scaleY: 2, rotation: 0 } as InsertEntity],
    };
    const out = paste(doc, createBlankDocument('T', 'mm'));
    expect((out.blocks.PLATE.entities[0] as Extract<CadEntity, { type: 'line' }>).p2.x).toBeCloseTo(101.6, 12);
    expect(inserts(out)[0].scaleX).toBe(2);
    expect(out.blocks.PLATE.units).toBeUndefined();
  });

  it('UNITSWITCH: the gear definition keeps its mm numbers and the copy changes scale', () => {
    const made = insertStandardPartInDocument(createBlankDocument('T', 'mm'), gear);
    const switched = switchDocumentUnits(made.doc, 'in').doc;
    expect(switched.blocks[made.blockName]).toBe(made.doc.blocks[made.blockName]);
    expect(pitchMm(switched, inserts(switched)[0])).toBeCloseTo(40, 9);
    const byName = insertByName(switched, made.blockName);
    expect(pitchMm(byName, inserts(byName)[1])).toBeCloseTo(40, 9);
  });
});

describe('My Blocks keeps the real size of a standard part and of own blocks from another unit', () => {
  const placeFromMyBlocks = (target: CadDocument, entry: ReturnType<typeof entryFromDrawing>) => {
    const prep = prepareInsert(target, entry, 'keep');
    const scale = symbolUnitScale(entry.unit, target.settings.units);
    const withDefs: CadDocument = { ...target, blocks: { ...target.blocks, ...prep.defs } };
    return insertByName(withDefs, prep.rootName, scale);
  };

  it.each<CadUnit>(['mm', 'in', 'cm'])('a gear saved from an inch drawing is Ø40 mm in a %s drawing, and INSERT by name after it too', (to) => {
    const made = insertStandardPartInDocument(createBlankDocument('S', 'in'), gear);
    const entry = entryFromDrawing(made.doc, made.blockName, 'e1', '2026-12-26');
    expect(entry.unit).toBe('mm');
    const placed = placeFromMyBlocks(createBlankDocument('T', to), entry);
    expect(pitchMm(placed, inserts(placed)[0])).toBeCloseTo(40, 9);
    const byName = insertByName(placed, made.blockName);
    expect(pitchMm(byName, inserts(byName)[1])).toBeCloseTo(40, 9);
  });

  it('an own block from an inch drawing placed in an mm drawing says it is in inches; same unit stays as before', () => {
    const line = { ...base, id: 'l', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 4, y: 0 } } as CadEntity;
    const inch: CadDocument = { ...createBlankDocument('S', 'in'), blocks: { PLATE: { name: 'PLATE', basePoint: { x: 0, y: 0 }, entities: [line] } } };
    const entry = entryFromDrawing(inch, 'PLATE', 'e2', '2026-12-26');
    expect(entry.unit).toBe('in');
    const mm = placeFromMyBlocks(createBlankDocument('T', 'mm'), entry);
    expect(mm.blocks.PLATE.units).toBe('in');
    expect(inserts(insertByName(mm, 'PLATE'))[1].scaleX).toBe(25.4);
    const same = placeFromMyBlocks(createBlankDocument('T', 'in'), entry);
    expect(same.blocks.PLATE.units).toBeUndefined();
    expect(inserts(insertByName(same, 'PLATE'))[1].scaleX).toBe(1);
  });

  it('a copy placed before blocks kept their unit is the same block, not a name conflict', () => {
    const made = insertStandardPartInDocument(createBlankDocument('S', 'mm'), gear);
    const entry = entryFromDrawing(made.doc, made.blockName, 'e3', '2026-12-26');
    const { units: _u, ...old } = entry.block;
    const drawing: CadDocument = { ...createBlankDocument('T', 'mm'), blocks: { [made.blockName]: old } };
    expect(insertConflicts(drawing, entry)).toEqual([]);
  });
});

describe('the unit of a block survives F2D, DXF and DWG without scaling twice', () => {
  const drawing = () => insertStandardPartInDocument(createBlankDocument('Shop', 'in'), gear);

  it('F2D', () => {
    const made = drawing();
    const back = deserializeProject(serializeProject(made.doc), 'Shop.f2d');
    expect(back.blocks[made.blockName].units).toBe('mm');
    expect(pitchRadius(back.blocks[made.blockName])).toBeCloseTo(20, 12);
    expect(pitchMm(back, inserts(back)[0])).toBeCloseTo(40, 9);
    expect(pitchMm(insertByName(back, made.blockName), inserts(insertByName(back, made.blockName))[1])).toBeCloseTo(40, 9);
  });

  it('DXF', () => {
    const made = drawing();
    const back = parseDxf(writeDxf(made.doc), 'Shop.dxf');
    expect(back.blocks[made.blockName].units).toBe('mm');
    expect(pitchRadius(back.blocks[made.blockName])).toBeCloseTo(20, 6);
    expect(pitchMm(back, inserts(back)[0])).toBeCloseTo(40, 6);
    const again = parseDxf(writeDxf(back), 'Shop2.dxf');
    expect(pitchMm(again, inserts(again)[0])).toBeCloseTo(40, 6);
  });

  it('DWG', async () => {
    const made = drawing();
    const back = (await parseDwg(serializeDrawingDwg(made.doc).bytes, 'Shop.dwg')).doc;
    expect(back.blocks[made.blockName].units).toBe('mm');
    expect(pitchRadius(back.blocks[made.blockName])).toBeCloseTo(20, 6);
    expect(pitchMm(back, inserts(back)[0])).toBeCloseTo(40, 6);
  });

  it('an old file without block units opens unchanged', () => {
    const made = drawing();
    const { units: _u, ...old } = made.doc.blocks[made.blockName];
    const oldDoc = { ...made.doc, blocks: { ...made.doc.blocks, [made.blockName]: old } };
    expect(deserializeProject(serializeProject(oldDoc), 'Old.f2d').blocks[made.blockName].units).toBeUndefined();
    expect(parseDxf(writeDxf(oldDoc), 'Old.dxf').blocks[made.blockName].units).toBeUndefined();
  });
});
