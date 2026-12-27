import { describe, expect, it } from 'vitest';
import { aciToHex, createBlankDocument, layerColorAci, type CadDocument, type CadEntity, type TextEntity } from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { sampleEllipticalArc } from '@geom/index';
import { expectCheaperThan, expectGrowth } from '../../test-support/growth';
import { parseDxfWithStats } from '../dxf/parser';
import {
  applyEngraveNameRules,
  applyEngravePlan,
  DEFAULT_ENGRAVE_PROFILE,
  engravedOutputFileName,
  findUnsupportedEngraveChars,
  normalizeEngraveText,
  planEngraving,
  renderEngraveTemplate,
  renderEngraveTemplateDetailed,
  resolveEngraveProfileTexts,
  sanitizeEngraveProfile,
  validateSafeEngraveRegex,
  type EngraveNameRule,
  type EngravePlacement,
  type EngravePlan,
  type EngraveProfile,
  engraveViewDoc,
  textEntityStrokes,
} from './engraveText';
import { cpuNow } from '../../test-support/cpuTime';

const base = { layer: 'CUT', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };

function plateDoc(pts: Array<[number, number]>, holes: Array<{ x: number; y: number; r: number }> = [], units: CadDocument['settings']['units'] = 'mm'): CadDocument {
  const doc = createBlankDocument('plate', units);
  doc.layers.push({ name: 'CUT', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
  const ents: CadEntity[] = [
    { ...base, id: 'outer', type: 'polyline', closed: true, vertices: pts.map(([x, y]) => ({ x, y })) } as CadEntity,
    ...holes.map((h, i) => ({ ...base, id: `hole${i}`, type: 'circle', center: { x: h.x, y: h.y }, radius: h.r }) as CadEntity),
  ];
  doc.entities = ents;
  return doc;
}

const rect = (w: number, h: number): Array<[number, number]> => [
  [0, 0],
  [w, 0],
  [w, h],
  [0, h],
];

function pointInPoly(x: number, y: number, ring: Array<{ x: number; y: number }>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Every stroke point lies inside the outer ring and at least `margin` away from every circular hole. */
function assertStrokesInside(plan: EngravePlan, outer: Array<[number, number]>, holes: Array<{ x: number; y: number; r: number }>, margin: number) {
  const ring = outer.map(([x, y]) => ({ x, y }));
  expect(plan.strokes.length).toBeGreaterThan(0);
  for (const s of plan.strokes) {
    for (const p of s) {
      expect(pointInPoly(p.x, p.y, ring)).toBe(true);
      for (const h of holes) expect(Math.hypot(p.x - h.x, p.y - h.y)).toBeGreaterThan(h.r + margin * 0.95);
    }
  }
  for (const c of plan.box) expect(pointInPoly(c.x, c.y, ring)).toBe(true);
}

const P = (over: Partial<EngraveProfile> = {}): EngraveProfile => ({ ...DEFAULT_ENGRAVE_PROFILE, ...over });

describe('engrave templates', () => {
  const ctx = { fileName: 'PART-0042_rev-B.dxf', index: 7, date: new Date(2026, 11, 7) };
  it('expands name, base, ext, sequence and date tokens', () => {
    expect(renderEngraveTemplate('{base}', ctx)).toBe('PART-0042_rev-B');
    expect(renderEngraveTemplate('{name-without-ext}', ctx)).toBe('PART-0042_rev-B');
    expect(renderEngraveTemplate('{name}', ctx)).toBe('PART-0042_rev-B.dxf');
    expect(renderEngraveTemplate('{ext}', ctx)).toBe('DXF');
    expect(renderEngraveTemplate('#{n:3}', ctx)).toBe('#007');
    expect(renderEngraveTemplate('{n}', ctx)).toBe('7');
    expect(renderEngraveTemplate('{date}', ctx)).toBe('2026-12-07');
    expect(renderEngraveTemplate('{date:YYMMDD}', ctx)).toBe('261207');
  });
  it('picks parts of the name by separator and regex (incl. quantifier braces)', () => {
    expect(renderEngraveTemplate('{part:_:1}', ctx)).toBe('PART-0042');
    expect(renderEngraveTemplate('{part:_:-1}', ctx)).toBe('rev-B');
    expect(renderEngraveTemplate('{part:-:2}', ctx)).toBe('0042_rev');
    expect(renderEngraveTemplate('{re:\\d+}', ctx)).toBe('0042');
    expect(renderEngraveTemplate('{re:rev-(\\w)}', ctx)).toBe('B');
    expect(renderEngraveTemplate('{re:(\\d{2})$|(\\d{4})}', ctx)).toBe('0042');
    expect(renderEngraveTemplate('{base|lower}', ctx)).toBe('part-0042_rev-b');
    expect(renderEngraveTemplate('{part:_:1|upper} / {n:2}', ctx)).toBe('PART-0042 / 07');
  });
  it('reports unknown tokens, bad regex and unclosed braces instead of failing silently', () => {
    expect(renderEngraveTemplateDetailed('{nmae}', ctx).errors[0]).toMatch(/Unknown token/);
    expect(renderEngraveTemplateDetailed('{re:(}', ctx).errors[0]).toMatch(/invalid regular expression/);
    expect(renderEngraveTemplateDetailed('{base', ctx).errors[0]).toMatch(/Unclosed/);
    expect(renderEngraveTemplateDetailed('{part:_:0}', ctx).errors[0]).toMatch(/part index/);
  });
  it('flags characters the stroke font cannot draw', () => {
    expect(findUnsupportedEngraveChars('AB-12 æøå', 'simplex')).toEqual([]);
    expect(findUnsupportedEngraveChars('A€B~', 'simplex')).toEqual(['€', '~']);
  });
  it('sanitises untrusted presets', () => {
    const p = sanitizeEngraveProfile({ layer: 'EN/GRAVE', aci: 999, textHeightMm: 3, minTextHeightMm: 10, font: 'comic', rotation: 'x', output: 'polylines' });
    expect(p.layer).toBe('EN_GRAVE');
    expect(p.aci).toBe(255);
    expect(p.minTextHeightMm).toBe(10); // independent of the height; planning uses min(height, minHeight)
    expect(p.font).toBe('simplex');
    expect(p.rotation).toBe('auto');
    expect(p.output).toBe('polylines');
    expect(sanitizeEngraveProfile(null)).toEqual({ ...DEFAULT_ENGRAVE_PROFILE });
  });
  it('builds output names with a suffix', () => {
    expect(engravedOutputFileName('a/b/PART.DXF', '_engraved')).toBe('PART_engraved.dxf');
    expect(engravedOutputFileName('PART.dwg', '')).toBe('PART.dxf');
  });
});

describe('engrave placement inside the contour', () => {
  it('places the file name at the preferred height inside a plain plate', () => {
    const outer = rect(120, 40);
    const doc = plateDoc(outer);
    const plan = planEngraving(doc, { fileName: 'BRACKET-01.dxf', index: 1 }, P());
    expect(plan.status).toBe('ok');
    expect(plan.fits).toBe(true);
    expect(plan.text).toBe('BRACKET-01');
    expect(plan.height).toBeCloseTo(5, 6);
    expect(plan.rotationDeg).toBe(0);
    assertStrokesInside(plan, outer, [], 2);
    expect(plan.clearance).toBeGreaterThanOrEqual(2);
  });

  it('avoids a centre hole and keeps the margin to every hole', () => {
    const outer = rect(100, 40);
    const holes = [
      { x: 50, y: 20, r: 12 },
      { x: 10, y: 10, r: 4 },
      { x: 90, y: 30, r: 4 },
    ];
    const doc = plateDoc(outer, holes);
    const plan = planEngraving(doc, { fileName: 'P1.dxf', index: 1 }, P({ textHeightMm: 4, marginMm: 1.5 }));
    expect(plan.fits).toBe(true);
    expect(plan.holeCount).toBe(3);
    assertStrokesInside(plan, outer, holes, 1.5);
  });

  it('finds the material in an L-shaped part where the bbox centre is empty', () => {
    const outer: Array<[number, number]> = [
      [0, 0],
      [100, 0],
      [100, 20],
      [20, 20],
      [20, 100],
      [0, 100],
    ];
    const doc = plateDoc(outer);
    const plan = planEngraving(doc, { fileName: 'L-PART.dxf', index: 1 }, P({ textHeightMm: 6 }));
    expect(plan.fits).toBe(true);
    assertStrokesInside(plan, outer, [], 2);
  });

  it('rotates along a long narrow part when horizontal does not fit', () => {
    const outer = rect(14, 120);
    const doc = plateDoc(outer);
    const plan = planEngraving(doc, { fileName: 'STRIP-LONG.dxf', index: 1 }, P({ textHeightMm: 5 }));
    expect(plan.fits).toBe(true);
    expect(Math.abs(plan.rotationDeg)).toBeCloseTo(90, 6);
    assertStrokesInside(plan, outer, [], 2);
  });

  it('shrinks towards the minimum height and says so', () => {
    const outer = rect(40, 12);
    const doc = plateDoc(outer);
    const plan = planEngraving(doc, { fileName: 'VERY-LONG-NAME-123.dxf', index: 1 }, P({ textHeightMm: 8, minTextHeightMm: 1, rotation: 0, marginMm: 1 }));
    expect(plan.status).toBe('scaled');
    expect(plan.height).toBeLessThan(8);
    expect(plan.height).toBeGreaterThanOrEqual(1);
    expect(plan.warnings.join(' ')).toMatch(/shrunk/);
    assertStrokesInside(plan, outer, [], 1);
  });

  it('gives a clear no-fit warning when even the minimum height is too big', () => {
    const doc = plateDoc(rect(10, 4));
    const plan = planEngraving(doc, { fileName: 'IMPOSSIBLE-NAME.dxf', index: 1 }, P({ textHeightMm: 5, minTextHeightMm: 3 }));
    expect(plan.status).toBe('no-fit');
    expect(plan.fits).toBe(false);
    expect(plan.warnings.join(' ')).toMatch(/does not fit/);
  });

  it('respects the max width', () => {
    const doc = plateDoc(rect(300, 100));
    const plan = planEngraving(doc, { fileName: 'ABCDEFGHIJ.dxf', index: 1 }, P({ textHeightMm: 10, minTextHeightMm: 1, maxWidthMm: 40 }));
    const w = Math.hypot(plan.box[1].x - plan.box[0].x, plan.box[1].y - plan.box[0].y);
    expect(w).toBeLessThanOrEqual(40 + 1e-6);
    expect(plan.height).toBeLessThan(10);
  });

  it('converts mm profile sizes to inch drawings', () => {
    const outer = rect(6, 3);
    const doc = plateDoc(outer, [], 'in');
    const plan = planEngraving(doc, { fileName: 'INCH.dxf', index: 1 }, P({ textHeightMm: 5.08 }));
    expect(plan.height).toBeCloseTo(0.2, 6);
    assertStrokesInside(plan, outer, [], 2 / 25.4);
  });

  it('uses free text and a sub line per file', () => {
    const doc = plateDoc(rect(120, 60));
    const plan = planEngraving(doc, { fileName: 'X.dxf', index: 3, textOverride: 'CUSTOMER 7', subTextOverride: 'S235 4MM' }, P());
    expect(plan.text).toBe('CUSTOMER 7');
    expect(plan.subText).toBe('S235 4MM');
    expect(plan.subAnchor).not.toBeNull();
    expect(plan.subHeight).toBeCloseTo(5 * 0.7, 6);
  });

  it('validates a manual canvas position', () => {
    const outer = rect(100, 40);
    const holes = [{ x: 50, y: 20, r: 12 }];
    const doc = plateDoc(outer, holes);
    const good = planEngraving(doc, { fileName: 'M.dxf', index: 1, manual: { center: { x: 20, y: 20 }, rotationDeg: 0 } }, P({ textHeightMm: 3 }));
    expect(good.status).toBe('manual');
    expect(good.center).toEqual({ x: 20, y: 20 });
    const bad = planEngraving(doc, { fileName: 'M.dxf', index: 1, manual: { center: { x: 50, y: 20 }, rotationDeg: 0 } }, P({ textHeightMm: 3 }));
    expect(bad.status).toBe('no-fit');
    expect(bad.outsidePart).toBe(true);
    expect(bad.clearance).toBeLessThan(0);
    expect(bad.warnings.join(' ')).toMatch(/hole|margin/);
    // Clicking completely outside the outer contour must never report a positive clearance.
    const outside = planEngraving(doc, { fileName: 'M.dxf', index: 1, manual: { center: { x: -20, y: 60 }, rotationDeg: 0 } }, P({ textHeightMm: 3 }));
    expect(outside.status).toBe('no-fit');
    expect(outside.outsidePart).toBe(true);
    expect(outside.clearance).toBeLessThan(0);
  });

  it('a 0 mm margin still rejects text that crosses an edge or hole', () => {
    const outer = rect(100, 40);
    const holes = [{ x: 50, y: 20, r: 12 }];
    const doc = plateDoc(outer, holes);
    const prof = P({ textHeightMm: 3, minTextHeightMm: 3, marginMm: 0 });
    const onHole = planEngraving(doc, { fileName: 'M.dxf', index: 1, manual: { center: { x: 50, y: 31 }, rotationDeg: 0 } }, prof);
    expect(onHole.status).toBe('no-fit');
    expect(onHole.clearance).toBeLessThan(0);
    const auto = planEngraving(doc, { fileName: 'LONGER-NAME.dxf', index: 1 }, prof);
    expect(auto.fits).toBe(true);
    assertStrokesInside(auto, outer, holes, 0);
  });

  it('keeps the moved height and shrinks at the fixed spot only when needed', () => {
    const doc = plateDoc(rect(100, 40));
    const prof = P({ textHeightMm: 5, minTextHeightMm: 1 });
    const kept = planEngraving(doc, { fileName: 'AB.dxf', index: 1, manual: { center: { x: 50, y: 20 }, rotationDeg: 0, height: 4 } }, prof);
    expect(kept.status).toBe('manual');
    expect(kept.height).toBeCloseTo(4, 6);
    // A moved row never engraves bigger than the current Height setting.
    const capped = planEngraving(doc, { fileName: 'AB.dxf', index: 1, manual: { center: { x: 50, y: 20 }, rotationDeg: 0, height: 8 } }, prof);
    expect(capped.height).toBeCloseTo(5, 6);
    // Near the top edge the text shrinks (at that spot) instead of failing.
    const tight = planEngraving(doc, { fileName: 'AB.dxf', index: 1, manual: { center: { x: 50, y: 37 }, rotationDeg: 0 } }, prof);
    expect(tight.status).toBe('manual');
    expect(tight.height).toBeLessThan(5);
    expect(tight.center).toEqual({ x: 50, y: 37 });
    expect(tight.warnings.join(' ')).toMatch(/shrunk/);
  });

  it('counts text wider than the max width at the minimum height as not fitting', () => {
    const doc = plateDoc(rect(400, 100));
    const plan = planEngraving(doc, { fileName: 'ABCDEFGHIJKLMNOP.dxf', index: 1 }, P({ textHeightMm: 10, minTextHeightMm: 5, maxWidthMm: 20 }));
    expect(plan.status).toBe('no-fit');
    expect(plan.warnings.join(' ')).toMatch(/max width/);
  });

  it('picks the part under a manual click and the part of a noun-first selection (holes kept)', () => {
    const doc = plateDoc(rect(200, 100));
    doc.entities.push(
      { ...base, id: 'small', type: 'polyline', closed: true, vertices: [{ x: 300, y: 0 }, { x: 380, y: 0 }, { x: 380, y: 40 }, { x: 300, y: 40 }] } as CadEntity,
      { ...base, id: 'smallHole', type: 'circle', center: { x: 340, y: 20 }, radius: 12 } as CadEntity,
    );
    const click = planEngraving(doc, { fileName: 'X.dxf', index: 1, textOverride: 'AB', manual: { center: { x: 315, y: 20 }, rotationDeg: 0, height: 3 } }, P());
    expect(click.status).toBe('manual');
    expect(click.outer!.some((p) => p.x >= 300)).toBe(true);
    // Selecting only the outer contour still respects the part's hole.
    const sel = planEngraving(doc, { fileName: 'X.dxf', index: 1, textOverride: 'AB', entityIds: ['small'] }, P({ textHeightMm: 3 }));
    expect(sel.holeCount).toBe(1);
    assertStrokesInside(sel, [[300, 0], [380, 0], [380, 40], [300, 40]], [{ x: 340, y: 20, r: 12 }], 2);
  });

  it('ignores hidden layers as obstacles', () => {
    const doc = plateDoc(rect(100, 40));
    doc.layers.push({ name: 'OFF_LAYER', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true });
    doc.entities.push({ ...base, layer: 'OFF_LAYER', id: 'x', type: 'line', p1: { x: 0, y: 20 }, p2: { x: 100, y: 20 } } as CadEntity);
    const plan = planEngraving(doc, { fileName: 'AB.dxf', index: 1 }, P());
    expect(plan.status).toBe('ok');
    expect(plan.center.y).toBeCloseTo(20, 0);
  });

  it('upper-cases text for capitals-only fonts and blocks characters the font cannot draw', () => {
    expect(normalizeEngraveText('part-7b', 'simplex')).toBe('PART-7B');
    const doc = plateDoc(rect(100, 40));
    const lower = planEngraving(doc, { fileName: 'part-7b.dxf', index: 1 }, P());
    expect(lower.text).toBe('PART-7B');
    const bad = planEngraving(doc, { fileName: 'X.dxf', index: 1, textOverride: 'A€B' }, P());
    expect(bad.status).toBe('unsupported');
    expect(bad.fits).toBe(false);
    expect(bad.warnings.join(' ')).toMatch(/cannot draw/);
  });

  it('puts the least-bad spot near the centre when nothing fits', () => {
    const doc = plateDoc(rect(10, 4));
    const plan = planEngraving(doc, { fileName: 'IMPOSSIBLE-NAME.dxf', index: 1 }, P({ textHeightMm: 5, minTextHeightMm: 3 }));
    expect(plan.status).toBe('no-fit');
    expect(Math.hypot(plan.center.x - 5, plan.center.y - 2)).toBeLessThan(2);
  });

  it('names and frames the clashing shape, and a confirmed mark keeps it and engraves around it', () => {
    const doc = plateDoc(rect(120, 60), [{ x: 60, y: 30, r: 2 }]);
    doc.entities = doc.entities.map((e) => (e.id === 'hole0' ? { ...e, layer: 'ENGRAVE' } : e));
    const plan = planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P());
    expect(plan.status).toBe('layer-conflict');
    expect(plan.conflictIds).toEqual(['hole0']);
    expect(plan.warnings.join(' ')).toMatch(/circle Ø4/);
    expect(plan.conflictConfirmable).toBe(true);
    // A confirmation for another layer, or for other shapes, does not count.
    const wrongLayer = planEngraving(doc, { fileName: 'A.dxf', index: 1, marksOk: { layer: 'MARK', ids: ['hole0'] } }, P());
    expect(wrongLayer.status).toBe('layer-conflict');
    expect(wrongLayer.warnings.join(' ')).toMatch(/no longer matches/);
    expect(planEngraving(doc, { fileName: 'A.dxf', index: 1, marksOk: { layer: 'ENGRAVE', ids: ['x'] } }, P()).status).toBe('layer-conflict');
    const ok = planEngraving(doc, { fileName: 'A.dxf', index: 1, marksOk: { layer: 'engrave', ids: ['hole0'] } }, P({ replaceExisting: true }));
    expect(ok.fits).toBe(true);
    expect(ok.removeIds).not.toContain('hole0');
    expect(ok.warnings.join(' ')).toMatch(/kept as marks/);
    // The text keeps clear of the mark (r = 2 at 60,30).
    for (const s of ok.strokes) for (const q of s) expect(Math.hypot(q.x - 60, q.y - 30)).toBeGreaterThan(2);
    const out = applyEngravePlan(doc, ok, P({ replaceExisting: true })).doc;
    expect(out.entities.some((e) => e.id === 'hole0')).toBe(true);
  });

  it('never lets the part outline on the engraving layer be confirmed as a mark', () => {
    const doc = plateDoc(rect(120, 60), [{ x: 60, y: 30, r: 4 }]);
    doc.entities = doc.entities.map((e) => ({ ...e, layer: 'ENGRAVE' }));
    const ids = doc.entities.map((e) => e.id);
    const plan = planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P());
    expect(plan.status).toBe('layer-conflict');
    expect(plan.conflictConfirmable).toBe(false);
    const forced = planEngraving(doc, { fileName: 'A.dxf', index: 1, marksOk: { layer: 'ENGRAVE', ids } }, P());
    expect(forced.status).toBe('layer-conflict');
  });

  it('replaces its own exploded engraving after Replace is turned on', () => {
    const doc = plateDoc(rect(140, 60));
    const off = P({ replaceExisting: false, output: 'polylines' });
    const plan = planEngraving(doc, { fileName: 'DOOD-0.dxf', index: 1 }, off);
    const out = applyEngravePlan(doc, plan, off).doc;
    const before = new Set(doc.entities.map((e) => e.id));
    const own = out.entities.filter((e) => !before.has(e.id)).map((e) => e.id);
    expect(planEngraving(out, { fileName: 'DOOD-0.dxf', index: 1, ownIds: own }, off).fits).toBe(true);
    const on = planEngraving(out, { fileName: 'DOOD-0.dxf', index: 1, ownIds: own }, P({ replaceExisting: true, output: 'polylines' }));
    expect(on.status).not.toBe('layer-conflict');
    expect([...on.removeIds].sort()).toEqual([...own].sort());
  });

  it('checks block loops per engraving layer (no stale cache after a layer change)', () => {
    const doc = plateDoc(rect(120, 60));
    const ln = (id: string, layer: string, a: [number, number], b: [number, number]): CadEntity =>
      ({ ...base, id, layer, type: 'line', p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } }) as CadEntity;
    const sq: Array<[number, number]> = [[0, 0], [5, 0], [5, 5], [0, 5]];
    doc.blocks = {
      ...(doc.blocks ?? {}),
      B: {
        name: 'B',
        basePoint: { x: 0, y: 0 },
        entities: [ln('l1', 'ENGRAVE', [10, 0], [14, 3]), ...sq.map((p, i) => ln(`s${i}`, 'MARK', p, sq[(i + 1) % 4]))],
      },
    } as CadDocument['blocks'];
    doc.entities.push({ ...base, id: 'ins', type: 'insert', blockName: 'B', position: { x: 50, y: 20 }, scale: { x: 1, y: 1 }, rotation: 0 } as unknown as CadEntity);
    expect(planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P()).status).not.toBe('layer-conflict');
    expect(planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P({ layer: 'MARK' })).status).toBe('layer-conflict');
  });

  it('with Replace off, its own just-added engraving does not turn the row red', () => {
    const doc = plateDoc(rect(120, 60));
    const prof = P({ replaceExisting: false, output: 'polylines' });
    const plan = planEngraving(doc, { fileName: 'OWN-1.dxf', index: 1 }, prof);
    expect(plan.fits).toBe(true);
    const out = applyEngravePlan(doc, plan, prof).doc;
    const before = new Set(doc.entities.map((e) => e.id));
    const own = out.entities.filter((e) => !before.has(e.id)).map((e) => e.id);
    expect(own.length).toBeGreaterThan(0);
    const again = planEngraving(out, { fileName: 'OWN-1.dxf', index: 1, manual: { center: plan.center, rotationDeg: plan.rotationDeg }, ownIds: own }, prof);
    expect(again.fits).toBe(true);
    expect(again.status).not.toBe('layer-conflict');
    const asObstacle = planEngraving(out, { fileName: 'OWN-1.dxf', index: 1, manual: { center: plan.center, rotationDeg: plan.rotationDeg } }, prof);
    expect(asObstacle.fits).toBe(false);
  });

  it('blocks (and never deletes) a cut hole that sits on the engraving layer', () => {
    const doc = plateDoc(rect(120, 60), [{ x: 60, y: 30, r: 8 }]);
    doc.entities = doc.entities.map((e) => (e.id === 'hole0' ? { ...e, layer: 'ENGRAVE' } : e));
    const plan = planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P());
    expect(plan.status).toBe('layer-conflict');
    expect(plan.removeIds).toEqual([]);
    const out = applyEngravePlan(doc, plan, P()).doc;
    expect(out.entities.some((e) => e.id === 'hole0')).toBe(true);
  });

  it('keeps the margin to open lines when the drawing has no closed contour (manual)', () => {
    const doc = createBlankDocument('open');
    doc.entities = [{ ...base, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } } as CadEntity];
    const onLine = planEngraving(doc, { fileName: 'AB.dxf', index: 1, manual: { center: { x: 50, y: 0 }, rotationDeg: 0 } }, P());
    expect(onLine.status).toBe('no-fit');
    const clear = planEngraving(doc, { fileName: 'AB.dxf', index: 1, manual: { center: { x: 50, y: 20 }, rotationDeg: 0 } }, P());
    expect(clear.status).toBe('manual');
  });

  it('measures the clearance to a round hole against the true circle', () => {
    const doc = plateDoc(rect(100, 100), [{ x: 50, y: 30, r: 10 }]);
    const plan = planEngraving(doc, { fileName: 'AB.dxf', index: 1, manual: { center: { x: 50, y: 50 }, rotationDeg: 0, height: 5 } }, P());
    const boxMinY = Math.min(...plan.box.map((p) => p.y));
    expect(Math.abs(plan.clearance - (boxMinY - 40))).toBeLessThan(0.03);
  });

  it('blocks a template with a syntax error instead of saving half a text', () => {
    const doc = plateDoc(rect(120, 40));
    const plan = planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P({ template: '{base} {re:[}' }));
    expect(plan.status).toBe('template-error');
    expect(plan.fits).toBe(false);
    // A broken single-token template is a template error, not "no text".
    expect(planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P({ template: '{re:[}' })).status).toBe('template-error');
    expect(planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P({ template: '{part:_:0}' })).status).toBe('template-error');
    // A per-file free text bypasses the broken template.
    expect(planEngraving(doc, { fileName: 'A.dxf', index: 1, textOverride: 'OK' }, P({ template: '{base} {re:[}' })).fits).toBe(true);
  });

  it('warns when the engraving layer is turned off or frozen', () => {
    const doc = plateDoc(rect(120, 40));
    doc.layers.push({ name: 'ENGRAVE', color: '#0000ff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true });
    const plan = planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P());
    expect(plan.warnings.join(' ')).toMatch(/turned off.*turned on in the result/);
  });

  it('treats existing TEXT as an obstacle when the old engraving is kept', () => {
    const doc = plateDoc(rect(120, 60));
    doc.entities.push({ ...base, layer: 'NOTES2', id: 'old', type: 'text', position: { x: 60, y: 30 }, text: 'KEEP ME', height: 6, rotation: 0, align: 'center' } as CadEntity);
    const plan = planEngraving(doc, { fileName: 'AB.dxf', index: 1 }, P({ replaceExisting: false }));
    expect(plan.fits).toBe(true);
    expect(Math.abs(plan.center.y - 30)).toBeGreaterThan(5);
  });

  it('warns when there is no closed contour', () => {
    const doc = createBlankDocument('open');
    doc.entities = [{ ...base, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 } } as CadEntity];
    const plan = planEngraving(doc, { fileName: 'OPEN.dxf', index: 1 }, P());
    expect(plan.status).toBe('no-contour');
    expect(plan.warnings.join(' ')).toMatch(/No closed outer contour/);
  });

  it('reports an empty template result', () => {
    const doc = plateDoc(rect(50, 50));
    const plan = planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P({ template: '{re:\\d+}' }));
    expect(plan.status).toBe('empty');
    expect(plan.warnings[0]).toMatch(/Nothing to engrave/);
  });
});

