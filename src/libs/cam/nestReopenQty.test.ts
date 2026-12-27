// nest-genaabn-antal-01: reopening 2D Nesting on parts it already laid out must never multiply the quantity from
// drawing text again. Two parts marked "x6" and "x4" make 10 parts; reopening on the 10 copies must stay 10.
import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createId,
  makeBaseProps,
  type CadDocument,
  type CadEntity,
  type PolylineEntity,
  type TextEntity,
} from '@core/index';
import { mirrorEntity, rotateEntity, translateEntity } from '@core/entityOps';
import { pt } from '@geom/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { parseDwg } from '@dwg/reader';
import { parseDxf, writeDxf } from '@dxf/index';
import { extractNestableParts, nestParts2D, type ExtractedNestPart } from './nestingEngine';
import { nestAgainRequest } from './nestAgain';
import { buildCompositeNestDocument, repeatedQtyOffers } from './nestingBatch';

function addRect(doc: CadDocument, x: number, y: number, w: number, h: number, layer = '0'): PolylineEntity {
  const ent: PolylineEntity = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'polyline',
    layer,
    closed: true,
    vertices: [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)],
  };
  doc.entities.push(ent);
  return ent;
}

function addText(doc: CadDocument, x: number, y: number, text: string, layer: string, height = 10): TextEntity {
  const ent: TextEntity = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'text',
    layer,
    position: pt(x, y),
    text,
    height,
    rotation: 0,
    align: 'left',
  };
  doc.entities.push(ent);
  return ent;
}

const EXTRACT = { groupHoles: true, attachMarkings: true, excludeNonCuttingLayers: true } as const;

/** The quantity Nesting Studio starts with for a part (`defaultQtyForPart`). */
const startQty = (p: ExtractedNestPart) => (p.suggestedQty && p.suggestedQty >= 1 ? p.suggestedQty : 1);
const total = (parts: readonly ExtractedNestPart[]) => parts.reduce((s, p) => s + startQty(p), 0);

function jobDoc(): CadDocument {
  const doc = createBlankDocument('qty_reopen', 'mm');
  doc.layers.push({ name: 'ENGRAVE', color: '#22c55e', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true });
  addRect(doc, 0, 0, 200, 150);
  addText(doc, 20, 60, 'BRACKET-A x6', 'ENGRAVE');
  addRect(doc, 300, 0, 160, 120);
  addText(doc, 320, 50, 'PLATE-B x4', 'ENGRAVE');
  return doc;
}

/** Runs NEST with the quantities read from text and applies it (packed copies added next to the drawing). */
function nestAndApply(doc: CadDocument, ids: readonly string[], drawSheetFrames = true): { doc: CadDocument; copies: CadEntity[] } {
  const ext = extractNestableParts(doc, ids, EXTRACT);
  const quantities = Object.fromEntries(ext.parts.map((p) => [p.id, startQty(p)]));
  const res = nestParts2D(doc, ids, {
    sheetWidth: 600,
    sheetHeight: 500,
    spacing: 5,
    sheetMargin: 5,
    attachMarkings: true,
    quantities,
    quality: 'fast',
    drawSheetFrames,
  });
  return { doc: { ...doc, entities: [...doc.entities, ...res.addedEntities] }, copies: res.addedEntities };
}

/** A file that lost the nest tags: edited in another program, or saved as DXF / DWG before they were kept there. */
const withoutTags = (doc: CadDocument): CadDocument => ({
  ...doc,
  entities: doc.entities.map((e) => {
    if (!e.nestCopy && !(e.type === 'polyline' && e.nestedOutput)) return e;
    const { nestCopy: _tag, ...rest } = e as CadEntity & { nestedOutput?: boolean };
    delete (rest as { nestedOutput?: boolean }).nestedOutput;
    return rest as CadEntity;
  }),
});

const packedIds = (copies: readonly CadEntity[]) => copies.filter((e) => e.nestCopy?.role === 'part').map((e) => e.id);

