import { describe, expect, it } from 'vitest';
import {
  applyInsertAttributeValues,
  BlockDefinition,
  CadDocument,
  createBlankDocument,
  createWBlockDocument,
  getInsertAttributeRows,
  getSharedAttributeRows,
  getWBlockModelSpaceAttDefs,
  inferBlockAttributeTextHeight,
  InsertEntity,
  makeBaseProps,
  planAttributeSync,
  renameAnonymousBlocks,
  syncAllBlockAttributes,
  updateInsertAttributes,
  XrefEntity,
  createXrefFromDocument,
  applyDynamicGripAction,
  resolveInsertEntities,
} from '@core/index';
import { handleCommandInput, handleCommandPoint, startCommand, computeCommandPreview, isCommandTextStep, isObjectPickStep } from './commandRunner';
import { parseDxfBytesWithStats } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { paperSheetPlacement } from '@renderer/index';
import { createAttDefPlaceState, createDynGripPlaceState, createWBlockSelectState, createXrefPlaceState, pickPaperBlockAt } from './blockXrefCommands';

/** Synthetic office drawing mirroring the review fixture: SKRIVEBORD with field PLADS, table 4 from an old block version. */
function makeOffice(): { doc: CadDocument; t1: InsertEntity; t4: InsertEntity } {
  const doc = createBlankDocument('Kontor', 'mm');
  doc.settings = { ...doc.settings, textHeight: 100 };
  const base = makeBaseProps(doc);
  const desk: BlockDefinition = {
    name: 'SKRIVEBORD',
    basePoint: { x: 0, y: 0 },
    entities: [
      { ...base, id: 'd-rect', type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 1600, y: 0 }, { x: 1600, y: 800 }, { x: 0, y: 800 }] },
      { ...base, id: 'd-hole', type: 'circle', center: { x: 1450, y: 650 }, radius: 40 },
    ],
    attDefs: [{ tag: 'PLADS', prompt: 'Plads nr.', defaultValue: '?', position: { x: 800, y: 400 }, height: 120, align: 'center' }],
  };
  doc.blocks = { SKRIVEBORD: desk };
  const mk = (id: string, x: number, attrs?: Record<string, string>): InsertEntity => ({
    ...makeBaseProps(doc),
    id,
    type: 'insert',
    blockName: 'SKRIVEBORD',
    position: { x, y: 0 },
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    ...(attrs ? { attributes: attrs } : {}),
  });
  const t1 = mk('t1', 0, { PLADS: '1' });
  const t4 = mk('t4', 6000); // inserted from an older block version: no ATTRIB at all
  doc.entities = [t1, mk('t2', 2000, { PLADS: '2' }), mk('t3', 4000, { PLADS: '3' }), t4];
  return { doc, t1, t4 };
}

function apply(doc: CadDocument, res: { docPatch?: (d: CadDocument) => CadDocument }): CadDocument {
  return res.docPatch ? res.docPatch(doc) : doc;
}

