import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps } from '@core/index';
import type { ArcEntity, CadDocument, LineEntity, PolylineEntity } from '@core/types';
import type { Point2D } from '@geom/index';
import { commandHistoryLine } from '@core/commandDisplay';
import { SUPPORTED_APP_LANGUAGES, UI_TRANSLATIONS, loadAppLanguage } from '@core/i18n';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';

const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) < tol;
const lines = (d: CadDocument) => d.entities.filter((e): e is LineEntity => e.type === 'line');
const arcs = (d: CadDocument) => d.entities.filter((e): e is ArcEntity => e.type === 'arc');
const polyOf = (d: CadDocument) => d.entities.find((e): e is PolylineEntity => e.type === 'polyline')!;
const line = (id: string) => (d: CadDocument) => d.entities.find((e): e is LineEntity => e.id === id && e.type === 'line')!;
const sweep = (a: ArcEntity) => {
  let s = a.endAngle - a.startAngle;
  while (s < 0) s += 2 * Math.PI;
  while (s > 2 * Math.PI) s -= 2 * Math.PI;
  return s;
};

/** FILLET with the given radius: first pick at p1, second at p2. */
function fillet(doc: CadDocument, radius: number, p1: Point2D, p2: Point2D) {
  const d = { ...doc, settings: { ...doc.settings, filletRadius: radius } };
  const start = startCommand('FILLET', d, new Set()).nextState!;
  const first = handleCommandPoint(start, p1, d, 0.5);
  expect(first.nextState?.step).toBe(1);
  const result = handleCommandPoint(first.nextState!, p2, d, 0.5);
  return { result, doc: result.docPatch ? result.docPatch(d) : d };
}

function filletPolyline(doc: CadDocument, radius: number, pick: Point2D) {
  const d = { ...doc, settings: { ...doc.settings, filletRadius: radius } };
  const start = startCommand('FILLET', d, new Set()).nextState!;
  const poly = handleCommandInput(start, 'P', d, null, 0.1).nextState!;
  const result = handleCommandPoint(poly, pick, d, 0.1);
  return { result, doc: result.docPatch ? result.docPatch(d) : d };
}

/** Two loose lines meeting (when extended) at the sharp corner (630,150). */
function cornerDoc(): CadDocument {
  const doc = createBlankDocument();
  doc.entities = [
    { ...makeBaseProps(doc), id: 'h', type: 'line', p1: { x: 500, y: 150 }, p2: { x: 600, y: 150 } },
    { ...makeBaseProps(doc), id: 'v', type: 'line', p1: { x: 630, y: 20 }, p2: { x: 630, y: 120 } },
  ];
  return doc;
}
const H = { x: 535, y: 150 };
const V = { x: 630, y: 60 };

/** A 150×100 plate of four loose lines, as in User Test r2. */
function plateDoc(): CadDocument {
  const doc = createBlankDocument();
  doc.entities = [
    { ...makeBaseProps(doc), id: 'b', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 150, y: 0 } },
    { ...makeBaseProps(doc), id: 'r', type: 'line', p1: { x: 150, y: 0 }, p2: { x: 150, y: 100 } },
    { ...makeBaseProps(doc), id: 't', type: 'line', p1: { x: 150, y: 100 }, p2: { x: 0, y: 100 } },
    { ...makeBaseProps(doc), id: 'l', type: 'line', p1: { x: 0, y: 100 }, p2: { x: 0, y: 0 } },
  ];
  return doc;
}