describe('engrave apply + DXF output', () => {
  it('writes TEXT on the engraving layer with the pen colour and a single-line SHX style', () => {
    const doc = plateDoc(rect(120, 40), [{ x: 100, y: 20, r: 5 }]);
    const profile = P({ layer: 'GRAVUR', aci: 3 });
    const plan = planEngraving(doc, { fileName: 'PLATE-7.dxf', index: 1 }, profile);
    const { doc: out, addedIds } = applyEngravePlan(doc, plan, profile);
    expect(doc.entities).toHaveLength(2); // original untouched
    expect(addedIds).toHaveLength(1);
    const t = out.entities.find((e) => e.id === addedIds[0])!;
    expect(t.type).toBe('text');
    expect(t.layer).toBe('GRAVUR');
    expect(t.colorAci).toBe(3);
    const layer = out.layers.find((l) => l.name === 'GRAVUR')!;
    expect(layer.color).toBe(aciToHex(3));

    const dxf = writeDxf(out);
    expect(dxf).toMatch(/simplex\.shx/);
    const back = parseDxf(dxf, 'PLATE-7.dxf');
    const texts = back.entities.filter((e) => e.type === 'text');
    expect(texts).toHaveLength(1);
    expect(texts[0].layer).toBe('GRAVUR');
    expect(texts[0].colorAci ?? 3).toBe(3);
    expect((texts[0] as { text: string }).text).toBe('PLATE-7');
    expect(back.textStyles?.find((s) => s.name === 'ENGRAVE_SIMPLEX')?.strokeFont).toBe('simplex');
    // cutting geometry stays on its own layer
    expect(back.entities.filter((e) => e.layer === 'CUT')).toHaveLength(2);
    // group 62 = 3 on the TEXT entity
    const textBlock = dxf.split(/\n0\r?\nTEXT\r?\n/)[1] ?? '';
    expect(textBlock).toMatch(/\n\s*62\r?\n\s*3\r?\n/);
  });

  it('explodes to open polylines for machines that ignore TEXT', () => {
    const doc = plateDoc(rect(120, 40));
    const profile = P({ output: 'polylines' });
    const plan = planEngraving(doc, { fileName: 'AB.dxf', index: 1 }, profile);
    const { doc: out, addedIds } = applyEngravePlan(doc, plan, profile);
    const added = out.entities.filter((e) => addedIds.includes(e.id));
    expect(added.length).toBe(plan.strokes.length);
    expect(added.every((e) => e.type === 'polyline' && e.layer === 'ENGRAVE' && e.colorAci === 5 && !(e as { closed: boolean }).closed)).toBe(true);
  });

  it('replaces the previous engraving on re-run (and can keep it)', () => {
    const doc = plateDoc(rect(120, 40));
    const profile = P();
    const first = applyEngravePlan(doc, planEngraving(doc, { fileName: 'A.dxf', index: 1 }, profile), profile).doc;
    const second = applyEngravePlan(first, planEngraving(first, { fileName: 'A.dxf', index: 1 }, profile), profile);
    expect(second.removedCount).toBe(1);
    expect(second.doc.entities.filter((e) => e.layer === 'ENGRAVE')).toHaveLength(1);
    const keep = P({ replaceExisting: false });
    const third = applyEngravePlan(first, planEngraving(first, { fileName: 'A.dxf', index: 1 }, keep), keep);
    expect(third.doc.entities.filter((e) => e.layer === 'ENGRAVE')).toHaveLength(2);
  });

  it('only replaces old engraving inside the chosen part and never recolours an existing layer', () => {
    const doc = plateDoc(rect(120, 40));
    doc.layers.push({ name: 'ENGRAVE', color: '#123456', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
    const txt = (id: string, x: number, y: number) =>
      ({ ...base, layer: 'ENGRAVE', id, type: 'text', position: { x, y }, text: 'OLD', height: 3, rotation: 0 }) as CadEntity;
    doc.entities.push(txt('inside', 10, 10), txt('outside', 500, 500));
    const profile = P();
    const plan = planEngraving(doc, { fileName: 'A.dxf', index: 1 }, profile);
    expect(plan.removeIds).toEqual(['inside']);
    const out = applyEngravePlan(doc, plan, profile).doc;
    expect(out.entities.some((e) => e.id === 'inside')).toBe(false);
    expect(out.entities.some((e) => e.id === 'outside')).toBe(true);
    expect(out.layers.find((l) => l.name === 'ENGRAVE')!.color).toBe('#123456');
    // graveringsramme-konflikt-01: the new text takes the layer's colour (one colour per layer in the laser program).
    expect(out.entities.find((e) => (e as { text?: string }).text === 'A')!.colorAci).toBe(layerColorAci(out.layers.find((l) => l.name === 'ENGRAVE')!));
    // A pen the user chose is kept on the text; the layer still keeps its colour.
    const chosen = applyEngravePlan(doc, plan, P({ penFromLayer: false })).doc;
    expect(chosen.entities.find((e) => (e as { text?: string }).text === 'A')!.colorAci).toBe(5);
    expect(chosen.layers.find((l) => l.name === 'ENGRAVE')!.color).toBe('#123456');
  });

  it('keeps existing text when placing manually without a closed part boundary', () => {
    const doc = plateDoc(rect(120, 60));
    doc.entities = [
      { ...base, id: 'edge-a', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 120, y: 0 } },
      { ...base, id: 'edge-b', type: 'line', p1: { x: 120, y: 0 }, p2: { x: 120, y: 60 } },
      { ...base, layer: 'ENGRAVE', id: 'old', type: 'text', position: { x: 500, y: 500 }, text: 'OTHER PART NOTE', height: 3, rotation: 0, align: 'left' },
    ];
    const profile = P({ replaceExisting: true });
    const input = { fileName: 'PART-A.dxf', index: 1, manual: { center: { x: 100, y: 50 }, rotationDeg: 0 } };
    const plan = planEngraving(doc, input, profile);
    expect(plan).toMatchObject({ status: 'manual', fits: true, outer: null, removeIds: [] });
    const first = applyEngravePlan(doc, plan, profile);
    const edited = planEngraving(first.doc, { ...input, textOverride: 'PART-B', ownIds: first.addedIds }, profile);
    expect(edited).toMatchObject({ status: 'manual', fits: true, outer: null, removeIds: first.addedIds });
    const saved = parseDxf(writeDxf(applyEngravePlan(first.doc, edited, profile).doc));
    expect(saved.entities.filter((e) => e.type === 'text').map((e) => e.text)).toEqual(['OTHER PART NOTE', 'PART-B']);
  });

  it('blocks when the cut contour itself is on the engraving layer', () => {
    const doc = plateDoc(rect(120, 40));
    doc.entities = doc.entities.map((e) => ({ ...e, layer: 'ENGRAVE' }));
    const plan = planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P());
    expect(plan.status).toBe('layer-conflict');
    expect(plan.fits).toBe(false);
    expect(plan.warnings.join(' ')).toMatch(/another engraving layer/);
    const out = applyEngravePlan(doc, plan, P());
    expect(out.doc.entities).toHaveLength(1); // nothing removed, nothing added
  });

  it('writes the ISO slant into the text style', () => {
    const doc = plateDoc(rect(120, 40));
    const profile = P({ font: 'iso' });
    const out = applyEngravePlan(doc, planEngraving(doc, { fileName: 'A.dxf', index: 1 }, profile), profile).doc;
    expect(out.textStyles?.find((st) => st.name === 'ENGRAVE_ISO')?.obliqueDeg).toBeCloseTo(10.2, 1);
  });

  it('never deletes a hole drawn as an open polyline whose ends meet on the engraving layer', () => {
    const doc = plateDoc(rect(120, 60));
    const ring = Array.from({ length: 25 }, (_, i) => ({ x: 60 + 8 * Math.cos((i / 24) * Math.PI * 2), y: 30 + 8 * Math.sin((i / 24) * Math.PI * 2) }));
    doc.entities.push({ ...base, layer: 'ENGRAVE', id: 'lwhole', type: 'polyline', closed: false, vertices: ring } as CadEntity);
    const plan = planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P());
    expect(plan.status).toBe('layer-conflict');
    const dxf = writeDxf(applyEngravePlan(doc, plan, P()).doc);
    expect(parseDxf(dxf, 'A.dxf').entities.some((e) => e.layer === 'ENGRAVE' && e.type === 'polyline')).toBe(true);
  });

  it('never deletes an outer contour drawn as an open polyline with meeting ends on the engraving layer', () => {
    const doc = createBlankDocument('o');
    doc.entities = [
      { ...base, layer: 'ENGRAVE', id: 'outer', type: 'polyline', closed: false, vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 40 }, { x: 0, y: 40 }, { x: 0, y: 0 }] } as CadEntity,
    ];
    const auto = planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P());
    expect(auto.status).toBe('layer-conflict');
    expect(auto.removeIds).toEqual([]);
    const manual = planEngraving(doc, { fileName: 'A.dxf', index: 1, manual: { center: { x: 50, y: 20 }, rotationDeg: 0 } }, P());
    expect(manual.fits).toBe(false);
    expect(applyEngravePlan(doc, manual, P()).doc.entities.some((e) => e.id === 'outer')).toBe(true);
  });

  it('re-runs exploded engraving with closed glyph strokes (O, 0) without a false layer conflict', () => {
    const doc = plateDoc(rect(160, 60));
    const prof = P({ output: 'polylines' });
    const first = applyEngravePlan(doc, planEngraving(doc, { fileName: 'O-80.dxf', index: 1 }, prof), prof).doc;
    const reopened = parseDxf(writeDxf(first), 'O-80.dxf');
    const oldIds = reopened.entities.filter((e) => e.type === 'polyline' && e.engravingStroke).map((e) => e.id);
    expect(oldIds.length).toBeGreaterThan(3);
    const plan2 = planEngraving(reopened, { fileName: 'O-80.dxf', index: 1 }, prof);
    expect(plan2.status).not.toBe('layer-conflict');
    expect([...plan2.removeIds].sort()).toEqual([...oldIds].sort());
  });

  it('keeps an existing ENGRAVE_* style with other metrics (other text uses it) and writes its own next to it', () => {
    const doc = plateDoc(rect(120, 40));
    doc.textStyles = [{ name: 'ENGRAVE_SIMPLEX', fontFamily: 'sans', strokeFont: 'simplex', height: 0, widthFactor: 2, obliqueDeg: 0, bold: false, italic: false }];
    const out = applyEngravePlan(doc, planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P()), P()).doc;
    expect(out.textStyles!.find((st) => st.name === 'ENGRAVE_SIMPLEX')!.widthFactor).toBe(2);
    const txt = out.entities.find((e) => e.layer === 'ENGRAVE' && e.type === 'text') as TextEntity;
    expect(txt.styleName).toBe('ENGRAVE_SIMPLEX_2');
    expect(out.textStyles!.find((st) => st.name === 'ENGRAVE_SIMPLEX_2')!.widthFactor).toBe(1);
    // A second run reuses the matching style instead of adding another one.
    const again = applyEngravePlan(out, planEngraving(out, { fileName: 'A.dxf', index: 1 }, P()), P()).doc;
    expect(again.textStyles!.filter((st) => st.name.startsWith('ENGRAVE_SIMPLEX'))).toHaveLength(2);
  });

  it('never replaces a hole drawn as straight open lines on the engraving layer', () => {
    const doc = plateDoc(rect(120, 40));
    const sq: Array<[number, number]> = [[50, 15], [60, 15], [60, 25], [50, 25]];
    sq.forEach((a, i) => {
      const b = sq[(i + 1) % 4];
      doc.entities.push({ ...base, layer: 'ENGRAVE', id: `h${i}`, type: 'polyline', vertices: [{ x: a[0], y: a[1] }, { x: b[0], y: b[1] }], closed: false } as CadEntity);
    });
    const plan = planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P());
    expect(plan.status).toBe('layer-conflict');
    const out = applyEngravePlan(doc, plan, P()).doc;
    for (let i = 0; i < 4; i++) expect(out.entities.some((e) => e.id === `h${i}`)).toBe(true);
  });

  it('keeps lone lines, a V and a rectangle drawn as one open polyline on the engraving layer', () => {
    const pl = (id: string, pts: Array<[number, number]>) =>
      ({ ...base, layer: 'ENGRAVE', id, type: 'polyline', closed: false, vertices: pts.map(([x, y]) => ({ x, y })) }) as CadEntity;
    const doc = plateDoc(rect(200, 100));
    doc.entities.push(pl('bend', [[20, 50], [180, 50]]), pl('v', [[20, 80], [30, 70], [40, 80]]));
    const plan = planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P());
    expect(plan.removeIds).not.toContain('bend');
    expect(plan.removeIds).not.toContain('v');
    const doc2 = plateDoc(rect(200, 100));
    doc2.entities.push(pl('r', [[80, 40], [120, 40], [120, 60], [80, 60], [80, 40]]));
    const plan2 = planEngraving(doc2, { fileName: 'A.dxf', index: 1 }, P());
    expect(plan2.status).toBe('layer-conflict');
    expect(plan2.removeIds).not.toContain('r');
  });

  it('keeps bulged slots and 5-point squares / 2:1 rectangles on the engraving layer (blocked, never removed)', () => {
    const shapes: Array<[string, Array<{ x: number; y: number; bulge?: number }>]> = [
      ['slot', [{ x: 60, y: 50, bulge: 1 }, { x: 80, y: 50, bulge: 1 }]],
      ['sq', [{ x: 40, y: 70 }, { x: 60, y: 70 }, { x: 60, y: 50 }, { x: 40, y: 50 }, { x: 40, y: 70 }]],
      ['r21', [{ x: 100, y: 40 }, { x: 140, y: 40 }, { x: 140, y: 60 }, { x: 100, y: 60 }, { x: 100, y: 40 }]],
    ];
    for (const [id, vertices] of shapes) {
      const doc = plateDoc(rect(200, 100));
      doc.entities.push({ ...base, layer: 'ENGRAVE', id, type: 'polyline', closed: false, vertices } as CadEntity);
      const plan = planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P());
      expect(plan.removeIds, id).not.toContain(id);
    }
  });

  it('replaces old TEXT on a frozen engraving layer instead of reviving it next to the new text', () => {
    const doc = plateDoc(rect(120, 40));
    doc.layers.push({ name: 'ENGRAVE', color: '#0000ff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: true, locked: false, printable: true });
    doc.entities.push({ ...base, layer: 'ENGRAVE', id: 'old', type: 'text', position: { x: 60, y: 20 }, text: 'OLD-PART', height: 5, rotation: 0, align: 'center' } as CadEntity);
    const plan = planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P());
    expect(plan.removeIds).toContain('old');
    const out = applyEngravePlan(doc, plan, P()).doc;
    expect(out.entities.some((e) => e.id === 'old')).toBe(false);
  });

  it('keeps a square hole split into a 3-side polyline plus two half sides (blocked, never removed)', () => {
    const doc = plateDoc(rect(200, 100));
    const pl = (id: string, pts: Array<[number, number]>) =>
      ({ ...base, layer: 'ENGRAVE', id, type: 'polyline', closed: false, vertices: pts.map(([x, y]) => ({ x, y })) }) as CadEntity;
    doc.entities.push(pl('u', [[90, 40], [90, 60], [110, 60], [110, 40]]), pl('a', [[110, 40], [100, 40]]), pl('b', [[100, 40], [90, 40]]));
    const plan = planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P());
    expect(plan.status).toBe('layer-conflict');
    for (const id of ['u', 'a', 'b']) expect(plan.removeIds).not.toContain(id);
  });

  it('checks cut geometry on the engraving layer whatever the layer is called (e.g. TEXT)', () => {
    const doc = plateDoc(rect(200, 100));
    doc.entities.push({ ...base, layer: 'TEXT', id: 'hole', type: 'circle', center: { x: 100, y: 50 }, radius: 10 } as CadEntity);
    const plan = planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P({ layer: 'TEXT' }));
    expect(plan.status).toBe('layer-conflict');
  });

  it('avoids existing text even when the stroke font has no glyph for its characters', () => {
    const doc = plateDoc(rect(120, 40));
    doc.entities.push({ ...base, id: 'bang', type: 'text', position: { x: 60, y: 20 }, text: '☃☃☃☃☃', height: 8, rotation: 0, align: 'center' } as CadEntity);
    expect(textEntityStrokes(doc.entities.at(-1)!, doc).length).toBeGreaterThan(0);
    const plan = planEngraving(doc, { fileName: 'AB.dxf', index: 1 }, P());
    expect(plan.fits).toBe(true);
    expect(Math.abs(plan.center.y - 20)).toBeGreaterThan(4);
  });

  it('keeps an incomplete old exploded text but warns that look-alike lines stay', () => {
    const prof = P({ output: 'polylines' });
    const doc = plateDoc(rect(200, 100));
    const first = applyEngravePlan(doc, planEngraving(doc, { fileName: 'HH.dxf', index: 1 }, prof), prof).doc;
    // Simulate older input whose remaining first-letter strokes carry no Desk2D metadata.
    const old = first.entities.filter((e) => e.layer === 'ENGRAVE');
    expect(old).toHaveLength(6);
    first.entities = first.entities.filter((e) => e.id !== old[0].id).map((e) =>
      e.type === 'polyline' && (e.id === old[1].id || e.id === old[2].id) ? { ...e, engravingStroke: undefined } : e,
    );
    const plan = planEngraving(first, { fileName: 'HH.dxf', index: 1 }, prof);
    expect(plan.removeIds).toHaveLength(3);
    expect(plan.warnings.join(' ')).toMatch(/look like old engraving/);
  });

  it('finds a fit in a narrow strip that falls between the coarse search samples', () => {
    const doc = plateDoc(rect(260, 40));
    doc.entities.push({ ...base, id: 'slot', type: 'polyline', closed: true, vertices: [{ x: 15, y: 1 }, { x: 259, y: 1 }, { x: 259, y: 39 }, { x: 15, y: 39 }] } as CadEntity);
    const prof = P({ textHeightMm: 12, minTextHeightMm: 12, marginMm: 1, rotation: 0 });
    const plan = planEngraving(doc, { fileName: 'H.dxf', index: 1 }, prof);
    expect(plan.fits).toBe(true);
    expect(plan.center.x).toBeGreaterThan(5);
    expect(plan.center.x).toBeLessThan(10);
  });

  it('never removes a lone glyph-shaped closed cut-out (e.g. the octagon of O): it blocks instead', () => {
    const prof = P({ output: 'polylines' });
    const doc = plateDoc(rect(200, 100));
    const first = applyEngravePlan(doc, planEngraving(doc, { fileName: 'O.dxf', index: 1 }, prof), prof).doc;
    const oct = first.entities.filter((e) => e.layer === 'ENGRAVE');
    expect(oct).toHaveLength(1);
    for (const e of oct) if (e.type === 'polyline') delete e.engravingStroke;
    const plan = planEngraving(first, { fileName: 'O.dxf', index: 1 }, prof);
    expect(plan.status).toBe('layer-conflict');
    expect(plan.removeIds).toHaveLength(0);
  });

  it('treats cut-outs on non-cutting-named or hidden layers as holes (never engraves inside them)', () => {
    for (const hidden of [false, true]) {
      const doc = plateDoc(rect(120, 40));
      const layer = hidden ? 'HOLES' : 'CENTER';
      if (hidden) doc.layers.push({ name: 'HOLES', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true });
      doc.entities.push({ ...base, layer, id: 'cut', type: 'polyline', closed: true, vertices: [{ x: 10, y: 5 }, { x: 110, y: 5 }, { x: 110, y: 35 }, { x: 10, y: 35 }] } as CadEntity);
      const plan = planEngraving(doc, { fileName: 'AB.dxf', index: 1 }, P());
      const inCut = plan.center.x > 10 && plan.center.x < 110 && plan.center.y > 5 && plan.center.y < 35;
      expect(plan.fits && inCut, layer).toBe(false);
    }
  });

  it('reserves room below the baseline for SHX brackets/commas in TEXT output', () => {
    const doc = plateDoc(rect(200, 100));
    const boxH = (pl: EngravePlan) => {
      const ys = pl.box.map((q) => q.y);
      return Math.max(...ys) - Math.min(...ys);
    };
    const txt = planEngraving(doc, { fileName: 'X.dxf', index: 1, textOverride: 'PART (2)' }, P({ rotation: 0 }));
    const exp = planEngraving(doc, { fileName: 'X.dxf', index: 1, textOverride: 'PART (2)' }, P({ rotation: 0, output: 'polylines' }));
    const plain = planEngraving(doc, { fileName: 'X.dxf', index: 1, textOverride: 'PART 2' }, P({ rotation: 0 }));
    expect(boxH(txt)).toBeGreaterThan(boxH(exp) + 1);
    expect(boxH(plain)).toBeCloseTo(boxH(planEngraving(doc, { fileName: 'X.dxf', index: 1, textOverride: 'PART 2' }, P({ rotation: 0, output: 'polylines' }))), 6);
  });

  it('keeps "+" centre marks and "T" ticks (they match X / T at some rotation) while X and T in text are replaced', () => {
    const pl = (id: string, pts: Array<[number, number]>) =>
      ({ ...base, layer: 'ENGRAVE', id, type: 'polyline', closed: false, vertices: pts.map(([x, y]) => ({ x, y })) }) as CadEntity;
    const doc = plateDoc(rect(200, 100));
    doc.entities.push(pl('p1', [[20, 80], [30, 80]]), pl('p2', [[25, 75], [25, 85]]), pl('t1', [[170, 80], [180, 80]]), pl('t2', [[175, 80], [175, 70]]));
    const plan = planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P());
    for (const id of ['p1', 'p2', 't1', 't2']) expect(plan.removeIds).not.toContain(id);
    for (const font of ['simplex', 'iso'] as const) {
      const prof = P({ output: 'polylines', font });
      const d2 = plateDoc(rect(200, 100));
      const first = applyEngravePlan(d2, planEngraving(d2, { fileName: 'X.dxf', index: 1, textOverride: 'PART-X TOP' }, prof), prof).doc;
      const plan2 = planEngraving(first, { fileName: 'X.dxf', index: 1, textOverride: 'PART-X TOP' }, prof);
      expect(plan2.removeIds.length, font).toBe(first.entities.filter((e) => e.layer === 'ENGRAVE').length);
    }
  });

  it('never removes a row of identical glyph-shaped closed cut-outs ("OO" made of octagons): it blocks', () => {
    const prof = P({ output: 'polylines' });
    const doc = plateDoc(rect(200, 100));
    const first = applyEngravePlan(doc, planEngraving(doc, { fileName: 'OO.dxf', index: 1 }, prof), prof).doc;
    expect(first.entities.filter((e) => e.layer === 'ENGRAVE')).toHaveLength(2);
    for (const e of first.entities) if (e.type === 'polyline') delete e.engravingStroke;
    const plan = planEngraving(first, { fileName: 'OO.dxf', index: 1 }, prof);
    expect(plan.status).toBe('layer-conflict');
    expect(plan.removeIds).toHaveLength(0);
  });

  it('preserves an untagged O cut-out alongside tagged letters through DXF and replacement', () => {
    const profile = P({ output: 'polylines' });
    const doc = plateDoc(rect(200, 100));
    const input = { fileName: 'HO.dxf', index: 1 };
    const engraved = applyEngravePlan(doc, planEngraving(doc, input, profile), profile).doc;
    const ring = engraved.entities.find((e) => e.type === 'polyline' && e.engravingStroke &&
      e.vertices.length > 4 && e.vertices.at(-1)?.x === e.vertices[0].x && e.vertices.at(-1)?.y === e.vertices[0].y);
    if (!ring || ring.type !== 'polyline') throw new Error('Expected the O stroke to be a closed ring');
    delete ring.engravingStroke; // This geometrically identical stroke is a cut-out.
    const reloaded = parseDxf(writeDxf(engraved), input.fileName);
    const cutout = reloaded.entities.find((e) => e.type === 'polyline' && e.layer === profile.layer && !e.engravingStroke)!;
    const blocked = planEngraving(reloaded, input, profile);
    expect(blocked.status).toBe('layer-conflict');
    expect(blocked.conflictIds).toEqual([cutout.id]);
    expect(applyEngravePlan(reloaded, blocked, profile).doc).toBe(reloaded);
    // If the operator identifies the ring as a mark, it still stays; only tagged strokes are replaced.
    const confirmed = planEngraving(reloaded, { ...input, marksOk: { layer: profile.layer, ids: [cutout.id] } }, profile);
    expect(confirmed.fits).toBe(true);
    expect(confirmed.removeIds).toHaveLength(3);
    const output = applyEngravePlan(reloaded, confirmed, profile).doc;
    expect(output.entities).toContain(cutout);
  });

  it('blocks when a block in the part has its hole on the engraving layer', () => {
    const doc = plateDoc(rect(120, 40));
    doc.blocks = {
      ...(doc.blocks ?? {}),
      HOLE: { name: 'HOLE', basePoint: { x: 0, y: 0 }, entities: [{ ...base, layer: 'ENGRAVE', id: 'bc', type: 'circle', center: { x: 0, y: 0 }, radius: 4 } as CadEntity] },
    };
    doc.entities.push({ ...base, id: 'ins', type: 'insert', blockName: 'HOLE', position: { x: 20, y: 20 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity);
    expect(planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P()).status).toBe('layer-conflict');
  });

  it('keeps the true margin to a large hidden round hole (not its coarse polygon)', () => {
    const doc = plateDoc(rect(2400, 2400));
    doc.layers.push({ name: 'HID', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true });
    doc.entities.push({ ...base, layer: 'HID', id: 'big', type: 'circle', center: { x: 1200, y: 1200 }, radius: 1000 } as CadEntity);
    const plan = planEngraving(doc, { fileName: 'AB.dxf', index: 1 }, P());
    expect(plan.fits).toBe(true);
    // every stroke point keeps ≥ margin from the real circle
    let minD = Infinity;
    for (const s of plan.strokes) for (const q of s) minD = Math.min(minD, Math.abs(Math.hypot(q.x - 1200, q.y - 1200) - 1000));
    expect(minD).toBeGreaterThanOrEqual(2 - 1e-6);
  });

  it('finds narrow strips on the right edge and next to a wider (too short) pocket', () => {
    const right = plateDoc(rect(260, 40));
    right.entities.push({ ...base, id: 'slot', type: 'polyline', closed: true, vertices: [{ x: 1, y: 1 }, { x: 245, y: 1 }, { x: 245, y: 39 }, { x: 1, y: 39 }] } as CadEntity);
    const prof = P({ textHeightMm: 12, minTextHeightMm: 12, marginMm: 1, rotation: 0 });
    const r = planEngraving(right, { fileName: 'H.dxf', index: 1 }, prof);
    expect(r.fits).toBe(true);
    expect(r.center.x).toBeGreaterThan(250);
    // 200×200 plate: a 45×45 pocket (too short for the label) and a 14 mm wide, 180 mm long strip where it fits.
    const doc = plateDoc(rect(200, 200));
    const box = (id: string, x0: number, y0: number, x1: number, y1: number) =>
      ({ ...base, id, type: 'polyline', closed: true, vertices: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] }) as CadEntity;
    // Material left: pocket x 150..195,y 150..195 region and a strip y 5..19 along the bottom; the rest is cut away.
    doc.entities.push(box('a', 5, 19, 150, 195), box('b', 150, 19, 195, 150), box('c', 195.5, 5, 199, 199));
    const plan = planEngraving(doc, { fileName: 'X.dxf', index: 1, textOverride: 'LONG-LABEL-60' }, P({ textHeightMm: 5, minTextHeightMm: 5, marginMm: 2, rotation: 0 }));
    expect(plan.fits).toBe(true);
  });

  it('replaces exploded text but keeps a bend line next to it', () => {
    const prof = P({ output: 'polylines' });
    const doc = plateDoc(rect(200, 100));
    const first = applyEngravePlan(doc, planEngraving(doc, { fileName: 'PART-7B.dxf', index: 1 }, prof), prof).doc;
    const textIds = first.entities.filter((e) => e.layer === 'ENGRAVE').map((e) => e.id);
    first.entities.push({ ...base, layer: 'ENGRAVE', id: 'bend', type: 'polyline', closed: false, vertices: [{ x: 5, y: 10 }, { x: 195, y: 10 }] } as CadEntity);
    // Two shorter parallel scribe lines right next to the text are kept too.
    const tb = first.entities.filter((e) => e.layer === 'ENGRAVE' && e.id !== 'bend').flatMap((e) => (e as { vertices: Array<{ x: number; y: number }> }).vertices);
    const ty = Math.min(...tb.map((q) => q.y));
    const tx = Math.min(...tb.map((q) => q.x));
    for (const [k, dy] of [[1, 1], [2, 3]] as const) {
      first.entities.push({ ...base, layer: 'ENGRAVE', id: `s${k}`, type: 'polyline', closed: false, vertices: [{ x: tx, y: ty - dy }, { x: tx + 30, y: ty - dy }] } as CadEntity);
    }
    const plan2 = planEngraving(first, { fileName: 'PART-7B.dxf', index: 1 }, prof);
    expect([...plan2.removeIds].sort()).toEqual([...textIds].sort());
    // Bend/scribe lines longer than a letter are no "old engraving" look-alikes (no false "To check").
    expect(plan2.warnings.join(' ')).not.toMatch(/look like old engraving/);
  });

  it('re-runs exploded output for every letter and digit without a false layer clash', () => {
    for (const font of ['simplex', 'iso', 'romans', 'gothic'] as const) {
      const prof = P({ output: 'polylines', font });
      const doc = plateDoc(rect(400, 60));
      for (const all of ['ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', '2OO', 'B0B', 'BRACKET-2', 'PART_1-C', '47', '777', 'NOO', 'A', 'R', 'H_CO', 'BEND 90°', '100%', '%', '2D', 'NO']) {
        const first = applyEngravePlan(doc, planEngraving(doc, { fileName: 'X.dxf', index: 1, textOverride: all }, prof), prof).doc;
        const plan2 = planEngraving(first, { fileName: 'X.dxf', index: 1, textOverride: all }, prof);
        expect(plan2.status, `${font} ${all}`).not.toBe('layer-conflict');
        expect(plan2.removeIds.length, `${font} ${all}`).toBe(first.entities.filter((e) => e.layer === 'ENGRAVE').length);
      }
    }
  });

  it('plans against objects on a frozen engraving layer, since Save turns that layer on', () => {
    const doc = plateDoc(rect(120, 40));
    doc.layers.push({ name: 'ENGRAVE', color: '#0000ff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: true, locked: false, printable: true });
    doc.entities.push({ ...base, layer: 'ENGRAVE', id: 'fc', type: 'circle', center: { x: 60, y: 20 }, radius: 6 } as CadEntity);
    const plan = planEngraving(doc, { fileName: 'AB.dxf', index: 1 }, P());
    expect(plan.status).toBe('layer-conflict');
    expect(engraveViewDoc(doc, 'ENGRAVE').layers.find((l) => l.name === 'ENGRAVE')!.frozen).toBe(false);
  });

  it('writes the chosen pen number on the layer even when its RGB is shared (255 vs 7)', () => {
    const doc = plateDoc(rect(120, 40));
    const prof = P({ aci: 255 });
    const dxf = writeDxf(applyEngravePlan(doc, planEngraving(doc, { fileName: 'A.dxf', index: 1 }, prof), prof).doc);
    const layerRec = dxf.split(/\n\s*0\r?\n\s*LAYER\r?\n/).find((blk) => /\n\s*2\r?\n\s*ENGRAVE\r?\n/.test(blk))!;
    expect(layerRec).toMatch(/\n\s*62\r?\n\s*255\r?\n/);
    const back = parseDxf(dxf, 'A.dxf');
    expect(back.layers.find((l) => l.name === 'ENGRAVE')!.colorAci).toBe(255);
  });

  it('turns a hidden or frozen engraving layer on in the output so After matches the file', () => {
    const doc = plateDoc(rect(120, 40));
    doc.layers.push({ name: 'ENGRAVE', color: '#0000ff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: true, locked: false, printable: true });
    const out = applyEngravePlan(doc, planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P()), P()).doc;
    const l = out.layers.find((x) => x.name === 'ENGRAVE')!;
    expect(l.visible && !l.frozen).toBe(true);
    expect(l.color).toBe('#0000ff');
  });

  it('counts unsupported objects inside blocks as skipped (so Save asks before losing them)', () => {
    const dxf = [
      '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '8', '0', '2', 'B1', '70', '0', '10', '0', '20', '0', '30', '0', '3', 'B1',
      '0', 'LINE', '8', '0', '10', '0', '20', '0', '30', '0', '11', '5', '21', '0', '31', '0',
      '0', 'REGION', '8', '0',
      '0', 'ENDBLK', '8', '0',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'INSERT', '8', 'CUT', '2', 'B1', '10', '10', '20', '10', '30', '0',
      '0', 'ENDSEC', '0', 'EOF', '',
    ].join('\n');
    const res = parseDxfWithStats(dxf, 'B.dxf');
    expect(res.skippedCount).toBeGreaterThan(0);
    expect(res.skippedTypes).toContain('REGION');
  });

  it('plans a hard no-fit plate full of holes without a long freeze', () => {
    // A square plate filled with a k x k grid of R14 holes on a 30 mm pitch: no room for the name anywhere.
    const holePlate = (k: number) => {
      const holes: Array<{ x: number; y: number; r: number }> = [];
      for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) holes.push({ x: 15 + i * 30, y: 15 + j * 30, r: 14 });
      return plateDoc(rect(30 * k, 30 * k), holes);
    };
    const name = { fileName: 'A-VERY-LONG-PART-NAME-THAT-WILL-NOT-FIT.dxf', index: 1 };
    // Sizes are holes (3 x 3 and 6 x 6; the original plate had 20 x 20, which took 2-4 s on its own). The search may
    // grow with plate area and holes, but not with their product.
    expectGrowth({
      label: 'no-fit engraving plan',
      sizes: [9, 36],
      prepare: (holes) => holePlate(Math.round(Math.sqrt(holes))),
      measure: (doc) => planEngraving(doc, name, P()),
      check: (plan) => expect(plan.fits).toBe(false),
    });
  });

  it('does not treat a bolt-circle centre line or a hidden reference frame as a cut-out', () => {
    // Flange: R80 outer, R25 bore, 6 bolt holes on R55, bolt circle drawn on CENTER.
    const ring = (r: number, n = 72): Array<[number, number]> => Array.from({ length: n }, (_, k) => [r * Math.cos((2 * Math.PI * k) / n), r * Math.sin((2 * Math.PI * k) / n)] as [number, number]);
    const bolts = Array.from({ length: 6 }, (_, k) => ({ x: 55 * Math.cos((k * Math.PI) / 3), y: 55 * Math.sin((k * Math.PI) / 3), r: 5 }));
    const flange = plateDoc(ring(80), [{ x: 0, y: 0, r: 25 }, ...bolts]);
    flange.entities.push({ ...base, layer: 'CENTER', id: 'bc', type: 'circle', center: { x: 0, y: 0 }, radius: 55 } as CadEntity);
    const onBand = planEngraving(flange, { fileName: 'F1.dxf', index: 1, manual: { center: { x: 0, y: 38 }, rotationDeg: 0 } }, P({ minTextHeightMm: 1 }));
    expect(onBand.fits).toBe(true);
    const plate = plateDoc(rect(120, 60));
    plate.layers.push({ name: 'HIDDENREF', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true });
    plate.entities.push({ ...base, layer: 'HIDDENREF', id: 'frame', type: 'polyline', closed: true, vertices: [{ x: 2, y: 2 }, { x: 118, y: 2 }, { x: 118, y: 58 }, { x: 2, y: 58 }] } as CadEntity);
    // A frame just inside the outline could also be a big cut-out: never saved (auto or a manual spot inside it)
    // until the row confirms "only a frame" for that layer.
    const plan = planEngraving(plate, { fileName: 'AB.dxf', index: 1 }, P());
    expect(plan.fits).toBe(false);
    expect(plan.warnings.join(' ')).toMatch(/HIDDENREF/);
    const manual = { center: plan.center, rotationDeg: plan.rotationDeg };
    const placed = planEngraving(plate, { fileName: 'AB.dxf', index: 1, manual }, P());
    expect(placed.fits).toBe(false);
    expect(placed.frameLayer).toBe('HIDDENREF');
    expect(placed.frameIds).toEqual(['frame']);
    const confirmed = planEngraving(plate, { fileName: 'AB.dxf', index: 1, manual, frameOk: { layer: 'HIDDENREF', ids: ['frame'], signature: placed.frameSignature } }, P());
    expect(confirmed.status).toBe('manual');
  });

  it('excludes declared sheet frames before classifying the part and its two holes', () => {
    const shape = rect(160, 90).map(([x, y]): [number, number] => [x + 100, y + 100]);
    const holes = [{ x: 125, y: 145, r: 6 }, { x: 235, y: 145, r: 6 }];
    const doc = plateDoc(shape, holes);
    doc.entities.push({ ...base, layer: 'FRAME', id: 'sheet', type: 'polyline', closed: true,
      vertices: rect(420, 297).map(([x, y]) => ({ x, y })) });
    doc.entities.push({ ...base, layer: 'FRAME', id: 'title', type: 'polyline', closed: true,
      vertices: rect(140, 45).map(([x, y]) => ({ x: x + 280, y })) });
    const input = { fileName: 'PART-006.dxf', index: 1 };
    const plan = planEngraving(doc, input, P({ frameLayers: 'frame' }));
    expect(plan.holeCount).toBe(2);
    assertStrokesInside(plan, shape, holes, 2);
    const saved = applyEngravePlan(doc, plan, P({ frameLayers: 'frame' })).doc;
    expect(saved.entities.filter((e) => e.layer === 'FRAME').map((e) => e.id)).toEqual(['sheet', 'title']);
    const lostBoundary = planEngraving(doc, { ...input, manual: { center: { x: 180, y: 170 }, rotationDeg: 0 } }, P({ frameLayers: 'FRAME, CUT' }));
    expect(lostBoundary.fits).toBe(false);
  });

  it('asks before treating a sheet-sized untagged outline as the part', () => {
    const shape = rect(160, 90).map(([x, y]): [number, number] => [x + 100, y + 100]);
    const holes = [{ x: 125, y: 145, r: 6 }, { x: 235, y: 145, r: 6 }];
    const doc = plateDoc(shape, holes);
    doc.entities.push({ ...base, id: 'sheet', type: 'polyline', closed: true,
      vertices: rect(420, 297).map(([x, y]) => ({ x, y })) });
    const input = { fileName: 'PART-009.dxf', index: 1 };
    const pending = planEngraving(doc, input, P());
    expect(pending.fits).toBe(false);
    expect(pending.outerFrame).toBe(true);
    expect(pending.frameIds).toEqual(['sheet']);
    const decision = { layer: 'CUT', ids: ['sheet'], signature: pending.frameSignature };
    const part = planEngraving(doc, { ...input, frameOk: decision }, P());
    expect(part.holeCount).toBe(2);
    assertStrokesInside(part, shape, holes, 2);
    const outer = planEngraving(doc, { ...input, frameOk: { ...decision, keepOuter: true } }, P());
    expect(outer.fits).toBe(true);
    expect(outer.outer).toContainEqual({ x: 420, y: 297 });
    const manual = planEngraving(doc, { ...input, manual: { center: { x: 125, y: 145 }, rotationDeg: 0 } }, P());
    expect(manual.outerFrame).toBe(true);
    expect(manual.fits).toBe(false);
  });

  it('removes only the sheet contour from part detection when the entire drawing is one block', () => {
    const shape: Array<[number, number]> = [[100, 100], [260, 100], [260, 190], [100, 190]];
    const holes = [{ x: 125, y: 145, r: 6 }, { x: 235, y: 145, r: 6 }];
    const doc = plateDoc(shape, holes);
    const sheet: CadEntity = { ...base, id: 'sheet', type: 'polyline', closed: true,
      vertices: rect(420, 297).map(([x, y]) => ({ x, y })) };
    doc.blocks.SHEET = { name: 'SHEET', basePoint: { x: 0, y: 0 }, entities: [sheet, ...doc.entities] };
    doc.entities = [{ ...base, id: 'sheet-insert', type: 'insert', blockName: 'SHEET', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 }];
    const input = { fileName: 'PART-009.dxf', index: 1, entityIds: ['sheet-insert'] };
    const pending = planEngraving(doc, input, P());
    expect(pending.outerFrame).toBe(true);
    expect(pending.framePolygon).toContainEqual({ x: 420, y: 297 });
    const part = planEngraving(doc, { ...input, frameOk: { layer: 'CUT', ids: pending.frameIds!, signature: pending.frameSignature } }, P());
    expect(part.holeCount).toBe(2);
    assertStrokesInside(part, shape, holes, 2);
    const saved = parseDxf(writeDxf(applyEngravePlan(doc, part, P()).doc));
    expect(saved.entities.filter((e) => e.type === 'insert')).toHaveLength(1);
    expect(saved.blocks.SHEET.entities.map((e) => e.type)).toEqual(['polyline', 'polyline', 'circle', 'circle']);
  });

  it('excludes a frame insert even when its contour is explicitly on another layer', () => {
    const shape: Array<[number, number]> = [[20, 20], [120, 20], [120, 80], [20, 80]];
    const doc = plateDoc(shape);
    doc.layers.push({ ...doc.layers.at(-1)!, name: 'FRAME' });
    doc.blocks.SHEET_FRAME = { name: 'SHEET_FRAME', basePoint: { x: 0, y: 0 }, entities: [
      { ...base, id: 'sheet', type: 'polyline', closed: true, vertices: rect(300, 200).map(([x, y]) => ({ x, y })) },
    ] };
    doc.entities.push({ ...base, layer: 'FRAME', id: 'sheet-insert', type: 'insert', blockName: 'SHEET_FRAME', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 });
    const profile = P({ frameLayers: 'FRAME' });
    const source = parseDxf(writeDxf(doc));
    const plan = planEngraving(source, { fileName: 'AB.dxf', index: 1 }, profile);
    expect(plan.fits).toBe(true);
    assertStrokesInside(plan, shape, [], 2);
    const saved = parseDxf(writeDxf(applyEngravePlan(source, plan, profile).doc));
    expect(saved.entities.find((e) => e.type === 'insert')).toMatchObject({ layer: 'FRAME', blockName: 'SHEET_FRAME' });
    expect(saved.blocks.SHEET_FRAME.entities[0]).toMatchObject({ layer: 'CUT', type: 'polyline' });
    const text = saved.entities.find((e) => e.type === 'text');
    expect(text?.position.x).toBeGreaterThan(20);
    expect(text?.position.x).toBeLessThan(120);
    expect(text?.position.y).toBeGreaterThan(20);
    expect(text?.position.y).toBeLessThan(80);
  });

  it('distinguishes open ellipse arcs from closed ellipses and chained loops inside inserts', () => {
    const doc = plateDoc(rect(200, 100));
    const ellipse = { ...base, layer: '0', id: 'arc', type: 'ellipse' as const,
      center: { x: 100, y: 50 }, rx: 25, ry: 12.5, rotation: 0, startAngle: 0, endAngle: Math.PI };
    const input = { fileName: 'PART-A.dxf', index: 1 };
    const inBlock = (entities: CadEntity[]): CadDocument => ({
      ...doc,
      blocks: { ...doc.blocks, MARK: { name: 'MARK', basePoint: { x: 0, y: 0 }, entities } },
      entities: [...doc.entities, { ...base, layer: 'ENGRAVE', id: 'mark', type: 'insert', blockName: 'MARK',
        position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 }],
    });
    const partial = parseDxf(writeDxf(inBlock([ellipse])));
    const standalone = { ...doc, entities: [...doc.entities, { ...ellipse, layer: 'ENGRAVE' }] };
    expect(planEngraving(standalone, input, P()).status).toBe('ok');
    const allowed = planEngraving(partial, input, P());
    expect(allowed.status).toBe('ok');
    const saved = parseDxf(writeDxf(applyEngravePlan(partial, allowed, P()).doc));
    const savedArc = saved.blocks.MARK.entities[0];
    expect(savedArc).toMatchObject({ type: 'ellipse', startAngle: 0 });
    if (savedArc.type === 'ellipse') expect(savedArc.endAngle).toBeCloseTo(Math.PI);
    expect(saved.entities.find((e) => e.type === 'text')).toMatchObject({ layer: 'ENGRAVE', colorAci: layerColorAci(saved.layers.find((l) => l.name === 'ENGRAVE')!) });
    const shortWrapped = inBlock([{ ...ellipse, startAngle: 2 * Math.PI - 0.0004, endAngle: 0.0004 }]);
    const tiny = { ...ellipse, rx: 0.005, ry: 0.0025 };
    const tinyArc = parseDxf(writeDxf(inBlock([tiny])));
    const tinyClosed = parseDxf(writeDxf(inBlock([{ ...tiny, endAngle: 2 * Math.PI }])));
    expect(planEngraving(shortWrapped, input, P()).status).toBe('ok');
    expect(planEngraving(tinyArc, input, P()).status).toBe('ok');
    const raw = writeDxf(inBlock([ellipse])).replace(/\n41\n0\n42\n3\.14159[^\n]*/, '\n41\n6.283185306579586\n42\n2e-10');
    const micro = parseDxf(raw);
    expect(micro.blocks.MARK.entities[0]).toMatchObject({ type: 'ellipse', startAngle: 6.283185306579586, endAngle: 2e-10 });
    const microPlan = planEngraving(micro, input, P());
    expect(microPlan.fits).toBe(true);
    const reread = parseDxf(writeDxf(applyEngravePlan(micro, microPlan, P()).doc));
    const rereadArc = reread.blocks.MARK.entities[0];
    if (rereadArc.type !== 'ellipse' || rereadArc.startAngle === undefined || rereadArc.endAngle === undefined) {
      throw new Error('The saved ellipse must still be a partial arc');
    }
    expect(rereadArc.endAngle - rereadArc.startAngle).toBeCloseTo(8e-10, 13);
    const points = sampleEllipticalArc(rereadArc, 8);
    expect(points.at(-1)!.y - points[0].y).toBeCloseTo(1e-8, 12);
    expect(planEngraving(reread, input, P()).status).toBe('ok');
    const complete = inBlock([{ ...ellipse, endAngle: 2 * Math.PI }]);
    const chained = inBlock([ellipse, { ...base, layer: '0', id: 'diameter', type: 'line', p1: { x: 75, y: 50 }, p2: { x: 125, y: 50 } }]);
    for (const blocked of [complete, chained, tinyClosed]) {
      expect(planEngraving(blocked, input, P())).toMatchObject({ status: 'layer-conflict', fits: false, conflictConfirmable: false });
    }
  });

  it('keeps the second cut-out blocked when confirming the first contour in the same insert', () => {
    const doc = plateDoc(rect(200, 100), [{ x: 50, y: 50, r: 1.5 }, { x: 150, y: 50, r: 1.5 }]);
    doc.layers.push({ ...doc.layers.at(-1)!, name: 'REF', visible: false });
    const blockRectangle = (id: string, offset: number): CadEntity => ({ ...base, layer: '0', id, type: 'polyline', closed: true,
      vertices: rect(90, 90).map(([x, y]) => ({ x: x + offset, y: y + 5 })) });
    doc.blocks.REFS = { name: 'REFS', basePoint: { x: 0, y: 0 }, entities: [blockRectangle('a', 5), blockRectangle('b', 105)] };
    doc.entities.push({ ...base, layer: 'REF', id: 'ref', type: 'insert', blockName: 'REFS', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 });
    const inputAt = (x: number) => ({ fileName: 'AB.dxf', index: 1, manual: { center: { x, y: 70 }, rotationDeg: 0 } });
    const left = planEngraving(doc, inputAt(30), P());
    expect(left.fits).toBe(false);
    expect(left.frameLayer).toBe('REF');
    const frameOk = { layer: 'REF', ids: left.frameIds!, signature: left.frameSignature };
    expect(planEngraving(doc, { ...inputAt(30), frameOk }, P()).fits).toBe(true);
    const right = planEngraving(doc, { ...inputAt(130), frameOk }, P());
    expect(right.fits).toBe(false);
    expect(right.frameLayer).toBe('REF');
    expect(right.frameIds).not.toEqual(left.frameIds);
    expect(applyEngravePlan(doc, right, P()).doc).toBe(doc);
    const refs = doc.blocks.REFS;
    const reordered = { ...doc, blocks: { ...doc.blocks, REFS: { ...refs, entities: refs.entities.slice().reverse() } } };
    const oldIndex = planEngraving(reordered, { ...inputAt(130), frameOk }, P());
    expect(oldIndex.frameIds).toEqual(left.frameIds);
    expect(oldIndex.frameSignature).not.toBe(left.frameSignature);
    expect(oldIndex.fits).toBe(false);
  });

  it('treats a big hidden cut-out that a hole crosses as a cut-out, and a frame confirmation covers only that shape', () => {
    const doc = plateDoc(rect(100, 100), [{ x: 4, y: 50, r: 2 }]);
    doc.layers.push({ name: 'CUT_INNER', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true });
    doc.entities.push({ ...base, layer: 'CUT_INNER', id: 'in', type: 'polyline', closed: true, vertices: [{ x: 4, y: 4 }, { x: 96, y: 4 }, { x: 96, y: 96 }, { x: 4, y: 96 }] } as CadEntity);
    const plan = planEngraving(doc, { fileName: 'AB.dxf', index: 1 }, P());
    expect(plan.fits).toBe(false);
    expect(plan.frameIds).toEqual(['in']);
    // Two shapes on one layer: confirming the first never clears the second.
    const two = plateDoc(rect(200, 100), [{ x: 50, y: 50, r: 1.5 }, { x: 150, y: 50, r: 1.5 }]);
    two.layers.push({ name: 'REF', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true });
    const sq = (id: string, x0: number) =>
      ({ ...base, layer: 'REF', id, type: 'polyline', closed: true, vertices: [{ x: x0, y: 5 }, { x: x0 + 90, y: 5 }, { x: x0 + 90, y: 95 }, { x: x0, y: 95 }] }) as CadEntity;
    two.entities.push(sq('fA', 5), sq('fB', 105));
    const inB = { center: { x: 130, y: 70 }, rotationDeg: 0 };
    const left = planEngraving(two, { fileName: 'AB.dxf', index: 1, manual: { center: { x: 30, y: 70 }, rotationDeg: 0 } }, P());
    const onlyA = planEngraving(two, { fileName: 'AB.dxf', index: 1, manual: inB, frameOk: { layer: 'REF', ids: ['fA'], signature: left.frameSignature } }, P());
    expect(onlyA.fits).toBe(false);
    expect(onlyA.frameIds).toEqual(['fB']);
  });

  it('warns when an existing engraving layer has another colour than the pen', () => {
    const doc = plateDoc(rect(120, 60));
    doc.layers.push({ name: 'ENGRAVE', color: '#ff0000', colorAci: 1, linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
    const layer = doc.layers.at(-1)!;
    const input = { fileName: 'A.dxf', index: 1 };
    for (const [rgb, pen, exported] of [['#ff3b30', 1, 1], ['#ff0000', 1, 10], ['#ff0000', undefined, 10]] as const) {
      layer.color = rgb;
      layer.colorAci = pen;
      // A pen the user chose (graveringsramme-konflikt-01: otherwise the text takes the layer's colour, no warning).
      const profile = P({ aci: 5, penFromLayer: false });
      expect(planEngraving(doc, input, P({ aci: 5 })).warnings.join(' ')).not.toMatch(/already exists with colour/);
      const plan = planEngraving(doc, input, profile);
      expect(plan.fits).toBe(true);
      expect(plan.warnings.join(' ')).toMatch(new RegExp(`colour ${exported}.*pen 5`));
      const saved = writeDxf(applyEngravePlan(doc, plan, profile).doc);
      const layerRecord = saved.split(/\n\s*0\r?\n\s*LAYER\r?\n/).find((record) => /\n\s*2\r?\n\s*ENGRAVE\r?\n/.test(record));
      expect(layerRecord).toMatch(new RegExp(`\\n\\s*62\\r?\\n\\s*${exported}\\r?\\n`));
      expect(planEngraving(doc, input, P({ aci: exported })).warnings.join(' ')).not.toMatch(/already exists with colour/);
    }
  });

  it('preserves the source indexed pen alongside an independent true colour on a layer', () => {
    const doc = plateDoc(rect(120, 60));
    doc.layers.push({ ...doc.layers.at(-1)!, name: 'ENGRAVE', color: aciToHex(1), colorAci: 1 });
    const dxf = writeDxf(doc).replace(/(\n\s*420\r?\n)16726832(?=\r?\n)/, (_record, group) => `${group}16711680`);
    const parsed = parseDxf(dxf);
    const layer = parsed.layers.find((l) => l.name === 'ENGRAVE')!;
    expect(layer).toMatchObject({ color: '#ff0000', colorAci: 1 });
    expect(layerColorAci({ ...layer, color: '#ffffff' })).toBe(7);
    const chosenPen = P({ penFromLayer: false });
    const plan = planEngraving(parsed, { fileName: 'AB.dxf', index: 1 }, chosenPen);
    expect(plan.warnings.join(' ')).toMatch(/colour 1.*pen 5/);
    const saved = parseDxf(writeDxf(applyEngravePlan(parsed, plan, chosenPen).doc));
    expect(saved.layers.find((l) => l.name === 'ENGRAVE')).toMatchObject({ color: '#ff0000', colorAci: 1 });
    expect(saved.entities.find((e) => e.layer === 'ENGRAVE')).toMatchObject({ type: 'text', colorAci: 5 });
    // By default the text takes the layer's indexed pen, not its true colour.
    const applied = applyEngravePlan(parsed, planEngraving(parsed, { fileName: 'AB.dxf', index: 1 }, P()), P()).doc;
    expect(applied.entities.find((e) => e.layer === 'ENGRAVE')).toMatchObject({ type: 'text', colorAci: 1, color: '#ff0000', colorTrueColor: true });
    // … and its own true colour, so the layer and the text are one colour in the file (62 = 1, 420 = #ff0000).
    const byLayer = parseDxf(writeDxf(applied));
    expect(byLayer.entities.find((e) => e.layer === 'ENGRAVE')).toMatchObject({ type: 'text', color: '#ff0000', colorTrueColor: true });
  });

  it('blocks unsupported declared units and reports inferred units in the open-drawing plan', () => {
    const doc = plateDoc(rect(120, 60));
    const dxf = writeDxf(doc);
    const insunits = /(\$INSUNITS\r?\n\s*70\r?\n)4(?=\r?\n)/;
    const unsupported = parseDxf(dxf.replace(insunits, (_header, code) => `${code}13`));
    expect(unsupported.settings.unsupportedSourceUnitsCode).toBe(13);
    const input = { fileName: 'AB.dxf', index: 1, manual: { center: { x: 50, y: 30 }, rotationDeg: 0 } };
    const plan = planEngraving(unsupported, input, P());
    expect(plan.status).toBe('unsupported-units');
    expect(plan.fits).toBe(false);
    expect(plan.warnings.join(' ')).toMatch(/micromet.*verified drawing units/i);
    expect(applyEngravePlan(unsupported, plan, P()).doc).toBe(unsupported);
    const inferred = parseDxf(dxf.replace(insunits, (_header, code) => `${code}0`));
    expect(planEngraving(inferred, input, P()).warnings.join(' ')).toMatch(/units not declared/i);
  });

  it('checks closed shapes in nested blocks on their effective (inherited) layer', () => {
    const doc = plateDoc(rect(120, 60));
    doc.blocks = {
      ...(doc.blocks ?? {}),
      INNER: { name: 'INNER', basePoint: { x: 0, y: 0 }, entities: [{ ...base, layer: '0', id: 'c', type: 'circle', center: { x: 0, y: 0 }, radius: 3 } as CadEntity] },
      OUTER: {
        name: 'OUTER',
        basePoint: { x: 0, y: 0 },
        entities: [{ ...base, layer: 'ENGRAVE', id: 'ni', type: 'insert', blockName: 'INNER', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity],
      },
    };
    doc.entities.push({ ...base, id: 'ins', type: 'insert', blockName: 'OUTER', position: { x: 30, y: 30 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity);
    expect(planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P()).status).toBe('layer-conflict');
    let childBlock = 'INNER';
    for (let depth = 1; depth <= 10; depth++) {
      const name = `NEST_${depth}`;
      doc.blocks[name] = { name, basePoint: { x: 0, y: 0 }, entities: [
        { ...base, layer: '0', id: `nest-${depth}`, type: 'insert', blockName: childBlock, position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 },
      ] };
      childBlock = name;
    }
    const outer = doc.blocks.OUTER.entities[0];
    if (outer.type !== 'insert') throw new Error('Test fixture must have a nested insert');
    doc.blocks = { ...doc.blocks, OUTER: { ...doc.blocks.OUTER, entities: [{ ...outer, blockName: childBlock }] } };
    expect(planEngraving({ ...doc }, { fileName: 'A.dxf', index: 1 }, P()).status).toBe('layer-conflict');
    doc.blocks = { ...doc.blocks, OUTER: { ...doc.blocks.OUTER, entities: [{ ...outer, layer: '0', blockName: childBlock }] } };
    const root = doc.entities.at(-1)!;
    const onEngravingLayer = { ...doc, entities: [...doc.entities.slice(0, -1), { ...root, layer: 'ENGRAVE' }] };
    const attempt = planEngraving(onEngravingLayer, { fileName: 'A.dxf', index: 1, marksOk: { layer: 'ENGRAVE', ids: [root.id] } }, P());
    expect(attempt).toMatchObject({ status: 'layer-conflict', fits: false, conflictConfirmable: false, marksConfirmed: false });
    expect(applyEngravePlan(onEngravingLayer, attempt, P()).doc).toBe(onEngravingLayer);
  });

  it('keeps a hidden cut-out that encloses a visible pilot hole a cut-out (never Fits on scrap)', () => {
    const doc = plateDoc(rect(100, 100), [{ x: 10, y: 10, r: 1.5 }]);
    doc.layers.push({ name: 'CUT_INNER', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true });
    doc.entities.push({ ...base, layer: 'CUT_INNER', id: 'in', type: 'polyline', closed: true, vertices: [{ x: 4, y: 4 }, { x: 96, y: 4 }, { x: 96, y: 96 }, { x: 4, y: 96 }] } as CadEntity);
    const plan = planEngraving(doc, { fileName: 'AB.dxf', index: 1 }, P());
    expect(plan.fits).toBe(false);
    expect(plan.frameLayer).toBe('CUT_INNER');
    // A smaller hidden cut-out around the pilot hole is a cut-out too: the text goes elsewhere on the plate.
    const doc2 = plateDoc(rect(100, 100), [{ x: 20, y: 20, r: 1.5 }]);
    doc2.layers.push({ name: 'CUT_INNER', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true });
    doc2.entities.push({ ...base, layer: 'CUT_INNER', id: 'in2', type: 'polyline', closed: true, vertices: [{ x: 5, y: 5 }, { x: 60, y: 5 }, { x: 60, y: 60 }, { x: 5, y: 60 }] } as CadEntity);
    const p2 = planEngraving(doc2, { fileName: 'AB.dxf', index: 1 }, P());
    expect(p2.fits).toBe(true);
    expect(p2.center.x > 60 || p2.center.y > 60).toBe(true);
  });

  it('never auto-places text inside a large cut-out on a hidden cutting layer (92x92 in 100x100)', () => {
    const doc = plateDoc(rect(100, 100));
    doc.layers.push({ name: 'CUT_INNER', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: false, frozen: false, locked: false, printable: true });
    doc.entities.push({ ...base, layer: 'CUT_INNER', id: 'in', type: 'polyline', closed: true, vertices: [{ x: 4, y: 4 }, { x: 96, y: 4 }, { x: 96, y: 96 }, { x: 4, y: 96 }] } as CadEntity);
    const plan = planEngraving(doc, { fileName: 'AB.dxf', index: 1 }, P());
    expect(plan.fits).toBe(false);
    expect(plan.frameLayer).toBe('CUT_INNER');
    // One click per row confirms it is only a frame; a confirmation for another layer does nothing.
    expect(planEngraving(doc, { fileName: 'AB.dxf', index: 1, frameOk: { layer: 'OTHER', ids: ['in'] } }, P()).fits).toBe(false);
    expect(planEngraving(doc, { fileName: 'AB.dxf', index: 1, frameOk: { layer: 'CUT_INNER', ids: ['other'] } }, P()).fits).toBe(false);
    const ok = planEngraving(doc, { fileName: 'AB.dxf', index: 1, frameOk: { layer: 'cut_inner', ids: plan.frameIds ?? [], signature: plan.frameSignature } }, P());
    expect(ok.fits).toBe(true);
    expect(ok.frameLayer).toBeUndefined();
    expect(ok.warnings.join(' ')).toMatch(/reference frame/i);
    // Batch-wide: the profile's frame layers confirm it for every file.
    const all = planEngraving(doc, { fileName: 'AB.dxf', index: 1 }, P({ frameLayers: 'REF, cut_inner' }));
    expect(all.fits).toBe(true);
    expect(sanitizeEngraveProfile({ frameLayers: ' A ,, B/C ' }).frameLayers).toBe('A, B_C');
  });

  it('blocks when a block has a square hole of four lines on the engraving layer', () => {
    const doc = plateDoc(rect(120, 40));
    const ln = (id: string, a: [number, number], b: [number, number]) => ({ ...base, layer: 'ENGRAVE', id, type: 'line', p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } }) as CadEntity;
    doc.blocks = {
      ...(doc.blocks ?? {}),
      SQ: { name: 'SQ', basePoint: { x: 0, y: 0 }, entities: [ln('a', [0, 0], [6, 0]), ln('b', [6, 0], [6, 6]), ln('c', [6, 6], [0, 6]), ln('d', [0, 6], [0, 0])] },
    };
    doc.entities.push({ ...base, id: 'ins', type: 'insert', blockName: 'SQ', position: { x: 20, y: 15 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity);
    expect(planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P()).status).toBe('layer-conflict');
  });

  it('accepts a logo block with open lines on the engraving layer (only closed shapes block)', () => {
    const doc = plateDoc(rect(120, 40));
    doc.blocks = {
      ...(doc.blocks ?? {}),
      LOGO: { name: 'LOGO', basePoint: { x: 0, y: 0 }, entities: [{ ...base, layer: 'ENGRAVE', id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 5, y: 5 } } as CadEntity] },
    };
    doc.entities.push({ ...base, id: 'logo', type: 'insert', blockName: 'LOGO', position: { x: 10, y: 10 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity);
    expect(planEngraving(doc, { fileName: 'A.dxf', index: 1 }, P()).status).not.toBe('layer-conflict');
  });

  it('plans 100 files fast enough for the batch studio', () => {
    const doc = plateDoc(rect(200, 80), [
      { x: 20, y: 20, r: 5 },
      { x: 180, y: 20, r: 5 },
      { x: 20, y: 60, r: 5 },
      { x: 180, y: 60, r: 5 },
      { x: 100, y: 40, r: 15 },
    ]);
    // As growth over the batch size (25 -> 100 files, same load on both), not as a 15 s limit that a busy PC missed:
    // a batch of n files must cost about n single plans, so no plan may slow down with the files before it.
    expectGrowth({
      label: 'engraving plans for a batch of n files',
      sizes: [25, 100],
      prepare: (n) => n,
      measure: (n) => {
        let fits = 0;
        for (let i = 1; i <= n; i++) if (planEngraving(doc, { fileName: `PART-${i}.dxf`, index: i }, P()).fits) fits++;
        return fits;
      },
      check: (fits, n) => expect(fits).toBe(n),
    });
  });
});

describe('flexible filename extraction rules, batch extra text, and placement rules', () => {
  it('extracts 1234-rev3 from 1_1234-rev3_dex2.dxf via trim-left and trim-right rules', () => {
    const rules: EngraveNameRule[] = [
      { kind: 'trim-left-delim', delim: '_', count: 1, from: 'left', includeDelim: true },
      { kind: 'trim-right-delim', delim: '_', count: 1, from: 'right', includeDelim: true },
    ];
    expect(applyEngraveNameRules('1_1234-rev3_dex2', rules)).toEqual({ text: '1234-rev3', errors: [] });
    const prof = P({ nameRules: rules });
    const res = resolveEngraveProfileTexts(prof, { fileName: '1_1234-rev3_dex2.dxf', index: 1 });
    expect(res.text).toBe('1234-rev3');
    expect(res.subText).toBe('');
    // Graceful no-op when a batch file does not contain the delimiter.
    expect(resolveEngraveProfileTexts(prof, { fileName: 'PLAIN-PART.dxf', index: 2 }).text).toBe('PLAIN-PART');
  });

  it('supports Nth delimiter from left/right, includeDelim=false, char trims, and literal/regex replace', () => {
    expect(
      applyEngraveNameRules('A_B_1234-rev3_dex2_v4', [
        { kind: 'trim-left-delim', delim: '_', count: 2, from: 'left', includeDelim: true },
        { kind: 'trim-right-delim', delim: '_', count: 2, from: 'right', includeDelim: true },
      ]).text,
    ).toBe('1234-rev3');
    expect(
      applyEngraveNameRules('A_B_1234', [{ kind: 'trim-left-delim', delim: '_', count: 1, from: 'right', includeDelim: true }]).text,
    ).toBe('1234');
    expect(
      applyEngraveNameRules('1234_S235_4MM', [{ kind: 'trim-right-delim', delim: '_', count: 1, from: 'left', includeDelim: false }]).text,
    ).toBe('1234_');
    expect(
      applyEngraveNameRules('PRJ-2026-0042-A', [
        { kind: 'trim-left-chars', count: 4 },
        { kind: 'trim-right-chars', count: 2 },
      ]).text,
    ).toBe('2026-0042');
    expect(
      applyEngraveNameRules('part_1234_REV3', [
        { kind: 'replace', find: 'PART_', replaceWith: '', ignoreCase: true },
        { kind: 'replace', find: '_', replaceWith: '-' },
      ]).text,
    ).toBe('1234-REV3');
    expect(
      applyEngraveNameRules('1234-rev3', [{ kind: 'replace', find: '-rev\\d+$', replaceWith: '', regex: true, ignoreCase: true }]).text,
    ).toBe('1234');
    const badRe = applyEngraveNameRules('abc', [{ kind: 'replace', find: '(', replaceWith: '', regex: true }]);
    expect(badRe.errors[0]).toMatch(/invalid regular expression/);
  });

  it('supports composable template filters (after, beforeLast, skip, chop, slice, replace) and {raw-base}', () => {
    const ctx = { fileName: '1_1234-rev3_dex2.dxf', index: 1 };
    expect(renderEngraveTemplate('{base|after:_|beforeLast:_}', ctx)).toBe('1234-rev3');
    expect(renderEngraveTemplate('{base|skip:2|chop:5}', ctx)).toBe('1234-rev3');
    expect(renderEngraveTemplate('{base|slice:2:-5}', ctx)).toBe('1234-rev3');
    expect(renderEngraveTemplate('{base|after:_|beforeLast:_|replace:-: }', ctx)).toBe('1234 rev3');
    expect(
      renderEngraveTemplate('{base} ({raw-base})', {
        ...ctx,
        nameRules: [{ kind: 'trim-left-delim', delim: '_', count: 1, from: 'left', includeDelim: true }],
      }),
    ).toBe('1234-rev3_dex2 (1_1234-rev3_dex2)');
    expect(renderEngraveTemplateDetailed('{base|after:_:0}', ctx).errors[0]).toMatch(/count must be/);
    expect(renderEngraveTemplateDetailed('{base|skip:-1}', ctx).errors[0]).toMatch(/count must be/);
  });

  it('applies batch-wide extra text after, below, or before the text without duplicating overrides', () => {
    const rules: EngraveNameRule[] = [
      { kind: 'trim-left-delim', delim: '_', count: 1, from: 'left', includeDelim: true },
      { kind: 'trim-right-delim', delim: '_', count: 1, from: 'right', includeDelim: true },
    ];
    const doc = plateDoc(rect(220, 80));
    const afterPlan = planEngraving(
      doc,
      { fileName: '1_1234-rev3_dex2.dxf', index: 1 },
      P({ nameRules: rules, extraText: ' charge 41235', extraTextPosition: 'after' }),
    );
    expect(afterPlan.fits).toBe(true);
    expect(afterPlan.text).toBe('1234-REV3 CHARGE 41235');
    expect(afterPlan.subText).toBe('');

    const belowPlan = planEngraving(
      doc,
      { fileName: '1_1234-rev3_dex2.dxf', index: 1 },
      P({ nameRules: rules, extraText: ' charge 41235', extraTextPosition: 'below', subLineRatio: 0.8 }),
    );
    expect(belowPlan.fits).toBe(true);
    expect(belowPlan.text).toBe('1234-REV3');
    expect(belowPlan.subText).toBe('CHARGE 41235');
    expect(belowPlan.subHeight).toBeCloseTo(5 * 0.8, 6);

    const beforePlan = planEngraving(
      doc,
      { fileName: '1_1234-rev3_dex2.dxf', index: 1 },
      P({ nameRules: rules, extraText: 'charge 41235', extraTextPosition: 'before' }),
    );
    expect(beforePlan.text).toBe('CHARGE 41235 1234-REV3');

    const tightSuffix = resolveEngraveProfileTexts(P({ extraText: '-A', extraTextPosition: 'after' }), { fileName: 'PART.dxf', index: 1 });
    expect(tightSuffix.text).toBe('PART-A');

    // Per-file override replaces the resolved line cleanly (never appends extraText twice).
    const overridden = planEngraving(
      doc,
      { fileName: '1_1234-rev3_dex2.dxf', index: 1, textOverride: 'CUSTOM 1' },
      P({ nameRules: rules, extraText: ' charge 41235', extraTextPosition: 'after' }),
    );
    expect(overridden.text).toBe('CUSTOM 1');
  });

  it('places text in every corner/edge zone (bottom-left, top-right, center, etc.) while keeping margin and avoiding holes', () => {
    const outer = rect(200, 100);
    const doc = plateDoc(outer);
    const placements: Array<{ placement: EngravePlacement; check: (p: EngravePlan) => void }> = [
      { placement: 'bottom-left', check: (p) => { expect(p.center.x).toBeLessThan(60); expect(p.center.y).toBeLessThan(20); } },
      { placement: 'bottom-right', check: (p) => { expect(p.center.x).toBeGreaterThan(140); expect(p.center.y).toBeLessThan(20); } },
      { placement: 'top-left', check: (p) => { expect(p.center.x).toBeLessThan(60); expect(p.center.y).toBeGreaterThan(80); } },
      { placement: 'top-right', check: (p) => { expect(p.center.x).toBeGreaterThan(140); expect(p.center.y).toBeGreaterThan(80); } },
      { placement: 'top-center', check: (p) => { expect(Math.abs(p.center.x - 100)).toBeLessThan(10); expect(p.center.y).toBeGreaterThan(80); } },
      { placement: 'bottom-center', check: (p) => { expect(Math.abs(p.center.x - 100)).toBeLessThan(10); expect(p.center.y).toBeLessThan(20); } },
      { placement: 'middle-left', check: (p) => { expect(p.center.x).toBeLessThan(60); expect(Math.abs(p.center.y - 50)).toBeLessThan(10); } },
      { placement: 'middle-right', check: (p) => { expect(p.center.x).toBeGreaterThan(140); expect(Math.abs(p.center.y - 50)).toBeLessThan(10); } },
      { placement: 'center', check: (p) => { expect(Math.abs(p.center.x - 100)).toBeLessThan(5); expect(Math.abs(p.center.y - 50)).toBeLessThan(5); } },
    ];
    for (const { placement, check } of placements) {
      const plan = planEngraving(doc, { fileName: 'AB-12.dxf', index: 1 }, P({ placement, textHeightMm: 5, marginMm: 4 }));
      expect(plan.fits).toBe(true);
      expect(plan.clearance).toBeGreaterThanOrEqual(4 - 1e-4);
      assertStrokesInside(plan, outer, [], 4);
      check(plan);
    }

    // Bottom-left corner blocked by a mounting hole → shifts to the closest clear spot near bottom-left.
    const holes = [{ x: 14, y: 12, r: 8 }];
    const withHole = plateDoc(outer, holes);
    const bl = planEngraving(withHole, { fileName: 'AB-12.dxf', index: 1 }, P({ placement: 'bottom-left', textHeightMm: 5, marginMm: 3 }));
    expect(bl.fits).toBe(true);
    expect(bl.center.x).toBeLessThan(80);
    expect(bl.center.y).toBeLessThan(40);
    assertStrokesInside(bl, outer, holes, 3);
  });

  it('supports per-file heightOverrideMm and sanitises new profile fields', () => {
    const doc = plateDoc(rect(200, 100));
    const plan = planEngraving(doc, { fileName: 'AB.dxf', index: 1, heightOverrideMm: 12 }, P({ textHeightMm: 5 }));
    expect(plan.fits).toBe(true);
    expect(plan.height).toBeCloseTo(12, 6);

    const san = sanitizeEngraveProfile({
      placement: 'bottom-left',
      extraText: ' charge 41235',
      extraTextPosition: 'below',
      nameRules: [
        { kind: 'trim-left-delim', delim: '_', count: 0, from: 'left', includeDelim: true },
        { kind: 'invalid-kind' },
      ],
    });
    expect(san.placement).toBe('bottom-left');
    expect(san.extraText).toBe(' charge 41235');
    expect(san.extraTextPosition).toBe('below');
    expect(san.nameRules).toHaveLength(1);
    expect(san.nameRules[0]).toEqual({ kind: 'trim-left-delim', delim: '_', count: 1, from: 'left', includeDelim: true });
  });

  it('does not let historical canvas manual.height cap an explicit heightOverrideMm or a changed global Height', () => {
    const doc = plateDoc(rect(200, 100));
    // Canvas placement recorded height=5 when global textHeightMm=5.
    const unchanged = planEngraving(
      doc,
      { fileName: 'AB.dxf', index: 1, manual: { center: { x: 100, y: 50 }, rotationDeg: 0, height: 3.5, baseHeightMm: 5 } },
      P({ textHeightMm: 5 }),
    );
    expect(unchanged.fits).toBe(true);
    expect(unchanged.height).toBeCloseTo(3.5, 6);

    // Explicit per-file H=12 must supersede the historical manual.height=3.5.
    const overridden = planEngraving(
      doc,
      { fileName: 'AB.dxf', index: 1, heightOverrideMm: 12, manual: { center: { x: 100, y: 50 }, rotationDeg: 0, height: 3.5, baseHeightMm: 5 } },
      P({ textHeightMm: 5 }),
    );
    expect(overridden.fits).toBe(true);
    expect(overridden.height).toBeCloseTo(12, 6);

    // Raising global textHeightMm from 5 -> 9 invalidates the historical manual.height recorded at 5.
    const raisedGlobal = planEngraving(
      doc,
      { fileName: 'AB.dxf', index: 1, manual: { center: { x: 100, y: 50 }, rotationDeg: 0, height: 3.5, baseHeightMm: 5 } },
      P({ textHeightMm: 9 }),
    );
    expect(raisedGlobal.fits).toBe(true);
    expect(raisedGlobal.height).toBeCloseTo(9, 6);
  });

  it('rejects unsafe ReDoS regexes and bounds intermediate string expansion in filename rules and templates', () => {
    expect(validateSafeEngraveRegex('(a+)+$')).not.toBeNull();
    expect(validateSafeEngraveRegex('((a+)?)+$')).not.toBeNull();
    expect(validateSafeEngraveRegex('((a|b)?)+$')).not.toBeNull();
    expect(validateSafeEngraveRegex('((a|aa))+$')).not.toBeNull();
    expect(validateSafeEngraveRegex('(a|aa)+$')).not.toBeNull();
    expect(validateSafeEngraveRegex('(a?a)+$')).not.toBeNull();
    expect(validateSafeEngraveRegex('(a{0,1}a)+$')).not.toBeNull();
    expect(validateSafeEngraveRegex('.*.*')).not.toBeNull();
    expect(validateSafeEngraveRegex('\\w+\\w+')).not.toBeNull();
    expect(validateSafeEngraveRegex('(\\w+)\\1')).not.toBeNull();
    expect(validateSafeEngraveRegex('(.*)(.*)(.*)(.*)(.*)(.*)X')).not.toBeNull();
    // Overlapping character classes, case-insensitive overlaps, cross-group overlaps, and optional barriers.
    expect(validateSafeEngraveRegex('[a-z]+\\w+')).not.toBeNull();
    expect(validateSafeEngraveRegex('[0-9]+\\d+')).not.toBeNull();
    expect(validateSafeEngraveRegex('.*\\w+.*\\w+.*!')).not.toBeNull();
    expect(validateSafeEngraveRegex('.*\\d+')).not.toBeNull();
    expect(validateSafeEngraveRegex('(\\w+)(\\w+)')).not.toBeNull();
    expect(validateSafeEngraveRegex('a+(a+)')).not.toBeNull();
    expect(validateSafeEngraveRegex('a+(?<g>a+)')).not.toBeNull();
    expect(validateSafeEngraveRegex('(a+)b?(a+)')).not.toBeNull();
    expect(validateSafeEngraveRegex('a+(?:b|a)a+')).not.toBeNull();
    expect(validateSafeEngraveRegex('(ab)+(ab)+')).not.toBeNull();
    expect(validateSafeEngraveRegex('a{0,50}a{0,50}')).not.toBeNull();
    expect(validateSafeEngraveRegex('a?a?a?a?a?a?a?')).not.toBeNull();
    // Case-insensitive overlap vs case-sensitive disjointness.
    expect(validateSafeEngraveRegex('a+A+', false)).toBeNull();
    expect(validateSafeEngraveRegex('a+A+', true)).not.toBeNull();
    expect(validateSafeEngraveRegex('[a-z]+[A-Z]+', false)).toBeNull();
    expect(validateSafeEngraveRegex('[a-z]+[A-Z]+', true)).not.toBeNull();
    expect(validateSafeEngraveRegex('([a-z]+)([A-Z]+)', true)).not.toBeNull();
    expect(
      applyEngraveNameRules('aaaaAAAA!', [
        { kind: 'replace', find: '[a-z]+[A-Z]+', replaceWith: 'X', regex: true, ignoreCase: true },
      ]).errors[0],
    ).toMatch(/overlapping/i);
    // Fail-closed rejection of unsupported non-u escapes/syntax (\p, \P, \c, legacy octal, unbalanced/unterminated).
    expect(validateSafeEngraveRegex('\\p{(a+)+}$')).not.toBeNull();
    expect(validateSafeEngraveRegex('(\\p{1,})+$')).not.toBeNull();
    expect(validateSafeEngraveRegex('[\\p{](a+)+}$')).not.toBeNull();
    expect(validateSafeEngraveRegex('\\p{1,2}')).not.toBeNull();
    expect(validateSafeEngraveRegex('\\P{L}')).not.toBeNull();
    expect(validateSafeEngraveRegex('0+\\060+\\060+\\060+\\060+$')).not.toBeNull();
    expect(validateSafeEngraveRegex('\\077')).not.toBeNull();
    expect(validateSafeEngraveRegex('a+[\\141]+a+[\\141]+a+$')).not.toBeNull();
    expect(validateSafeEngraveRegex('\\x10+[\\c0]+\\x10+[\\c0]+\\x10+$')).not.toBeNull();
    expect(validateSafeEngraveRegex('\\cA')).not.toBeNull();
    expect(validateSafeEngraveRegex('(\\u{1,2})+$')).not.toBeNull();
    expect(validateSafeEngraveRegex('[abc')).not.toBeNull();
    expect(validateSafeEngraveRegex('[z-a]')).not.toBeNull();
    expect(validateSafeEngraveRegex('a)')).not.toBeNull();
    expect(validateSafeEngraveRegex('(a')).not.toBeNull();
    expect(validateSafeEngraveRegex('(?x:a)')).not.toBeNull();
    // Annex B shorthand-range, non-u Unicode negation, and zero-count {0} group regressions.
    expect(validateSafeEngraveRegex('[^\\d-a-z]+b+[^\\d-a-z]+b+[^\\d-a-z]+X', false)).not.toBeNull();
    expect(validateSafeEngraveRegex('[^\\u212a]+k+[^\\u212a]+k+[^\\u212a]+X', true)).not.toBeNull();
    expect(validateSafeEngraveRegex('(?i:[^\\u212a]+k+[^\\u212a]+k+[^\\u212a]+X)', false)).not.toBeNull();
    expect(validateSafeEngraveRegex('[^\\u017f]+s+', true)).not.toBeNull();
    expect(validateSafeEngraveRegex('[^\\u0131]+i+', true)).not.toBeNull();
    expect(validateSafeEngraveRegex('a+(b{0})+a+(b{0})+a+X')).not.toBeNull();
    expect(validateSafeEngraveRegex('a+((b){0})+a+((b){0})+a+X')).not.toBeNull();
    expect(validateSafeEngraveRegex('a+(?:b{0}){1,2}a+(?:b{0}){1,2}a+X')).not.toBeNull();
    // Exact non-u semantics for [\b] (0x08), standalone \0, scoped (?s:.), and disjoint \s/\S.
    expect(validateSafeEngraveRegex('\\x08+[\\b]+')).not.toBeNull();
    expect(validateSafeEngraveRegex('b+[\\b]+b+')).toBeNull();
    expect(validateSafeEngraveRegex('\\0+\\x00+')).not.toBeNull();
    expect(validateSafeEngraveRegex('0+\\0+0+')).toBeNull();
    expect(validateSafeEngraveRegex('(?s:.)+\\n+')).not.toBeNull();
    expect(validateSafeEngraveRegex('.+\\n+')).toBeNull();
    expect(validateSafeEngraveRegex('^\\s*\\S+')).toBeNull();
    expect(validateSafeEngraveRegex('\\s+\\S+')).toBeNull();
    expect(validateSafeEngraveRegex('\\S+\\s+')).toBeNull();
    // Standard disjoint CAD filename regexes must be accepted without false positives.
    expect(validateSafeEngraveRegex('(\\d{2})$|(\\d{4})')).toBeNull();
    expect(validateSafeEngraveRegex('-rev\\d+$')).toBeNull();
    expect(validateSafeEngraveRegex('[A-Z]+\\d+')).toBeNull();
    expect(validateSafeEngraveRegex('[A-Z]+\\d+', true)).toBeNull();
    expect(validateSafeEngraveRegex('^[A-Z]+\\d+$')).toBeNull();
    expect(validateSafeEngraveRegex('REV\\s*\\d+')).toBeNull();
    expect(validateSafeEngraveRegex('\\D+\\d+')).toBeNull();
    expect(validateSafeEngraveRegex('^[^_]*_(\\d+)$')).toBeNull();
    expect(validateSafeEngraveRegex('\\w+-\\w+')).toBeNull();
    expect(validateSafeEngraveRegex('(?:rev)?\\d+')).toBeNull();
    expect(validateSafeEngraveRegex('(?<part>\\d+)')).toBeNull();
    expect(validateSafeEngraveRegex('a+(?:b|c)a+')).toBeNull();

    // Differential soundness check against native V8 RegExp across 31 representative atoms × 2 case modes:
    // no tested atom pair may pass as disjoint if native RegExp matches any common character across ASCII 0..127 + Unicode samples.
    const sampleChars = [
      ...Array.from({ length: 128 }, (_, c) => String.fromCharCode(c)),
      '\u00a0',
      '\u2028',
      'é',
      'İ',
      '\u0131',
      '\u017f',
      '\u212a',
      'Ω',
    ];
    const atoms = [
      '\\d', '\\D', '\\w', '\\W', '\\s', '\\S', '.', '(?s:.)',
      '[\\b]', '\\x08', '\\0', '\\t', '\\n', '\\r', '\\u0041',
      'a', 'A', 'b', 'i', 'k', 's', '[a-z]', '[A-Z]', '[^a-z]', '[0-9]',
      '[^\\d-a-z]', '[^\\d--z]', '[^\\u212a]', '[^\\u017f]', '[^\\u0131]', '[^\\u0100-\\u0200]',
    ];
    for (const ignoreCase of [false, true]) {
      const flags = ignoreCase ? 'i' : '';
      const matchedSets = atoms.map((atom) => {
        // Node 22 (V8 12.4) predates ES2025 inline RegExp modifiers `(?s:.)`, which is equivalent to dotAll `/s` on `.`.
        const re = atom === '(?s:.)'
          ? new RegExp('^(?:.)$', `${flags}s`)
          : new RegExp(`^(?:${atom})$`, flags);
        return new Set(sampleChars.filter((ch) => re.test(ch)));
      });
      for (let i = 0; i < atoms.length; i++) {
        for (let j = 0; j < atoms.length; j++) {
          let nativeOverlaps = false;
          for (const ch of matchedSets[i]) {
            if (matchedSets[j].has(ch)) {
              nativeOverlaps = true;
              break;
            }
          }
          if (nativeOverlaps) {
            expect(
              validateSafeEngraveRegex(`${atoms[i]}+${atoms[j]}+`, ignoreCase),
              `Expected overlap rejection for ${atoms[i]}+${atoms[j]}+ (i=${ignoreCase})`,
            ).not.toBeNull();
          }
        }
      }
    }

    // Standard JS capture-substitution semantics ($<name>, $12 fallback) and Unicode case-insensitive literal replace.
    expect(
      applyEngraveNameRules('AB-1234', [
        { kind: 'replace', find: '(?<part>\\d+)', replaceWith: '$<part>-R', regex: true },
      ]),
    ).toEqual({ text: 'AB-1234-R', errors: [] });
    expect(
      applyEngraveNameRules('AB-1234', [
        { kind: 'replace', find: '(\\d+)', replaceWith: '$12', regex: true },
      ]),
    ).toEqual({ text: 'AB-12342', errors: [] });
    expect(
      applyEngraveNameRules('İAB', [
        { kind: 'replace', find: 'AB', replaceWith: 'X', ignoreCase: true },
      ]),
    ).toEqual({ text: 'İX', errors: [] });

    // Unsafe regex in filename rule returns a clear error instead of executing.
    const redosRule = applyEngraveNameRules('aaaaaaaaaaaaaaaaaaaaaaaaaaaa!', [
      { kind: 'replace', find: '(a+)+$', replaceWith: 'X', regex: true },
    ]);
    expect(redosRule.errors[0]).toMatch(/unsafe regex/i);

    // Unsafe regex in template {re:...} returns a clear error.
    const redosTpl = renderEngraveTemplateDetailed('{re:(a+)+$}', { fileName: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaa!.dxf', index: 1 });
    expect(redosTpl.errors[0]).toMatch(/unsafe regex/i);

    // Chained literal replacements that would grow exponentially are bounded safely.
    const blowup: EngraveNameRule[] = Array.from({ length: 8 }, () => ({
      kind: 'replace',
      find: 'A',
      replaceWith: 'AAAA',
    }));
    const bounded = applyEngraveNameRules('AAAA', blowup);
    expect(bounded.errors.some((e) => /exceeded \d+ characters/i.test(e))).toBe(true);
    expect(bounded.text.length).toBeLessThanOrEqual(512);

    // Regex replace output expansion is also bounded safely.
    const reBlowup = applyEngraveNameRules('A'.repeat(200), [
      { kind: 'replace', find: 'A', replaceWith: 'BBBB', regex: true },
    ]);
    expect(reBlowup.errors[0]).toMatch(/exceeded \d+ characters/i);
  });

  it('keeps named placement unit-invariant on meter drawings and fast on 100 files', () => {
    // 0.2 m × 0.1 m plate with a hole blocking horizontal text at bottom-left, while vertical 90° fits along the left edge.
    const outer = rect(0.2, 0.1);
    const holes = [{ x: 0.032, y: 0.015, r: 0.014 }];
    const doc = plateDoc(outer, holes, 'm');
    const plan = planEngraving(
      doc,
      { fileName: '1234-REV3.dxf', index: 1 },
      P({ placement: 'bottom-left', textHeightMm: 5, marginMm: 2, rotation: 'auto' }),
    );
    expect(plan.fits).toBe(true);
    // Must stay near the bottom-left corner (x < 0.08 m), not jump across the 0.2 m plate due to a raw-unit penalty.
    expect(plan.center.x).toBeLessThan(0.08);
    assertStrokesInside(plan, outer, holes, 0.002);

    // Escaped colon in template filters works cleanly.
    expect(renderEngraveTemplate('{base|after:\\:|beforeLast:\\:}', { fileName: 'A:1234:B.dxf', index: 1 })).toBe('1234');

    // Named placement stays fast across batches and close to auto placement thanks to branch-and-bound pruning
    // (load-independent growth + ratio checks instead of a fixed ms limit that flakes on busy CI runners).
    const mmDoc = plateDoc(rect(200, 100), [{ x: 100, y: 50, r: 15 }]);
    expectGrowth({
      label: 'named placement engraving batch',
      sizes: [25, 100],
      prepare: (n) => n,
      measure: (n) => {
        let fits = 0;
        for (let i = 1; i <= n; i++) {
          if (planEngraving(mmDoc, { fileName: `PART-${i}.dxf`, index: i }, P({ placement: 'bottom-left' })).fits) fits++;
        }
        return fits;
      },
      check: (fits, n) => expect(fits).toBe(n),
    });
    expectCheaperThan({
      label: 'named placement branch-and-bound vs auto',
      cheap: {
        name: 'bottom-left',
        prepare: () => mmDoc,
        measure: (d) => planEngraving(d, { fileName: 'PART-1.dxf', index: 1 }, P({ placement: 'bottom-left' })),
      },
      costly: {
        name: 'auto-x4',
        prepare: () => mmDoc,
        measure: (d) => {
          for (let k = 0; k < 4; k++) planEngraving(d, { fileName: `PART-${k}.dxf`, index: k }, P({ placement: 'auto' }));
        },
      },
      maxRatio: 1.5,
    });
    const t0 = cpuNow();
    for (let i = 1; i <= 100; i++) {
      const p = planEngraving(mmDoc, { fileName: `PART-${i}.dxf`, index: i }, P({ placement: 'bottom-left' }));
      expect(p.fits).toBe(true);
    }
    expect(cpuNow() - t0).toBeLessThan(3000);
  });
});