describe('advanced_blocks_xref — attributes without extra clicks', () => {
  it('edits a value on a copy that has no ATTRIB (table 4) directly, auto-adding the field', () => {
    const { doc, t4 } = makeOffice();
    const rows = getInsertAttributeRows(t4, doc);
    expect(rows).toEqual([expect.objectContaining({ tag: 'PLADS', value: '?', missing: true })]);

    // ATTEDIT dialog path
    const viaDialog = updateInsertAttributes(doc, 't4', { PLADS: '4' });
    const ins = viaDialog.entities.find((e) => e.id === 't4') as InsertEntity;
    expect(ins.attributes).toEqual({ PLADS: '4' });
    expect(getInsertAttributeRows(ins, viaDialog)[0]).toEqual(expect.objectContaining({ value: '4', missing: false }));

    // Properties path uses the same helper and yields the same result
    const viaProps = applyInsertAttributeValues(t4, doc.blocks.SKRIVEBORD, { PLADS: '4' });
    expect(viaProps.attributes).toEqual(ins.attributes);
  });

  it('ATTEDIT without a selection asks to click the block (inside counts) and opens its values', () => {
    const { doc } = makeOffice();
    const start = startCommand('ATTEDIT', doc, new Set());
    expect(start.nextState?.mode).toBe('PICKOBJ');
    expect(isObjectPickStep(start.nextState!)).toBe(true);
    const res = handleCommandPoint(start.nextState!, { x: 6800, y: 300 }, doc, 5);
    expect(res.openDialog).toBe('attributes');
    expect(res.dialogTab).toBe('values');
    expect([...(res.selection ?? [])]).toEqual(['t4']);
    // With a selection it opens straight away
    expect(startCommand('ATTEDIT', doc, new Set(['t1'])).openDialog).toBe('attributes');
  });

  it('ATTSYNC previews which copies change and does nothing when all are in sync', () => {
    const { doc } = makeOffice();
    const plan = planAttributeSync(doc);
    expect(plan).toEqual([expect.objectContaining({ blockName: 'SKRIVEBORD', insertCount: 4, outdatedInsertIds: ['t4'], missingTags: ['PLADS'] })]);
    const start = startCommand('ATTSYNC', doc, new Set());
    expect(start.openDialog).toBe('attributes');
    expect(start.dialogTab).toBe('sync');
    const synced = syncAllBlockAttributes(doc);
    expect((synced.entities.find((e) => e.id === 't4') as InsertEntity).attributes).toEqual({ PLADS: '?' });
    expect((synced.entities.find((e) => e.id === 't1') as InsertEntity).attributes).toEqual({ PLADS: '1' });
    expect(planAttributeSync(synced)).toEqual([]);
    const again = startCommand('ATTSYNC', synced, new Set());
    expect(again.openDialog).toBeUndefined();
    expect(again.logs?.[0]).toMatch(/nothing to sync/);
  });

  it('places a new ATTDEF with the mouse inside the block, using the block text height (not the drawing default)', () => {
    const { doc } = makeOffice();
    const h = inferBlockAttributeTextHeight(doc.blocks.SKRIVEBORD, doc.settings.textHeight);
    expect(h).toBe(120);
    // Rotated + scaled copy so the local transform is exercised
    doc.entities = doc.entities.map((e) => (e.id === 't1' ? { ...(e as InsertEntity), position: { x: 100, y: 200 }, scaleX: 2, scaleY: 2, rotation: Math.PI / 2 } : e));
    const st = createAttDefPlaceState('SKRIVEBORD', { tag: 'REV', prompt: 'Rev', defaultValue: 'A', height: h, align: 'right', invisible: true }, 't1');
    const prev = computeCommandPreview(st, { x: 50, y: 300 }, doc);
    expect(prev.entities[0]).toEqual(expect.objectContaining({ type: 'text', text: 'A', height: 240 }));
    // world (100 - 2*100, 200 + 2*300) == local (300, 100) under rot 90°, scale 2
    const res = handleCommandPoint(st, { x: 100 - 200, y: 200 + 600 }, doc, 1);
    const next = apply(doc, res);
    const def = next.blocks.SKRIVEBORD.attDefs!.find((a) => a.tag === 'REV')!;
    expect(def.position.x).toBeCloseTo(300, 6);
    expect(def.position.y).toBeCloseTo(100, 6);
    expect(def.height).toBe(120);
    expect(def.align).toBe('right');
    expect(def.invisible).toBe(true);
    // every copy got the field (auto ATTSYNC of that block), customized values kept
    for (const e of next.entities) {
      if (e.type === 'insert') expect(e.attributes?.REV).toBe('A');
    }
    expect((next.entities.find((e) => e.id === 't1') as InsertEntity).attributes?.PLADS).toBe('1');
    expect(res.pushUndo).toBe(true);
    // Chained: the command asks for the next field name and keeps the same copy/height/justify.
    expect(res.nextState?.mode).toBe('NEXT_TAG');
    expect(computeCommandPreview(res.nextState!, { x: 0, y: 0 }, next).entities).toEqual([]); // no stale ghost while typing
    const nextField = handleCommandInput(res.nextState!, 'sheet no', next, null, 1);
    expect(nextField.nextState?.mode).toBe('PLACE');
    expect(nextField.nextState?.blockXref).toEqual(
      expect.objectContaining({ kind: 'attdef', insertId: 't1', def: expect.objectContaining({ tag: 'SHEET_NO', defaultValue: '?', height: 120, align: 'right' }) }),
    );
    const withDefault = handleCommandInput(res.nextState!, 'date=2026-12-07', next, null, 1);
    expect(withDefault.nextState?.blockXref).toEqual(expect.objectContaining({ def: expect.objectContaining({ tag: 'DATE', defaultValue: '2026-12-07' }) }));
    expect(handleCommandInput(nextField.nextState!, '', next, null, 1).nextState).toBeNull();
    expect(handleCommandInput(res.nextState!, 'REV', next, null, 1).nextState?.mode).toBe('NEXT_TAG'); // duplicate name refused
    expect(handleCommandInput(res.nextState!, '', next, null, 1).nextState).toBeNull();
  });

  it('ATTEDIT on several selected copies: says so, shares only equal values and saves all copies in one change', () => {
    const { doc } = makeOffice();
    doc.blocks.SKRIVEBORD.attDefs!.push({ tag: 'AREA', prompt: 'Area', defaultValue: '?', position: { x: 100, y: 100 }, height: 120 });
    doc.entities = doc.entities.map((e) =>
      e.type === 'insert' && e.id !== 't4' ? { ...e, attributes: { ...(e.attributes ?? {}), AREA: '12' } } : e,
    );
    const start = startCommand('ATTEDIT', doc, new Set(['t1', 't2']));
    expect(start.openDialog).toBe('attributes');
    expect(start.logs?.[0]).toMatch(/^ATTEDIT: 2 copies selected\. The marked copy is edited/);
    const copies = doc.entities.filter((e): e is InsertEntity => e.id === 't1' || e.id === 't2');
    const shared = getSharedAttributeRows(copies, doc)!;
    expect(shared.map((r) => [r.tag, r.value, r.varies, r.values])).toEqual([
      ['PLADS', '', true, ['1', '2']],
      ['AREA', '12', false, ['12', '12']],
    ]);
    // One copy, or copies of different blocks, cannot be edited together.
    expect(getSharedAttributeRows([copies[0]], doc)).toBeNull();
    const other: InsertEntity = { ...copies[1], id: 'o1', blockName: 'OTHER' };
    doc.blocks.OTHER = { ...doc.blocks.SKRIVEBORD, name: 'OTHER' };
    expect(getSharedAttributeRows([copies[0], other], doc)).toBeNull();
    // Only the changed field is written, on exactly the given copies; the differing PLADS values stay.
    const next = updateInsertAttributes(doc, ['t1', 't2'], { AREA: '15' });
    const attrs = (id: string) => (next.entities.find((e) => e.id === id) as InsertEntity).attributes;
    expect([attrs('t1'), attrs('t2'), attrs('t3')]).toEqual([
      { PLADS: '1', AREA: '15' },
      { PLADS: '2', AREA: '15' },
      { PLADS: '3', AREA: '12' },
    ]);
    // The single-copy form is unchanged.
    expect((updateInsertAttributes(doc, 't3', { PLADS: '9' }).entities.find((e) => e.id === 't3') as InsertEntity).attributes?.PLADS).toBe('9');
  });

  it('keeps the whole NAME=value of a chained field (spaces, æøå, ², =, empty) and treats the value as free text', () => {
    const { doc } = makeOffice();
    const st = createAttDefPlaceState('SKRIVEBORD', { tag: 'REV', prompt: 'Rev', defaultValue: 'A', height: 120 }, 't1');
    const placed = handleCommandPoint(st, { x: 300, y: 300 }, doc, 1);
    let cur = apply(doc, placed);
    const nextTag = placed.nextState!;
    expect(nextTag.mode).toBe('NEXT_TAG');
    // Space ends the line only while no value is typed: a name, or an empty line, still works like Enter.
    expect(isCommandTextStep(nextTag, 'NR=Rum')).toBe(true);
    expect(isCommandTextStep(nextTag, 'NR=')).toBe(true);
    expect(isCommandTextStep(nextTag, 'NR')).toBe(false);
    expect(isCommandTextStep(nextTag, '')).toBe(false);
    expect(isCommandTextStep(nextTag)).toBe(false);
    // Other prompts are unchanged by a typed "=".
    expect(isCommandTextStep(st, 'NR=Rum')).toBe(false);
    expect(isCommandTextStep(startCommand('CIRCLE', doc, new Set()).nextState!, 'A=B')).toBe(false);
    const cases: Array<[string, string, string]> = [
      ['NR=Rum 101', 'NR', 'Rum 101'],
      ['yta=14 m²', 'YTA', '14 m²'],
      ['NAVN=Æble ø å', 'NAVN', 'Æble ø å'],
      ['FORMULA=a=b c', 'FORMULA', 'a=b c'],
      ['EMPTY=', 'EMPTY', ''],
      ['room no=Kontor 3', 'ROOM_NO', 'Kontor 3'],
    ];
    let state = nextTag;
    for (const [typed, tag, value] of cases) {
      const place = handleCommandInput(state, typed, cur, null, 1);
      expect(place.nextState?.mode).toBe('PLACE');
      expect(place.nextState?.blockXref).toEqual(expect.objectContaining({ def: expect.objectContaining({ tag, defaultValue: value }) }));
      const done = handleCommandPoint(place.nextState!, { x: 400, y: 200 }, cur, 1);
      cur = apply(cur, done);
      state = done.nextState!;
    }
    for (const [, tag, value] of cases) {
      expect(cur.blocks.SKRIVEBORD.attDefs!.find((a) => a.tag === tag)?.defaultValue).toBe(value);
      for (const e of cur.entities) if (e.type === 'insert' && e.blockName === 'SKRIVEBORD') expect(e.attributes?.[tag]).toBe(value);
    }
    // The values survive Save as DXF and reopening.
    const reopened = parseDxfBytesWithStats(new TextEncoder().encode(writeDxf(cur))).doc;
    for (const [, tag, value] of cases) {
      expect(reopened.blocks.SKRIVEBORD.attDefs!.find((a) => a.tag === tag)?.defaultValue).toBe(value);
      for (const e of reopened.entities) if (e.type === 'insert' && e.blockName === 'SKRIVEBORD') expect(e.attributes?.[tag]).toBe(value);
    }
  });

  it('positions ATTDEF beside the nearest copy of a named block, but never chooses a distant fallback', () => {
    const { doc } = makeOffice();
    const st = createAttDefPlaceState('SKRIVEBORD', { tag: 'REV', prompt: 'Rev', defaultValue: 'A', height: 120 });
    const miss = handleCommandPoint(st, { x: -5000, y: -5000 }, doc, 1);
    expect(miss.docPatch).toBeUndefined();
    expect(miss.nextState).toBe(st);
    const beside = apply(doc, handleCommandPoint(st, { x: 4130, y: -150 }, doc, 1));
    expect(beside.blocks.SKRIVEBORD.attDefs!.find(a => a.tag === 'REV')?.position).toEqual({ x: 130, y: -150 });
    // click on the third table (x 4000..5600) → field positioned relative to THAT copy
    const hit = apply(doc, handleCommandPoint(st, { x: 4100, y: 100 }, doc, 1));
    expect(hit.blocks.SKRIVEBORD.attDefs!.find((a) => a.tag === 'REV')!.position).toEqual({ x: 100, y: 100 });
  });

  it('"the block I click": no block chosen → the clicked block gets the field at its own text height', () => {
    const { doc } = makeOffice();
    const st = createAttDefPlaceState('', { tag: 'REV', prompt: 'Rev', defaultValue: 'A', height: 0 });
    expect(handleCommandPoint(st, { x: -5000, y: -5000 }, doc, 1).nextState).toBe(st);
    const prev = computeCommandPreview(st, { x: 2100, y: 100 }, doc);
    expect(prev.entities[0]).toEqual(expect.objectContaining({ height: 120 }));
    const res = handleCommandPoint(st, { x: 2100, y: 100 }, doc, 1);
    const next = apply(doc, res);
    expect(next.blocks.SKRIVEBORD.attDefs!.find((a) => a.tag === 'REV')).toEqual(expect.objectContaining({ height: 120, position: { x: 100, y: 100 } }));
    expect(res.nextState?.blockXref).toEqual(expect.objectContaining({ blockName: 'SKRIVEBORD', insertId: 't2' }));
  });

  it('a plain click on a layout sheet picks the title block under it (noun-first selection)', () => {
    const { doc } = makeOffice();
    const layout = doc.layouts[0];
    const tb = { ...(doc.entities[0] as InsertEntity), id: 'tb', position: { x: 10, y: 10 } };
    const paperDoc: CadDocument = { ...doc, activeSpace: layout.id, layouts: doc.layouts.map((l) => (l.id === layout.id ? { ...l, paperEntities: [tb] } : l)) };
    expect(pickPaperBlockAt(paperDoc, { x: 110, y: 110 }, 1)?.id).toBe('tb');
    expect(pickPaperBlockAt(paperDoc, { x: 5000, y: 5000 }, 1)).toBeUndefined();
    // Model Space is never answered by the sheet picker.
    expect(pickPaperBlockAt({ ...paperDoc, activeSpace: 'model' }, { x: 110, y: 110 }, 1)).toBeUndefined();
  });

  it('ATTDEF works on a title block that sits on a layout (paper space)', () => {
    const { doc } = makeOffice();
    const layout = doc.layouts[0];
    const tb = { ...(doc.entities[0] as InsertEntity), id: 'tb', position: { x: 10, y: 10 } };
    const paperDoc: CadDocument = { ...doc, activeSpace: layout.id, layouts: doc.layouts.map((l) => (l.id === layout.id ? { ...l, paperEntities: [tb] } : l)) };
    const st = createAttDefPlaceState('', { tag: 'SHEET', prompt: 'Sheet', defaultValue: '1', height: 0 });
    const res = handleCommandPoint(st, { x: 110, y: 110 }, paperDoc, 1);
    const next = apply(paperDoc, res);
    expect(next.blocks.SKRIVEBORD.attDefs!.find((a) => a.tag === 'SHEET')!.position).toEqual({ x: 100, y: 100 });
    expect(next.layouts.find((l) => l.id === layout.id)!.paperEntities!.find((e) => e.id === 'tb')).toEqual(expect.objectContaining({ attributes: expect.objectContaining({ SHEET: '1' }) }));
    // WBLOCK of the selected title block works on the layout too (block definitions are space-independent).
    const wb = startCommand('WBLOCK', paperDoc, new Set(['tb']));
    expect(wb.exportAction).toBe('wblock');
    expect(wb.wblockRequest).toEqual(expect.objectContaining({ source: 'block', blockName: 'SKRIVEBORD' }));
    // Without a block selected the layout explains what works instead of a bare refusal.
    // Nothing selected on the layout: click the title block on the sheet → that block is saved.
    const pick = startCommand('WBLOCK', paperDoc, new Set());
    expect(pick.nextState?.blockXref).toEqual({ kind: 'pick', target: 'WBLOCK' });
    expect(pick.logs?.join(' ')).toMatch(/click the "Model" tab/);
    expect(handleCommandPoint(pick.nextState!, { x: 5000, y: 5000 }, paperDoc, 1).exportAction).toBeUndefined();
    const picked = handleCommandPoint(pick.nextState!, { x: 110, y: 110 }, paperDoc, 1);
    expect(picked.exportAction).toBe('wblock');
    expect(picked.wblockRequest).toEqual(expect.objectContaining({ source: 'block', blockName: 'SKRIVEBORD' }));
  });

  it('a click inside a big title block picks it, not a smaller block just outside the click (same rule as the preview)', () => {
    const { doc } = makeOffice();
    // STAMP (small) sits 2 units right of the click; the click is inside table t1 (big).
    doc.blocks.STAMP = { name: 'STAMP', basePoint: { x: 0, y: 0 }, entities: [{ ...makeBaseProps(doc), id: 'st-l', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 100 } }] };
    const stamp = { ...(doc.entities[0] as InsertEntity), id: 'stamp', blockName: 'STAMP', position: { x: 1002, y: 300 }, attributes: {} };
    const d2 = { ...doc, entities: [...doc.entities, stamp] };
    const res = handleCommandPoint(startCommand('ATTEDIT', d2, new Set()).nextState!, { x: 1000, y: 350 }, d2, 5);
    expect([...(res.selection ?? [])]).toEqual(['t1']);
  });

  it('in Model Space a click right on a block outline inside a big border block picks the block, not the border', () => {
    const { doc } = makeOffice();
    doc.blocks.BORDER = { name: 'BORDER', basePoint: { x: 0, y: 0 }, entities: [{ ...makeBaseProps(doc), id: 'b-l', type: 'line', p1: { x: -5000, y: -5000 }, p2: { x: 15000, y: 5000 } }] };
    const border = { ...(doc.entities[0] as InsertEntity), id: 'border', blockName: 'BORDER', position: { x: 0, y: 0 }, attributes: {} };
    const d2 = { ...doc, entities: [border, ...doc.entities] };
    // 2 units right of table 1's right edge (x = 1600): outside t1's box, inside the border's box.
    const res = handleCommandPoint(startCommand('ATTEDIT', d2, new Set()).nextState!, { x: 1602, y: 400 }, d2, 5);
    expect([...(res.selection ?? [])]).toEqual(['t1']);
  });

  it('ATTDEF ("the block I click") puts the field in the block containing the click, even right next to a smaller block edge', () => {
    const { doc } = makeOffice();
    doc.blocks.BORDER = { name: 'BORDER', basePoint: { x: 0, y: 0 }, entities: [{ ...makeBaseProps(doc), id: 'b-l', type: 'line', p1: { x: -5000, y: -5000 }, p2: { x: 15000, y: 5000 } }] };
    const border = { ...(doc.entities[0] as InsertEntity), id: 'border', blockName: 'BORDER', position: { x: 0, y: 0 }, attributes: {} };
    const d2 = { ...doc, entities: [border, ...doc.entities] };
    const st = createAttDefPlaceState('', { tag: 'DRAWN_BY', prompt: 'Drawn by', defaultValue: '?', height: 0 });
    // 2 units right of table 1's edge: the ghost follows the border (the block containing the point) — so must the field.
    const res = handleCommandPoint(st, { x: 1602, y: 400 }, d2, 5);
    expect(res.nextState?.blockXref).toEqual(expect.objectContaining({ blockName: 'BORDER', insertId: 'border' }));
    const next = apply(d2, res);
    expect(next.blocks.BORDER.attDefs?.some((a) => a.tag === 'DRAWN_BY')).toBe(true);
    expect(next.blocks.SKRIVEBORD.attDefs?.some((a) => a.tag === 'DRAWN_BY') ?? false).toBe(false);
  });

  it('the paper sheet mapping round-trips a click to paper millimetres', () => {
    const { doc } = makeOffice();
    const layout = doc.layouts[0];
    const pl = paperSheetPlacement(1200, 800, layout, { panX: 30, panY: -20, zoom: 1.5 });
    const mm = { x: 123.4, y: 56.7 };
    const screen = { x: pl.sx + mm.x * pl.pxPerMm, y: pl.sy + pl.sheetH - mm.y * pl.pxPerMm };
    expect((screen.x - pl.sx) / pl.pxPerMm).toBeCloseTo(mm.x, 9);
    expect((pl.sy + pl.sheetH - screen.y) / pl.pxPerMm).toBeCloseTo(mm.y, 9);
    expect(pl.sheetW / pl.pxPerMm).toBeCloseTo(pl.pw, 9);
  });
});