describe('N1: FILLET R>0 on an already rounded corner between two lines', () => {
  it('replaces the old arc with the new radius in one undo step (r10 → r20 → r5)', () => {
    const r10 = fillet(cornerDoc(), 10, H, V).doc;
    expect(arcs(r10)).toHaveLength(1);

    const r20 = fillet(r10, 20, H, V);
    expect(r20.result.pushUndo).toBe(true);
    expect(r20.result.logs?.[0]).toMatch(/^FILLET: Applied radius 20/);
    expect(arcs(r20.doc)).toHaveLength(1);
    expect(arcs(r20.doc)[0].radius).toBeCloseTo(20, 9);
    expect(line('h')(r20.doc).p2.x).toBeCloseTo(610, 9);
    expect(line('v')(r20.doc).p2.y).toBeCloseTo(130, 9);

    const r5 = fillet(r20.doc, 5, H, V).doc;
    expect(arcs(r5)).toHaveLength(1);
    expect(arcs(r5)[0].radius).toBeCloseTo(5, 9);
    expect(line('h')(r5).p2.x).toBeCloseTo(625, 9);
    expect(line('v')(r5).p2.y).toBeCloseTo(145, 9);
    // Lines still start where they did: only the corner end moved.
    expect(line('h')(r5).p1).toEqual({ x: 500, y: 150 });
    expect(line('v')(r5).p1).toEqual({ x: 630, y: 20 });
  });

  it('replaces an imported tangent fillet arc without memory', () => {
    const d = cornerDoc();
    d.entities = [
      { ...makeBaseProps(d), id: 'h', type: 'line', p1: { x: 500, y: 150 }, p2: { x: 605, y: 150 } },
      { ...makeBaseProps(d), id: 'v', type: 'line', p1: { x: 630, y: 20 }, p2: { x: 630, y: 125 } },
      { ...makeBaseProps(d), id: 'old', type: 'arc', center: { x: 605, y: 125 }, radius: 25, startAngle: 0, endAngle: Math.PI / 2, clockwise: false },
    ];
    const { doc } = fillet(d, 10, H, V);
    expect(arcs(doc).map((a) => a.radius)).toEqual([10]);
    expect(doc.entities.some((e) => e.id === 'old')).toBe(false);
  });

  it('does not add an empty undo step when the corner already has that radius', () => {
    const r25 = fillet(cornerDoc(), 25, H, V).doc;
    const again = fillet(r25, 25, H, V);
    expect(again.result.docPatch).toBeUndefined();
    expect(again.result.pushUndo).toBeFalsy();
    expect(again.result.logs).toEqual(['FILLET: The corner already has radius 25 — nothing changed.']);
    expect(again.result.nextState?.name).toBe('FILLET');
  });

  it('keeps a locked old arc', () => {
    const r10 = fillet(cornerDoc(), 10, H, V).doc;
    const locked = {
      ...r10,
      layers: r10.layers.map((l) => ({ ...l })).concat([{ ...r10.layers[0], name: 'LOCK', locked: true }]),
      entities: r10.entities.map((e) => (e.type === 'arc' ? { ...e, layer: 'LOCK' } : e)),
    };
    expect(arcs(fillet(locked, 20, H, V).doc)).toHaveLength(2);
  });
});

