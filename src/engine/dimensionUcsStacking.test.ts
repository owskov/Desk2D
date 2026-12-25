import { describe, expect, it } from 'vitest';
import {
  computeDimensionGeometry,
  createBlankDocument,
  mirrorEntity,
  rotateEntity,
  scaleEntity,
  translateEntity,
  type CadDocument,
  type CadEntity,
  type DimensionEntity,
} from '@core/index';
import type { Point2D } from '@geom/index';
import { repairDimensionVertexRefs, syncAssociativeDimensions } from '@parametric/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { writeDwgR2000 } from '@dwg/r2000Writer';
import { commandChoiceLabel, commandPrompt } from '@core/commandDisplay';
import { loadAppLanguage } from '@core/i18n';
import { computeCommandPreview, handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState } from './commandRunner';

/**
 * maal-ucs-og-stabling-01 (K1 and K2 of finde-fejl-20261225-2317).
 *
 * Answer key from the AutoCAD LT 2027 console (acadltiso.dwt): UCS Z 30, LINE 0,0 100,0 40,60 (UCS coordinates).
 *  - DIMLINEAR 0,0 100,0 at 50,-10 → 100, DXF group 50 = 30°, dimension line point (91.6025, 41.3397).
 *  - DIMBASELINE 40,60 → 40, its dimension line 3.75 (DIMDLI × DIMSCALE) further out: point (41.5160, 8.0922).
 *  - DIMLINEAR 0,0 40,60 at -10,30 (vertical in the UCS) → 60, group 50 = 120°.
 *  - DIMALIGNED 0,0 100,0 → 100. DIMORDINATE 100,0 → 100 (X from the UCS origin).
 * Without a rotated UCS every dimension stays exactly as before.
 */

const TOL = 0.5;
const DEG = Math.PI / 180;

const line = (id: string, a: Point2D, b: Point2D): CadEntity => ({
  id, type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: a, p2: b,
} as CadEntity);
const circle = (id: string, c: Point2D, r: number): CadEntity => ({
  id, type: 'circle', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, center: c, radius: r,
} as CadEntity);

function toWorld(p: Point2D, ucs: CadDocument['ucs']): Point2D {
  const c = Math.cos(ucs.rotation);
  const s = Math.sin(ucs.rotation);
  return { x: ucs.origin.x + p.x * c - p.y * s, y: ucs.origin.y + p.x * s + p.y * c };
}
function toUcs(p: Point2D, ucs: CadDocument['ucs']): Point2D {
  const dx = p.x - ucs.origin.x;
  const dy = p.y - ucs.origin.y;
  const c = Math.cos(ucs.rotation);
  const s = Math.sin(ucs.rotation);
  return { x: dx * c + dy * s, y: -dx * s + dy * c };
}

function ucsDoc(angleDeg: number, origin: Point2D = { x: 0, y: 0 }): CadDocument {
  const doc = createBlankDocument();
  doc.ucs = { origin, rotation: angleDeg * DEG };
  const w = (x: number, y: number) => toWorld({ x, y }, doc.ucs);
  doc.entities = [line('L1', w(0, 0), w(100, 0)), line('L2', w(100, 0), w(40, 60))];
  return doc;
}

type Step = string | Point2D;
function run(doc: CadDocument, name: string, steps: Step[], selection = new Set<string>()): { doc: CadDocument; state: ActiveCommandState | null; previews: CadEntity[][] } {
  let state: ActiveCommandState | null = startCommand(name, doc, selection).nextState;
  const previews: CadEntity[][] = [];
  for (const step of steps) {
    if (!state) break;
    if (typeof step !== 'string') previews.push(computeCommandPreview(state, step, doc).entities);
    const res = typeof step === 'string' ? handleCommandInput(state, step, doc, null, TOL) : handleCommandPoint(state, step, doc, TOL);
    if (res.docPatch) doc = syncAssociativeDimensions(repairDimensionVertexRefs(doc, res.docPatch(doc)));
    state = res.nextState;
  }
  return { doc, state, previews };
}