describe('advanced_blocks_xref — dynamic grips placed with the mouse', () => {
  it('a stretch grip clicked just past the edge (pick tolerance) lands ON the edge, so the edge really moves', () => {
    const { doc } = makeOffice();
    const st = createDynGripPlaceState('SKRIVEBORD', 't1', { name: 'Bredde', kind: 'stretch', axis: 'x' });
    const next = apply(doc, handleCommandPoint(st, { x: 1603, y: 400 }, doc, 5));
    const p = next.blocks.SKRIVEBORD.dynamicParams![0];
    expect(p.position).toEqual({ x: 1600, y: 400 });
    expect(p.axis).toBe('x');
  });

  it('the clamped grip really moves the edge: +400 makes the 1600 table 2000 wide', () => {
    const { doc } = makeOffice();
    const st = createDynGripPlaceState('SKRIVEBORD', 't1', { name: 'Bredde', kind: 'stretch', axis: 'x' });
    const next = apply(doc, handleCommandPoint(st, { x: 1603, y: 400 }, doc, 5));
    const t1 = next.entities.find((e) => e.id === 't1') as InsertEntity;
    const parts = resolveInsertEntities({ ...t1, dynamicValues: { stretchX: 400 } }, next, 0, new Set());
    const rect = parts.find((e) => e.type === 'polyline');
    expect(rect && rect.type === 'polyline' ? Math.max(...rect.vertices.map((v) => v.x)) : 0).toBeCloseTo(2000, 6);
  });

  it('rounding never pushes a grip off an edge that is not on a 0.0001 step', () => {
    const { doc } = makeOffice();
    const blk = doc.blocks.SKRIVEBORD;
    const rect = blk.entities[0];
    if (rect.type === 'polyline') rect.vertices = rect.vertices.map((v) => (v.x === 1600 ? { ...v, x: 1600.00006 } : v));
    const st = createDynGripPlaceState('SKRIVEBORD', 't1', { name: 'Bredde', kind: 'stretch', axis: 'x' });
    const next = apply(doc, handleCommandPoint(st, { x: 1603, y: 400 }, doc, 5));
    expect(next.blocks.SKRIVEBORD.dynamicParams![0].position.x).toBeLessThanOrEqual(1600.00006);
    const t1 = next.entities.find((e) => e.id === 't1') as InsertEntity;
    const parts = resolveInsertEntities({ ...t1, dynamicValues: { stretchX: 400 } }, next, 0, new Set());
    const r = parts.find((e) => e.type === 'polyline');
    expect(r && r.type === 'polyline' ? Math.max(...r.vertices.map((v) => v.x)) : 0).toBeCloseTo(2000.00006, 4);
  });

  it('dragging an older depth grip without an explicit axis changes the depth', () => {
    const { doc } = makeOffice();
    doc.blocks.SKRIVEBORD.dynamicParams = [{ id: 'old-y', kind: 'stretch', name: 'Dybde', position: { x: 0, y: 800 } }];
    const t1 = doc.entities.find((e) => e.id === 't1') as InsertEntity;
    const dragged = applyDynamicGripAction(t1, 'old-y', { x: 0, y: 1000 }, doc);
    expect(dragged.dynamicValues?.stretchY).toBeCloseTo(200, 6);
    expect(dragged.dynamicValues?.stretchX ?? 0).toBe(0);
  });

  it('a new width grip never replaces an older depth grip that has no explicit axis', () => {
    const { doc } = makeOffice();
    // Older file: a stretch grip at (0, 800) with no axis — the geometry engine treats it as vertical.
    doc.blocks.SKRIVEBORD.dynamicParams = [{ id: 'old-y', kind: 'stretch', name: 'Dybde', position: { x: 0, y: 800 } }];
    const st = createDynGripPlaceState('SKRIVEBORD', 't1', { name: 'Bredde', kind: 'stretch', axis: 'x' });
    const next = apply(doc, handleCommandPoint(st, { x: 1600, y: 400 }, doc, 1));
    const params = next.blocks.SKRIVEBORD.dynamicParams!;
    expect(params.map((q) => q.id)).toContain('old-y');
    expect(params).toHaveLength(2);
    // A new depth grip does replace it (same axis).
    const stY = createDynGripPlaceState('SKRIVEBORD', 't1', { name: 'Dybde2', kind: 'stretch', axis: 'y' });
    const next2 = apply(next, handleCommandPoint(stY, { x: 800, y: 800 }, next, 1));
    expect(next2.blocks.SKRIVEBORD.dynamicParams!.map((q) => q.id)).not.toContain('old-y');
  });

  it('adds a stretch grip at the clicked block point, with a preview of what moves and a linked field', () => {
    const { doc } = makeOffice();
    doc.blocks.SKRIVEBORD.attDefs!.push({ tag: 'BREDDE', prompt: 'Bredde', defaultValue: '1600', position: { x: 0, y: -150 }, height: 120 });
    const st = createDynGripPlaceState('SKRIVEBORD', 't1', { name: 'Bredde', kind: 'stretch', axis: 'x' }, 'BREDDE');
    const prev = computeCommandPreview(st, { x: 1600, y: 400 }, doc);
    expect(prev.entities.length).toBeGreaterThan(0);
    expect(prev.rubberBands.length).toBe(1);
    // the previewed rectangle is wider than 1600 (stretched by a quarter)
    const rect = prev.entities.find((e) => e.type === 'polyline');
    expect(rect && rect.type === 'polyline' ? Math.max(...rect.vertices.map((v) => v.x)) : 0).toBeCloseTo(2000, 6);
    const next = apply(doc, handleCommandPoint(st, { x: 1600, y: 400 }, doc, 1));
    const p = next.blocks.SKRIVEBORD.dynamicParams![0];
    expect(p).toEqual(expect.objectContaining({ kind: 'stretch', name: 'Bredde', axis: 'x', position: { x: 1600, y: 400 } }));
    expect(next.blocks.SKRIVEBORD.attrParamLinks![0]).toEqual(expect.objectContaining({ tag: 'BREDDE', prop: 'stretchX', baseValue: 1600, paramId: p.id }));
  });

  it('a second stretch grip on the same axis replaces the first (preview and result agree); mirrored copies map correctly', () => {
    const { doc } = makeOffice();
    doc.blocks.SKRIVEBORD.dynamicParams = [{ id: 'old', kind: 'stretch', name: 'Old', position: { x: 800, y: 400 }, axis: 'x' }];
    const st = createDynGripPlaceState('SKRIVEBORD', 't1', { name: 'Width', kind: 'stretch', axis: 'x' });
    const next = apply(doc, handleCommandPoint(st, { x: 1600, y: 400 }, doc, 1));
    expect(next.blocks.SKRIVEBORD.dynamicParams!.map((p) => p.name)).toEqual(['Width']);

    // flipped copy: clicking its visual right edge (world x = -1600) maps to block-local x = 1600
    const flipped = { ...doc, entities: doc.entities.map((e) => (e.id === 't1' ? { ...(e as InsertEntity), dynamicValues: { flipX: true } } : e)) };
    flipped.blocks = { ...flipped.blocks, SKRIVEBORD: { ...flipped.blocks.SKRIVEBORD, dynamicParams: [] } };
    const f = apply(flipped, handleCommandPoint(createDynGripPlaceState('SKRIVEBORD', 't1', { name: 'W', kind: 'stretch', axis: 'x' }), { x: -1600, y: 400 }, flipped, 1));
    expect(f.blocks.SKRIVEBORD.dynamicParams![0].position).toEqual({ x: 1600, y: 400 });
  });

  it('DYNBLOCKEDITOR verb-first: click the block (no dropdown); only an empty drawing opens Block Editor › Dynamic Grips', () => {
    const { doc } = makeOffice();
    const verb = startCommand('DYNBLOCKEDITOR', doc, new Set());
    expect(verb.openDialog).toBeUndefined();
    expect(verb.nextState?.blockXref).toEqual(expect.objectContaining({ kind: 'dyngrip', blockName: '' }));
    // Clicking empty canvas is refused with guidance; the preview stays empty there.
    const miss = handleCommandPoint(verb.nextState!, { x: 1800, y: 400 }, doc, 1);
    expect(miss.nextState).toBe(verb.nextState);
    expect(miss.docPatch).toBeUndefined();
    expect(computeCommandPreview(verb.nextState!, { x: 1800, y: 400 }, doc)?.entities ?? []).toHaveLength(0);
    // Clicking on table 2's right edge puts the width grip on SKRIVEBORD at its own right edge.
    expect((computeCommandPreview(verb.nextState!, { x: 3600, y: 400 }, doc)?.entities ?? []).length).toBeGreaterThan(0);
    const hit = handleCommandPoint(verb.nextState!, { x: 3600, y: 400 }, doc, 1);
    expect([...(hit.selection ?? [])]).toEqual(['t2']);
    expect(apply(doc, hit).blocks.SKRIVEBORD.dynamicParams![0]).toEqual(
      expect.objectContaining({ kind: 'stretch', axis: 'x', position: { x: 1600, y: 400 } }),
    );
    // A click 3 units past the right edge still counts (pick tolerance), noun-first included.
    const nounFirst = startCommand('DYNBLOCKEDITOR', doc, new Set(['t1'])).nextState!;
    expect(apply(doc, handleCommandPoint(nounFirst, { x: 1603, y: 400 }, doc, 5)).blocks.SKRIVEBORD.dynamicParams).toHaveLength(1);
    // Unnamed *U blocks: noun-first goes to Name Blocks; a verb-first click explains instead of looping.
    doc.blocks['*U1'] = { name: '*U1', basePoint: { x: 0, y: 0 }, entities: [{ ...makeBaseProps(doc), id: 'u-l', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 500, y: 500 } }] };
    const u = { ...(doc.entities[0] as InsertEntity), id: 'u1', blockName: '*U1', position: { x: 0, y: -2000 } };
    const withU = { ...doc, entities: [...doc.entities, u] };
    const anonStart = startCommand('DYNBLOCKEDITOR', withU, new Set(['u1']));
    expect(anonStart.dialogTab).toBe('anon');
    const anonClick = handleCommandPoint(verb.nextState!, { x: 250, y: -1750 }, withU, 5);
    expect(anonClick.docPatch).toBeUndefined();
    expect(anonClick.logs?.join(' ')).toMatch(/no name yet/);
    // Only *U copies on screen: verb-first goes straight to naming them.
    expect(startCommand('DYNBLOCKEDITOR', { ...withU, entities: [u] }, new Set()).dialogTab).toBe('anon');
    // Overlapping blocks: preview and click agree on the smallest block under the cursor.
    doc.blocks.SMALL = { name: 'SMALL', basePoint: { x: 0, y: 0 }, entities: [{ ...makeBaseProps(doc), id: 's-l', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 200, y: 200 } }] };
    const small = { ...(doc.entities[0] as InsertEntity), id: 'sm', blockName: 'SMALL', position: { x: 1300, y: 300 } };
    const overlap = { ...doc, entities: [...doc.entities, small] };
    const click = handleCommandPoint(verb.nextState!, { x: 1400, y: 400 }, overlap, 50);
    expect([...(click.selection ?? [])]).toEqual(['sm']);
    expect(apply(overlap, click).blocks.SMALL.dynamicParams).toHaveLength(1);
    const empty = { ...doc, entities: [] };
    const res = startCommand('DYNBLOCKEDITOR', empty, new Set());
    expect(res.openDialog).toBe('bedit');
    expect(res.dialogTab).toBe('dynamic');
    const direct = startCommand('DYNBLOCKEDITOR', doc, new Set(['t1']));
    expect(direct.openDialog).toBeUndefined();
    expect(direct.nextState?.blockXref).toEqual(expect.objectContaining({ kind: 'dyngrip', insertId: 't1', param: expect.objectContaining({ kind: 'stretch', axis: 'x' }) }));
    expect(direct.nextState?.options.map((o) => o.keyword)).toEqual(['SX', 'SY', 'FLIP', 'ROT', 'DIALOG']);
    const depth = handleCommandInput(direct.nextState!, 'SY', doc, null, 1).nextState!;
    expect(depth.blockXref).toEqual(expect.objectContaining({ param: expect.objectContaining({ kind: 'stretch', axis: 'y' }) }));
    expect(handleCommandInput(direct.nextState!, 'DIALOG', doc, null, 1).openDialog).toBe('bedit');
  });

  it('a grip clicked on an already-stretched copy lands on the block’s own (unstretched) edge', () => {
    const { doc } = makeOffice();
    doc.blocks.SKRIVEBORD.dynamicParams = [{ id: 'old', kind: 'stretch', name: 'Old', position: { x: 1600, y: 400 }, axis: 'x' }];
    doc.entities = doc.entities
      .filter((e) => e.id === 't1')
      .map((e) => ({ ...(e as InsertEntity), dynamicValues: { stretchX: 400 } }));
    const st = createDynGripPlaceState('SKRIVEBORD', 't1', { name: 'Width', kind: 'stretch', axis: 'x' });
    const next = apply(doc, handleCommandPoint(st, { x: 2000, y: 400 }, doc, 1));
    expect(next.blocks.SKRIVEBORD.dynamicParams![0].position).toEqual({ x: 1600, y: 400 });
  });
});