describe('N3: FILLET Polyline R>0 on an already rounded polyline', () => {
  const rect = (doc: CadDocument): PolylineEntity => ({
    ...makeBaseProps(doc), id: 'pl', type: 'polyline', closed: true,
    vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }, { x: 0, y: 60 }],
  });
  const arcChords = (pl: PolylineEntity) =>
    pl.vertices.flatMap((v, i) => (Math.abs(v.bulge ?? 0) > 1e-9 ? [Math.hypot(pl.vertices[(i + 1) % pl.vertices.length].x - v.x, pl.vertices[(i + 1) % pl.vertices.length].y - v.y)] : []));

  it('re-rounds every rounded corner with the new radius (r20 → r8) in one undo step', () => {
    const d = createBlankDocument();
    d.entities = [rect(d)];
    const r20 = filletPolyline(d, 20, { x: 50, y: 0 }).doc;
    expect(polyOf(r20).vertices).toHaveLength(8);

    const { result, doc } = filletPolyline(r20, 8, { x: 50, y: 0 });
    expect(result.pushUndo).toBe(true);
    expect(result.logs).toEqual(['FILLET (Polyline): Rounded polyline corners with radius 8.']);
    const pl = polyOf(doc);
    expect(pl.id).toBe('pl');
    expect(pl.vertices).toHaveLength(8);
    const chords = arcChords(pl);
    expect(chords).toHaveLength(4);
    for (const c of chords) expect(c).toBeCloseTo(8 * Math.SQRT2, 9);
    // Tangent points of an r8 rounding at the corner (100,0).
    expect(pl.vertices.some((v) => near(v.x, 92) && near(v.y, 0))).toBe(true);
    expect(pl.vertices.some((v) => near(v.x, 100) && near(v.y, 8))).toBe(true);
  });

  it('also rounds the sharp corners of a partly rounded polyline', () => {
    const d = createBlankDocument();
    d.entities = [rect(d)];
    const r10 = filletPolyline(d, 10, { x: 50, y: 0 }).doc;
    // Make two corners sharp again by hand: keep only the roundings at (100,0) and (100,60).
    const pl10 = polyOf(r10);
    const mixed: PolylineEntity = {
      ...pl10,
      vertices: [{ x: 0, y: 0 }, { x: 90, y: 0, bulge: pl10.vertices.find((v) => near(v.x, 90) && near(v.y, 0))!.bulge }, { x: 100, y: 10 },
        { x: 100, y: 50, bulge: pl10.vertices.find((v) => near(v.x, 100) && near(v.y, 50))!.bulge }, { x: 90, y: 60 }, { x: 0, y: 60 }],
    };
    const { doc } = filletPolyline({ ...r10, entities: [mixed] }, 5, { x: 50, y: 0 });
    const chords = arcChords(polyOf(doc));
    expect(chords).toHaveLength(4);
    for (const c of chords) expect(c).toBeCloseTo(5 * Math.SQRT2, 9);
  });

  it('keeps the old rounding and gives the too-large message when the new radius does not fit', () => {
    const d = createBlankDocument();
    d.entities = [rect(d)];
    const r20 = filletPolyline(d, 20, { x: 50, y: 0 }).doc;
    const { result } = filletPolyline(r20, 40, { x: 50, y: 0 });
    expect(result.docPatch).toBeUndefined();
    expect(result.logs).toEqual(['FILLET (Polyline): Radius 40 is too large for polyline segments — no corners modified.']);
  });

  it('does not add an empty undo step when the corners already have that radius', () => {
    const d = createBlankDocument();
    d.entities = [rect(d)];
    const r10 = filletPolyline(d, 10, { x: 50, y: 0 }).doc;
    const { result } = filletPolyline(r10, 10, { x: 50, y: 0 });
    expect(result.docPatch).toBeUndefined();
    expect(result.logs).toEqual(['FILLET (Polyline): The corners already have radius 10 — polyline unchanged.']);
  });

  it('keeps a slot (half-circle ends) as it is', () => {
    const d = createBlankDocument();
    d.entities = [{
      ...makeBaseProps(d), id: 'slot', type: 'polyline', closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 100, y: 0, bulge: 1 }, { x: 100, y: 40 }, { x: 0, y: 40, bulge: 1 }],
    }];
    const { result } = filletPolyline(d, 5, { x: 50, y: 0 });
    expect(result.docPatch).toBeUndefined();
  });
});

