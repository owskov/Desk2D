import { beforeAll, describe, expect, it } from 'vitest';
import { commandHistoryLine } from '@core/commandDisplay';
import { loadAppLanguage } from '@core/i18n';
import {
  computeDimensionGeometry,
  createBlankDocument,
  makeBaseProps,
  mirrorEntity,
  rotateEntity,
  scaleEntity,
  stretchEntity,
  translateEntity,
  type CadDocument,
  type CadEntity,
  type CircleEntity,
  type DimensionEntity,
  type EllipseEntity,
  type PolylineEntity,
  type RegionEntity,
} from '@core/index';
import { autoDimensionDocument } from '@core/partDimensions';
import { getPreExportCheck } from '@core/compareDataQa';
import { updateInsertAttributes } from '@core/blockOps';
import { insertLibrarySymbol } from '@core/symbolLibrary';
import { searchSymbolLibrary } from '@core/v4SymbolLibrary';
import { convertSketchDimsToDimensions } from '@parametric/sketchDimExport';
import { exportDocumentToPdf } from '@export/pdfExporter';
import { resolveSnap } from '@core/snap';
import { repairDimensionVertexRefs, syncAssociativeDimensions } from '@parametric/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { writeDwgR2000 } from '@dwg/r2000Writer';
import { deserializeProject, serializeProject } from '@export/projectIO';
import {
  handleCommandInput,
  handleCommandPoint,
  startCommand,
  type ActiveCommandState,
  type CommandActionResult,
} from './commandRunner';

/**
 * regionhul-diameter-01: Diameter and radius dimensions on round holes, curved outer edges and
 * rounded corners of REGION entities (REGION, SUBTRACT, UNION, INTERSECT), SMARTDIM, OSNAP
 * center/quadrant, associativity under MOVE/ROTATE/SCALE/STRETCH/reopen, and tessellated
 * polygonized circle/arc recognition after .f2d, DXF and DWG.
 *
 * Independent mathematical answer key (10 parts: 6 in mm, 4 in inches — computed without app geometry):
 *  1) [mm] Plate 120x80 - hole (60,40) R=15:             R = 15.00, Ø = 30.00
 *  2) [mm] Flange Ø100 (R=50) - concentric bore Ø32:     Outer R = 50.00 / Ø = 100.00; Bore R = 16.00 / Ø = 32.00
 *  3) [mm] Rounded plate 100x60 fillet R=8 - 2x Ø12:     Corner R = 8.00 / Ø = 16.00; Holes R = 6.00 / Ø = 12.00
 *  4) [mm] UNION rect (0,0)-(100,40) + circle (100,20,20): Outer arc R = 20.00 / Ø = 40.00
 *  5) [mm] INTERSECT circle (50,50,40) ∩ box (50,0)-(120,100): Outer arc R = 40.00 / Ø = 80.00
 *  6) [mm] Untagged 32-seg hole R=12.5 + 16-seg fillet R=10: True Ø = 25.00 (NOT polygon apothem 24.88), fillet R = 10.00
 *  7) [in] Plate 6x4 - hole (3,2) Ø0.750 (R=0.375):      R = 0.3750, Ø = 0.7500
 *  8) [in] Washer Ø3.500 - bore Ø1.250 - 4x Ø0.3125:     Outer Ø = 3.5000, Bore Ø = 1.2500, Bolts Ø = 0.3125
 *  9) [in] Rounded bracket 4x2.5 R=0.500 - hole Ø0.625:  Corner R = 0.5000 / Ø = 1.0000; Hole R = 0.3125 / Ø = 0.6250
 * 10) [in] UNION lug rect 2x1 + R=0.500 - pin Ø0.500:    Lug arc R = 0.5000 / Ø = 1.0000; Pin R = 0.2500 / Ø = 0.5000
 */

const DEG = Math.PI / 180;

function makeDoc(units: 'mm' | 'in' = 'mm'): CadDocument {
  const doc = createBlankDocument('RegionHoleDimTest', units);
  doc.settings.precision = units === 'in' ? 4 : 2;
  doc.dimStyle = { ...doc.dimStyle, precision: units === 'in' ? 4 : 2 };
  doc.settings.osnapEnabled = true;
  doc.settings.osnapModes = {
    ...doc.settings.osnapModes,
    endpoint: true,
    midpoint: true,
    center: true,
    quadrant: true,
    intersection: true,
    perpendicular: true,
    tangent: true,
    nearest: true,
  };
  return doc;
}

function onlyMode(doc: CadDocument, mode: keyof CadDocument['settings']['osnapModes']): CadDocument {
  const modes = { ...doc.settings.osnapModes };
  for (const k of Object.keys(modes) as (keyof typeof modes)[]) modes[k] = false;
  modes[mode] = true;
  return { ...doc, settings: { ...doc.settings, osnapEnabled: true, osnapModes: modes } };
}

function addRect(doc: CadDocument, id: string, x0: number, y0: number, x1: number, y1: number): PolylineEntity {
  const pl: PolylineEntity = {
    ...makeBaseProps(doc),
    id,
    type: 'polyline',
    closed: true,
    vertices: [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
    ],
  };
  doc.entities.push(pl);
  return pl;
}

function addCircle(doc: CadDocument, id: string, cx: number, cy: number, radius: number): CircleEntity {
  const c: CircleEntity = {
    ...makeBaseProps(doc),
    id,
    type: 'circle',
    center: { x: cx, y: cy },
    radius,
  };
  doc.entities.push(c);
  return c;
}

