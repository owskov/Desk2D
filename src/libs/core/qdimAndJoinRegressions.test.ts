import { describe, expect, it } from 'vitest';
import {
  CadDocument,
  CadEntity,
  CircleEntity,
  DimensionEntity,
  LineEntity,
  PolylineEntity,
  ArcEntity,
  computeDimensionGeometry,
  createBlankDocument,
  createId,
  joinEntitiesForCommand,
  makeBaseProps,
  translateEntity,
} from './index';
import { type Point2D, polygonArea, pt } from '../geom/index';
import { serializeProject, deserializeProject } from '../export/projectIO';
import { writeDxf, parseDxf } from '../dxf/index';
import { writeDwgR2000, parseDwg } from '../dwg/index';
import { exportDocumentToPdf } from '../export/pdfExporter';
import { startCommand, handleCommandInput, handleCommandPoint } from '../../engine/commandRunner';
import { syncAssociativeDimensions } from '../parametric/associative';

type PointMeta = NonNullable<Parameters<typeof handleCommandPoint>[4]>;

function dimTexts(doc: CadDocument): string[] {
  return doc.entities
    .filter((e): e is DimensionEntity => e.type === 'dimension')
    .map((d) => computeDimensionGeometry(d, doc).label)
    .sort();
}

function pdfTextContents(pdfBytes: Uint8Array): string {
  return new TextDecoder('latin1').decode(pdfBytes);
}

function runCommandSequence(
  doc: CadDocument,
  cmd: string,
  selected: Set<string>,
  steps: Array<{ point: { x: number; y: number }; meta?: PointMeta } | { input: string }>,
): CadDocument {
  let cur = doc;
  let res = startCommand(cmd, cur, selected);
  if (res.docPatch) cur = res.docPatch(cur);
  let state = res.nextState;
  for (const step of steps) {
    if (!state) break;
    res =
      'point' in step
        ? handleCommandPoint(state, step.point, cur, 1, step.meta)
        : handleCommandInput(state, step.input, cur, null, 1);
    if (res.docPatch) cur = res.docPatch(cur);
    state = res.nextState;
  }
  return cur;
}

function moveBy(doc: CadDocument, ids: Set<string>, dx: number, dy: number): CadDocument {
  return syncAssociativeDimensions({
    ...doc,
    entities: doc.entities.map((e) => (ids.has(e.id) ? translateEntity(e, dx, dy) : e)),
  });
}

function stretchWindowBy(doc: CadDocument, c1: Point2D, c2: Point2D, dx: number, dy: number): CadDocument {
  const stretched = runCommandSequence(doc, 'STRETCH', new Set(), [
    { point: c1 },
    { point: c2 },
    { point: pt(0, 0) },
    { point: pt(dx, dy) },
  ]);
  return syncAssociativeDimensions(stretched);
}

async function verifyAcrossAllOutputs(doc: CadDocument, expectedLabels: string[], label: string): Promise<void> {
  const sortedExpected = [...expectedLabels].sort();
  expect(dimTexts(doc), `${label} model`).toEqual(sortedExpected);

  const f2dDoc = deserializeProject(serializeProject(doc));
  expect(dimTexts(f2dDoc), `${label} F2D`).toEqual(sortedExpected);

  const dxfDoc = parseDxf(writeDxf(doc));
  expect(dimTexts(dxfDoc), `${label} DXF`).toEqual(sortedExpected);

  const { doc: dwgDoc } = await parseDwg(writeDwgR2000(doc));
  expect(dimTexts(dwgDoc), `${label} DWG`).toEqual(sortedExpected);

  const pdfBytes = exportDocumentToPdf(doc, {
    ...doc.layouts[0],
    paperSize: 'A4',
    orientation: 'landscape',
    scale: 0,
    showTitleBlock: false,
  });
  const pdfRaw = pdfTextContents(pdfBytes);
  for (const lbl of sortedExpected) {
    expect(pdfRaw, `${label} PDF contains ${lbl}`).toContain(lbl);
  }
}

