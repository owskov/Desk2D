// User Test r2 bug 5 (kasse-skaereliste-nest-01): a second nest of the same parts replaced nothing, so "Sheets only"
// held the box twice. Apply now replaces an untouched earlier nest of the same parts; a changed one is only replaced on
// request, and nests of other parts stay. The counts after Apply are the counts "Sheets only" writes.
import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type LineEntity, type PolylineEntity } from '@core/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { buildFingerBox, defaultFingerBoxParams, fingerBoxEntities } from '../laser/fingerBox';
import { inspectNestExport, nestSheetsOnlyDoc } from './nestExport';
import { detectNestMaterialGroups } from './nestMaterials';
import { extractNestableParts, nestParts2D as nestRaw } from './nestingEngine';
import { nestRunsInDrawing, nestSourceIdsOf, planPriorNests, stampNestRun, withoutPriorNests } from './nestReplace';

function withBox(doc: CadDocument, at: { x: number; y: number }, mm: number, thickMm = 6): string[] {
  const inch = doc.settings.units === 'in';
  const p = inch
    ? { ...defaultFingerBoxParams('in'), width: mm / 25.4, depth: (mm * 0.6) / 25.4, height: (mm * 0.4) / 25.4, thickness: thickMm / 24, kerf: 0.006, fingerWidth: 0.5 }
    : { ...defaultFingerBoxParams('mm'), width: mm, depth: mm * 0.6, height: mm * 0.4, thickness: thickMm, kerf: 0.15, fingerWidth: 12 };
  const box = buildFingerBox(p, doc.settings.units);
  expect(box.ok).toBe(true);
  const ents = fingerBoxEntities(box, doc, at);
  doc.entities.push(...ents);
  return ents.map((e) => e.id);
}

function twoBoxes(units: 'mm' | 'in' = 'mm', box2Mm = 6) {
  const doc = createBlankDocument('kasser', units);
  const k = units === 'in' ? 1 / 25.4 : 1;
  const box1 = withBox(doc, { x: 0, y: 0 }, 240);
  const box2 = withBox(doc, { x: 0, y: -700 * k }, 120, box2Mm);
  return { doc, box1, box2, sheet: { sheetWidth: 1200 * k, sheetHeight: 900 * k, spacing: 5 * k, sheetMargin: 5 * k } };
}

/** Apply as Nesting Studio does: earlier nests to replace go, the new run is stamped (one change = one Undo). */
function apply(doc: CadDocument, ids: string[], sheet: ReturnType<typeof twoBoxes>['sheet'], replaceAsked = false, perMaterial = false) {
  const groups = perMaterial ? detectNestMaterialGroups(extractNestableParts(doc, ids, { groupHoles: true, attachMarkings: true }).parts, doc.settings.units) : null;
  const res = nestRaw(doc, ids, {
    ...sheet,
    allowedRotationsDeg: [0, 90, 180, 270],
    ...(groups?.hasMultipleMaterials ? { materialGroups: groups.groups.map((g) => ({ name: g.name, partIds: g.partIds })) } : {}),
  });
  const run = res.addedEntities.find((e) => e.nestCopy)!.nestCopy!.run;
  const sources = nestSourceIdsOf(res.addedEntities);
  const plan = planPriorNests(doc, sources);
  const gone = [...plan.replace, ...(replaceAsked ? plan.ask : [])].map((r) => r.run);
  const base = withoutPriorNests(doc, gone, sources);
  const next: CadDocument = { ...base, entities: [...base.entities, ...stampNestRun(res.addedEntities, run)] };
  return { doc: next, plan, placed: res.placedCount };
}

/** Closed outlines in the "Sheets only" DXF, read back from the file text. */
function sheetsOnlyDxfParts(doc: CadDocument): number {
  const back = parseDxf(writeDxf(nestSheetsOnlyDoc(doc)), 'k_sheets.dxf');
  return back.entities.filter((e) => e.type === 'polyline' && (e as PolylineEntity).closed).length;
}