function commit(prev: CadDocument, next: CadDocument, onDetach?: (d: DimensionEntity) => void): CadDocument {
  return syncAssociativeDimensions(repairDimensionVertexRefs(prev, next, onDetach));
}

function runCmd(
  doc: CadDocument,
  name: string,
  steps: (string | { x: number; y: number })[],
  tol?: number,
): { doc: CadDocument; logs: string[]; res: CommandActionResult | null } {
  const pickTol = tol ?? (doc.settings.units === 'in' ? 0.05 : 1.0);
  let state: ActiveCommandState | null = startCommand(name, doc, new Set()).nextState;
  const logs: string[] = [];
  let res: CommandActionResult | null = null;
  for (const step of steps) {
    if (!state) break;
    res =
      typeof step === 'string'
        ? handleCommandInput(state, step, doc, null, pickTol)
        : handleCommandPoint(state, step, doc, pickTol);
    logs.push(...(res.logs ?? []));
    if (res.docPatch) doc = commit(doc, res.docPatch(doc));
    state = res.nextState;
  }
  return { doc, logs, res };
}

function runBool(
  cmd: 'REGION' | 'UNION' | 'SUBTRACT' | 'INTERSECT',
  doc: CadDocument,
  ids: string[],
): { doc: CadDocument; region: RegionEntity } {
  const start = startCommand(cmd, doc, new Set(ids));
  const res = start.docPatch ? start : handleCommandInput(start.nextState!, '', doc, { x: 0, y: 0 }, 1);
  expect(res.docPatch).toBeDefined();
  const nextDoc = commit(doc, res.docPatch!(doc));
  const region = nextDoc.entities.find((e): e is RegionEntity => e.type === 'region')!;
  expect(region).toBeDefined();
  return { doc: nextDoc, region };
}

/** Independent circle loop generator (no app geometry helpers). */
function rawPolygonCircle(cx: number, cy: number, r: number, segs: number, phase = 0): { x: number; y: number }[] {
  const pts: { x: number; y: number }[] = [];
  for (let i = 0; i < segs; i++) {
    const a = phase + (2 * Math.PI * i) / segs;
    pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  return pts;
}

/** Independent rounded-rectangle outer loop sampled with `arcSegs` per 90° corner (no app geometry helpers). */
function rawTessellatedRoundedRect(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  r: number,
  arcSegs: number,
): { x: number; y: number }[] {
  const pts: { x: number; y: number }[] = [];
  const corners: Array<[number, number, number, number]> = [
    [x1 - r, y0 + r, -Math.PI / 2, 0],
    [x1 - r, y1 - r, 0, Math.PI / 2],
    [x0 + r, y1 - r, Math.PI / 2, Math.PI],
    [x0 + r, y0 + r, Math.PI, (3 * Math.PI) / 2],
  ];
  for (const [cx, cy, a0, a1] of corners) {
    for (let i = 0; i <= arcSegs; i++) {
      const a = a0 + ((a1 - a0) * i) / arcSegs;
      pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }
  }
  return pts;
}

const dims = (doc: CadDocument) => doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
const dimVal = (doc: CadDocument, d = dims(doc).at(-1)!) => computeDimensionGeometry(d, doc).value;

it('keeps region, sketch and narrow dimensions together with an editable finish on a plotted sheet', () => {
  let doc = makeDoc();
  doc.dimStyle = { ...doc.dimStyle, textHeight: 2.5, arrowSize: 2.5, decimalSeparator: ',' };
  doc.dimStyles = [doc.dimStyle];
  doc.entities.push({
    ...makeBaseProps(doc), type: 'region',
    loops: [rawTessellatedRoundedRect(0, 0, 100, 80, 10, 16), rawPolygonCircle(50, 40, 12.5, 32)],
  });
  doc = runCmd(doc, 'DIMDIAMETER', [{ x: 62.5, y: 40 }, { x: 80, y: 40 }]).doc;
  doc = runCmd(doc, 'DIMRADIUS', [{ x: 97.07, y: 77.07 }, { x: 115, y: 95 }]).doc;
  doc = runCmd(doc, 'DIMARC', [{ x: 2.93, y: 77.07 }, { x: -8, y: 88 }]).doc;
  expect(dimVal(doc)).toBeCloseTo(5 * Math.PI, 4);
  for (const x of [30, 34, 38]) {
    doc.entities.push({ ...makeBaseProps(doc), type: 'dimension', dimType: 'linear', linearDir: 'horizontal',
      p1: { x, y: 0 }, p2: { x: x + 4, y: 0 }, textPos: { x: x + 2, y: -15 } });
  }
  doc.entities.push({ ...makeBaseProps(doc), id: 'rail', type: 'line', p1: { x: 130, y: 0 }, p2: { x: 190, y: 0 } });
  doc.constraints = [{ id: 'width', category: 'dimensional', kind: 'horizontalDist', entityIds: ['rail'], targetValue: 60 }];
  const converted = convertSketchDimsToDimensions(doc);
  expect(converted.dimensionIds).toHaveLength(1);
  const mark = searchSymbolLibrary('ruhed').find(s => s.id === 'SURFACE-FINISH-ANY')!;
  // A note placed directly under the converted label obstructs it, unlike the free end of the rail.
  const crowded = insertLibrarySymbol(converted.doc, mark.id, { x: 160, y: 0 })!;
  const blocked = updateInsertAttributes(crowded.doc, crowded.insertId, { ROUGHNESS: 'Ra 0.8' });
  expect(getPreExportCheck(blocked).find(c => c.key === 'dimOverlap')?.entityIds).toEqual(converted.dimensionIds);
  const placed = insertLibrarySymbol(converted.doc, mark.id, { x: 180, y: 0 })!.doc;
  const note = placed.entities.find(e => e.type === 'insert')!;
  const original = updateInsertAttributes(placed, note.id, { ROUGHNESS: 'Ra 1.6' });
  doc = updateInsertAttributes(original, note.id, { ROUGHNESS: 'Ra 0.8' });
  expect(original.entities.find(e => e.type === 'insert')!.attributes?.ROUGHNESS).toBe('Ra 1.6');
  doc.layouts = [{ ...doc.layouts[0], paperSize: 'A3', orientation: 'landscape', showTitleBlock: false, viewports: [{
    id: 'view', x: 30, y: 35, width: 340, height: 200, camera: { x: 90, y: 40, zoom: 1 },
    scale: 1, locked: false, frozenLayers: [], plotBorder: false,
  }] }];
  const reopened = deserializeProject(serializeProject(doc));
  expect(reopened.constraints?.[0].dimensionId).toBe(converted.dimensionIds[0]);
  expect(getPreExportCheck(reopened).find(c => c.key === 'dimOverlap')?.count).toBe(0);
  const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(reopened, reopened.layouts[0]));
  for (const label of ['60,00', 'R10,00', '25,00', '15,71', 'Ra 0,8']) expect(pdf).toContain(label);
  expect(pdf.match(/\(4,00\)\s*Tj/g)).toHaveLength(3);
  const dxf = writeDxf(reopened);
  const back = parseDxf(dxf);
  for (const drawing of [reopened, back]) {
    expect(drawing.layouts[0].viewports?.[0].plotBorder).toBe(false);
    expect(drawing.entities.find(e => e.type === 'insert')!.attributes?.ROUGHNESS).toBe('Ra 0.8');
    const values = dims(drawing).map(d => computeDimensionGeometry(d, drawing).value);
    expect(values.filter(v => Math.abs(v - 4) < 1e-6)).toHaveLength(3);
    for (const v of [10, 25, 60]) expect(values.some(n => Math.abs(n - v) < 1e-6)).toBe(true);
  }
});