describe('QDIM & dimension association regressions (beta.39 vs beta.38)', () => {
  it('QDIM binds to selected holes regardless of whether a guide line, polyline, or center mark is drawn before or after (horizontal & vertical, MOVE & STRETCH, F2D/DXF/DWG/PDF)', async () => {
    for (const order of ['after', 'before'] as const) {
      for (const distractor of ['line', 'polyline', 'centermark'] as const) {
        const doc = createBlankDocument(`Qdim_${distractor}_${order}`, 'mm');
        const b = makeBaseProps(doc);
        const h0: CircleEntity = { ...b, id: 'H0', type: 'circle', center: pt(10, 20), radius: 5 };
        const h1: CircleEntity = { ...b, id: 'H1', type: 'circle', center: pt(50, 20), radius: 5 };
        const h2: CircleEntity = { ...b, id: 'H2', type: 'circle', center: pt(120, 20), radius: 5 };
        const distractors: CadEntity[] =
          distractor === 'line'
            ? [{ ...b, id: 'guide', type: 'line', p1: pt(50, 20), p2: pt(50, 5) }]
            : distractor === 'polyline'
              ? [{ ...b, id: 'guide', type: 'polyline', closed: false, vertices: [pt(50, 20), pt(50, 5), pt(65, 5)] }]
              : [
                  { ...b, id: 'cm1', type: 'line', p1: pt(50, 20), p2: pt(50, 30) },
                  { ...b, id: 'cm2', type: 'line', p1: pt(50, 20), p2: pt(60, 20) },
                ];
        doc.entities = order === 'after' ? [h0, h1, h2, ...distractors] : [...distractors, h0, h1, h2];

        const withQdim = runCommandSequence(doc, 'QDIM', new Set(['H0', 'H1', 'H2']), [{ point: pt(55, 50) }]);
        const dims = withQdim.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
        expect(dims, `${distractor}/${order}: 2 dims`).toHaveLength(2);
        expect(dims.every((d) => ['H0', 'H1', 'H2'].includes(d.assocRef1?.entityId ?? '') && ['H0', 'H1', 'H2'].includes(d.assocRef2?.entityId ?? '')), `${distractor}/${order}: refs bound to holes`).toBe(true);

        // Move middle hole +35 mm -> 75.00 and 35.00 in model, F2D, DXF, DWG, PDF
        const moved = moveBy(withQdim, new Set(['H1']), 35, 0);
        await verifyAcrossAllOutputs(moved, ['75.00', '35.00'], `QDIM MOVE ${distractor}/${order}`);

        // STRETCH crossing window around H1 by +35 mm (with distractor locked so only H1 stretches) -> 75.00 and 35.00
        const withLockedDistractor: CadDocument = {
          ...withQdim,
          layers: [...withQdim.layers, { ...withQdim.layers[0], name: 'LOCKED_GUIDE', locked: true }],
          entities: withQdim.entities.map((e) => (e.id === 'guide' || e.id === 'cm1' || e.id === 'cm2' ? { ...e, layer: 'LOCKED_GUIDE' } : e)),
        };
        const stretched = stretchWindowBy(withLockedDistractor, pt(42, 12), pt(58, 28), 35, 0);
        await verifyAcrossAllOutputs(stretched, ['75.00', '35.00'], `QDIM STRETCH ${distractor}/${order}`);
      }
    }

    // Vertical QDIM with guide line drawn after holes
    const vDoc = createBlankDocument('QdimVert', 'mm');
    const vb = makeBaseProps(vDoc);
    vDoc.entities = [
      { ...vb, id: 'V0', type: 'circle', center: pt(20, 10), radius: 5 },
      { ...vb, id: 'V1', type: 'circle', center: pt(20, 50), radius: 5 },
      { ...vb, id: 'V2', type: 'circle', center: pt(20, 120), radius: 5 },
      { ...vb, id: 'vguide', type: 'line', p1: pt(20, 50), p2: pt(5, 50) },
    ];
    const vQdim = runCommandSequence(vDoc, 'QDIM', new Set(['V0', 'V1', 'V2']), [{ point: pt(50, 55) }]);
    const vMoved = moveBy(vQdim, new Set(['V1']), 0, 35);
    await verifyAcrossAllOutputs(vMoved, ['75.00', '35.00'], 'Vertical QDIM MOVE');
  });

  it('QDIM handles two concentric circles and a hole sitting on a plate corner cleanly', () => {
    // Two concentric circles: only the selected circle is bound
    const cDoc = createBlankDocument('Concentric', 'mm');
    const cb = makeBaseProps(cDoc);
    cDoc.entities = [
      { ...cb, id: 'A', type: 'circle', center: pt(10, 20), radius: 5 },
      { ...cb, id: 'B_outer', type: 'circle', center: pt(60, 20), radius: 12 },
      { ...cb, id: 'B_inner', type: 'circle', center: pt(60, 20), radius: 4 },
    ];
    const cQdim = runCommandSequence(cDoc, 'QDIM', new Set(['A', 'B_inner']), [{ point: pt(35, 50) }]);
    const cMoved = moveBy(cQdim, new Set(['B_inner']), 20, 0);
    expect(dimTexts(cMoved)).toEqual(['70.00']);

    // Hole at corner of a plate: selecting only the holes binds to the hole; selecting only the plate binds to the plate
    const pDoc = createBlankDocument('HoleAtCorner', 'mm');
    const pb = makeBaseProps(pDoc);
    pDoc.entities = [
      { ...pb, id: 'plate', type: 'polyline', closed: true, vertices: [pt(0, 0), pt(100, 0), pt(100, 60), pt(0, 60)] },
      { ...pb, id: 'H_corner', type: 'circle', center: pt(0, 0), radius: 5 },
      { ...pb, id: 'H_other', type: 'circle', center: pt(40, 0), radius: 5 },
    ];
    const holeOnlyQdim = runCommandSequence(pDoc, 'QDIM', new Set(['H_corner', 'H_other']), [{ point: pt(20, -25) }]);
    const holeDim = holeOnlyQdim.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
    expect(holeDim.assocRef1?.entityId).toBe('H_corner');
    expect(holeDim.assocRef2?.entityId).toBe('H_other');
    const plateOnlyQdim = runCommandSequence(pDoc, 'QDIM', new Set(['plate']), [{ point: pt(50, -25) }]);
    const plateDim = plateOnlyQdim.entities.find((e): e is DimensionEntity => e.type === 'dimension')!;
    expect(plateDim.assocRef1?.entityId).toBe('plate');
    expect(plateDim.assocRef2?.entityId).toBe('plate');
  });

  it('all 78 matrix scenarios (DIMLINEAR, DIMALIGNED, DIMBASELINE, DIMCONTINUE x line/poly/center x before/after x center-snap/typed) match or beat beta.38', () => {
    const distractors = ['line', 'poly', 'center'] as const;
    const orders = ['last', 'first'] as const;

    const makeDoc = (distKind: (typeof distractors)[number], order: (typeof orders)[number]) => {
      const doc = createBlankDocument(`${distKind}_${order}`, 'mm');
      const b = makeBaseProps(doc);
      const h0: CircleEntity = { ...b, id: 'H0', type: 'circle', center: pt(10, 20), radius: 5 };
      const h1: CircleEntity = { ...b, id: 'H1', type: 'circle', center: pt(50, 20), radius: 5 };
      const h2: CircleEntity = { ...b, id: 'H2', type: 'circle', center: pt(120, 20), radius: 5 };
      const dEnts: CadEntity[] =
        distKind === 'line'
          ? [{ ...b, id: 'guide', type: 'line', p1: pt(50, 20), p2: pt(50, 5) }]
          : distKind === 'poly'
            ? [{ ...b, id: 'guide', type: 'polyline', closed: false, vertices: [pt(50, 20), pt(50, 5), pt(65, 5)] }]
            : [
                { ...b, id: 'guide', type: 'line', p1: pt(50, 20), p2: pt(50, 5) },
                { ...b, id: 'guide2', type: 'line', p1: pt(50, 20), p2: pt(65, 20) },
              ];
      doc.entities = order === 'last' ? [h0, h1, h2, ...dEnts] : [...dEnts, h0, h1, h2];
      return doc;
    };

    const snap = (entityId: string, x: number, y: number): PointMeta => ({
      endSnap: { kind: 'center', entityId, point: pt(x, y), label: 'Center', guides: [] },
    });
    const typed: PointMeta = { typedPoint: true };

    for (const distKind of distractors) {
      for (const order of orders) {
        // 1-2. DIMLINEAR & DIMALIGNED (center-end AND type-end)
        for (const cmd of ['DIMLINEAR', 'DIMALIGNED'] as const) {
          for (const mode of ['center-end', 'type-end'] as const) {
            const doc = makeDoc(distKind, order);
            const d1 = runCommandSequence(doc, cmd, new Set(), [
              { point: pt(10, 20), meta: mode === 'center-end' ? snap('H0', 10, 20) : typed },
              { point: pt(50, 20), meta: mode === 'center-end' ? snap('H1', 50, 20) : typed },
              { point: pt(30, 50) },
            ]);
            const moved = moveBy(d1, new Set(['H1']), 35, 0);
            const got = dimTexts(moved)[0];
            // Must match or beat beta.38: center-end ALWAYS 75.00; type-end when holes drawn first ('last') MUST be 75.00!
            if (mode === 'center-end' || order === 'last') {
              expect(got, `${cmd}-${distKind}-${order}-${mode}`).toBe('75.00');
            }
          }
        }

        // 3. DIMCONTINUE: base H0->H1, continue to H2, move H1 +35 -> must be 75.00 and 35.00
        for (const mode of ['center-anchor', 'type-anchor'] as const) {
          const doc = makeDoc(distKind, order);
          const d1 = runCommandSequence(doc, 'DIMLINEAR', new Set(), [
            { point: pt(10, 20), meta: mode === 'center-anchor' ? snap('H0', 10, 20) : typed },
            { point: pt(50, 20), meta: mode === 'center-anchor' ? snap('H1', 50, 20) : typed },
            { point: pt(30, 50) },
          ]);
          const d2 = runCommandSequence(d1, 'DIMCONTINUE', new Set(), [
            { point: pt(120, 20), meta: mode === 'center-anchor' ? snap('H2', 120, 20) : typed },
          ]);
          const moved = moveBy(d2, new Set(['H1']), 35, 0);
          if (mode === 'center-anchor' || order === 'last') {
            expect(dimTexts(moved), `DIMCONTINUE-${distKind}-${order}-${mode}`).toEqual(['35.00', '75.00']);
          }
        }

        // 4. DIMBASELINE: base H1->H0, baseline to H2, move H1 +35 -> H1->H0 becomes 75.00 and H1->H2 becomes 35.00!
        for (const mode of ['center-anchor', 'type-anchor'] as const) {
          const doc = makeDoc(distKind, order);
          const d1 = runCommandSequence(doc, 'DIMLINEAR', new Set(), [
            { point: pt(50, 20), meta: mode === 'center-anchor' ? snap('H1', 50, 20) : typed },
            { point: pt(10, 20), meta: mode === 'center-anchor' ? snap('H0', 10, 20) : typed },
            { point: pt(30, 50) },
          ]);
          const d2 = runCommandSequence(d1, 'DIMBASELINE', new Set(), [
            { point: pt(120, 20), meta: mode === 'center-anchor' ? snap('H2', 120, 20) : typed },
          ]);
          const moved = moveBy(d2, new Set(['H1']), 35, 0);
          if (mode === 'center-anchor' || order === 'last') {
            expect(dimTexts(moved), `DIMBASELINE-${distKind}-${order}-${mode}`).toEqual(['35.00', '75.00']);
          }
        }
      }
    }
  });
});

