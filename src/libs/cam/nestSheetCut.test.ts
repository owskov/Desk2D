import { describe, expect, it } from 'vitest';
import { CadDocument, CadEntity, createBlankDocument, createId, makeBaseProps, translateEntity } from '@core/index';
import { pt } from '@geom/index';
import { writeDxf } from '@dxf/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { generateWoodworkingCutList } from '@niche/nicheOps';
import { tryHandleCamCommandInput, tryStartCamCommand } from '../../engine/camCommands';
import { handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { nestSheetsOnlyDoc } from './nestExport';
import { nestParts2D, buildSheetLocalExportDocument, type NestOptions } from './nestingEngine';
import { resolveNestRemnant } from './nestRemnant';
import { applyKerfToolpathPlan, checkNestGap, exportDocumentToGcode, getContourDepths, planKerfToolpaths, simulateGcodeToolpath } from './camOps';
import { cutExtent, extentOnSheet, nestSheetNumbers, sheetLocalCutDoc, splitCutByNestSheet } from './nestSheetCut';
import { inspectNestExport } from './nestExport';
import { nestSheetsZipName, nestSheetSuffix } from './nestSheetFiles';

// cam-plader-nulpunkt-01 (finder K2): CNC / CAM files of a nest, one per sheet, zeroed at the sheet's lower-left corner.
// Plate A 200×100 with a Ø20 hole and an 80×20 slot, disc B Ø80 with a Ø20 hole; 3 + 3 on 300×250 (spacing/margin 5)
// gives sheet 1 = 2 A + 2 B (10 contours) and sheet 2 = 1 A + 1 B (5 contours).

function fixture(units: CadDocument['settings']['units'] = 'mm', k = 1) {
  const doc = createBlankDocument('K2 plates', units);
  const base = () => makeBaseProps(doc);
  const plate = { ...base(), id: createId(), type: 'polyline', closed: true, vertices: [pt(0, 0), pt(200 * k, 0), pt(200 * k, 100 * k), pt(0, 100 * k)] } as CadEntity;
  const hole = { ...base(), id: createId(), type: 'circle', center: pt(40 * k, 50 * k), radius: 10 * k } as CadEntity;
  const slot = {
    ...base(), id: createId(), type: 'polyline', closed: true,
    vertices: [{ x: 90 * k, y: 40 * k, bulge: 0 }, { x: 150 * k, y: 40 * k, bulge: 1 }, { x: 150 * k, y: 60 * k, bulge: 0 }, { x: 90 * k, y: 60 * k, bulge: 1 }],
  } as CadEntity;
  const disc = { ...base(), id: createId(), type: 'circle', center: pt(400 * k, 50 * k), radius: 40 * k } as CadEntity;
  const discHole = { ...base(), id: createId(), type: 'circle', center: pt(400 * k, 50 * k), radius: 10 * k } as CadEntity;
  doc.entities.push(plate, hole, slot, disc, discHole);
  return { doc, plate, disc, ids: [plate.id, hole.id, slot.id, disc.id, discHole.id] };
}

const OPTS: NestOptions = { sheetWidth: 300, sheetHeight: 250, spacing: 5, sheetMargin: 5, timeBudgetMs: 1500 };

function nested(extra: Partial<NestOptions> = {}, units: CadDocument['settings']['units'] = 'mm', k = 1) {
  const f = fixture(units, k);
  const res = nestParts2D(f.doc, f.ids, {
    ...OPTS,
    sheetWidth: 300 * k, sheetHeight: 250 * k, spacing: 5 * k, sheetMargin: 5 * k,
    quantities: { [f.plate.id]: 3, [f.disc.id]: 3 },
    origin: { x: 495 * k, y: 0 },
    ...extra,
  });
  return { ...f, res, nd: res.doc };
}

/** Cut ids as CNC / CAM Studio sends them: the closed outlines of the packed copies. */
function packedCutIds(doc: CadDocument): string[] {
  const depths = getContourDepths(doc);
  return doc.entities.filter((e) => e.nestCopy?.role === 'part' && depths.has(e.id)).map((e) => e.id);
}

/** Independent G-code reader: number of toolpaths (plunge at a new XY), cut extent incl. arc extremes, path labels. */
function readGcode(text: string) {
  let x = 0, y = 0, z = 0, mode = 'G0';
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let paths = 0;
  let last = '';
  const labels: string[] = [];
  const add = (px: number, py: number) => {
    minX = Math.min(minX, px); maxX = Math.max(maxX, px); minY = Math.min(minY, py); maxY = Math.max(maxY, py);
  };
  const units = { g20: /^G20\b/m.test(text), g21: /^G21\b/m.test(text) };
  for (const raw of text.split(/\r?\n/)) {
    const label = /(Outer Profile|Inner Cutout)/.exec(raw)?.[1];
    if (label) labels.push(label);
    const line = raw.replace(/\(.*?\)/g, '').replace(/;.*$/, '').trim().toUpperCase();
    if (!line) continue;
    const w: Record<string, number> = {};
    for (const m of line.matchAll(/([A-Z])\s*(-?\d*\.?\d+)/g)) {
      if (m[1] === 'G') {
        const g = Number(m[2]);
        if (g >= 0 && g <= 3) mode = `G${g}`;
      } else w[m[1]] = Number(m[2]);
    }
    const nx = w.X ?? x, ny = w.Y ?? y, nz = w.Z ?? z;
    if (z >= 0 && nz < 0 && mode !== 'G0') {
      const key = `${x.toFixed(3)},${y.toFixed(3)}`;
      if (key !== last) paths++;
      last = key;
    }
    if (Math.min(z, nz) < 0 && mode !== 'G0') {
      add(x, y);
      add(nx, ny);
      if ((mode === 'G2' || mode === 'G3') && (w.I !== undefined || w.J !== undefined)) {
        const cx = x + (w.I ?? 0), cy = y + (w.J ?? 0), r = Math.hypot(x - cx, y - cy);
        const a0 = Math.atan2(y - cy, x - cx), a1 = Math.atan2(ny - cy, nx - cx);
        const ccw = mode === 'G3';
        let sweep = ccw ? a1 - a0 : a0 - a1;
        while (sweep <= 1e-9) sweep += Math.PI * 2;
        for (let q = 0; q < 4; q++) {
          const a = (q * Math.PI) / 2;
          let d = ccw ? a - a0 : a0 - a;
          while (d < 0) d += Math.PI * 2;
          while (d >= Math.PI * 2) d -= Math.PI * 2;
          if (d <= sweep) add(cx + r * Math.cos(a), cy + r * Math.sin(a));
        }
      }
    }
    x = nx; y = ny; z = nz;
  }
  return { paths, units, labels, box: { minX, minY, maxX, maxY } };
}

/** Outer box of the contours in a DXF, read without the Desk2D parser (CIRCLE and LWPOLYLINE vertices). */
function dxfBox(dxf: string) {
  const lines = dxf.split(/\r?\n/).map((l) => l.trim());
  const start = lines.findIndex((l, i) => l === 'ENTITIES' && lines[i - 1] === '2');
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, contours = 0;
  let type = '', xs: number[] = [], ys: number[] = [], r: number | undefined;
  const flush = () => {
    if (type === 'CIRCLE' && r !== undefined) {
      contours++;
      minX = Math.min(minX, xs[0] - r); maxX = Math.max(maxX, xs[0] + r); minY = Math.min(minY, ys[0] - r); maxY = Math.max(maxY, ys[0] + r);
    } else if (type === 'LWPOLYLINE' && xs.length > 2) {
      contours++;
      minX = Math.min(minX, ...xs); maxX = Math.max(maxX, ...xs); minY = Math.min(minY, ...ys); maxY = Math.max(maxY, ...ys);
    }
  };
  for (let i = start + 1; start >= 0 && i + 1 < lines.length; i += 2) {
    const [c, v] = [lines[i], lines[i + 1]];
    if (c === '0') {
      flush();
      if (v === 'ENDSEC') break;
      type = v; xs = []; ys = []; r = undefined;
    } else if (c === '10') xs.push(Number(v));
    else if (c === '20') ys.push(Number(v));
    else if (c === '40' && type === 'CIRCLE') r = Number(v);
  }
  return { contours, box: { minX, minY, maxX, maxY } };
}

const gcodeOf = (doc: CadDocument, sheet: ReturnType<typeof splitCutByNestSheet>['sheets'][number], extra = {}) =>
  exportDocumentToGcode(sheetLocalCutDoc(doc, sheet.ids, sheet.origin), sheet.ids, { cutDepth: 3, depthById: getContourDepths(doc), ...extra });

function expectSameCutsAfterSave(doc: CadDocument) {
  const before = structuredClone(doc);
  const cuts = (d: CadDocument) => splitCutByNestSheet(d, packedCutIds(d)).sheets.map((s) => {
    const local = sheetLocalCutDoc(d, s.ids, s.origin);
    return {
      size: s.size,
      cnc: readGcode(exportDocumentToGcode(local, s.ids, { units: d.settings.units === 'in' ? 'in' : 'mm', cutDepth: 3 }).gcode),
      studio: readGcode(gcodeOf(d, s).gcode),
      laser: dxfBox(writeDxf(local)),
    };
  });
  const saved = deserializeProject(serializeProject(nestSheetsOnlyDoc(doc)));
  expect(cuts(saved)).toEqual(cuts(doc));
  expect(nestSheetsOnlyDoc(saved).entities).toEqual(saved.entities);
  expect(doc).toEqual(before);
  return saved;
}

describe('CNC / CAM after nesting: one file per sheet, zeroed at the sheet corner', () => {
  it('MOVE and COPY of complete sheets keep a separate origin for each, even with no frames', () => {
    for (const drawSheetFrames of [true, false]) {
      let { nd } = nested({ drawSheetFrames });
      for (const cmd of ['MOVE', 'COPY']) {
        const selected = new Set(nd.entities.filter(e => e.nestCopy).map(e => e.id));
        const start = startCommand(cmd, nd, selected).nextState!;
        const base = handleCommandPoint(start, pt(0, 0), nd, 1).nextState!;
        nd = handleCommandPoint(base, pt(0, 500), nd, 1).docPatch!(nd);
      }
      const sheets = splitCutByNestSheet(nd, packedCutIds(nd)).sheets;
      expect(sheets.map(s => s.origin?.y)).toEqual([500, 500, 1000, 1000]);
      for (const s of sheets) expect(readGcode(gcodeOf(nd, s).gcode).box.minY).toBeCloseTo(5, 2);
      expectSameCutsAfterSave(nd);
    }
  });

  it('three sheets at the origin have three outside cuts regardless of containment', () => {
    let d = createBlankDocument('Three', 'mm');
    for (const [i, w] of [180, 110, 60].entries()) {
      const id = createId();
      const x = 500 + i * 300;
      d.entities.push({ ...makeBaseProps(d), type: 'polyline', id, closed: true,
        vertices: [pt(x, 0), pt(x + w, 0), pt(x + w, w), pt(x, w)] });
      d = nestParts2D(d, [id], { ...OPTS, sheetWidth: w + 100, sheetMargin: 10 + i * 10, origin: pt(0, 0) }).doc;
    }
    const ids = packedCutIds(d);
    expect(ids.map(id => getContourDepths(d).get(id))).toEqual([0, 0, 0]);
    expect(generateWoodworkingCutList(d, ids)).toMatchObject({ totalParts: 3, holeCount: 0 });
    expectSameCutsAfterSave(d);
  });

  it('keeps a hole and a part inside it distinct from the surrounding remnant in CAM and CUTLIST', () => {
    const doc = createBlankDocument('Frame', 'mm');
    function square(id: string, x: number, y: number, side: number): CadEntity {
      return { ...makeBaseProps(doc), id, type: 'polyline', closed: true,
        vertices: [pt(x, y), pt(x + side, y), pt(x + side, y + side), pt(x, y + side)] };
    }
    doc.entities = [square('stock', 500, 100, 320), square('frame', 0, 0, 300), square('hole', 40, 40, 220), square('insert', 400, 0, 60)];
    const remnant = resolveNestRemnant(doc, 'stock');
    if (!remnant.ok) throw new Error('remnant');
    const res = nestParts2D(doc, ['frame', 'hole', 'insert'], {
      ...OPTS, sheetContour: remnant.contour, allowPartInHole: true,
    });
    expect(res.placements.some(p => p.nestedInHole)).toBe(true);
    for (const d of [deserializeProject(serializeProject(res.doc)), nestSheetsOnlyDoc(res.doc)]) {
      const ids = packedCutIds(d);
      const depths = getContourDepths(d);
      expect(ids.map(id => depths.get(id)).sort()).toEqual([0, 1, 2]);
      expect(depths.has('stock')).toBe(false);
      expect(generateWoodworkingCutList(d, ids)).toMatchObject({ totalParts: 2, holeCount: 1 });
      expect(planKerfToolpaths(d, ids, 3).result).toMatchObject({ outerCompensated: 2, innerCompensated: 1 });
      const state = tryStartCamCommand('DOGBONE', d, new Set(ids))!.nextState!;
      const relieved = tryHandleCamCommandInput(state, '3', d)!.docPatch!(d);
      expect(relieved.entities.filter(e => e.camDogbone).map(e => depths.get(e.id))).toEqual([1]);
      expect(readGcode(exportDocumentToGcode(d, ids, { cutDepth: 3 }).gcode).labels)
        .toEqual(['Outer Profile', 'Inner Cutout', 'Outer Profile']);
    }
  });

  it('Sheets only separates overlapping sheets of different sizes and saves the new sheet corners', () => {
    const { nd } = nested({ origin: pt(300, -70) });
    const other = nested({ origin: pt(300, -70), sheetWidth: 450, sheetHeight: 500 }).nd;
    const camera = { x: 680, y: 300, zoom: 2 };
    const saved = expectSameCutsAfterSave({
      ...nd, layouts: [], entities: [...nd.entities, ...other.entities], camera,
      namedViews: [{ id: 'large', name: 'Large sheet', camera }],
    });
    const sheets = splitCutByNestSheet(saved, packedCutIds(saved)).sheets;
    expect(sheets[0].origin).toEqual(pt(0, 0));
    expect(sheets[2].origin!.x).toBeGreaterThan(sheets[1].origin!.x + 300);
    expect(sheets[2].size).toEqual({ w: 450, h: 500 });
    expect(saved.camera).toEqual({ x: sheets[2].origin!.x + 380, y: 370, zoom: 2 });
    expect(saved.namedViews[0].camera).toEqual(saved.camera);
  });

  it('facit: 2 sheets → 10 + 5 toolpaths, G21, the cut starts at the 5 mm margin and matches the nesting sheet DXF', () => {
    const { nd, res } = nested();
    expect(res.sheetsUsed).toBe(2);
    const ids = packedCutIds(nd);
    expect(ids).toHaveLength(15);

    // Before: one program on the drawing's coordinates (X 500 and up).
    const whole = readGcode(exportDocumentToGcode(nd, ids, { cutDepth: 3, depthById: getContourDepths(nd) }).gcode);
    expect(whole.paths).toBe(15);
    expect(whole.box.minX).toBeGreaterThan(495);

    const split = splitCutByNestSheet(nd, ids);
    expect(split.rest).toEqual([]);
    expect(split.sheets.map((s) => [s.sheet, s.ids.length])).toEqual([[0, 10], [1, 5]]);
    split.sheets.forEach((s, i) => {
      expect(s.origin).toEqual({ x: res.sheets[i].originX, y: res.sheets[i].originY });
      expect(s.size).toEqual({ w: 300, h: 250 });
      const g = readGcode(gcodeOf(nd, s).gcode);
      expect(g.paths).toBe([10, 5][i]);
      expect(g.units).toEqual({ g20: false, g21: true });
      expect(g.box.minX).toBeCloseTo(5, 2);
      expect(g.box.minY).toBeCloseTo(5, 2);
      expect(g.box.maxX).toBeLessThanOrEqual(295.001);
      expect(g.box.maxY).toBeLessThanOrEqual(245.001);
      // Same place as Nesting Studio's own sheet DXF (one file per sheet, zeroed)
      const own = buildSheetLocalExportDocument(nd, res, i)!;
      const ref = dxfBox(writeDxf(own.exportDoc));
      expect(ref.contours).toBe([10, 5][i]);
      for (const k of ['minX', 'minY', 'maxX', 'maxY'] as const) expect(g.box[k]).toBeCloseTo(ref.box[k], 2);
      // the laser DXF of the studio: same file content area
      const local = sheetLocalCutDoc(nd, s.ids, s.origin);
      const cut = dxfBox(writeDxf(local));
      expect(cut.contours).toBe(ref.contours);
      for (const k of ['minX', 'minY', 'maxX', 'maxY'] as const) expect(cut.box[k]).toBeCloseTo(ref.box[k], 6);
    });
    // The drawing itself is not changed
    expect(nd.entities.filter((e) => ids.includes(e.id)).every((e) => e.nestCopy?.role === 'part')).toBe(true);
  });

  it('names match Nesting Studio: sheet_N and <base>_sheets.zip', () => {
    expect(nestSheetSuffix(0)).toBe('sheet_1');
    expect(nestSheetSuffix('all')).toBe('all_sheets');
    expect(nestSheetsZipName('K2_plates_nested')).toBe('K2_plates_nested_sheets.zip');
    const { nd, res } = nested();
    expect(buildSheetLocalExportDocument(nd, res, 1)!.suffix).toBe('sheet_2');
  });

  it('inches: G20 and inch coordinates from the sheet corner', () => {
    const k = 1 / 25.4;
    const { nd, res } = nested({}, 'in', k);
    expectSameCutsAfterSave(nd);
    expect(res.sheetsUsed).toBe(2);
    const split = splitCutByNestSheet(nd, packedCutIds(nd));
    expect(split.sheets).toHaveLength(2);
    for (const s of split.sheets) {
      const g = readGcode(gcodeOf(nd, s, { units: 'in' }).gcode);
      expect(g.units).toEqual({ g20: true, g21: false });
      // 3-decimal inch output (0.001 in ≈ 0.025 mm)
      expect(Math.abs(g.box.minX - 5 * k)).toBeLessThan(0.002);
      expect(Math.abs(g.box.minY - 5 * k)).toBeLessThan(0.002);
      expect(g.box.maxX).toBeLessThanOrEqual(300 * k);
      expect(g.box.maxY).toBeLessThanOrEqual(250 * k);
    }
  });

  it('kerf toolpaths, tabs, G41 lead-in and inside-before-outside stay on the sheet', () => {
    const { nd } = nested();
    const parts = packedCutIds(nd);
    const plan = planKerfToolpaths(nd, parts, 3);
    const withKerf = applyKerfToolpathPlan(nd, plan);
    const kerfOf = new Map(withKerf.entities.filter((e) => e.camKerf).map((e) => [e.camKerf!.sourceId, e.id]));
    const cut = parts.map((id) => kerfOf.get(id) ?? id);
    expect(cut.every((id) => withKerf.entities.find((e) => e.id === id)?.camKerf)).toBe(true);
    const depthById = new Map<string, number>();
    const depths = getContourDepths(withKerf);
    for (const id of parts) {
      depthById.set(id, depths.get(id) ?? 0);
      depthById.set(kerfOf.get(id)!, depths.get(id) ?? 0);
    }
    const split = splitCutByNestSheet(withKerf, cut);
    expect(split.sheets.map((s) => s.ids.length)).toEqual([10, 5]);
    for (const s of split.sheets) {
      const res = exportDocumentToGcode(sheetLocalCutDoc(withKerf, s.ids, s.origin), s.ids, {
        cutDepth: 6, stepDown: 3, holdingTabs: 2, postProcessor: 'linuxcnc', cutterComp: 'none', depthById,
      });
      const g = readGcode(res.gcode);
      expect(g.paths).toBe(s.ids.length);
      // kerf +1.5 mm outside the outline: from 3.5 mm, never past the sheet edge
      expect(g.box.minX).toBeCloseTo(3.5, 2);
      expect(g.box.minY).toBeCloseTo(3.5, 2);
      expect(extentOnSheet(cutExtent(simulateGcodeToolpath(res.gcode).segments), 300, 250, 0.01)).toBe(true);
      // tabs: the outer profiles lift to the tab height (Z above the cut depth) and go back down
      expect(/Z-4\.5\b/.test(res.gcode)).toBe(true);
      // inner cut-outs of a part come before its outline: the first label is an inner cut-out, the last an outer profile
      expect(g.labels[0]).toBe('Inner Cutout');
      expect(g.labels[g.labels.length - 1]).toBe('Outer Profile');
    }
    // G41 on the outlines (no kerf): the lead-in stays on the sheet too
    const s1 = splitCutByNestSheet(nd, parts).sheets[0];
    const comp = exportDocumentToGcode(sheetLocalCutDoc(nd, s1.ids, s1.origin), s1.ids, {
      cutDepth: 3, postProcessor: 'linuxcnc', cutterComp: 'G41', toolDiameter: 3, depthById: getContourDepths(nd),
    });
    expect(comp.error).toBeUndefined();
    expect(extentOnSheet(cutExtent(simulateGcodeToolpath(comp.gcode).segments), 300, 250, 0.01)).toBe(true);
  });

  it('the corner follows the sheet frame when the sheet is moved; without frames the recorded corner is used', () => {
    const { nd, res } = nested();
    const sheet2 = new Set(nd.entities.filter((e) => e.nestCopy?.sheet === 1).map((e) => e.id));
    expect(nd.entities.filter((e) => e.nestCopy?.role === 'sheet' && e.nestCopy.sheet === 1 && e.type === 'polyline')).toHaveLength(1);
    const moved: CadDocument = { ...nd, entities: nd.entities.map((e) => (sheet2.has(e.id) ? { ...translateEntity(e, 100, 50), id: e.id } : e)) };
    const s = splitCutByNestSheet(moved, packedCutIds(moved)).sheets[1];
    expectSameCutsAfterSave(moved);
    expect(s.origin).toEqual({ x: res.sheets[1].originX + 100, y: res.sheets[1].originY + 50 });
    const g = readGcode(gcodeOf(moved, s).gcode);
    expect(g.box.minX).toBeCloseTo(5, 2);
    expect(g.box.minY).toBeCloseTo(5, 2);

    const noFrames = nested({ drawSheetFrames: false, drawSheetLabels: false });
    expect(noFrames.nd.entities.some((e) => e.nestCopy?.role === 'sheet')).toBe(false);
    const sp = splitCutByNestSheet(noFrames.nd, packedCutIds(noFrames.nd));
    expect(sp.sheets.map((x) => x.origin)).toEqual(noFrames.res.sheets.map((x) => ({ x: x.originX, y: x.originY })));
  });

  it('a part moved off its sheet is caught: the cut extent leaves the sheet', () => {
    const { nd } = nested();
    const disc = nd.entities.find((e) => e.nestCopy?.sheet === 0 && e.type === 'circle' && e.radius === 40)!;
    const moved: CadDocument = { ...nd, entities: nd.entities.map((e) => (e.id === disc.id ? { ...translateEntity(e, 0, 200), id: e.id } : e)) };
    const s = splitCutByNestSheet(moved, packedCutIds(moved)).sheets[0];
    const ext = cutExtent(simulateGcodeToolpath(gcodeOf(moved, s).gcode).segments);
    expect(extentOnSheet(ext, 300, 250, 0.01)).toBe(false);
  });

  it('older nests: no recorded corner → the run frame around the parts; neither → corner unknown', () => {
    const { nd, res } = nested();
    const old: CadDocument = {
      ...nd,
      entities: nd.entities.map((e) => {
        if (!e.nestCopy) return e;
        const { sheetBox: _b, ...tag } = e.nestCopy;
        return { ...e, nestCopy: e.nestCopy.role === 'sheet' ? { ...tag, sheet: undefined } : tag };
      }),
    };
    const split = splitCutByNestSheet(old, packedCutIds(old));
    expect(split.sheets.map((s) => s.origin)).toEqual(res.sheets.map((s) => ({ x: s.originX, y: s.originY })));
    const bare: CadDocument = { ...old, entities: old.entities.filter((e) => e.nestCopy?.role !== 'sheet') };
    expect(splitCutByNestSheet(bare, packedCutIds(bare)).sheets.map((s) => s.origin)).toEqual([null, null]);
  });

  it('remnant: X0 Y0 is the remnant corner, the parts stay on it', () => {
    const doc = createBlankDocument('Remnant');
    const remnant = { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: [pt(100, 100), pt(400, 100), pt(400, 300), pt(100, 300)] } as CadEntity;
    const part = { ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: [pt(600, 0), pt(660, 0), pt(660, 40), pt(600, 40)] } as CadEntity;
    doc.entities.push(remnant, part);
    const r = resolveNestRemnant(doc, remnant.id);
    if (!r.ok) throw new Error('remnant');
    const res = nestParts2D(doc, [part.id], { sheetWidth: 0, sheetHeight: 0, spacing: 4, quantities: { [part.id]: 5 }, sheetContour: r.contour });
    expect(res.placedCount).toBe(5);
    expectSameCutsAfterSave(res.doc);
    const split = splitCutByNestSheet(res.doc, packedCutIds(res.doc));
    expect(split.sheets).toHaveLength(1);
    expect(split.sheets[0].origin).toEqual({ x: 100, y: 100 });
    expect(split.sheets[0].size).toEqual({ w: 300, h: 200 });
    const g = readGcode(gcodeOf(res.doc, split.sheets[0]).gcode);
    expect(g.paths).toBe(5);
    expect(g.box.minX).toBeGreaterThanOrEqual(0);
    expect(g.box.maxX).toBeLessThanOrEqual(300);
    expect(g.box.maxY).toBeLessThanOrEqual(200);
  });

  it('without a nest nothing is split; outlines off the sheets are the rest', () => {
    const f = fixture();
    expect(splitCutByNestSheet(f.doc, f.ids)).toEqual({ sheets: [], rest: f.ids });
    const { nd, plate } = nested();
    const ids = [plate.id, ...packedCutIds(nd)];
    const split = splitCutByNestSheet(nd, ids);
    expect(split.rest).toEqual([plate.id]);
    expect(split.sheets.map((s) => s.ids.length)).toEqual([10, 5]);
    // sheetLocalCutDoc without a corner keeps the drawing's coordinates
    const same = sheetLocalCutDoc(f.doc, f.ids, null);
    expect(same.entities).toEqual(f.doc.entities);
  });

  it('DRAWORDER BACK on a sheet-2 part never swaps sheet numbers, origins, inspectNestExport, checkNestGap, or G-code', () => {
    const { nd, res } = nested();
    const beforeSplit = splitCutByNestSheet(nd, packedCutIds(nd));
    const beforeInfo = inspectNestExport(nd);
    const beforeGcode0 = gcodeOf(nd, beforeSplit.sheets[0]).gcode;
    const beforeGcode1 = gcodeOf(nd, beforeSplit.sheets[1]).gcode;

    // Exact repro of order1.f2d: send one part from sheet 2 (sheet === 1) to the back (index 0).
    const sheet2Idx = nd.entities.findIndex((e) => e.nestCopy?.role === 'part' && e.nestCopy.sheet === 1);
    expect(sheet2Idx).toBeGreaterThan(0);
    const reordered: CadDocument = {
      ...nd,
      entities: [nd.entities[sheet2Idx], ...nd.entities.slice(0, sheet2Idx), ...nd.entities.slice(sheet2Idx + 1)],
    };

    const afterSplit = splitCutByNestSheet(reordered, packedCutIds(reordered));
    expect(afterSplit.sheets.map((s) => [s.sheet, s.ids.length, s.origin])).toEqual([
      [0, 10, { x: res.sheets[0].originX, y: res.sheets[0].originY }],
      [1, 5, { x: res.sheets[1].originX, y: res.sheets[1].originY }],
    ]);
    // Suffixes and Nesting Studio's own sheet export match 1-to-1.
    expect(afterSplit.sheets.map((s) => nestSheetSuffix(s.sheet))).toEqual(['sheet_1', 'sheet_2']);
    expect(buildSheetLocalExportDocument(reordered, res, 0)!.suffix).toBe('sheet_1');
    expect(buildSheetLocalExportDocument(reordered, res, 1)!.suffix).toBe('sheet_2');
    // inspectNestExport uses the exact same numbering and part counts per sheet.
    expect(inspectNestExport(reordered).sheetParts).toEqual(beforeInfo.sheetParts);
    expect(inspectNestExport(reordered).sheetParts).toEqual([
      { sheet: 0, parts: 4 },
      { sheet: 1, parts: 2 },
    ]);
    // Sheet 1 was untouched, so its G-code stays byte-for-byte identical.
    expect(gcodeOf(reordered, afterSplit.sheets[0]).gcode).toBe(beforeGcode0);
    // Sheet 2 still holds the exact same 5 toolpaths on sheet 2's corner.
    expect(readGcode(gcodeOf(reordered, afterSplit.sheets[1]).gcode).paths).toBe(readGcode(beforeGcode1).paths);

    // checkNestGap reports sheet 2 (1-based) even when a sheet-2 part sits at index 0.
    // Spacing in OPTS is 5 mm; asking for need = 10 mm flags both sheets, and scoping to sheet 2 only must report [2].
    const sheet2OnlyIds = afterSplit.sheets[1].ids;
    expect(checkNestGap(reordered, sheet2OnlyIds, 50).sheets).toEqual([2]);
  });

  it('two NEST runs + moved sheet + DRAWORDER + copy + save/reopen keep stable sheet numbering across all consumers', () => {
    const first = nested();
    // Second run with distinct counts (1 plate + 1 disc => 1 sheet of 5 contours, placed further right).
    const secondRes = nestParts2D(first.nd, first.ids, {
      ...OPTS,
      quantities: { [first.plate.id]: 1, [first.disc.id]: 1 },
      origin: { x: 1400, y: 0 },
    });
    const combined = secondRes.doc;
    const beforeSplit = splitCutByNestSheet(combined, packedCutIds(combined));
    const beforeInfo = inspectNestExport(combined);
    expect(beforeSplit.sheets.map((s) => [s.sheet, s.ids.length])).toEqual([
      [0, 10],
      [1, 5],
      [2, 5],
    ]);
    expect(beforeInfo.sheetParts).toEqual([
      { sheet: 0, parts: 4 },
      { sheet: 1, parts: 2 },
      { sheet: 2, parts: 2 },
    ]);

    const run1 = first.nd.entities.find((e) => e.nestCopy?.role === 'part')!.nestCopy!.run;
    const run2 = secondRes.addedEntities.find((e) => e.nestCopy?.role === 'part')!.nestCopy!.run;
    expect(run1).not.toBe(run2);

    // 1) Move sheet 1 of run 1 far past run 2 (to x + 5000, y + 300).
    const run1Sheet0Ids = new Set(
      combined.entities.filter((e) => e.nestCopy?.run === run1 && e.nestCopy?.sheet === 0).map((e) => e.id),
    );
    let mutated: CadDocument = {
      ...combined,
      entities: combined.entities.map((e) => (run1Sheet0Ids.has(e.id) ? { ...translateEntity(e, 5000, 300), id: e.id } : e)),
    };
    // 2) Send a part from run 2 (sheet 3 overall) and a part from run 1 sheet 2 to the very back (DRAWORDER BACK).
    const r2PartIdx = mutated.entities.findIndex((e) => e.nestCopy?.run === run2 && e.nestCopy?.role === 'part');
    mutated = {
      ...mutated,
      entities: [mutated.entities[r2PartIdx], ...mutated.entities.slice(0, r2PartIdx), ...mutated.entities.slice(r2PartIdx + 1)],
    };
    const r1s1PartIdx = mutated.entities.findIndex((e) => e.nestCopy?.run === run1 && e.nestCopy?.sheet === 1 && e.nestCopy?.role === 'part');
    mutated = {
      ...mutated,
      entities: [mutated.entities[r1s1PartIdx], ...mutated.entities.slice(0, r1s1PartIdx), ...mutated.entities.slice(r1s1PartIdx + 1)],
    };
    // 3) Save & reopen (.f2d JSON round-trip).
    const reopened = JSON.parse(JSON.stringify(mutated)) as CadDocument;

    const afterSplit = splitCutByNestSheet(reopened, packedCutIds(reopened));
    expect(afterSplit.sheets.map((s) => [s.sheet, s.ids.length])).toEqual([
      [0, 10],
      [1, 5],
      [2, 5],
    ]);
    expect(afterSplit.sheets[0].origin).toEqual({
      x: first.res.sheets[0].originX + 5000,
      y: first.res.sheets[0].originY + 300,
    });
    expect(afterSplit.sheets[1].origin).toEqual({ x: first.res.sheets[1].originX, y: first.res.sheets[1].originY });
    expect(afterSplit.sheets[2].origin).toEqual({ x: secondRes.sheets[0].originX, y: secondRes.sheets[0].originY });
    expect(inspectNestExport(reopened).sheetParts).toEqual(beforeInfo.sheetParts);
    // Run 2's sheet is still sheet 3 (1-based) in checkNestGap.
    expect(checkNestGap(reopened, afterSplit.sheets[2].ids, 50).sheets).toEqual([3]);

    // Base-36 counter rollover within the same millisecond ("z" = 35 before "10" = 36).
    const synthetic = createBlankDocument('Rollover');
    const b = makeBaseProps(synthetic);
    synthetic.entities = [
      { ...b, id: 'p2', type: 'circle', center: pt(10, 10), radius: 5, nestCopy: { run: 'e_my3mt2d6_10', role: 'part', sheet: 0 } },
      { ...b, id: 'p1b', type: 'circle', center: pt(20, 10), radius: 5, nestCopy: { run: 'e_my3mt2d6_z', role: 'part', sheet: 1 } },
      { ...b, id: 'p1a', type: 'circle', center: pt(30, 10), radius: 5, nestCopy: { run: 'e_my3mt2d6_z', role: 'part', sheet: 0 } },
    ];
    expect([...nestSheetNumbers(synthetic).entries()]).toEqual([
      ['e_my3mt2d6_z:0', 0],
      ['e_my3mt2d6_z:1', 1],
      ['e_my3mt2d6_10:0', 2],
    ]);
  });
});