describe('Region hole & curved edge dimensions — independent 10-part oracle (mm & in)', () => {
  it('Part 1 [mm]: SUBTRACT circular hole (60,40,R=15) -> DIMDIAMETER Ø30, DIMRADIUS R15, OSNAP center/quadrant, SMARTDIM', () => {
    const base = makeDoc('mm');
    addRect(base, 'plate', 0, 0, 120, 80);
    addCircle(base, 'hole', 60, 40, 15);
    const { doc, region } = runBool('SUBTRACT', base, ['plate', 'hole']);

    // Click rim at 45°: (60 + 15*cos45, 40 + 15*sin45)
    const rim45 = { x: 60 + 15 * Math.SQRT1_2, y: 40 + 15 * Math.SQRT1_2 };
    const dia = runCmd(doc, 'DIMDIAMETER', [rim45, { x: 95, y: 75 }]);
    expect(dia.logs).toContain('DIMDIAMETER created.');
    expect(dimVal(dia.doc)).toBeCloseTo(30, 5);
    expect(dims(dia.doc)[0].assocRef1?.entityId).toBe(region.id);

    const rad = runCmd(doc, 'DIMRADIUS', [{ x: 75, y: 40 }, { x: 95, y: 40 }]);
    expect(rad.logs).toContain('DIMRADIUS created.');
    expect(dimVal(rad.doc)).toBeCloseTo(15, 5);

    // OSNAP center & all 4 quadrants on hole
    const cen = resolveSnap({ x: 60.8, y: 39.4 }, onlyMode(doc, 'center'), 2);
    expect(cen.kind).toBe('center');
    expect(cen.point.x).toBeCloseTo(60, 5);
    expect(cen.point.y).toBeCloseTo(40, 5);
    for (const [qx, qy] of [[75, 40], [45, 40], [60, 55], [60, 25]]) {
      const q = resolveSnap({ x: qx + 0.5, y: qy - 0.5 }, onlyMode(doc, 'quadrant'), 2);
      expect(q.kind).toBe('quadrant');
      expect(q.point.x).toBeCloseTo(qx, 5);
      expect(q.point.y).toBeCloseTo(qy, 5);
    }

    // SMARTDIM recognizes the plate and the Ø30 hole
    const smart = autoDimensionDocument(doc, { strategy: 'auto', selection: new Set([region.id]) });
    expect(smart.overall).toEqual({ width: 120, height: 80 });
    expect(smart.holeGroups).toEqual([{ diameter: 30, count: 1 }]);
    expect(smart.added).toBeGreaterThanOrEqual(3);
  });

  it('Part 2 [mm]: Circular flange Ø100 (REGION) minus bore Ø32 (SUBTRACT) -> outer & inner DIMDIAMETER/DIMRADIUS & SMARTDIM', () => {
    const base = makeDoc('mm');
    addCircle(base, 'outer', 100, 100, 50);
    const { doc: d1, region: outerReg } = runBool('REGION', base, ['outer']);
    addCircle(d1, 'bore', 100, 100, 16);
    const { doc, region } = runBool('SUBTRACT', d1, [outerReg.id, 'bore']);

    const outDia = runCmd(doc, 'DIMDIAMETER', [{ x: 150, y: 100 }, { x: 170, y: 120 }]);
    expect(dimVal(outDia.doc)).toBeCloseTo(100, 5);
    const outRad = runCmd(doc, 'DIMRADIUS', [{ x: 100, y: 150 }, { x: 100, y: 170 }]);
    expect(dimVal(outRad.doc)).toBeCloseTo(50, 5);

    const boreDia = runCmd(doc, 'DIMDIAMETER', [{ x: 116, y: 100 }, { x: 130, y: 115 }]);
    expect(dimVal(boreDia.doc)).toBeCloseTo(32, 5);
    const boreRad = runCmd(doc, 'DIMRADIUS', [{ x: 100, y: 116 }, { x: 100, y: 135 }]);
    expect(dimVal(boreRad.doc)).toBeCloseTo(16, 5);

    const smart = autoDimensionDocument(doc, { strategy: 'auto', selection: new Set([region.id]) });
    expect(smart.holeGroups).toEqual([{ diameter: 32, count: 1 }]);
    const diaDims = dims(smart.doc).filter((d) => d.dimType === 'diameter').map((d) => Number(dimVal(smart.doc, d).toFixed(2))).sort((a, b) => a - b);
    expect(diaDims).toEqual([32, 100]);
  });

  it('Part 3 [mm]: Rounded plate 100x60 fillet R=8 (REGION) minus 2x Ø12 holes (SUBTRACT) -> corner R8/Ø16, holes Ø12, SMARTDIM', () => {
    const d0 = runCmd(makeDoc('mm'), 'RECTANG', ['F', '8', { x: 0, y: 0 }, { x: 100, y: 60 }]).doc;
    const rectId = d0.entities.find((e) => e.type === 'polyline')!.id;
    const { doc: d1, region: r1 } = runBool('REGION', d0, [rectId]);
    addCircle(d1, 'h1', 25, 30, 6);
    addCircle(d1, 'h2', 75, 30, 6);
    const { doc, region } = runBool('SUBTRACT', d1, [r1.id, 'h1', 'h2']);

    // Top-right rounded corner: center (92, 52), R = 8
    const tr = { x: 92 + 8 * Math.SQRT1_2, y: 52 + 8 * Math.SQRT1_2 };
    expect(dimVal(runCmd(doc, 'DIMRADIUS', [tr, { x: 115, y: 75 }]).doc)).toBeCloseTo(8, 5);
    expect(dimVal(runCmd(doc, 'DIMDIAMETER', [tr, { x: 115, y: 75 }]).doc)).toBeCloseTo(16, 5);

    // Holes: R = 6, Ø = 12
    expect(dimVal(runCmd(doc, 'DIMDIAMETER', [{ x: 31, y: 30 }, { x: 45, y: 45 }]).doc)).toBeCloseTo(12, 5);
    expect(dimVal(runCmd(doc, 'DIMRADIUS', [{ x: 81, y: 30 }, { x: 95, y: 45 }]).doc)).toBeCloseTo(6, 5);

    const smart = autoDimensionDocument(doc, { strategy: 'auto', selection: new Set([region.id]) });
    expect(smart.overall).toEqual({ width: 100, height: 60 });
    expect(smart.holeGroups).toEqual([{ diameter: 12, count: 2 }]);
  });

  it('Part 4 [mm]: UNION of rect (0,0)-(100,40) and circle (100,20,R=20) -> curved outer edge R20 / Ø40', () => {
    const base = makeDoc('mm');
    addRect(base, 'r', 0, 0, 100, 40);
    addCircle(base, 'c', 100, 20, 20);
    const { doc } = runBool('UNION', base, ['r', 'c']);

    const outerArcPt = { x: 100 + 20 * Math.SQRT1_2, y: 20 + 20 * Math.SQRT1_2 };
    expect(dimVal(runCmd(doc, 'DIMRADIUS', [outerArcPt, { x: 135, y: 40 }]).doc)).toBeCloseTo(20, 5);
    expect(dimVal(runCmd(doc, 'DIMDIAMETER', [outerArcPt, { x: 135, y: 40 }]).doc)).toBeCloseTo(40, 5);
  });

  it('Part 5 [mm]: INTERSECT of circle (50,50,R=40) and rect (50,0)-(120,100) -> curved outer edge R40 / Ø80', () => {
    const base = makeDoc('mm');
    addCircle(base, 'c', 50, 50, 40);
    addRect(base, 'b', 50, 0, 120, 100);
    const { doc } = runBool('INTERSECT', base, ['c', 'b']);

    const arcPt = { x: 50 + 40 * Math.cos(30 * DEG), y: 50 + 40 * Math.sin(30 * DEG) };
    expect(dimVal(runCmd(doc, 'DIMRADIUS', [arcPt, { x: 105, y: 80 }]).doc)).toBeCloseTo(40, 5);
    expect(dimVal(runCmd(doc, 'DIMDIAMETER', [arcPt, { x: 105, y: 80 }]).doc)).toBeCloseTo(80, 5);
  });

  it('Part 6 [mm]: Untagged tessellated region (32-seg hole R=12.5 + 16-seg rounded corners R=10, NO curves metadata) -> true Ø25.00 & R10.00 + OSNAP + SMARTDIM; rejects 24-gon & ovals', () => {
    const doc = makeDoc('mm');
    // Note: 32-gon apothem diameter is 2 * 12.5 * cos(pi/32) = 24.8797 mm != 25.0000 mm!
    const outerLoop = rawTessellatedRoundedRect(0, 0, 100, 80, 10, 16);
    const holeLoop = rawPolygonCircle(50, 40, 12.5, 32, 0.13);
    const reg: RegionEntity = {
      ...makeBaseProps(doc),
      id: 'tess_reg',
      type: 'region',
      loops: [outerLoop, holeLoop],
    };
    doc.entities.push(reg);

    // Click midpoint of a chord on the 32-seg hole -> MUST report TRUE Ø25.00 (not 24.88!)
    const chordMid = { x: (holeLoop[3].x + holeLoop[4].x) / 2, y: (holeLoop[3].y + holeLoop[4].y) / 2 };
    const dia = runCmd(doc, 'DIMDIAMETER', [chordMid, { x: 80, y: 65 }]);
    expect(dia.logs).toContain('DIMDIAMETER created.');
    expect(dimVal(dia.doc)).toBeCloseTo(25.0, 4);
    expect(computeDimensionGeometry(dims(dia.doc)[0], dia.doc).label).toBe('Ø25.00');

    // Click a 16-seg rounded corner (center (90, 70), R=10)
    const trCorner = { x: 90 + 10 * Math.SQRT1_2, y: 70 + 10 * Math.SQRT1_2 };
    const rad = runCmd(doc, 'DIMRADIUS', [trCorner, { x: 112, y: 92 }]);
    expect(rad.logs).toContain('DIMRADIUS created.');
    expect(dimVal(rad.doc)).toBeCloseTo(10.0, 4);

    // OSNAP center & quadrant work on the untagged tessellated hole
    const cen = resolveSnap({ x: 50.5, y: 39.6 }, onlyMode(doc, 'center'), 2);
    expect(cen.kind).toBe('center');
    expect(cen.point.x).toBeCloseTo(50, 4);
    expect(cen.point.y).toBeCloseTo(40, 4);
    const quad = resolveSnap({ x: 62.7, y: 40.2 }, onlyMode(doc, 'quadrant'), 2);
    expect(quad.kind).toBe('quadrant');
    expect(quad.point.x).toBeCloseTo(62.5, 4);
    expect(quad.point.y).toBeCloseTo(40, 4);

    // SMARTDIM recognizes the untagged tessellated plate + Ø25 hole
    const smart = autoDimensionDocument(doc, { strategy: 'auto', selection: new Set([reg.id]) });
    expect(smart.overall).toEqual({ width: 100, height: 80 });
    expect(smart.holeGroups).toEqual([{ diameter: 25, count: 1 }]);

    // Negative controls: 24-gon and 1% oval MUST NOT be misidentified as circles
    const negDoc = makeDoc('mm');
    const poly24 = rawPolygonCircle(40, 40, 15, 24);
    const oval1pct = Array.from({ length: 64 }, (_, i) => {
      const a = (2 * Math.PI * i) / 64;
      return { x: 120 + 20 * Math.cos(a), y: 40 + 19.6 * Math.sin(a) };
    });
    negDoc.entities.push({
      ...makeBaseProps(negDoc),
      id: 'neg_reg',
      type: 'region',
      loops: [[{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 80 }, { x: 0, y: 80 }], poly24, oval1pct],
    });
    expect(resolveSnap({ x: 40, y: 40 }, onlyMode(negDoc, 'center'), 2).kind).toBeNull();
    expect(resolveSnap({ x: 120, y: 40 }, onlyMode(negDoc, 'center'), 2).kind).toBeNull();
    expect(dims(runCmd(negDoc, 'DIMDIAMETER', [{ x: 140, y: 40 }, { x: 160, y: 60 }]).doc)).toHaveLength(0);
  });

  it('Part 7 [in]: Imperial plate 6x4 with SUBTRACT hole Ø0.750 -> exact across .f2d, DXF and DWG roundtrips', async () => {
    const base = makeDoc('in');
    addRect(base, 'plate', 0, 0, 6, 4);
    addCircle(base, 'hole', 3, 2, 0.375);
    const { doc } = runBool('SUBTRACT', base, ['plate', 'hole']);

    const rimPt = { x: 3 + 0.375 * Math.SQRT1_2, y: 2 + 0.375 * Math.SQRT1_2 };
    const placePt = { x: 4.5, y: 3.2 };

    // Direct
    expect(dimVal(runCmd(doc, 'DIMDIAMETER', [rimPt, placePt]).doc)).toBeCloseTo(0.75, 5);
    expect(dimVal(runCmd(doc, 'DIMRADIUS', [rimPt, placePt]).doc)).toBeCloseTo(0.375, 5);

    // .f2d roundtrip
    const f2dDoc = deserializeProject(serializeProject(doc));
    f2dDoc.settings = doc.settings;
    expect(dimVal(runCmd(f2dDoc, 'DIMDIAMETER', [rimPt, placePt]).doc)).toBeCloseTo(0.75, 5);

    // DXF roundtrip (both with XDATA and with curves stripped to test untagged fallback)
    const dxfDoc = parseDxf(writeDxf(doc));
    dxfDoc.settings = doc.settings;
    expect(dimVal(runCmd(dxfDoc, 'DIMDIAMETER', [rimPt, placePt]).doc)).toBeCloseTo(0.75, 5);
    const dxfNoCurves: CadDocument = {
      ...dxfDoc,
      entities: dxfDoc.entities.map((e) => (e.type === 'region' ? { ...e, curves: undefined } : e)),
    };
    expect(dimVal(runCmd(dxfNoCurves, 'DIMDIAMETER', [rimPt, placePt]).doc)).toBeCloseTo(0.75, 4);

    // DWG roundtrip
    const { doc: dwgDoc } = await parseDwg(writeDwgR2000(doc), 'imperial_plate.dwg');
    dwgDoc.settings = doc.settings;
    expect(dimVal(runCmd(dwgDoc, 'DIMDIAMETER', [rimPt, placePt]).doc)).toBeCloseTo(0.75, 4);
    expect(dimVal(runCmd(dwgDoc, 'DIMRADIUS', [rimPt, placePt]).doc)).toBeCloseTo(0.375, 4);
    const dwgCen = resolveSnap({ x: 3.01, y: 1.99 }, onlyMode(dwgDoc, 'center'), 40);
    expect(dwgCen.kind).toBe('center');
    expect(dwgCen.point.x).toBeCloseTo(3, 4);
    expect(dwgCen.point.y).toBeCloseTo(2, 4);
    const dwgQuad = resolveSnap({ x: 3.38, y: 2.0 }, onlyMode(dwgDoc, 'quadrant'), 40);
    expect(dwgQuad.kind).toBe('quadrant');
    expect(dwgQuad.point.x).toBeCloseTo(3.375, 4);
    const dwgSmart = autoDimensionDocument(dwgDoc, { strategy: 'auto' });
    expect(dwgSmart.overall?.width).toBeCloseTo(6, 4);
    expect(dwgSmart.overall?.height).toBeCloseTo(4, 4);
    expect(dwgSmart.holeGroups).toHaveLength(1);
    expect(dwgSmart.holeGroups[0].diameter).toBeCloseTo(0.75, 4);
  });

  it('Part 8 [in]: Imperial washer Ø3.500 - bore Ø1.250 - 4x Ø0.3125 bolt holes -> DIMDIAMETER, SMARTDIM, SCALE x2', () => {
    const base = makeDoc('in');
    addCircle(base, 'outer', 0, 0, 1.75);
    addCircle(base, 'bore', 0, 0, 0.625);
    addCircle(base, 'b1', 1.25, 0, 0.15625);
    addCircle(base, 'b2', -1.25, 0, 0.15625);
    addCircle(base, 'b3', 0, 1.25, 0.15625);
    addCircle(base, 'b4', 0, -1.25, 0.15625);
    const { doc, region } = runBool('SUBTRACT', base, ['outer', 'bore', 'b1', 'b2', 'b3', 'b4']);

    const withBore = runCmd(doc, 'DIMDIAMETER', [{ x: 0.625, y: 0 }, { x: 2.2, y: 0.8 }]).doc;
    const withBolt = runCmd(withBore, 'DIMDIAMETER', [{ x: 1.25 + 0.15625, y: 0 }, { x: 2.4, y: -0.5 }]).doc;
    expect(dimVal(withBolt, dims(withBolt)[0])).toBeCloseTo(1.25, 5);
    expect(dimVal(withBolt, dims(withBolt)[1])).toBeCloseTo(0.3125, 5);

    const smart = autoDimensionDocument(doc, { strategy: 'auto', selection: new Set([region.id]) });
    expect(smart.holeGroups.map((g) => ({ d: Number(g.diameter.toFixed(4)), c: g.count }))).toEqual([
      { d: 0.3125, c: 4 },
      { d: 1.25, c: 1 },
    ]);

    // SCALE x2 -> bore 1.25 -> 2.50, bolt 0.3125 -> 0.6250
    const scaled = commit(withBolt, {
      ...withBolt,
      entities: withBolt.entities.map((e) => (e.id === region.id ? scaleEntity(e, { x: 0, y: 0 }, 2) : e)),
    });
    expect(dimVal(scaled, dims(scaled)[0])).toBeCloseTo(2.5, 5);
    expect(dimVal(scaled, dims(scaled)[1])).toBeCloseTo(0.625, 5);
  });

  it('Part 9 [in]: Imperial rounded bracket 4x2.5 R=0.500 - hole Ø0.625 -> exact across .f2d, DXF and DWG', async () => {
    const d0 = runCmd(makeDoc('in'), 'RECTANG', ['F', '0.5', { x: 0, y: 0 }, { x: 4, y: 2.5 }]).doc;
    const rectId = d0.entities.find((e) => e.type === 'polyline')!.id;
    const { doc: d1, region: r1 } = runBool('REGION', d0, [rectId]);
    addCircle(d1, 'h', 2, 1.25, 0.3125);
    const { doc } = runBool('SUBTRACT', d1, [r1.id, 'h']);

    const cornerPt = { x: 3.5 + 0.5 * Math.SQRT1_2, y: 2.0 + 0.5 * Math.SQRT1_2 };
    const holePt = { x: 2.3125, y: 1.25 };

    for (const reopened of [
      doc,
      deserializeProject(serializeProject(doc)),
      parseDxf(writeDxf(doc)),
      (await parseDwg(writeDwgR2000(doc), 'bracket_in.dwg')).doc,
    ]) {
      reopened.settings = doc.settings;
      expect(dimVal(runCmd(reopened, 'DIMRADIUS', [cornerPt, { x: 4.5, y: 3 }]).doc)).toBeCloseTo(0.5, 4);
      expect(dimVal(runCmd(reopened, 'DIMDIAMETER', [holePt, { x: 3, y: 1.8 }]).doc)).toBeCloseTo(0.625, 4);
    }
  });

  it('Part 10 [in]: Imperial UNION lug (rect 2x1 + R=0.500) minus pin Ø0.500 -> outer R=0.500 & pin Ø=0.500', () => {
    const base = makeDoc('in');
    addRect(base, 'arm', 0, 0, 2, 1);
    addCircle(base, 'end', 2, 0.5, 0.5);
    const { doc: d1, region: lug } = runBool('UNION', base, ['arm', 'end']);
    addCircle(d1, 'pin', 2, 0.5, 0.25);
    const { doc } = runBool('SUBTRACT', d1, [lug.id, 'pin']);

    expect(dimVal(runCmd(doc, 'DIMRADIUS', [{ x: 2.5, y: 0.5 }, { x: 3.1, y: 0.8 }]).doc)).toBeCloseTo(0.5, 5);
    expect(dimVal(runCmd(doc, 'DIMDIAMETER', [{ x: 2.25, y: 0.5 }, { x: 3.0, y: 0.2 }]).doc)).toBeCloseTo(0.5, 5);
  });
});