describe('advanced_blocks_xref — XREF placement, clip & bind', () => {
  function withArchitect(doc: CadDocument): XrefEntity {
    const ref = createBlankDocument('Arkitekt', 'mm');
    ref.layers.push({ name: 'A-VAEG', color: '#ff0000', linetype: 'CONTINUOUS', lineweight: 0.5, visible: true, frozen: false, locked: false, printable: true });
    ref.entities = [{ ...makeBaseProps(ref), id: 'w1', layer: 'A-VAEG', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 6000, y: 0 } }];
    return createXrefFromDocument(doc, ref, 'Arkitekt_grundplan.dxf', { x: 0, y: 0 });
  }

  it('XATTACH places the Xref at 0,0 on Enter, or at the clicked point, with ghost preview + scale', () => {
    const { doc } = makeOffice();
    doc.camera = { ...doc.camera, x: 5400, y: 865 };
    const xr = withArchitect(doc);
    const st = createXrefPlaceState(xr, 'Arkitekt_grundplan.dxf');
    const prev = computeCommandPreview(st, { x: 10, y: 20 }, doc);
    expect(prev.entities[0]).toEqual(expect.objectContaining({ type: 'xref', position: { x: 10, y: 20 } }));
    const enter = handleCommandInput(st, '', doc, null, 1);
    const placed = apply(doc, enter).entities.find((e) => e.type === 'xref') as XrefEntity;
    expect(placed.position).toEqual({ x: 0, y: 0 });
    expect(enter.pushUndo).toBe(true);

    const scaled = handleCommandInput(handleCommandInput(st, 'S', doc, null, 1).nextState!, '2', doc, null, 1).nextState!;
    const click = handleCommandPoint(scaled, { x: 300, y: 400 }, doc, 1);
    const placed2 = apply(doc, click).entities.find((e) => e.type === 'xref') as XrefEntity;
    expect(placed2.position).toEqual({ x: 300, y: 400 });
    expect(placed2.scaleX).toBe(2);

    // While typing the scale, option chips are hidden and canvas clicks do not drop the Xref unscaled.
    const typing = handleCommandInput(st, 'S', doc, null, 1).nextState!;
    expect(typing.options).toEqual([]);
    const stray = handleCommandPoint(typing, { x: 1, y: 1 }, doc, 1);
    expect(stray.docPatch).toBeUndefined();
    expect(stray.nextState?.mode).toBe('SCALE_INPUT');
    // Typed rotation angle (not only +90° steps)
    const rotated = handleCommandInput(handleCommandInput(st, 'R', doc, null, 1).nextState!, '45', doc, null, 1).nextState!;
    expect(rotated.options.length).toBeGreaterThan(0);
    const placed3 = apply(doc, handleCommandInput(rotated, '', doc, null, 1)).entities.find((e) => e.type === 'xref') as XrefEntity;
    expect(placed3.rotation).toBeCloseTo(Math.PI / 4, 9);
  });

  it('XCLIP and XBIND without a selection ask for the Xref instead of stopping; XBIND can merge layers (Insert)', () => {
    const { doc } = makeOffice();
    const xr = withArchitect(doc);
    doc.entities.push(xr);
    // An image overlapping the Xref must not steal the XCLIP pick.
    doc.entities.push({ ...makeBaseProps(doc), id: 'img', type: 'image', position: { x: 2000, y: -200 }, width: 2000, height: 400, rotation: 0, src: '' } as unknown as CadDocument['entities'][number]);
    const clip = startCommand('XCLIP', doc, new Set());
    expect(clip.nextState?.mode).toBe('PICKOBJ');
    const picked = handleCommandPoint(clip.nextState!, { x: 3000, y: 0.5 }, doc, 5);
    expect(picked.nextState?.name).toBe('XCLIP');
    expect(picked.nextState?.entityIds).toEqual([xr.id]);
    const c1 = handleCommandPoint(picked.nextState!, { x: 100, y: -100 }, doc, 5);
    const clipped = apply(doc, handleCommandPoint(c1.nextState!, { x: 3000, y: 100 }, doc, 5));
    expect((clipped.entities.find((e) => e.id === xr.id) as XrefEntity).clipPolygon).toHaveLength(4);
    // Noun-first with the image AND the Xref selected: XCLIP clips the Xref, IMAGECLIP the image.
    expect(startCommand('XCLIP', doc, new Set(['img', xr.id])).nextState?.entityIds).toEqual([xr.id]);
    expect(startCommand('IMAGECLIP', doc, new Set([xr.id, 'img'])).nextState?.entityIds).toEqual(['img']);

    const bind = startCommand('XBIND', doc, new Set());
    expect(bind.nextState?.mode).toBe('PICKOBJ');
    const choice = handleCommandPoint(bind.nextState!, { x: 3000, y: 0 }, doc, 5);
    expect(choice.nextState?.options.map((o) => o.keyword)).toEqual(['INSERT', 'BIND']);
    const inserted = apply(doc, handleCommandInput(choice.nextState!, '', doc, null, 5));
    expect(inserted.layers.some((l) => l.name === 'A-VAEG')).toBe(true);
    expect(inserted.layers.some((l) => l.name.includes('$0$'))).toBe(false);
    const bound = apply(doc, handleCommandInput(choice.nextState!, 'B', doc, null, 5));
    expect(bound.layers.some((l) => l.name === 'Arkitekt_grundplan$0$A-VAEG')).toBe(true);
  });
});