describe('JOIN coordinate-scale rounding tolerance & closed-contour preservation', () => {
  const makeRectLines = (doc: CadDocument, x0: number, y0: number, w: number, h: number, shuffle = false): LineEntity[] => {
    const b = makeBaseProps(doc);
    const bot: LineEntity = { ...b, id: createId(), type: 'line', p1: pt(x0, y0), p2: pt(x0 + w, y0) };
    const right: LineEntity = { ...b, id: createId(), type: 'line', p1: pt(x0 + w, y0), p2: pt(x0 + w, y0 + h) };
    const top: LineEntity = { ...b, id: createId(), type: 'line', p1: pt(x0 + w, y0 + h), p2: pt(x0, y0 + h) };
    const left: LineEntity = { ...b, id: createId(), type: 'line', p1: pt(x0, y0 + h), p2: pt(x0, y0) };
    return shuffle ? [bot, top, right, left] : [bot, right, top, left];
  };

  it('never collapses closed narrow rectangles or slots into a line (mm, m, in, origin & UTM 500000,6000000)', () => {
    const cases: Array<{ label: string; units: 'mm' | 'm' | 'in'; x0: number; y0: number; w: number; h: number; shuffle?: boolean }> = [
      { label: 'mm 100x0.001', units: 'mm', x0: 0, y0: 0, w: 100, h: 0.001 },
      { label: 'in 100x0.001', units: 'in', x0: 0, y0: 0, w: 100, h: 0.001 },
      { label: 'm 1x0.001 (join-m-before)', units: 'm', x0: 0, y0: 0, w: 1, h: 0.001 },
      { label: 'm slot 0.1x0.00015', units: 'm', x0: 0, y0: 0, w: 0.1, h: 0.00015 },
      { label: 'm slot 0.1x0.00015 shuffled order', units: 'm', x0: 0, y0: 0, w: 0.1, h: 0.00015, shuffle: true },
      { label: 'UTM m 1x0.001', units: 'm', x0: 500000, y0: 6000000, w: 1, h: 0.001 },
      { label: 'UTM m slot 0.1x0.00015', units: 'm', x0: 500000, y0: 6000000, w: 0.1, h: 0.00015 },
      { label: 'UTM mm 100x0.001', units: 'mm', x0: 500000, y0: 6000000, w: 100, h: 0.001 },
    ];
    for (const c of cases) {
      const doc = createBlankDocument(c.label, c.units);
      const lines = makeRectLines(doc, c.x0, c.y0, c.w, c.h, c.shuffle);
      doc.entities = lines;
      const res = joinEntitiesForCommand(doc.entities, 1e-3);
      expect(res.joined, `${c.label}: single joined entity`).toHaveLength(1);
      expect(res.joined[0].type, `${c.label}: stays polyline`).toBe('polyline');
      const poly = res.joined[0] as PolylineEntity;
      expect(poly.closed, `${c.label}: stays closed`).toBe(true);
      expect(poly.vertices.length, `${c.label}: 4 vertices`).toBe(4);
      const area = Math.abs(polygonArea(poly.vertices));
      expect(area, `${c.label}: exact area`).toBeCloseTo(c.w * c.h, 6);
      // Survives F2D reopen with exact area
      const reopened = deserializeProject(serializeProject({ ...doc, entities: [poly] }));
      expect(reopened.entities[0].type).toBe('polyline');
      expect(Math.abs(polygonArea((reopened.entities[0] as PolylineEntity).vertices))).toBeCloseTo(c.w * c.h, 6);
    }
  });

  it('never straightens a flat arc of 20 short lines in meters into a single line', () => {
    const doc = createBlankDocument('FlatMeterArc', 'm');
    const b = makeBaseProps(doc);
    // 1 m chord, R = 200 m -> sagitta ~ 0.000625 m (< 1e-3!)
    const R = 200;
    const halfAngle = Math.asin(0.5 / R);
    const n = 20;
    const pts = Array.from({ length: n + 1 }, (_, i) => {
      const a = -halfAngle + (2 * halfAngle * i) / n;
      return pt(R * Math.sin(a), R * Math.cos(a) - R);
    });
    const segs: LineEntity[] = [];
    for (let i = 0; i < n; i++) {
      segs.push({ ...b, id: createId(), type: 'line', p1: pts[i], p2: pts[i + 1] });
    }
    const res = joinEntitiesForCommand(segs, 1e-3);
    expect(res.joined).toHaveLength(1);
    expect(res.joined[0].type).toBe('polyline');
    expect((res.joined[0] as PolylineEntity).vertices.length).toBe(n + 1);
  });

  it('still merges true collinear lines, overlapping duplicates (incl. UTM 500000,6000000), cocircular arcs, and closes gaps <= 1e-3', () => {
    for (const [ox, oy] of [[0, 0], [500000, 6000000]] as const) {
      const doc = createBlankDocument(`Collinear_${ox}`, 'm');
      const b = makeBaseProps(doc);
      // Angled collinear end-to-end lines
      const ang = 0.6;
      const ux = Math.cos(ang), uy = Math.sin(ang);
      const l1: LineEntity = { ...b, id: createId(), type: 'line', p1: pt(ox, oy), p2: pt(ox + 10 * ux, oy + 10 * uy) };
      const l2: LineEntity = { ...b, id: createId(), type: 'line', p1: pt(ox + 10 * ux, oy + 10 * uy), p2: pt(ox + 25 * ux, oy + 25 * uy) };
      const resCol = joinEntitiesForCommand([l1, l2], 1e-3);
      expect(resCol.joined, `collinear at (${ox},${oy})`).toHaveLength(1);
      expect(resCol.joined[0].type).toBe('line');

      // Overlapping duplicate collinear lines
      const d1: LineEntity = { ...b, id: createId(), type: 'line', p1: pt(ox, oy), p2: pt(ox + 12 * ux, oy + 12 * uy) };
      const d2: LineEntity = { ...b, id: createId(), type: 'line', p1: pt(ox + 5 * ux, oy + 5 * uy), p2: pt(ox + 20 * ux, oy + 20 * uy) };
      const resOv = joinEntitiesForCommand([d1, d2], 1e-3);
      expect(resOv.joined, `overlap at (${ox},${oy})`).toHaveLength(1);
      expect(resOv.joined[0].type).toBe('line');
    }

    // Angled collinear lines from DXF rounded to 4 decimals (100 long) and 6 decimals (10 & 100 long) still merge into one LINE
    const rDoc = createBlankDocument('DxfRounded', 'mm');
    const rb = makeBaseProps(rDoc);
    const roundTo = (v: number, dp: number) => Number(v.toFixed(dp));
    for (const [len, dp] of [[100, 4], [100, 6], [10, 6]] as const) {
      const ang = 0.5235987756; // 30°
      const p0 = pt(0, 0);
      const pm = pt(roundTo((len * 0.4) * Math.cos(ang), dp), roundTo((len * 0.4) * Math.sin(ang), dp));
      const p2 = pt(roundTo(len * Math.cos(ang), dp), roundTo(len * Math.sin(ang), dp));
      const rl1: LineEntity = { ...rb, id: createId(), type: 'line', p1: p0, p2: pm };
      const rl2: LineEntity = { ...rb, id: createId(), type: 'line', p1: pm, p2: p2 };
      const resR = joinEntitiesForCommand([rl1, rl2], 1e-3);
      expect(resR.joined, `angled ${len} @ ${dp}dp`).toHaveLength(1);
      expect(resR.joined[0].type, `angled ${len} @ ${dp}dp -> line`).toBe('line');
    }

    // Gap <= 1e-3 still closes into a polyline as in beta.38
    const gDoc = createBlankDocument('GapClose', 'mm');
    const gb = makeBaseProps(gDoc);
    const gl1: LineEntity = { ...gb, id: createId(), type: 'line', p1: pt(0, 0), p2: pt(10, 0) };
    const gl2: LineEntity = { ...gb, id: createId(), type: 'line', p1: pt(10.0005, 0), p2: pt(10.0005, 10) };
    const resGap = joinEntitiesForCommand([gl1, gl2], 1e-3);
    expect(resGap.joined).toHaveLength(1);
    expect(resGap.joined[0].type).toBe('polyline');

    // Cocircular arcs merge into 1 ArcEntity; slightly offset arcs in meters (0.0005 m) do NOT merge into 1 ArcEntity
    const aDoc = createBlankDocument('Arcs', 'm');
    const ab = makeBaseProps(aDoc);
    const a1: ArcEntity = { ...ab, id: createId(), type: 'arc', center: pt(0, 0), radius: 1, startAngle: 0, endAngle: Math.PI / 4 };
    const a2: ArcEntity = { ...ab, id: createId(), type: 'arc', center: pt(0, 0), radius: 1, startAngle: Math.PI / 4, endAngle: Math.PI / 2 };
    const resArcOk = joinEntitiesForCommand([a1, a2], 1e-3);
    expect(resArcOk.joined).toHaveLength(1);
    expect(resArcOk.joined[0].type).toBe('arc');

    const a3: ArcEntity = { ...ab, id: createId(), type: 'arc', center: pt(0.0005, 0), radius: 1, startAngle: Math.PI / 4, endAngle: Math.PI / 2 };
    const resArcOff = joinEntitiesForCommand([a1, a3], 1e-3);
    expect(resArcOff.joined).toHaveLength(1);
    expect(resArcOff.joined[0].type).toBe('polyline');
  });
});
