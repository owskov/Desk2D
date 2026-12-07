import { describe, expect, it } from 'vitest';
import { aciToHex, createBlankDocument, type CadDocument, type CadEntity } from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import {
  applyEngravePlan,
  DEFAULT_ENGRAVE_PROFILE,
  engravedOutputFileName,
  findUnsupportedEngraveChars,
  planEngraving,
  renderEngraveTemplate,
  renderEngraveTemplateDetailed,
  sanitizeEngraveProfile,
  type EngravePlan,
  type EngraveProfile,
} from './engraveText';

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
    expect(p.minTextHeightMm).toBe(3);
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
    expect(bad.warnings.join(' ')).toMatch(/hole|margin/);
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

  it('plans 100 files fast enough for the batch studio', () => {
    const doc = plateDoc(rect(200, 80), [
      { x: 20, y: 20, r: 5 },
      { x: 180, y: 20, r: 5 },
      { x: 20, y: 60, r: 5 },
      { x: 180, y: 60, r: 5 },
      { x: 100, y: 40, r: 15 },
    ]);
    const t0 = performance.now();
    for (let i = 1; i <= 100; i++) planEngraving(doc, { fileName: `PART-${i}.dxf`, index: i }, P());
    expect(performance.now() - t0).toBeLessThan(15000);
  });
});