const dims = (doc: CadDocument) => doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
const lastDim = (doc: CadDocument) => dims(doc).at(-1)!;
const val = (d: DimensionEntity, doc: CadDocument) => Number(computeDimensionGeometry(d, doc).value.toFixed(6));
const angleOf = (a: Point2D, b: Point2D) => ((Math.atan2(b.y - a.y, b.x - a.x) / DEG) % 180 + 180) % 180;
/** Change the current style and its copy in the style library (dimensions resolve their style by name). */
function setStyle(doc: CadDocument, patch: Partial<CadDocument['dimStyle']>): void {
  doc.dimStyle = { ...doc.dimStyle, ...patch };
  doc.dimStyles = (doc.dimStyles ?? []).map((s) => (s.name === doc.dimStyle.name ? { ...s, ...patch } : s));
}
const modDeg = (deg: number, m = 180) => ((deg % m) + m) % m;
const closeDeg = (a: number, b: number, m = 180) => Math.min(modDeg(a - b, m), m - modDeg(a - b, m)) < 1e-6;

describe('K1: DIMLINEAR measures along the axes of a rotated UCS', () => {
  it('UCS 30, LINE 0,0 100,0, DIMLINEAR on the ends shows 100 (was 86.60), along the UCS X axis', () => {
    const doc = ucsDoc(30);
    const out = run(doc, 'DIMLINEAR', ['0,0', '100,0', '50,-10']);
    const d = lastDim(out.doc);
    expect(val(d, out.doc)).toBeCloseTo(100, 6);
    const g = computeDimensionGeometry(d, out.doc);
    expect(angleOf(g.dimLineStart, g.dimLineEnd)).toBeCloseTo(30, 6);
    expect(closeDeg(g.textAngle / DEG, 30)).toBe(true);
    expect(g.label).toBe('100.00');
    // AutoCAD's dimension line point (group 10) for the same clicks
    expect(g.dimLineEnd.x).toBeCloseTo(91.60254, 4);
    expect(g.dimLineEnd.y).toBeCloseTo(41.33975, 4);
  });

  it('a vertical pick in the UCS (cursor beside the points) measures along UCS Y: 60, group 50 = 120°', () => {
    const doc = ucsDoc(30);
    const out = run(doc, 'DIMLINEAR', ['0,0', '40,60', '-10,30']);
    const d = lastDim(out.doc);
    expect(val(d, out.doc)).toBeCloseTo(60, 6);
    const g = computeDimensionGeometry(d, out.doc);
    expect(angleOf(g.dimLineStart, g.dimLineEnd)).toBeCloseTo(120, 6);
  });

  for (const [deg, origin] of [[30, { x: 0, y: 0 }], [30, { x: 250, y: -40 }], [45, { x: 0, y: 0 }], [90, { x: 10, y: 10 }], [180, { x: 0, y: 0 }], [-30, { x: 5, y: 5 }]] as Array<[number, Point2D]>) {
    it(`UCS ${deg}° at ${origin.x},${origin.y}: mouse clicks give 100 horizontal and 60 vertical in the UCS`, () => {
      const doc = ucsDoc(deg, origin);
      const w = (x: number, y: number) => toWorld({ x, y }, doc.ucs);
      const h = run(doc, 'DIMLINEAR', [w(0, 0), w(100, 0), w(50, 15)]);
      const dh = lastDim(h.doc);
      expect(val(dh, h.doc)).toBeCloseTo(100, 6);
      const gh = computeDimensionGeometry(dh, h.doc);
      expect(closeDeg(angleOf(gh.dimLineStart, gh.dimLineEnd), deg)).toBe(true);
      // The dimension line runs through the clicked location (UCS y = 15)
      expect(toUcs(gh.dimLineStart, doc.ucs).y).toBeCloseTo(15, 6);
      const v = run(doc, 'DIMLINEAR', [w(0, 0), w(40, 60), w(-12, 30)]);
      const dv = lastDim(v.doc);
      expect(val(dv, v.doc)).toBeCloseTo(60, 6);
      expect(toUcs(computeDimensionGeometry(dv, v.doc).dimLineStart, doc.ucs).x).toBeCloseTo(-12, 6);
      // Same for typed points (UCS coordinates)
      const t = run(doc, 'DIMLINEAR', ['0,0', '100,0', '50,15']);
      expect(val(lastDim(t.doc), t.doc)).toBeCloseTo(100, 6);
    });
  }

  it('H, V and Rotated at the dimension line step use the UCS axes', () => {
    const doc = ucsDoc(30);
    const step2 = run(doc, 'DIMLINEAR', ['0,0', '40,60']).state!;
    expect(step2.options?.map((o) => o.keyword)).toEqual(['H', 'V', 'R']);
    const h = run(doc, 'DIMLINEAR', ['0,0', '40,60', 'H', '-10,30']);
    expect(val(lastDim(h.doc), h.doc)).toBeCloseTo(40, 6);
    const v = run(doc, 'DIMLINEAR', ['0,0', '100,0', 'V', '50,-10']);
    expect(val(lastDim(v.doc), v.doc)).toBeCloseTo(0, 6);
    const v2 = run(doc, 'DIMLINEAR', ['0,0', '40,60', 'V', '50,-10']);
    expect(val(lastDim(v2.doc), v2.doc)).toBeCloseTo(60, 6);
    const r = run(doc, 'DIMLINEAR', ['0,0', '100,0', 'R', '60', '20,60']);
    const dr = lastDim(r.doc);
    expect(val(dr, r.doc)).toBeCloseTo(50, 6); // 100 · cos 60°
    const gr = computeDimensionGeometry(dr, r.doc);
    expect(angleOf(gr.dimLineStart, gr.dimLineEnd)).toBeCloseTo(90, 6); // UCS 30° + 60°
  });

  it('the new step and its buttons are shown in the UI language', async () => {
    await Promise.all([loadAppLanguage('de'), loadAppLanguage('da')]);
    const step2 = run(createBlankDocument(), 'DIMLINEAR', [{ x: 0, y: 0 }, { x: 10, y: 0 }]).state!;
    expect(step2.options.map((o) => commandChoiceLabel(o, 'DIMLINEAR', 'de'))).toEqual(['Horizontal', 'Vertikal', 'Gedreht']);
    expect(step2.options.map((o) => commandChoiceLabel(o, 'DIMLINEAR', 'da'))).toEqual(['Vandret', 'Lodret', 'Drejet']);
    expect(commandPrompt(step2, 'de')).toContain('Position der Maßlinie angeben oder');
    const angle = run(createBlankDocument(), 'DIMLINEAR', [{ x: 0, y: 0 }, { x: 10, y: 0 }, 'R']).state!;
    expect(commandPrompt(angle, 'de')).toBe('DIMLINEAR Winkel der Maßlinie angeben <0>:');
    const placed = run(createBlankDocument(), 'DIMLINEAR', [{ x: 0, y: 0 }, { x: 10, y: 0 }, 'R', '22.5']).state!;
    expect(commandPrompt(placed, 'da')).toBe('DIMLINEAR (Vinkel=22.5°) Angiv mållinjens placering:');
  });

  it('H, V and Rotated also work without a UCS (horizontal, vertical, typed angle)', () => {
    const doc = createBlankDocument();
    doc.entities = [line('L1', { x: 0, y: 0 }, { x: 30, y: 40 })];
    const h = run(doc, 'DIMLINEAR', ['0,0', '30,40', 'H', '-20,20']);
    expect(val(lastDim(h.doc), h.doc)).toBeCloseTo(30, 6);
    expect(lastDim(h.doc).linearDir).toBe('horizontal');
    const v = run(doc, 'DIMLINEAR', ['0,0', '30,40', 'V', '15,60']);
    expect(val(lastDim(v.doc), v.doc)).toBeCloseTo(40, 6);
    expect(lastDim(v.doc).linearDir).toBe('vertical');
    const r = run(doc, 'DIMLINEAR', ['0,0', '30,40', 'R', '45', '0,40']);
    expect(val(lastDim(r.doc), r.doc)).toBeCloseTo(70 / Math.SQRT2, 6);
  });

  it('DIMALIGNED, DIMORDINATE, DIMRADIUS and DIMANGULAR in the rotated UCS', () => {
    const doc = ucsDoc(30);
    const w = (x: number, y: number) => toWorld({ x, y }, doc.ucs);
    doc.entities.push(circle('C1', w(200, 0), 20));
    const al = run(doc, 'DIMALIGNED', ['0,0', '100,0', '50,10']);
    expect(val(lastDim(al.doc), al.doc)).toBeCloseTo(100, 6);
    const ord = run(doc, 'DIMORDINATE', ['100,0', '100,-20']);
    expect(computeDimensionGeometry(lastDim(ord.doc), ord.doc).label).toContain('100');
    const rad = run(doc, 'DIMRADIUS', [w(220, 0), w(240, 10)]);
    expect(val(lastDim(rad.doc), rad.doc)).toBeCloseTo(20, 6);
    const ang = run(doc, 'DIMANGULAR', [w(0, 0), w(100, 0), w(40, 60), w(60, 25)]);
    expect(val(lastDim(ang.doc), ang.doc)).toBeCloseTo(Math.atan2(60, 40) / DEG, 4);
  });

  it('DIMBASELINE and DIMCONTINUE continue in the rotated UCS (AutoCAD: 40, 3.75 further out)', () => {
    const doc = ucsDoc(30);
    setStyle(doc, { lineIncrement: 3.75 });
    const first = run(doc, 'DIMLINEAR', ['0,0', '100,0', '50,-10']).doc;
    const base = run(first, 'DIMBASELINE', ['40,60']);
    const b = lastDim(base.doc);
    expect(val(b, base.doc)).toBeCloseTo(40, 6);
    const gb = computeDimensionGeometry(b, base.doc);
    expect(angleOf(gb.dimLineStart, gb.dimLineEnd)).toBeCloseTo(30, 6);
    expect(toUcs(gb.dimLineStart, doc.ucs).y).toBeCloseTo(-13.75, 6);
    expect(gb.dimLineEnd.x).toBeCloseTo(41.51602, 4);
    expect(gb.dimLineEnd.y).toBeCloseTo(8.09215, 4);
    const cont = run(first, 'DIMCONTINUE', ['40,60']);
    const c = lastDim(cont.doc);
    expect(val(c, cont.doc)).toBeCloseTo(60, 6);
    expect(toUcs(computeDimensionGeometry(c, cont.doc).dimLineStart, doc.ucs).y).toBeCloseTo(-10, 6);
  });

  it('QDIM chains along the UCS X axis in a rotated UCS', () => {
    const doc = ucsDoc(30);
    const w = (x: number, y: number) => toWorld({ x, y }, doc.ucs);
    doc.entities = [line('A', w(0, 0), w(40, 0)), line('B', w(40, 0), w(100, 0))];
    const out = run(doc, 'QDIM', [w(50, -20)], new Set(['A', 'B']));
    const ds = dims(out.doc);
    expect(ds.map((d) => val(d, out.doc))).toEqual([40, 60]);
    for (const d of ds) {
      const g = computeDimensionGeometry(d, out.doc);
      expect(angleOf(g.dimLineStart, g.dimLineEnd)).toBeCloseTo(30, 6);
      expect(toUcs(g.dimLineStart, doc.ucs).y).toBeCloseTo(-20, 6);
    }
    const vertical = run(doc, 'QDIM', ['V', w(-20, 0)], new Set(['A', 'B']));
    expect(dims(vertical.doc)).toHaveLength(0); // all points share one UCS Y position
  });
});

