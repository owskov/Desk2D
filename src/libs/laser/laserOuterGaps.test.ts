import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, type CadDocument, type CadEntity, type CadUnit } from '@core/index';
import { parseDxf } from '@dxf/index';
import {
  applyAiLaserToDocument,
  getAiLaserPreset,
  prepareAiForLaser,
  writeAiLaserDxf,
  writeAiLaserSvg,
  type AiLaserOptions,
  type AiLaserResult,
} from './aiToLaser';
import { applyLaserHealPlan, createLaserHealPlan, laserHealFindings } from './laserHeal';

// Synthetic fixtures only. The plate mirrors a received DXF: a 200 x 120 mm outer edge drawn as 4 loose LINEs with
// gaps of 0.15, 0.3 and 0.5 mm (the "Close gaps" value), a doubled bottom edge plus an overlapping piece, a doubled
// inner cut-out, holes and an engraving whose open strokes have a 0.3 mm gap on purpose.
const base = { color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.1, ltscale: 1, visible: true } as const;
const line = (x1: number, y1: number, x2: number, y2: number, layer = 'CORTE'): CadEntity => ({
  id: createId(),
  type: 'line',
  layer,
  ...base,
  p1: { x: x1, y: y1 },
  p2: { x: x2, y: y2 },
});
const arc = (cx: number, cy: number, r: number, a0Deg: number, a1Deg: number, layer = 'CORTE'): CadEntity => ({
  id: createId(),
  type: 'arc',
  layer,
  ...base,
  center: { x: cx, y: cy },
  radius: r,
  startAngle: (a0Deg * Math.PI) / 180,
  endAngle: (a1Deg * Math.PI) / 180,
});
const circle = (x: number, y: number, r: number, layer = 'CORTE'): CadEntity => ({ id: createId(), type: 'circle', layer, ...base, center: { x, y }, radius: r });
const poly = (pts: Array<[number, number]>, closed: boolean, layer = 'CORTE'): CadEntity => ({
  id: createId(),
  type: 'polyline',
  layer,
  ...base,
  closed,
  vertices: pts.map(([x, y]) => ({ x, y })),
});

function docOf(entities: CadEntity[], units: CadUnit = 'mm'): CadDocument {
  const doc = createBlankDocument('Gaps', units);
  for (const name of ['CORTE', 'GRABADO']) {
    doc.layers.push({ name, color: '#e6edf3', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true });
  }
  doc.entities = entities;
  return doc;
}

/** The plate's outer edge: 4 lines, gaps 0.15 (corner), 0.3 (corner) and 0.5 (corner). */
const outerEdge = (): CadEntity[] => [
  line(0, 0, 200, 0),
  line(200, 0.15, 200, 120),
  line(200, 120, 0.3, 120),
  line(0, 120, 0, 0.5),
];
const plateInside = (): CadEntity[] => [
  // Doubled bottom edge and an overlapping piece of it.
  line(0, 0, 200, 0),
  line(50, 0, 150, 0),
  // Doubled inner cut-out (40 x 30 mm).
  poly([[140, 70], [180, 70], [180, 100], [140, 100]], true),
  poly([[140, 70], [180, 70], [180, 100], [140, 100]], true),
  // Holes.
  circle(12, 12, 2.5),
  circle(188, 12, 2.5),
  circle(12, 108, 2.5),
  circle(188, 108, 2.5),
  // Engraving: a zigzag drawn as two open strokes with a 0.3 mm gap, and an underline.
  poly([[20, 30], [30, 45], [40, 30], [50, 45], [60, 30]], false, 'GRABADO'),
  poly([[60.3, 30], [70, 45], [80, 30]], false, 'GRABADO'),
  line(20, 25, 80, 25, 'GRABADO'),
];

const run = (doc: CadDocument, patch: Partial<AiLaserOptions> = {}): AiLaserResult => prepareAiForLaser(doc, { ...getAiLaserPreset('auto'), ...patch });

const fromLayer = (r: AiLaserResult, list: CadEntity[], layer: string) => list.filter((e) => e.layer === layer);
const isClosed = (e: CadEntity) => (e.type === 'polyline' ? e.closed : e.type === 'circle');

function bboxOfEntity(e: CadEntity) {
  if (e.type === 'polyline') {
    const xs = e.vertices.map((v) => v.x);
    const ys = e.vertices.map((v) => v.y);
    return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
  }
  return null;
}