describe('N4/N5: FILLET R=0 between a line and an arc', () => {
  const rounded = () => fillet(plateDoc(), 10, { x: 75, y: 0 }, { x: 150, y: 50 }).doc;
  const arcMid = { x: 140 + 10 * Math.SQRT1_2, y: 10 - 10 * Math.SQRT1_2 };

  const expectSharp = (doc: CadDocument) => {
    expect(arcs(doc)).toHaveLength(0);
    expect(line('b')(doc).p2.x).toBeCloseTo(150, 9);
    expect(line('b')(doc).p2.y).toBeCloseTo(0, 9);
    expect(line('r')(doc).p1.x).toBeCloseTo(150, 9);
    expect(line('r')(doc).p1.y).toBeCloseTo(0, 9);
    expect(line('b')(doc).p1).toEqual({ x: 0, y: 0 });
    expect(line('r')(doc).p2).toEqual({ x: 150, y: 100 });
  };

  it('N4: arc first, then a line, makes the corner sharp in one undo step', () => {
    for (const lineClick of [{ x: 75, y: 0 }, { x: 150, y: 50 }]) {
      const { result, doc } = fillet(rounded(), 0, arcMid, lineClick);
      expect(result.pushUndo).toBe(true);
      expect(result.logs).toEqual(['FILLET: Sharp corner created.']);
      expectSharp(doc);
    }
  });

  it('N5: line first, then the arc, makes the corner sharp and never a 360° arc', () => {
    const arcClicks = [arcMid, { x: 140 + 10 * Math.cos(-0.2), y: 10 + 10 * Math.sin(-0.2) }, { x: 140 + 10 * Math.cos(-1.4), y: 10 + 10 * Math.sin(-1.4) }];
    for (const lineClick of [{ x: 75, y: 0 }, { x: 139, y: 0 }, { x: 150, y: 50 }, { x: 150, y: 11 }]) {
      for (const arcClick of arcClicks) {
        const { result, doc } = fillet(rounded(), 0, lineClick, arcClick);
        expect(result.logs).toEqual(['FILLET: Sharp corner created.']);
        expectSharp(doc);
        for (const a of arcs(doc)) expect(sweep(a)).toBeLessThan(2 * Math.PI - 1e-3);
      }
    }
  });

  it('says nothing changed for a line that already meets a free arc, without an undo step', () => {
    const d = createBlankDocument();
    // Line ending tangentially on a free arc (no second line): nothing to make sharp.
    d.entities = [
      { ...makeBaseProps(d), id: 'b', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 140, y: 0 } },
      { ...makeBaseProps(d), id: 'a', type: 'arc', center: { x: 140, y: 10 }, radius: 10, startAngle: -Math.PI / 2, endAngle: Math.PI / 2, clockwise: false },
    ];
    for (const [p1, p2] of [[{ x: 75, y: 0 }, { x: 150, y: 10 }], [{ x: 150, y: 10 }, { x: 75, y: 0 }]] as const) {
      const { result, doc } = fillet(d, 0, p1, p2);
      expect(result.docPatch).toBeUndefined();
      expect(result.logs).toEqual(['FILLET: The line and arc already meet — nothing changed.']);
      expect(sweep(arcs(doc)[0])).toBeCloseTo(Math.PI, 9);
    }
  });

  it('still trims a line and an arc that cross to the intersection nearest the picks (unchanged)', () => {
    const d = createBlankDocument();
    d.entities = [
      { ...makeBaseProps(d), id: 'b', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 200, y: 0 } },
      { ...makeBaseProps(d), id: 'a', type: 'arc', center: { x: 150, y: 0 }, radius: 20, startAngle: -Math.PI / 2, endAngle: Math.PI / 2, clockwise: false },
    ];
    const { result, doc } = fillet(d, 0, { x: 50, y: 0 }, { x: 150, y: 20 });
    expect(result.pushUndo).toBe(true);
    expect(result.logs).toEqual(['FILLET: Applied radius 0 between line and arc.']);
    expect(line('b')(doc).p2.x).toBeCloseTo(130, 9);
  });
});