describe('K1: the rotated dimension survives edits, undo and files', () => {
  const made = () => {
    const doc = ucsDoc(30);
    return run(doc, 'DIMLINEAR', ['0,0', '100,0', '50,-10']).doc;
  };

  it('MOVE, ROTATE, MIRROR and SCALE keep value and direction; the binding follows the line', () => {
    const doc = made();
    const d = lastDim(doc);
    expect(d.assocRef1?.entityId).toBe('L1');
    expect(d.assocRef2?.entityId).toBe('L1');
    const moved = translateEntity(d, 30, -5) as DimensionEntity;
    expect(val(moved, doc)).toBeCloseTo(100, 6);
    const rotated = rotateEntity(d, { x: 0, y: 0 }, 20 * DEG) as DimensionEntity;
    expect(val(rotated, doc)).toBeCloseTo(100, 6);
    const gr = computeDimensionGeometry(rotated, doc);
    expect(angleOf(gr.dimLineStart, gr.dimLineEnd)).toBeCloseTo(50, 6);
    const mirrored = mirrorEntity(d, { x: 0, y: 0 }, { x: 0, y: 10 }) as DimensionEntity;
    expect(val(mirrored, doc)).toBeCloseTo(100, 6);
    const gm = computeDimensionGeometry(mirrored, doc);
    expect(angleOf(gm.dimLineStart, gm.dimLineEnd)).toBeCloseTo(150, 6);
    const scaled = scaleEntity(d, { x: 0, y: 0 }, 2) as DimensionEntity;
    expect(val(scaled, doc)).toBeCloseTo(200, 6);
    // Editing the line moves the bound dimension with it (associative), still along UCS X
    const w = (x: number, y: number) => toWorld({ x, y }, doc.ucs);
    const longer = syncAssociativeDimensions({ ...doc, entities: doc.entities.map((e) => e.id === 'L1' ? line('L1', w(0, 0), w(120, 0)) : e) });
    expect(val(lastDim(longer), longer)).toBeCloseTo(120, 6);
  });

  it('Properties edits (text override, scale) and undo keep the value and direction', () => {
    const doc = made();
    const d = lastDim(doc);
    const edited = { ...d, textOverride: '<> TYP', dimScale: 2 };
    expect(computeDimensionGeometry(edited, doc).label).toBe('100.00 TYP');
    expect(val(edited, doc)).toBeCloseTo(100, 6);
    // Undo restores the document before the command: the dimension is gone, the line stays
    const before = ucsDoc(30);
    const res = handleCommandPoint(run(before, 'DIMLINEAR', ['0,0', '100,0']).state!, toWorld({ x: 50, y: -10 }, before.ucs), before, TOL);
    expect(res.pushUndo).toBe(true);
    expect(dims(before)).toHaveLength(0);
  });

  for (const format of ['DXF', 'DWG'] as const) {
    it(`${format} saved and opened twice: 100, along UCS X, still bound`, async () => {
      let doc = made();
      for (let i = 0; i < 2; i++) {
        doc = format === 'DXF' ? parseDxf(writeDxf(doc), 'ucs.dxf') : (await parseDwg(writeDwgR2000(doc), 'ucs.dwg')).doc;
        const d = lastDim(doc);
        expect(val(d, doc)).toBeCloseTo(100, 6);
        const g = computeDimensionGeometry(d, doc);
        expect(angleOf(g.dimLineStart, g.dimLineEnd)).toBeCloseTo(30, 6);
        expect(d.assocRef1).toBeDefined();
        expect(d.assocRef2).toBeDefined();
      }
      if (format === 'DXF') {
        // Group 50 holds the UCS angle, as AutoCAD writes it
        const text = writeDxf(doc);
        const dimAt = text.indexOf('AcDbRotatedDimension');
        expect(dimAt).toBeGreaterThan(0);
        expect(text.slice(dimAt).split(/\r?\n/).map((s) => s.trim()).join('|')).toMatch(/\|50\|30(\.0+)?\|/);
      }
    });
  }
});