describe('Reopening 2D Nesting on laid-out parts (nest-genaabn-antal-01)', () => {
  it('reads x6 and x4 once: 10 parts', () => {
    const doc = jobDoc();
    const ext = extractNestableParts(doc, doc.entities.map((e) => e.id), EXTRACT);
    expect(ext.parts.map((p) => p.suggestedQty)).toEqual([6, 4]);
    expect(total(ext.parts)).toBe(10);
  });

  it('reopening on the 10 packed copies keeps 10, never 52', () => {
    const base = jobDoc();
    const { doc, copies } = nestAndApply(base, base.entities.map((e) => e.id));
    const ids = packedIds(copies);
    const ext = extractNestableParts(doc, ids, EXTRACT);
    expect(ext.parts).toHaveLength(10);
    expect(ext.parts.every((p) => p.suggestedQty === undefined)).toBe(true);
    expect(total(ext.parts)).toBe(10);
    // The names stay.
    expect(ext.parts.filter((p) => p.partName === 'BRACKET-A')).toHaveLength(6);
    expect(ext.parts.filter((p) => p.partName === 'PLATE-B')).toHaveLength(4);

    // Nest again on them: 10 placed, the same as the window.
    const again = nestAndApply(doc, ids);
    expect(again.copies.filter((e) => e.nestCopy?.role === 'part' && !e.nestCopy.mark && e.type === 'polyline')).toHaveLength(10);
  });

  it('moved, rotated, mirrored and copied copies, and a reopened .f2d, still count as they are', () => {
    const base = jobDoc();
    const applied = nestAndApply(base, base.entities.map((e) => e.id));
    const ids = new Set(packedIds(applied.copies));
    const c = { x: 1000, y: 0 };
    // Every copy moved, every second one rotated 90°, every third mirrored (as MOVE / ROTATE / MIRROR do).
    let placeIdx = 0;
    const byPlace = new Map<number, number>();
    const edited = applied.doc.entities.map((e) => {
      if (!ids.has(e.id)) return e;
      const place = e.nestCopy?.place ?? 0;
      if (!byPlace.has(place)) byPlace.set(place, placeIdx++);
      const k = byPlace.get(place)!;
      let out: CadEntity = translateEntity(e, 0, 2000);
      if (k % 2 === 1) out = rotateEntity(out, c, Math.PI / 2);
      if (k % 3 === 0) out = mirrorEntity(out, pt(0, 5000), pt(1, 5000));
      return out;
    });
    let doc: CadDocument = { ...applied.doc, entities: edited };
    let ext = extractNestableParts(doc, [...ids], EXTRACT);
    expect(ext.parts).toHaveLength(10);
    expect(total(ext.parts)).toBe(10);

    // Saved and reopened as .f2d.
    doc = deserializeProject(serializeProject(doc));
    ext = extractNestableParts(doc, [...ids], EXTRACT);
    expect(total(ext.parts)).toBe(10);

    // The user copies the whole laid-out sheet on purpose to make twice as many (COPY / clipboard keep the tag).
    const dup = doc.entities.filter((e) => ids.has(e.id)).map((e) => ({ ...translateEntity(e, 5000, 0), id: createId() }));
    doc = { ...doc, entities: [...doc.entities, ...dup] };
    ext = extractNestableParts(doc, [...ids, ...dup.map((e) => e.id)], EXTRACT);
    expect(ext.parts).toHaveLength(20);
    expect(total(ext.parts)).toBe(20);
  });

  it('a selection mixing laid-out copies and a new part reads text only on the new part', () => {
    const base = jobDoc();
    const { doc: applied, copies } = nestAndApply(base, base.entities.map((e) => e.id));
    const doc: CadDocument = { ...applied, entities: [...applied.entities] };
    const fresh = addRect(doc, 0, -400, 120, 80);
    const freshText = addText(doc, 10, -370, 'NEW-C x3', 'ENGRAVE');
    const ext = extractNestableParts(doc, [...packedIds(copies), fresh.id, freshText.id], EXTRACT);
    expect(ext.parts).toHaveLength(11);
    expect(ext.parts.find((p) => p.partName === 'NEW-C')?.suggestedQty).toBe(3);
    expect(total(ext.parts)).toBe(13);
  });

  it('a new quantity text the user writes on a laid-out copy still counts', () => {
    const base = jobDoc();
    const { doc: applied, copies } = nestAndApply(base, base.entities.map((e) => e.id));
    const doc: CadDocument = { ...applied, entities: [...applied.entities] };
    const first = copies.find((e) => e.nestCopy?.role === 'part' && !e.nestCopy.mark && e.type === 'polyline') as PolylineEntity;
    const v = first.vertices;
    const minX = Math.min(...v.map((p) => p.x));
    const minY = Math.min(...v.map((p) => p.y));
    const note = addText(doc, minX + 10, minY + 10, 'x2', 'ENGRAVE', 8);
    const ext = extractNestableParts(doc, [...packedIds(copies), note.id], EXTRACT);
    expect(ext.parts).toHaveLength(10);
    expect(total(ext.parts)).toBe(11);
  });

  it('several materials: 22 parts stay 22 on reopening', () => {
    const doc = createBlankDocument('qty_reopen_mat', 'mm');
    for (const name of ['STEEL_3MM', 'ALU_5MM', 'ENGRAVE']) {
      doc.layers.push({ name, color: '#94a3b8', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true });
    }
    addRect(doc, 0, 0, 120, 80, 'STEEL_3MM');
    addText(doc, 10, 30, 'S-1 x6', 'ENGRAVE');
    addRect(doc, 200, 0, 90, 60, 'STEEL_3MM');
    addText(doc, 210, 20, 'S-2 x5', 'ENGRAVE');
    addRect(doc, 400, 0, 100, 70, 'ALU_5MM');
    addText(doc, 410, 30, 'A-1 x7', 'ENGRAVE');
    addRect(doc, 600, 0, 60, 50, 'ALU_5MM');
    addText(doc, 605, 20, 'A-2 x4', 'ENGRAVE');
    const ids = doc.entities.map((e) => e.id);
    const first = extractNestableParts(doc, ids, EXTRACT);
    expect(total(first.parts)).toBe(22);
    const quantities = Object.fromEntries(first.parts.map((p) => [p.id, startQty(p)]));
    const res = nestParts2D(doc, ids, {
      sheetWidth: 400,
      sheetHeight: 300,
      spacing: 5,
      sheetMargin: 5,
      attachMarkings: true,
      quantities,
      quality: 'fast',
      materialGroups: [
        { name: 'STEEL_3MM', partIds: first.parts.filter((p) => p.layer === 'STEEL_3MM').map((p) => p.id) },
        { name: 'ALU_5MM', partIds: first.parts.filter((p) => p.layer === 'ALU_5MM').map((p) => p.id) },
      ],
    });
    const applied: CadDocument = { ...doc, entities: [...doc.entities, ...res.addedEntities] };
    const again = extractNestableParts(applied, packedIds(res.addedEntities), EXTRACT);
    expect(again.parts).toHaveLength(22);
    expect(total(again.parts)).toBe(22);
  });

  it('after a save as DXF or DWG, with or without the nest tags, the 10 laid-out copies still count 10', async () => {
    const base = jobDoc();
    const { doc } = nestAndApply(base, base.entities.map((e) => e.id));
    const originals = base.entities.length;
    const reopenCopies = (back: CadDocument) => {
      // The file keeps the drawing order: the originals first, then what Apply added.
      const ids = back.entities.slice(originals).map((e) => e.id);
      return extractNestableParts(back, ids, EXTRACT);
    };
    const fromDxf = parseDxf(writeDxf(doc));
    const fromDwg = (await parseDwg(serializeDrawingDwg(doc).bytes, 'qty.dwg')).doc;
    for (const back of [fromDxf, fromDwg, withoutTags(fromDxf), withoutTags(fromDwg)]) {
      const ext = reopenCopies(back);
      expect(ext.parts).toHaveLength(10);
      expect(total(ext.parts)).toBe(10);
    }
    // The originals alone keep their text quantity.
    const own = extractNestableParts(fromDxf, fromDxf.entities.slice(0, originals).map((e) => e.id), EXTRACT);
    expect(total(own.parts)).toBe(10);
  }, 60_000);

  it('two different parts that only share a quantity text keep it', () => {
    const doc = createBlankDocument('qty_two_parts', 'mm');
    doc.layers.push({ name: 'ENGRAVE', color: '#22c55e', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true });
    addRect(doc, 0, 0, 200, 150);
    addText(doc, 20, 60, 'x2', 'ENGRAVE');
    addRect(doc, 300, 0, 160, 120);
    addText(doc, 320, 50, 'x2', 'ENGRAVE');
    const ext = extractNestableParts(doc, doc.entities.map((e) => e.id), EXTRACT);
    expect(total(ext.parts)).toBe(4);
  });

  it('"Nest again" on a nest of laid-out parts asks for the same 10', () => {
    const base = jobDoc();
    const first = nestAndApply(base, base.entities.map((e) => e.id));
    const firstIds = packedIds(first.copies);
    expect(nestAgainRequest(first.doc, firstIds, 8)?.quantities.reduce((s, q) => s + q.count, 0)).toBe(10);
    // Reopened on the copies and nested again: the new run holds 10, and so does "Nest again" on it.
    const second = nestAndApply(first.doc, firstIds);
    const secondIds = packedIds(second.copies);
    const again = nestAgainRequest(second.doc, secondIds, 8);
    expect(again?.quantities.reduce((s, q) => s + q.count, 0)).toBe(10);
  });

  it('two identical parts the user drew and marked x2 stay 4: too few is as wrong as too many', () => {
    const doc = createBlankDocument('qty_twins', 'mm');
    doc.layers.push({ name: 'ENGRAVE', color: '#22c55e', visible: true, frozen: false, locked: false, linetype: 'CONTINUOUS', lineweight: 0.25, printable: true });
    addRect(doc, 0, 0, 200, 150);
    addText(doc, 20, 60, 'LUG x2', 'ENGRAVE');
    addRect(doc, 300, 0, 200, 150);
    addText(doc, 320, 60, 'LUG x2', 'ENGRAVE');
    const ext = extractNestableParts(doc, doc.entities.map((e) => e.id), EXTRACT);
    expect(ext.parts.map((p) => p.suggestedQty)).toEqual([2, 2]);
    expect(total(ext.parts)).toBe(4);
  });

  it('also detects repeated quantities in a DXF without sheet frames', () => {
    const base = jobDoc();
    const { doc } = nestAndApply(base, base.entities.map((e) => e.id), false);
    const back = withoutTags(parseDxf(writeDxf(doc)));
    const ext = extractNestableParts(back, back.entities.slice(base.entities.length).map((e) => e.id), EXTRACT);
    expect(ext.parts).toHaveLength(10);
    expect(total(ext.parts)).toBe(10);
    expect(new Set(ext.parts.map(p => p.repeatedQty?.groupId)).size).toBe(2);
  });

  it.each(['DXF', 'DWG'])('%s: four of six, and original plus copies, with and without placement tags', async format => {
    const base = jobDoc();
    base.entities = base.entities.slice(0, 2);
    const { doc } = nestAndApply(base, base.entities.map(e => e.id));
    doc.entities = doc.entities.map(e => e.nestCopy ? translateEntity(e, 1000, 0) : e);
    const reopen = async (input: CadDocument) => format === 'DXF'
      ? parseDxf(writeDxf(input))
      : (await parseDwg(serializeDrawingDwg(input).bytes, 'parts.dwg')).doc;
    for (const tagged of [true, false]) {
      const back = await reopen(tagged ? doc : withoutTags(doc));
      const pieces = back.entities.filter(e => e.type === 'text' && e.text === 'BRACKET-A x6' ||
        e.type === 'polyline' && e.layer === '0');
      expect(pieces).toHaveLength(14);
      expect(pieces.some(e => e.nestCopy)).toBe(tagged);
      const read = (entities: CadEntity[]) => extractNestableParts(back, entities.map(e => e.id), EXTRACT).parts;
      const four = read(pieces.slice(2, 10));
      expect(four).toHaveLength(4);
      expect(total(read(pieces.slice(0, 10)))).toBe(tagged ? 10 : 5);
      expect(total(four)).toBe(4);
      expect(total(read(pieces))).toBe(tagged ? 12 : 7);
      expect(total(read(pieces.slice(0, 2)))).toBe(6);
      if (tagged) {
        expect(four.every(p => !p.repeatedQty)).toBe(true);
      } else {
        expect(four.map(p => p.repeatedQty?.qty)).toEqual([6, 6, 6, 6]);
        expect(new Set(four.map(p => p.repeatedQty?.groupId)).size).toBe(1);
        const offers = repeatedQtyOffers(four, () => true, {});
        expect(offers).toHaveLength(1);
        expect(offers[0].values).toEqual(Object.fromEntries(four.map(p => [p.id, 6])));
        expect(repeatedQtyOffers(four, () => true, offers[0].values)).toHaveLength(0);
        const saved = await reopen(nestAndApply(back, pieces.slice(2, 10).map(e => e.id)).doc);
        expect(saved.entities.filter(e => e.nestCopy?.role === 'part' && !e.nestCopy.mark)).toHaveLength(4);
      }
    }
  }, 60_000);

  it('keeps different equal-area parts and different materials separate in a DXF', () => {
    const doc = jobDoc();
    doc.entities = doc.entities.slice(0, 2);
    addRect(doc, 300, 0, 300, 100);
    addText(doc, 320, 60, 'BRACKET-A x6', 'ENGRAVE');
    addRect(doc, 700, 0, 200, 150, 'STEEL');
    addText(doc, 720, 60, 'BRACKET-A x6', 'ENGRAVE');
    const back = parseDxf(writeDxf(doc));
    expect(total(extractNestableParts(back, undefined, EXTRACT).parts)).toBe(18);
  });

  it('keeps each file separate and skips hidden, unticked and edited rows', () => {
    const base = jobDoc();
    const { doc } = nestAndApply(base, base.entities.map(e => e.id), false);
    const file = parseDxf(writeDxf(withoutTags({ ...doc, entities: doc.entities.slice(4) })));
    const sources = ['one', 'two'].map(sourceId => ({
      sourceId, fileName: sourceId + '.dxf', kind: 'file' as const, originalUnits: file.settings.units, doc: file,
    }));
    const { parts } = buildCompositeNestDocument(base, [], false, sources, EXTRACT);
    const offers = repeatedQtyOffers(parts, () => true, {});
    expect(offers.map(o => Object.keys(o.values).length)).toEqual([6, 4, 6, 4]);
    const ids = parts.map(p => p.id);
    const keep = repeatedQtyOffers(parts.slice(1), id => id !== ids[1], { [ids[2]]: 3 });
    expect(Object.keys(keep[0].values)).toEqual(ids.slice(3, 6));
  });
});