describe('UT r1 F1: FILLET R>0 on a fillet arc and one of its lines', () => {
  const rounded = () => fillet(plateDoc(), 20, { x: 75, y: 0 }, { x: 150, y: 50 }).doc;
  const arcMid = { x: 130 + 20 * Math.SQRT1_2, y: 20 - 20 * Math.SQRT1_2 };

  it('replaces the old rounding with the new radius in either pick order, in one undo step', () => {
    for (const r of [8, 30]) {
      for (const [p1, p2] of [[arcMid, { x: 75, y: 0 }], [{ x: 150, y: 50 }, arcMid], [arcMid, { x: 150, y: 50 }], [{ x: 75, y: 0 }, arcMid]]) {
        const { result, doc } = fillet(rounded(), r, p1, p2);
        expect(result.pushUndo).toBe(true);
        expect(result.logs?.[0]).toMatch(new RegExp(`^FILLET: Applied radius ${r}`));
        expect(arcs(doc).map((a) => a.radius)).toEqual([r]);
        expect(sweep(arcs(doc)[0])).toBeCloseTo(Math.PI / 2, 9);
        expect(line('b')(doc).p2.x).toBeCloseTo(150 - r, 9);
        expect(line('r')(doc).p1.y).toBeCloseTo(r, 9);
        expect(line('b')(doc).p1).toEqual({ x: 0, y: 0 });
        expect(line('r')(doc).p2).toEqual({ x: 150, y: 100 });
      }
    }
  });

  it('never leaves a full-circle arc for a line that meets a free arc at its end', () => {
    const d = createBlankDocument();
    d.entities = [
      { ...makeBaseProps(d), id: 'b', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 140, y: 0 } },
      { ...makeBaseProps(d), id: 'a', type: 'arc', center: { x: 140, y: 10 }, radius: 10, startAngle: -Math.PI / 2, endAngle: Math.PI / 2, clockwise: false },
    ];
    for (const [p1, p2] of [[{ x: 75, y: 0 }, { x: 150, y: 10 }], [{ x: 150, y: 10 }, { x: 75, y: 0 }], [{ x: 139, y: 0 }, { x: 147, y: 3 }]] as const) {
      for (const r of [3, 8, 30]) {
        const { doc } = fillet(d, r, p1, p2);
        for (const a of arcs(doc)) expect(sweep(a), `R=${r} ${JSON.stringify(p1)}`).toBeLessThan(2 * Math.PI - 1e-3);
      }
    }
  });
});

describe('S1/S2: FILLET R=0 messages and undo steps between two lines', () => {
  it('S1: R=0 on an already sharp corner changes nothing and adds no undo step', () => {
    const d = createBlankDocument();
    d.entities = [
      { ...makeBaseProps(d), id: 'h', type: 'line', p1: { x: 500, y: 150 }, p2: { x: 630, y: 150 } },
      { ...makeBaseProps(d), id: 'v', type: 'line', p1: { x: 630, y: 20 }, p2: { x: 630, y: 150 } },
    ];
    const { result } = fillet(d, 0, H, V);
    expect(result.docPatch).toBeUndefined();
    expect(result.pushUndo).toBeFalsy();
    expect(result.logs).toEqual(['FILLET: The corner is already sharp — nothing changed.']);
    expect(result.nextState?.name).toBe('FILLET');
  });

  it('S2: R=0 on parallel lines says they are parallel, not that the radius is too large', () => {
    const d = createBlankDocument();
    d.entities = [
      { ...makeBaseProps(d), id: 'a', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { ...makeBaseProps(d), id: 'c', type: 'line', p1: { x: 0, y: 40 }, p2: { x: 100, y: 40 } },
    ];
    const { result } = fillet(d, 0, { x: 50, y: 0 }, { x: 50, y: 40 });
    expect(result.docPatch).toBeUndefined();
    expect(result.logs).toEqual(['FILLET: The lines are parallel — there is no corner to make sharp.']);
    expect(result.logs?.[0]).not.toMatch(/too large/);
  });
});

describe('New FILLET messages are translated in all 13 languages', () => {
  const messages = [
    'FILLET: The corner is already sharp — nothing changed.',
    'FILLET: The lines are parallel — there is no corner to make sharp.',
    'FILLET: The corner already has radius 25 — nothing changed.',
    'FILLET: The line and arc already meet — nothing changed.',
    'FILLET (Polyline): The corners already have radius 10 — polyline unchanged.',
  ];
  it('shows each message in the user language with the live radius', async () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang !== 'en') await loadAppLanguage(lang);
      for (const m of messages) {
        const shown = commandHistoryLine(m, lang);
        if (lang === 'en') {
          expect(shown).toBe(m);
          continue;
        }
        expect(shown, `${lang}: ${m}`).not.toBe(m);
        expect(shown.startsWith('FILLET'), `${lang}: ${shown}`).toBe(true);
        const radius = /radius (\d+)/.exec(m)?.[1];
        if (radius) expect(shown, `${lang}: ${shown}`).toContain(radius);
        expect(shown).not.toMatch(/\{\w+\}/);
      }
    }
    expect(Object.keys(UI_TRANSLATIONS).length).toBeGreaterThanOrEqual(13);
  });
});