describe('No rotated UCS: nothing changes', () => {
  it('DIMLINEAR makes the same entity as before (auto direction, no stored angle), also in the preview', () => {
    for (const ucs of [{ origin: { x: 0, y: 0 }, rotation: 0 }, { origin: { x: 40, y: 25 }, rotation: 0 }]) {
      const doc = createBlankDocument();
      doc.ucs = ucs;
      doc.entities = [line('L1', { x: 0, y: 0 }, { x: 86.6, y: 50 })];
      const out = run(doc, 'DIMLINEAR', [{ x: 0, y: 0 }, { x: 86.6, y: 50 }, { x: 43, y: 70 }]);
      const d = lastDim(out.doc);
      expect(d.linearDir).toBe('auto');
      expect(d.rotation).toBeUndefined();
      expect(val(d, out.doc)).toBeCloseTo(86.6, 6);
      const ghost = out.previews.at(-1)!.find((e): e is DimensionEntity => e.type === 'dimension')!;
      expect(ghost.linearDir).toBe('auto');
      expect(ghost.rotation).toBeUndefined();
    }
  });

  it('an existing auto dimension in an opened drawing keeps its auto direction and value', () => {
    const doc = createBlankDocument();
    doc.ucs = { origin: { x: 0, y: 0 }, rotation: 30 * DEG }; // a saved UCS does not touch old dimensions
    const old: DimensionEntity = {
      id: 'D0', type: 'dimension', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1,
      dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 86.6, y: 50 }, textPos: { x: 43, y: 70 }, linearDir: 'auto',
    } as DimensionEntity;
    doc.entities = [old];
    expect(val(old, doc)).toBeCloseTo(86.6, 6);
    const reopened = parseDxf(writeDxf(doc), 'old.dxf');
    expect(val(lastDim(reopened), reopened)).toBeCloseTo(86.6, 6);
  });
});