/** The outer contour among the CUT output: the closed polyline with the largest box. */
function outerCut(r: AiLaserResult) {
  const closed = r.cutEntities.filter((e) => e.type === 'polyline' && e.closed);
  return closed.map((e) => ({ e, bb: bboxOfEntity(e)! })).sort((a, b) => b.bb.w * b.bb.h - a.bb.w * a.bb.h)[0];
}

function expectClosedPlate(r: AiLaserResult, w = 200, h = 120, tol = 0.5) {
  const outer = outerCut(r);
  expect(outer, 'a closed outer CUT contour').toBeTruthy();
  expect(Math.abs(outer.bb.w - w)).toBeLessThanOrEqual(tol);
  expect(Math.abs(outer.bb.h - h)).toBeLessThanOrEqual(tol);
  expect(r.cutEntities.filter((e) => !isClosed(e) && e.type !== 'circle')).toHaveLength(0);
  expect(r.ready).toBe(true);
  expect(r.stats.widthMm).toBeCloseTo(w, 0);
  expect(r.stats.heightMm).toBeCloseTo(h, 0);
}

/** Deterministic shuffle + random reversal of lines (order and direction must not matter). */
function scramble(entities: CadEntity[], seed: number): CadEntity[] {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const out = entities.map((e) => (e.type === 'line' && rnd() < 0.5 ? { ...e, p1: e.p2, p2: e.p1 } : e));
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

describe('Laser Studio closes small gaps in an outer edge of loose lines (laserstudio-gab-01)', () => {
  it('closes all three gaps up to "Close gaps": one closed 200 x 120 outer CUT contour, nothing of it on SCORE', () => {
    const r = run(docOf([...outerEdge(), ...plateInside()]));
    expectClosedPlate(r);
    // Outer contour + inner cut-out + 4 holes, each once.
    expect(r.cutEntities.filter((e) => e.type === 'polyline' && e.closed)).toHaveLength(2);
    expect(r.cutEntities.filter((e) => e.type === 'circle')).toHaveLength(4);
    expect(r.scoreEntities).toHaveLength(0);
    expect(r.stats.openRoutedToScore).toBe(0);
    // The 0.3 and 0.5 mm gaps are reported with the existing "Auto-closed micro-gaps" note (0.15 is joined).
    expect(r.stats.microGapsClosed).toBe(2);
    expect(r.notes.some((n) => /Auto-closed 2 micro-gaps/.test(n))).toBe(true);
    // The doubled edge is handled exactly as on the same plate drawn without gaps.
    const noGaps = run(docOf([line(0, 0, 200, 0), line(200, 0, 200, 120), line(200, 120, 0, 120), line(0, 120, 0, 0), ...plateInside()]));
    expect(r.stats.duplicatesRemoved).toBe(noGaps.stats.duplicatesRemoved);
    expect(r.cutEntities.length).toBe(noGaps.cutEntities.length);
    // The outer contour is not moved by more than the gap: it still spans exactly 0..200 x 0..120.
    const { bb } = outerCut(r);
    expect(bb.minX).toBeGreaterThanOrEqual(-1e-6);
    expect(bb.minY).toBeGreaterThanOrEqual(-1e-6);
    expect(bb.maxX).toBeLessThanOrEqual(200 + 1e-6);
    expect(bb.maxY).toBeLessThanOrEqual(120 + 1e-6);
    expect(bb.w).toBeGreaterThan(200 - 0.5);
    expect(bb.h).toBeGreaterThan(120 - 0.5);
  });

  it('never closes the deliberate 0.3 mm gap of an open engraving', () => {
    const r = run(docOf([...outerEdge(), ...plateInside()]));
    const eng = r.engraveEntities.filter((e) => e.type === 'polyline');
    expect(eng).toHaveLength(2);
    expect(eng.every((e) => e.type === 'polyline' && !e.closed)).toBe(true);
  });

  it('closes the same gaps in any order and direction of the lines', () => {
    for (let seed = 1; seed <= 12; seed++) {
      const r = run(docOf(scramble([...outerEdge(), ...plateInside()], seed)));
      expectClosedPlate(r);
      expect(r.scoreEntities, `seed ${seed}`).toHaveLength(0);
      expect(r.cutEntities.filter((e) => e.type === 'circle')).toHaveLength(4);
    }
  });

  it('closes gaps in the middle of an edge and between arcs (rounded corners)', () => {
    // 100 x 60 with R10 corners: 4 straight pieces + 4 arcs; gaps of 0.4 mid-edge, 0.3 at an arc end, 0.5 at another.
    const r = 10;
    const ents = [
      line(10, 0, 49.8, 0),
      line(50.2, 0, 90, 0), // 0.4 mm gap in the middle of the bottom edge
      arc(90, 10, r, 270, 360),
      line(100, 10.3, 100, 50), // 0.3 mm gap at the arc end
      arc(90, 50, r, 0, 90),
      line(90, 60, 10, 60),
      arc(10, 50, r, 90, 180),
      line(0, 50, 0, 10.5), // 0.5 mm gap at the next arc
      arc(10, 10, r, 180, 270),
    ];
    for (let seed = 0; seed <= 4; seed++) {
      const res = run(docOf(seed === 0 ? ents : scramble(ents, seed)));
      expectClosedPlate(res, 100, 60);
      expect(res.stats.microGapsClosed).toBe(3);
    }
  });

  it('works in inches: a gap of exactly the limit closes, one just above it does not', () => {
    const mm = 1 / 25.4;
    const edge = (gapMm: number) => [
      line(0, 0, 200 * mm, 0),
      line(200 * mm, 0.15 * mm, 200 * mm, 120 * mm),
      line(200 * mm, 120 * mm, 0.3 * mm, 120 * mm),
      line(0, 120 * mm, 0, gapMm * mm),
    ];
    const ok = run(docOf(edge(0.5), 'in'));
    expectClosedPlate(ok);
    const over = run(docOf(edge(0.55), 'in'));
    expect(over.ready).toBe(false);
    expect(over.scoreEntities).toHaveLength(0);
  });

  it('a gap just above the limit is not closed: the edge stays open CUT with the existing warning, never green, never SCORE', () => {
    const ents = [line(0, 0, 200, 0), line(200, 0.15, 200, 120), line(200, 120, 0.3, 120), line(0, 120, 0, 0.51), ...plateInside()];
    const r = run(docOf(ents));
    expect(r.ready).toBe(false);
    expect(fromLayer(r, r.scoreEntities, 'SCORE')).toHaveLength(0);
    expect(r.stats.openRoutedToScore).toBe(0);
    expect(r.warnings.some((w) => /open CUT contours? remains? — route internal open details to SCORE or increase micro-gap close tolerance/.test(w))).toBe(true);
    // The size shown is the whole part, not the inner cut-out.
    expect(r.stats.widthMm).toBeCloseTo(200, 0);
    expect(r.stats.heightMm).toBeCloseTo(120, 0);
    // With "Close gaps" at 0.6 mm the same edge closes.
    expectClosedPlate(run(docOf(ents), { closeMicroGapMm: 0.6 }));
  });

  it('never joins two different parts: facing ends of two neighbouring plates 0.3 mm apart stay apart', () => {
    // Plate A (0..100) and plate B (100.3..200), each missing 10 mm of the wall they share.
    const ents = [
      line(0, 0, 100, 0), line(100, 0, 100, 20), line(100, 30, 100, 50), line(100, 50, 0, 50), line(0, 50, 0, 0),
      line(100.3, 0, 200, 0), line(200, 0, 200, 50), line(200, 50, 100.3, 50), line(100.3, 50, 100.3, 30), line(100.3, 20, 100.3, 0),
    ];
    const r = run(docOf(ents));
    expect(r.stats.microGapsClosed).toBe(0);
    expect(r.cutEntities.filter((e) => e.type === 'polyline' && e.closed)).toHaveLength(0);
    expect(r.ready).toBe(false);
  });

  it('two separate plates with their own small gaps each close on their own', () => {
    const plate = (x: number) => [line(x, 0, x + 80, 0), line(x + 80, 0.3, x + 80, 50), line(x + 80, 50, x, 50), line(x, 50, x, 0.4)];
    const r = run(docOf([...plate(0), ...plate(100)]));
    const closed = r.cutEntities.filter((e) => e.type === 'polyline' && e.closed);
    expect(closed).toHaveLength(2);
    for (const e of closed) expect(bboxOfEntity(e)!.w).toBeCloseTo(80, 0);
    expect(r.ready).toBe(true);
  });

  it('does not bridge gaps in an open line on the cut layer (perforation) inside the plate', () => {
    const ents = [poly([[0, 0], [200, 0], [200, 120], [0, 120]], true), line(20, 60, 59.7, 60), line(60, 60, 99.7, 60), line(100, 60, 140, 60)];
    const r = run(docOf(ents));
    expect(r.stats.microGapsClosed).toBe(0);
    // The dashes are internal open details: SCORE as before (the open-inside rule is unchanged).
    expect(r.scoreEntities).toHaveLength(3);
  });

  it('Laser-Heal counts and closes all three gaps with its own gap rule', () => {
    const opts = applyLaserHealPlan(getAiLaserPreset('auto'), createLaserHealPlan(0.15));
    const r = prepareAiForLaser(docOf([...outerEdge(), ...plateInside()]), opts);
    expectClosedPlate(r);
    expect(laserHealFindings(r).gaps).toBe(3);
  });

  it('the saved DXF and SVG and "Apply to drawing" hold one closed 200 x 120 outer contour and the same holes', () => {
    const r = run(docOf([...outerEdge(), ...plateInside()]));
    for (const fmt of ['dxf-r12', 'dxf-r2000'] as const) {
      const back = parseDxf(writeAiLaserDxf(r, fmt), 'out.dxf');
      const cut = back.entities.filter((e) => e.layer === 'CUT');
      const closed = cut.filter((e) => e.type === 'polyline' && e.closed);
      const bbs = closed.map((e) => bboxOfEntity(e)!).sort((a, b) => b.w * b.h - a.w * a.h);
      expect(bbs[0].w, fmt).toBeCloseTo(200, 1);
      expect(bbs[0].h, fmt).toBeCloseTo(120, 1);
      expect(closed, fmt).toHaveLength(2);
      expect(cut.filter((e) => e.type === 'circle'), fmt).toHaveLength(4);
      expect(cut.filter((e) => (e.type === 'polyline' && !e.closed) || e.type === 'line' || e.type === 'arc'), fmt).toHaveLength(0);
      expect(back.entities.filter((e) => e.layer === 'SCORE'), fmt).toHaveLength(0);
    }
    const svg = writeAiLaserSvg(r);
    const cutGroup = /<g id="CUT"[^>]*>([\s\S]*?)<\/g>/.exec(svg)![1];
    const paths = [...cutGroup.matchAll(/<path d="([^"]*)"/g)].map((m) => m[1]);
    expect(paths).toHaveLength(6);
    expect(paths.every((d) => /Z\s*$/i.test(d.trim()))).toBe(true);
    expect(svg).not.toContain('id="SCORE"');
    expect(svg).toMatch(/width="202mm" height="122mm"/);

    const applied = applyAiLaserToDocument(docOf([...outerEdge(), ...plateInside()]), r);
    const aCut = applied.entities.filter((e) => e.layer === 'CUT');
    const aClosed = aCut.filter((e) => e.type === 'polyline' && e.closed).map((e) => bboxOfEntity(e)!);
    expect(aClosed).toHaveLength(2);
    expect(Math.max(...aClosed.map((b) => b.w))).toBeCloseTo(200, 1);
    expect(Math.max(...aClosed.map((b) => b.h))).toBeCloseTo(120, 1);
    expect(aCut.filter((e) => e.type === 'circle')).toHaveLength(4);
    expect(applied.entities.filter((e) => e.layer === 'SCORE')).toHaveLength(0);
  });

  it('a received DXF with the edge as loose LINEs (INSUNITS mm) imports and closes the same way', () => {
    const L = (x1: number, y1: number, x2: number, y2: number, layer = 'CORTE') =>
      `0\nLINE\n8\n${layer}\n10\n${x1}\n20\n${y1}\n30\n0\n11\n${x2}\n21\n${y2}\n31\n0\n`;
    const dxf =
      '0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n' +
      L(0, 0, 200, 0) + L(200, 0.15, 200, 120) + L(200, 120, 0.3, 120) + L(0, 120, 0, 0.5) + L(0, 0, 200, 0) + L(50, 0, 150, 0) +
      '0\nCIRCLE\n8\nCORTE\n10\n12\n20\n12\n30\n0\n40\n2.5\n' +
      '0\nENDSEC\n0\nEOF\n';
    const r = run(parseDxf(dxf, 'plate.dxf'));
    expectClosedPlate(r);
    expect(r.cutEntities.filter((e) => e.type === 'circle')).toHaveLength(1);
  });
});