describe('Associativity under MOVE, ROTATE, SCALE, STRETCH, reopen and hole removal (region-maal-straek rules)', () => {
  it('follows MOVE, ROTATE, SCALE, intact STRETCH and .f2d reopen; detaches cleanly on partial STRETCH or hole removal', () => {
    const base = makeDoc('mm');
    addRect(base, 'plate', 0, 0, 160, 100);
    addCircle(base, 'h1', 40, 50, 12);
    addCircle(base, 'h2', 120, 50, 10);
    const { doc: dSub, region } = runBool('SUBTRACT', base, ['plate', 'h1', 'h2']);

    let doc = runCmd(dSub, 'DIMDIAMETER', [{ x: 52, y: 50 }, { x: 65, y: 75 }]).doc;
    doc = runCmd(doc, 'DIMRADIUS', [{ x: 130, y: 50 }, { x: 145, y: 75 }]).doc;
    const [d1, d2] = dims(doc);
    expect(dimVal(doc, d1)).toBeCloseTo(24, 5);
    expect(dimVal(doc, d2)).toBeCloseTo(10, 5);

    // MOVE (+30, -20)
    const moved = commit(doc, {
      ...doc,
      entities: doc.entities.map((e) => (e.id === region.id ? translateEntity(e, 30, -20) : e)),
    });
    expect(dims(moved)[0].p1.x).toBeCloseTo(70, 5);
    expect(dims(moved)[0].p1.y).toBeCloseTo(30, 5);
    expect(dimVal(moved, dims(moved)[0])).toBeCloseTo(24, 5);
    expect(dims(moved)[1].p1.x).toBeCloseTo(150, 5);
    expect(dimVal(moved, dims(moved)[1])).toBeCloseTo(10, 5);

    // ROTATE +90° about (0, 0)
    const rotated = commit(doc, {
      ...doc,
      entities: doc.entities.map((e) => (e.id === region.id ? rotateEntity(e, { x: 0, y: 0 }, Math.PI / 2) : e)),
    });
    expect(dims(rotated)[0].p1.x).toBeCloseTo(-50, 5);
    expect(dims(rotated)[0].p1.y).toBeCloseTo(40, 5);
    expect(dimVal(rotated, dims(rotated)[0])).toBeCloseTo(24, 5);
    expect(dims(rotated)[1].p1.x).toBeCloseTo(-50, 5);
    expect(dims(rotated)[1].p1.y).toBeCloseTo(120, 5);
    expect(dimVal(rotated, dims(rotated)[1])).toBeCloseTo(10, 5);

    // SCALE x1.5 about (0, 0)
    const scaled = commit(doc, {
      ...doc,
      entities: doc.entities.map((e) => (e.id === region.id ? scaleEntity(e, { x: 0, y: 0 }, 1.5) : e)),
    });
    expect(dims(scaled)[0].p1.x).toBeCloseTo(60, 5);
    expect(dims(scaled)[0].p1.y).toBeCloseTo(75, 5);
    expect(dimVal(scaled, dims(scaled)[0])).toBeCloseTo(36, 5);
    expect(dimVal(scaled, dims(scaled)[1])).toBeCloseTo(15, 5);

    // MIRROR across y = 50
    const mirrored = commit(doc, {
      ...doc,
      entities: doc.entities.map((e) => (e.id === region.id ? mirrorEntity(e, { x: 0, y: 50 }, { x: 160, y: 50 }) : e)),
    });
    expect(dimVal(mirrored, dims(mirrored)[0])).toBeCloseTo(24, 5);
    expect(dimVal(mirrored, dims(mirrored)[1])).toBeCloseTo(10, 5);

    // Intact STRETCH covering h2 completely (x >= 100) by (+25, 0): h2 follows, h1 stays linked!
    const stretchedIntact = commit(doc, {
      ...doc,
      entities: doc.entities.map((e) =>
        e.id === region.id ? stretchEntity(e, { minX: 100, minY: -5, maxX: 170, maxY: 110 }, { x: 25, y: 0 }) : e,
      ),
    });
    expect(dims(stretchedIntact)[0].p1.x).toBeCloseTo(40, 5);
    expect(dims(stretchedIntact)[1].p1.x).toBeCloseTo(145, 5);
    expect(dimVal(stretchedIntact, dims(stretchedIntact)[1])).toBeCloseTo(10, 5);

    // Partial STRETCH deforming h2 (box starts at x=120 through middle of h2):
    // h2 dim detaches ONCE and keeps exact value R10 & place; h1 stays linked!
    const detached: string[] = [];
    const deformed = commit(
      doc,
      {
        ...doc,
        entities: doc.entities.map((e) =>
          e.id === region.id ? stretchEntity(e, { minX: 120, minY: -5, maxX: 170, maxY: 110 }, { x: 20, y: 0 }) : e,
        ),
      },
      (d) => detached.push(d.id),
    );
    expect(detached).toEqual([d2.id]);
    const [afterH1, afterH2] = dims(deformed);
    expect(afterH1.assocRef1?.entityId).toBe(region.id);
    expect(afterH2.assocRef1).toBeUndefined();
    expect(afterH2.assocRef2).toBeUndefined();
    expect(dimVal(deformed, afterH2)).toBeCloseTo(10, 5);
    expect(afterH2.p1).toEqual(d2.p1);
    expect(computeDimensionGeometry(afterH2, deformed).label).toBe('R10.00');

    // Follow-up MOVE moves h1, leaves detached h2 in place, and does NOT fire onDetach again
    const detached2: string[] = [];
    const movedAfterDeform = commit(
      deformed,
      {
        ...deformed,
        entities: deformed.entities.map((e) => (e.id === region.id ? translateEntity(e, 10, 10) : e)),
      },
      (d) => detached2.push(d.id),
    );
    expect(detached2).toEqual([]);
    expect(dims(movedAfterDeform)[0].p1.x).toBeCloseTo(50, 5);
    expect(dims(movedAfterDeform)[1].p1).toEqual(d2.p1);

    // Reopen .f2d twice -> still associative and follows MOVE
    const rt = deserializeProject(serializeProject(deserializeProject(serializeProject(doc))));
    const rtReg = rt.entities.find((e): e is RegionEntity => e.type === 'region')!;
    const rtMoved = commit(rt, {
      ...rt,
      entities: rt.entities.map((e) => (e.id === rtReg.id ? translateEntity(e, 40, 0) : e)),
    });
    expect(dims(rtMoved)[0].p1.x).toBeCloseTo(80, 5);
    expect(dimVal(rtMoved, dims(rtMoved)[0])).toBeCloseTo(24, 5);

    // Erased region -> same behavior as deleted circle: dimension stays in place with its value
    const erased = commit(doc, {
      ...doc,
      entities: doc.entities.filter((e) => e.id !== region.id),
    });
    expect(dimVal(erased, dims(erased)[0])).toBeCloseTo(24, 5);
    expect(computeDimensionGeometry(dims(erased)[0], erased).label).toBe('Ø24.00');
  });
});