describe('K2: DIMBASELINE uses DIMDLI from the style', () => {
  const k2Dxf = (withDli: boolean, insunits = 4) => [
    '0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '9', '$INSUNITS', '70', String(insunits),
    '9', '$DIMTXT', '40', '0.5', '9', '$DIMASZ', '40', '2.5', ...(withDli ? ['9', '$DIMDLI', '40', '3.75'] : []),
    '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LINE', '5', '20', '8', '0', '10', '0', '20', '0', '30', '0', '11', '100', '21', '0', '31', '0',
    '0', 'ENDSEC', '0', 'EOF', '',
  ].join('\n');

  const stack = (doc: CadDocument) => {
    let out = run(doc, 'DIMLINEAR', [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 20, y: -10 }]).doc;
    out = run(out, 'DIMBASELINE', [{ x: 70, y: 0 }, { x: 100, y: 0 }]).doc;
    return dims(out).map((d) => Number(computeDimensionGeometry(d, out).dimLineStart.y.toFixed(6)));
  };

  it('reads $DIMDLI 3.75: dimension lines at −10, −13.75, −17.5 (was −10, −11.2, −12.4)', () => {
    const doc = parseDxf(k2Dxf(true), 'k2.dxf');
    expect(doc.dimStyle.lineIncrement).toBe(3.75);
    expect(stack(doc)).toEqual([-10, -13.75, -17.5]);
  });

  it('DIMSCALE multiplies the spacing, as in AutoCAD', () => {
    const doc = parseDxf(k2Dxf(true), 'k2.dxf');
    setStyle(doc, { scale: 2 });
    expect(stack(doc)).toEqual([-10, -17.5, -25]);
  });

  it('without DIMDLI the text and arrows still clear the next dimension (mm and inches)', () => {
    for (const units of [4, 1]) {
      const doc = parseDxf(k2Dxf(false, units), 'k2.dxf');
      expect(doc.dimStyle.lineIncrement).toBeUndefined();
      const ys = stack(doc);
      const ds = doc.dimStyle;
      const step = Math.abs(ys[1] - ys[0]);
      // text sits 0.35·h above its line and is about 1.05·h tall; arrows are 2 · 0.28 · size wide
      expect(step).toBeGreaterThan(Math.max(1.4 * ds.textHeight, 2 * Math.sin(0.28) * ds.arrowSize) + 1e-9);
      expect(Math.abs(ys[2] - ys[1])).toBeCloseTo(step, 9);
    }
  });

  it('a default style keeps the spacing it had (2.4 × text height)', () => {
    const doc = createBlankDocument();
    doc.entities = [line('L1', { x: 0, y: 0 }, { x: 100, y: 0 })];
    const ys = stack(doc);
    expect(ys[0] - ys[1]).toBeCloseTo(doc.dimStyle.textHeight * 2.4, 9);
  });

  it('the preview shows the next baseline dimension where the click puts it', () => {
    const doc = parseDxf(k2Dxf(true), 'k2.dxf');
    const first = run(doc, 'DIMLINEAR', [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 20, y: -10 }]).doc;
    const out = run(first, 'DIMBASELINE', [{ x: 70, y: 0 }]);
    const ghost = out.previews[0].find((e): e is DimensionEntity => e.type === 'dimension')!;
    const made = lastDim(out.doc);
    const gg = computeDimensionGeometry(ghost, out.doc);
    const gm = computeDimensionGeometry(made, out.doc);
    expect(gg.dimLineStart.y).toBeCloseTo(gm.dimLineStart.y, 9);
    expect(gg.dimLineEnd.x).toBeCloseTo(gm.dimLineEnd.x, 9);
  });

  for (const format of ['DXF', 'DWG'] as const) {
    it(`$DIMDLI and the style's DIMDLI go through ${format} unchanged (twice)`, async () => {
      let doc = parseDxf(k2Dxf(true), 'k2.dxf');
      doc.dimStyles = [...(doc.dimStyles ?? [doc.dimStyle]).filter((s) => s.name !== 'WIDE'), { ...doc.dimStyle, name: 'WIDE', lineIncrement: 7.25 }];
      for (let i = 0; i < 2; i++) {
        doc = format === 'DXF' ? parseDxf(writeDxf(doc), 'k2.dxf') : (await parseDwg(writeDwgR2000(doc), 'k2.dwg')).doc;
        expect(doc.dimStyle.lineIncrement).toBe(3.75);
        expect(doc.dimStyles?.find((s) => s.name === 'WIDE')?.lineIncrement).toBe(7.25);
      }
      if (format === 'DXF') expect(writeDxf(doc)).toMatch(/\$DIMDLI\r?\n\s*40\r?\n3\.75\r?\n/);
    });
  }
});