describe('a new nest of parts already nested in the drawing (User Test r2 bug 5)', () => {
  it('the same parts again: the untouched earlier nest is replaced, the DXF holds each part once', () => {
    const { doc, box1, sheet } = twoBoxes();
    const first = apply(doc, box1, sheet);
    expect(sheetsOnlyDxfParts(first.doc)).toBe(6);
    const again = apply(first.doc, box1, sheet);
    expect(again.plan.replace).toHaveLength(1);
    expect(again.plan.replace[0].sheets).toBe(1);
    expect(nestRunsInDrawing(again.doc)).toHaveLength(1);
    expect(inspectNestExport(again.doc).packedParts).toBe(6);
    expect(sheetsOnlyDxfParts(again.doc)).toBe(6);
    // The originals are never touched.
    expect(box1.every((id) => again.doc.entities.some((e) => e.id === id))).toBe(true);
  });

  it('box 1, then boxes 1 + 2: box 1 is replaced; then box 2 alone keeps the earlier nest and both count', () => {
    const { doc, box1, box2, sheet } = twoBoxes();
    const one = apply(doc, box1, sheet);
    const both = apply(one.doc, [...box1, ...box2], sheet);
    expect(both.plan.replace).toHaveLength(1);
    expect(sheetsOnlyDxfParts(both.doc)).toBe(12);
    const fresh = twoBoxes();
    const b1 = apply(fresh.doc, fresh.box1, fresh.sheet);
    const b2 = apply(b1.doc, fresh.box2, fresh.sheet);
    expect(b2.plan.keep).toHaveLength(1);
    expect(b2.plan.replace).toHaveLength(0);
    const runs = nestRunsInDrawing(b2.doc);
    expect(runs).toHaveLength(2);
    // What the message after Apply counts is what "Sheets only" writes.
    expect(runs.reduce((s, r) => s + r.parts, 0)).toBe(inspectNestExport(b2.doc).packedParts);
    expect(sheetsOnlyDxfParts(b2.doc)).toBe(12);
  });

  it('a nest changed by hand, or drawn on, is only replaced when the user asks; the drawing on it stays', () => {
    const { doc, box1, sheet } = twoBoxes();
    const first = apply(doc, box1, sheet);
    const moved: CadDocument = {
      ...first.doc,
      entities: first.doc.entities.map((e) =>
        e.nestCopy?.role === 'part' && e.type === 'polyline' && e.nestCopy.place === 0
          ? { ...e, vertices: e.vertices.map((v) => ({ ...v, x: v.x + 3 })) }
          : e),
    };
    const kept = apply(moved, box1, sheet);
    expect(kept.plan.ask).toHaveLength(1);
    expect(sheetsOnlyDxfParts(kept.doc)).toBe(12);
    expect(sheetsOnlyDxfParts(apply(moved, box1, sheet, true).doc)).toBe(6);

    // A line drawn on the sheet: asked, and replacing keeps the line.
    const frame = first.doc.entities.find((e) => e.nestCopy?.role === 'part' && e.nestCopy.sheetBox)!.nestCopy!.sheetBox!;
    const src = first.doc.entities[0];
    const line = { id: 'user-line', type: 'line', layer: src.layer, color: src.color, p1: { x: frame.x + 10, y: frame.y + 10 }, p2: { x: frame.x + 50, y: frame.y + 10 } } as LineEntity;
    const drawnOn: CadDocument = { ...first.doc, entities: [...first.doc.entities, line] };
    const asked = apply(drawnOn, box1, sheet);
    expect(asked.plan.ask).toHaveLength(1);
    const replaced = apply(drawnOn, box1, sheet, true).doc;
    expect(replaced.entities.some((e) => e.id === 'user-line')).toBe(true);
    expect(sheetsOnlyDxfParts(replaced)).toBe(6);

    // A deleted packed part counts as a change too.
    const deleted: CadDocument = { ...first.doc, entities: first.doc.entities.filter((e) => !(e.nestCopy?.role === 'part' && e.nestCopy.place === 1)) };
    expect(apply(deleted, box1, sheet).plan.ask).toHaveLength(1);
  });

  it('a partial overlap asks: the earlier nest of boxes 1 + 2, a new nest of box 1 only', () => {
    const { doc, box1, box2, sheet } = twoBoxes();
    const both = apply(doc, [...box1, ...box2], sheet);
    const only1 = apply(both.doc, box1, sheet);
    expect(only1.plan.ask).toHaveLength(1);
    expect(only1.plan.replace).toHaveLength(0);
    expect(nestRunsInDrawing(only1.doc)).toHaveLength(2);
  });

  it('saved and opened again as .f2d, and in inches: still replaced', () => {
    for (const units of ['mm', 'in'] as const) {
      const { doc, box1, sheet } = twoBoxes(units);
      const first = apply(doc, box1, sheet);
      const reopened = deserializeProject(serializeProject(first.doc));
      const again = apply(reopened, box1, sheet);
      expect(again.plan.replace).toHaveLength(1);
      expect(sheetsOnlyDxfParts(again.doc)).toBe(6);
    }
  });

  it('a nest applied before the check existed is not replaced without asking', () => {
    const { doc, box1, sheet } = twoBoxes();
    const first = apply(doc, box1, sheet);
    const old: CadDocument = {
      ...first.doc,
      entities: first.doc.entities.map((e) => {
        if (!e.nestCopy) return e;
        const { fp: _fp, members: _m, ...tag } = e.nestCopy;
        return { ...e, nestCopy: tag };
      }),
    };
    expect(apply(old, box1, sheet).plan.ask).toHaveLength(1);
  });

  it('two boxes on their own material sheets, then only box 2 again: Replace takes only box 2 (User Test r3)', () => {
    const { doc, box1, box2, sheet } = twoBoxes('mm', 3);
    const both = apply(doc, [...box1, ...box2], sheet, false, true);
    expect(nestRunsInDrawing(both.doc)[0].sheets).toBe(2);
    expect(sheetsOnlyDxfParts(both.doc)).toBe(12);
    const only2 = apply(both.doc, box2, sheet);
    // Asked first: only some of the earlier nest's parts are in the new one.
    expect(only2.plan.ask).toHaveLength(1);
    expect(only2.plan.ask[0]).toMatchObject({ sheets: 2, goneSheets: 1, keptSheets: 1 });
    // Not replaced: the warning said so, and both nests are written.
    expect(sheetsOnlyDxfParts(only2.doc)).toBe(18);
    // Replaced: box 1's sheet stays with its frame and label, box 2 is there once.
    const replaced = apply(both.doc, box2, sheet, true).doc;
    expect(sheetsOnlyDxfParts(replaced)).toBe(12);
    expect(inspectNestExport(replaced).packedParts).toBe(12);
    const runs = nestRunsInDrawing(replaced);
    expect(runs).toHaveLength(2);
    expect(runs.reduce((n, r) => n + r.sheets, 0)).toBe(2);
    const oldRun = runs.find((r) => r.run === nestRunsInDrawing(both.doc)[0].run)!;
    expect(oldRun).toMatchObject({ sheets: 1, parts: 6 });
    expect(replaced.entities.filter((e) => e.nestCopy?.run === oldRun.run && e.nestCopy.role === 'sheet').length).toBeGreaterThan(0);
    // What stays still counts as untouched: box 1 alone later replaces it without asking.
    const again1 = apply(replaced, box1, sheet);
    expect(again1.plan.replace.map((r) => r.run)).toContain(oldRun.run);
    expect(sheetsOnlyDxfParts(again1.doc)).toBe(12);
  });

  it('a plate of box 1 moved by hand, then box 1 again with Replace: box 2 keeps its sheet', () => {
    const { doc, box1, box2, sheet } = twoBoxes('mm', 3);
    const both = apply(doc, [...box1, ...box2], sheet, false, true);
    const box1Set = new Set(box1);
    const moved: CadDocument = {
      ...both.doc,
      entities: both.doc.entities.map((e) =>
        e.nestCopy?.role === 'part' && e.type === 'polyline' && (e.nestCopy.sourceIds ?? []).some((id) => box1Set.has(id))
          && e.nestCopy.place === both.doc.entities.find((x) => x.nestCopy?.role === 'part' && (x.nestCopy.sourceIds ?? []).some((id) => box1Set.has(id)))!.nestCopy!.place
          ? { ...e, vertices: e.vertices.map((v) => ({ ...v, x: v.x + 3 })) }
          : e),
    };
    const again = apply(moved, box1, sheet, true);
    expect(again.plan.ask[0]).toMatchObject({ goneSheets: 1, keptSheets: 1 });
    expect(sheetsOnlyDxfParts(again.doc)).toBe(12);
    const box2Set = new Set(box2);
    const box2Copies = again.doc.entities.filter((e) => e.nestCopy?.role === 'part' && !e.nestCopy.mark && (e.nestCopy.sourceIds ?? []).some((id) => box2Set.has(id)));
    expect(box2Copies.length).toBeGreaterThanOrEqual(6);
  });
});