describe('Clear, actionable error guidance when a spot cannot be measured (Req 4)', () => {
  beforeAll(async () => {
    await loadAppLanguage('da');
  });

  it('explains WHY and WHAT TO DO on straight region edges, region interior, and non-circular curves (EN + DA)', () => {
    const base = makeDoc('mm');
    addRect(base, 'plate', 0, 0, 120, 80);
    addCircle(base, 'hole', 60, 40, 15);
    const { doc } = runBool('SUBTRACT', base, ['plate', 'hole']);

    // 1. Straight edge of region (bottom edge at y=0, x=60)
    const straightRes = runCmd(doc, 'DIMDIAMETER', [{ x: 60, y: 0 }]);
    expect(dims(straightRes.doc)).toHaveLength(0);
    expect(straightRes.res?.nextState?.step).toBe(0);
    expect(straightRes.logs[0]).toMatch(/region edge is straight/i);
    expect(straightRes.logs[0]).toMatch(/DIMLINEAR/i);
    expect(commandHistoryLine(straightRes.logs[0], 'da')).not.toBe(straightRes.logs[0]);

    // 2. Interior of region away from edges (20, 20)
    const interiorRes = runCmd(doc, 'DIMRADIUS', [{ x: 20, y: 20 }]);
    expect(dims(interiorRes.doc)).toHaveLength(0);
    expect(interiorRes.res?.nextState?.step).toBe(0);
    expect(interiorRes.logs[0]).toMatch(/inside the region/i);
    expect(interiorRes.logs[0]).toMatch(/rim|round hole|curved/i);
    expect(commandHistoryLine(interiorRes.logs[0], 'da')).not.toBe(interiorRes.logs[0]);

    // 3. Non-circular ellipse region
    const elDoc = makeDoc('mm');
    const el: EllipseEntity = {
      ...makeBaseProps(elDoc),
      id: 'el1',
      type: 'ellipse',
      center: { x: 50, y: 50 },
      rx: 30,
      ry: 15,
      rotation: 0,
    };
    elDoc.entities.push(el);
    const { doc: elRegDoc } = runBool('REGION', elDoc, ['el1']);
    const elRes = runCmd(elRegDoc, 'DIMDIAMETER', [{ x: 80, y: 50 }]);
    expect(dims(elRes.doc)).toHaveLength(0);
    expect(elRes.res?.nextState?.step).toBe(0);
    expect(elRes.logs[0]).toMatch(/not circular/i);
    expect(elRes.logs[0]).toMatch(/DIMLINEAR/i);
    expect(commandHistoryLine(elRes.logs[0], 'da')).not.toBe(elRes.logs[0]);
  });
});