describe('advanced_blocks_xref — WBLOCK & anonymous blocks', () => {
  it('WBLOCK: selected block exports directly; objects ask for a base point (Enter = 0,0); nothing selected opens the dialog', () => {
    const { doc } = makeOffice();
    const blockRes = startCommand('WBLOCK', doc, new Set(['t1']));
    expect(blockRes.exportAction).toBe('wblock');
    expect(blockRes.wblockRequest).toEqual(expect.objectContaining({ source: 'block', blockName: 'SKRIVEBORD' }));

    const line = { ...makeBaseProps(doc), id: 'L1', type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } };
    doc.entities.push(line);
    const selRes = startCommand('WBLOCK', doc, new Set(['L1']));
    expect(selRes.nextState?.mode).toBe('BASE');
    const enter = handleCommandInput(selRes.nextState!, '', doc, null, 1);
    expect(enter.wblockRequest).toEqual({ source: 'selection', entityIds: ['L1'], basePoint: { x: 0, y: 0 } });
    const click = handleCommandPoint(selRes.nextState!, { x: 5, y: 6 }, doc, 1);
    expect(click.wblockRequest?.basePoint).toEqual({ x: 5, y: 6 });

    expect(startCommand('WBLOCK', doc, new Set()).openDialog).toBe('wblock');

    // Dialog "Objects I pick on the canvas": click objects, Enter → base point, keeps the file name.
    const sel = createWBlockSelectState({ source: 'selection', fileName: 'part' });
    expect(handleCommandInput(sel, '', doc, null, 1).nextState).toBe(sel); // nothing picked yet
    const picked = handleCommandPoint(sel, { x: 5, y: 0 }, doc, 1);
    expect(picked.nextState?.entityIds).toEqual(['L1']);
    const base = handleCommandInput(picked.nextState!, '', doc, null, 1).nextState!;
    expect(base.mode).toBe('BASE');
    const done = handleCommandPoint(base, { x: 1, y: 2 }, doc, 1);
    expect(done.wblockRequest).toEqual({ source: 'selection', entityIds: ['L1'], fileName: 'part', basePoint: { x: 1, y: 2 } });
  });

  it('WBLOCK document keeps the block definition with its attribute definitions and dynamic grips', () => {
    const { doc } = makeOffice();
    doc.blocks.SKRIVEBORD.dynamicParams = [{ id: 'p1', kind: 'stretch', name: 'Bredde', position: { x: 1600, y: 400 }, axis: 'x' }];
    const w = createWBlockDocument(doc, { kind: 'block', blockName: 'SKRIVEBORD' });
    expect(w.blocks.SKRIVEBORD.attDefs?.[0].tag).toBe('PLADS');
    expect(w.blocks.SKRIVEBORD.dynamicParams?.[0].name).toBe('Bredde');
    expect(getWBlockModelSpaceAttDefs(doc, 'SKRIVEBORD')).toEqual([expect.objectContaining({ tag: 'PLADS', position: { x: 800, y: 400 }, height: 120 })]);
  });

  it('RENAMEANONBLOCKS uses the names the user typed and leaves unticked blocks alone', () => {
    const { doc } = makeOffice();
    doc.blocks['*U1'] = { name: '*U1', basePoint: { x: 0, y: 0 }, entities: [] };
    doc.blocks['*D2'] = { name: '*D2', basePoint: { x: 0, y: 0 }, entities: [] };
    doc.entities.push({ ...makeBaseProps(doc), id: 'u', type: 'insert', blockName: '*U1', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 });
    const start = startCommand('RENAMEANONBLOCKS', doc, new Set());
    expect(start.openDialog).toBe('bedit');
    expect(start.dialogTab).toBe('anon');
    const res = renameAnonymousBlocks(doc, 'BLOCK_', { '*U1': 'reol' });
    expect(res.renamedMap).toEqual({ '*U1': 'reol' });
    // The name keeps the letters the user typed (blok-navn-store-bogstaver-01).
    expect(res.doc.blocks.reol).toBeDefined();
    expect(res.doc.blocks.REOL).toBeUndefined();
    expect(res.doc.blocks['*D2']).toBeDefined();
    expect((res.doc.entities.find((e) => e.id === 'u') as InsertEntity).blockName).toBe('reol');
    // name collision gets a suffix instead of overwriting
    expect(renameAnonymousBlocks(doc, 'BLOCK_', { '*U1': 'SKRIVEBORD' }).renamedMap['*U1']).toBe('SKRIVEBORD_2');
    // … also when only the letter case differs.
    expect(renameAnonymousBlocks(doc, 'BLOCK_', { '*U1': 'Skrivebord' }).renamedMap['*U1']).toBe('Skrivebord_2');
  });
});