describe('The preview matches the finished dimension (rotated UCS)', () => {
  it('DIMLINEAR, DIMBASELINE and QDIM ghosts equal what the click makes', () => {
    const doc = ucsDoc(30);
    const w = (x: number, y: number) => toWorld({ x, y }, doc.ucs);
    const pick = (es: CadEntity[]) => es.filter((e): e is DimensionEntity => e.type === 'dimension');
    const same = (a: DimensionEntity, b: DimensionEntity, d: CadDocument) => {
      const ga = computeDimensionGeometry(a, d);
      const gb = computeDimensionGeometry(b, d);
      expect(ga.value).toBeCloseTo(gb.value, 9);
      for (const k of ['dimLineStart', 'dimLineEnd'] as const) {
        expect(ga[k].x).toBeCloseTo(gb[k].x, 9);
        expect(ga[k].y).toBeCloseTo(gb[k].y, 9);
      }
    };
    const lin = run(doc, 'DIMLINEAR', [w(0, 0), w(100, 0), w(50, -10)]);
    same(pick(lin.previews[2])[0], lastDim(lin.doc), lin.doc);
    for (const opt of ['H', 'V']) {
      const o = run(doc, 'DIMLINEAR', [w(0, 0), w(40, 60), opt, w(-10, 30)]);
      same(pick(o.previews[2])[0], lastDim(o.doc), o.doc);
    }
    const bl = run(lin.doc, 'DIMBASELINE', [w(40, 60)]);
    same(pick(bl.previews[0])[0], lastDim(bl.doc), bl.doc);
    const two = { ...doc, entities: [line('A', w(0, 0), w(40, 0)), line('B', w(40, 0), w(100, 0))] };
    const q = run(two, 'QDIM', [w(50, -20)], new Set(['A', 'B']));
    pick(q.previews[0]).forEach((g, i) => same(g, dims(q.doc)[i], q.doc));
  });
});
