/**
 * gns-maal-tekst-02: dimensions, text, tables and hatching checked against a list of expected values written before
 * the code was read. The first block keeps that list as a regression test; the others are the results that differed.
 */
import { describe, expect, it } from 'vitest';
import {
  applyPreflightFix,
  computeDimensionGeometry,
  computeDimensionTextPos,
  createBlankDocument,
  entityBBox,
  getEntityMetrics,
  getPreExportCheck,
  makeBaseProps,
  resolveDimStyle,
  type CadDocument,
  type CadEntity,
  type DimensionEntity,
} from '@core/index';
import { handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState } from './commandRunner';
import { tableLayerFor } from './annotatePlacement';
import { buildWorksheetAt } from './annotateDataFlows';
import { gapMarksStale, withoutGapMarks } from './hatchGapMarks';
import { computeQuickMeasure } from '@core/analysisOps';

type Step = string | { x: number; y: number };

/** Run a command like a user: typed input ('' = Enter) or a click at a point. */
function run(doc: CadDocument, cmd: string, steps: Step[]): CadDocument {
  let state: ActiveCommandState | null = startCommand(cmd, doc, new Set()).nextState ?? null;
  for (const s of steps) {
    if (!state) throw new Error(`${cmd} ended before ${JSON.stringify(s)}`);
    const r = typeof s === 'string' ? handleCommandInput(state, s, doc, null, 0) : handleCommandPoint(state, s, doc, 1);
    if (r.docPatch) doc = r.docPatch(doc);
    state = r.nextState ?? null;
  }
  return doc;
}

const labels = (doc: CadDocument) =>
  doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension').map((d) => computeDimensionGeometry(d, doc).label);

const withEntity = (doc: CadDocument, e: Record<string, unknown>): CadDocument =>
  ({ ...doc, entities: [...doc.entities, { ...makeBaseProps(doc), id: `e${doc.entities.length}`, ...e } as CadEntity] });

const withStyle = (doc: CadDocument, patch: Record<string, number>): CadDocument =>
  ({ ...doc, dimStyle: { ...doc.dimStyle, ...patch }, dimStyles: (doc.dimStyles ?? []).map((s) => ({ ...s, ...patch })) });

describe('facit: every dimension type shows the expected number', () => {
  const blank = createBlankDocument('Facit', 'mm');

  it.each([
    ['M1 linear, horizontal', 'DIMLINEAR', ['0,0', '30,40', '15,-10'], ['30.00']],
    ['M2 linear, vertical', 'DIMLINEAR', ['0,0', '30,40', '-10,20'], ['40.00']],
    ['M3 aligned', 'DIMALIGNED', ['0,0', '30,40', '0,10'], ['50.00']],
    ['M8 ordinate X', 'DIMORDINATE', ['120,45', '120,80'], ['X=120.00']],
    ['M8 ordinate Y', 'DIMORDINATE', ['120,45', '160,45'], ['Y=45.00']],
  ])('%s', (_what, cmd, steps, expected) => {
    expect(labels(run(blank, cmd, steps))).toEqual(expected);
  });

  it('M4/M5 angular: 45°, 120° and the 240° side', () => {
    const v45 = withEntity(withEntity(blank, { type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } }), { type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 100 } });
    expect(labels(run(v45, 'DIMANGULAR', ['0,0', '100,0', '100,100', '60,20']))).toEqual(['45.00°']);
    expect(labels(run(blank, 'DIMANGULAR', ['0,0', '100,0', '-50,86.6025403784', '10,30']))).toEqual(['120.00°']);
    expect(labels(run(blank, 'DIMANGULAR', ['0,0', '100,0', '-50,86.6025403784', '10,-30']))).toEqual(['240.00°']);
  });

  it('M6/M7/M9 radius, diameter and arc length on picked curves', () => {
    const circle = withEntity(blank, { type: 'circle', center: { x: 0, y: 0 }, radius: 25 });
    expect(labels(run(circle, 'DIMRADIUS', [{ x: 25, y: 0 }, { x: 40, y: 10 }]))).toEqual(['R25.00']);
    expect(labels(run(circle, 'DIMDIAMETER', [{ x: 25, y: 0 }, { x: 40, y: 10 }]))).toEqual(['Ø50.00']);
    const arc = withEntity(blank, { type: 'arc', center: { x: 0, y: 0 }, radius: 50, startAngle: 0, endAngle: Math.PI / 2 });
    expect(labels(run(arc, 'DIMARC', [{ x: 35.3553, y: 35.3553 }, { x: 45, y: 45 }]))).toEqual(['⌒78.54']);
  });

  it('M10/M11 continue and baseline from 0→40 to 100', () => {
    const first = run(blank, 'DIMLINEAR', ['0,0', '40,0', '20,-10']);
    expect(labels(run(first, 'DIMCONTINUE', ['100,0', '']))).toEqual(['40.00', '60.00']);
    expect(labels(run(first, 'DIMBASELINE', ['100,0', '']))).toEqual(['40.00', '100.00']);
  });

  it('M12/M13 rounding, round-off and linear factor', () => {
    const at = (doc: CadDocument, len: number) => labels(run(doc, 'DIMLINEAR', ['0,0', `${len},0`, '5,-10']))[0];
    expect(at(blank, 12.346)).toBe('12.35');
    expect(at(blank, 12.344)).toBe('12.34');
    expect(at(withStyle(blank, { precision: 0 }), 99.5)).toBe('100');
    expect(at(withStyle(blank, { roundOff: 0.5 }), 12.3)).toBe('12.50');
    expect(at(withStyle(blank, { linearFactor: 0.5 }), 100)).toBe('50.00');
  });
});

describe('a new table goes on the current layer (gns-maal-tekst-02 a)', () => {
  const layered = (current: string, patch: Record<string, boolean> = {}) => {
    const doc = createBlankDocument('T', 'mm');
    doc.layers.push({ ...doc.layers[0], name: 'L1', ...patch });
    doc.currentLayer = current;
    return doc;
  };

  it('TABLE, DATALINK and WORKSHEET use the current layer, not TEXT', () => {
    const doc = layered('L1');
    expect(doc.layers.some((l) => l.name === 'TEXT')).toBe(true);
    expect(tableLayerFor(doc)).toBe('L1');
    const ws = startCommand('WORKSHEET', doc, new Set()).nextState!;
    expect(buildWorksheetAt(ws, doc, { x: 0, y: 0 }).layer).toBe('L1');
  });

  it('on layer 0, or a current layer that is locked, frozen or off, it goes where the drawing keeps its text', () => {
    expect(tableLayerFor(layered('0'))).toBe('TEXT');
    for (const patch of [{ locked: true }, { frozen: true }, { visible: false }] as Record<string, boolean>[]) {
      expect(tableLayerFor(layered('L1', patch))).toBe('TEXT');
    }
  });
});

describe('the gap marks of a failed HATCH click go with the command and the drawing (gns-maal-tekst-02 b)', () => {
  const gapFor = { command: 'HATCH', tabId: 'tab-1' };

  it('stay while HATCH runs in that drawing, and go after Esc or in another drawing', () => {
    expect(gapMarksStale(gapFor, 'HATCH', 'tab-1')).toBe(false);
    expect(gapMarksStale(gapFor, undefined, 'tab-1')).toBe(true);
    expect(gapMarksStale(gapFor, 'LINE', 'tab-1')).toBe(true);
    expect(gapMarksStale(gapFor, 'HATCH', 'tab-2')).toBe(true);
    expect(gapMarksStale(undefined, undefined, 'tab-1')).toBe(false);
  });

  it('removes only the gap marks; other marks and a running flash stay', () => {
    const flash = { startedAt: 0, durationMs: 1 };
    expect(withoutGapMarks({ gapFor, markers: [{ kind: 'gap', point: { x: 0, y: 0 } }], activeIndex: 0 })).toBeNull();
    expect(withoutGapMarks({ gapFor, markers: [{ kind: 'gap', point: { x: 0, y: 0 } }], flash })).toEqual({ flash });
    const other = { markers: [{ kind: 'issue' as const, point: { x: 0, y: 0 } }] };
    expect(withoutGapMarks(other)).toBe(other);
  });
});

describe('Space them out keeps dimension texts clear of every text and the title block (gns-maal-tekst-02 c)', () => {
  type Box = { minX: number; minY: number; maxX: number; maxY: number };
  /** The box of a dimension text where it is drawn (the same estimate the spacing uses). */
  const labelBox = (d: DimensionEntity, doc: CadDocument): Box => {
    const g = computeDimensionGeometry(d, doc);
    const th = resolveDimStyle(d, doc).textHeight * (d.dimScale ?? 1);
    const c = computeDimensionTextPos(g, th);
    const w = th * Math.max(3.5, Math.max(3, g.label.length) * 0.72);
    return { minX: c.x - w / 2, maxX: c.x + w / 2, minY: c.y - th * 0.7, maxY: c.y + th * 0.7 };
  };
  const overlaps = (a: Box, b: Box) => a.maxX > b.minX && a.minX < b.maxX && a.maxY > b.minY && a.minY < b.maxY;
  const dim = (doc: CadDocument, id: string, x2: number, ty: number) =>
    ({ ...makeBaseProps(doc), id, layer: 'DIMENSIONS', type: 'dimension', dimType: 'linear', linearDir: 'horizontal',
      p1: { x: 0, y: 0 }, p2: { x: x2, y: 0 }, textPos: { x: x2 / 2, y: ty } }) as CadEntity;

  /** Two dimensions under a part with their texts on top of each other, and a note where the first move goes. */
  function sheet(): CadDocument {
    const doc = createBlankDocument('Sheet', 'mm');
    doc.entities = [
      { ...makeBaseProps(doc), id: 'part', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } } as CadEntity,
      dim(doc, 'short', 90, -20),
      dim(doc, 'long', 100, -20),
      { ...makeBaseProps(doc), id: 'note', layer: 'TEXT', type: 'text', position: { x: 20, y: -48 }, text: 'SECTION A-A 1:20', height: 10, rotation: 0, align: 'left' } as CadEntity,
    ];
    return doc;
  }
  const dimsOf = (doc: CadDocument) => doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
  const textBoxes = (doc: CadDocument) => doc.entities.filter((e) => e.type === 'text' || e.type === 'insert').map((e) => entityBBox(e, doc));

  it('never moves a dimension text onto a note, and reports clear only when it is clear', () => {
    const doc = sheet();
    const before = getPreExportCheck(doc).find((c) => c.key === 'dimOverlap')!;
    expect(before.count).toBeGreaterThan(0);
    expect(before.fix).toBe('spaceDims');
    const res = applyPreflightFix(doc, 'spaceDims');
    expect(res.changed).toBe(1);
    for (const d of dimsOf(res.doc)) {
      for (const t of textBoxes(res.doc)) expect(overlaps(labelBox(d, res.doc), t), `${d.id} on the note`).toBe(false);
    }
    expect(labels(res.doc)).toEqual(labels(doc));
    expect(getPreExportCheck(res.doc).find((c) => c.key === 'dimOverlap')!.count).toBe(0);
  });

  it('a single dimension text on a note is reported and moved clear', () => {
    const doc = createBlankDocument('One', 'mm');
    doc.entities = [
      dim(doc, 'only', 100, -20),
      { ...makeBaseProps(doc), id: 'note', layer: 'TEXT', type: 'text', position: { x: 30, y: -25 }, text: 'NOTE', height: 10, rotation: 0, align: 'left' } as CadEntity,
    ];
    expect(getPreExportCheck(doc).find((c) => c.key === 'dimOverlap')!.count).toBe(1);
    const res = applyPreflightFix(doc, 'spaceDims');
    expect(res.changed).toBe(1);
    expect(overlaps(labelBox(dimsOf(res.doc)[0], res.doc), textBoxes(res.doc)[0])).toBe(false);
    expect(getPreExportCheck(res.doc).find((c) => c.key === 'dimOverlap')!.count).toBe(0);
  });

  it('keeps out of a title block inserted below the part, also its empty cells', () => {
    const doc = sheet();
    doc.entities = doc.entities.filter((e) => e.id !== 'note');
    const tb = makeBaseProps(doc);
    doc.blocks.TB = {
      name: 'TB', basePoint: { x: 0, y: 0 },
      entities: [
        { ...tb, id: 'f', type: 'polyline', vertices: [{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 30 }, { x: 0, y: 30 }], closed: true },
        { ...tb, id: 't', type: 'text', position: { x: 5, y: 20 }, text: 'TITLE', height: 5, rotation: 0, align: 'left' },
      ] as CadEntity[],
    };
    doc.entities.push({ ...tb, id: 'tb', type: 'insert', blockName: 'TB', position: { x: -10, y: -75 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity);
    const res = applyPreflightFix(doc, 'spaceDims');
    const block = entityBBox(res.doc.entities.find((e) => e.id === 'tb')!, res.doc);
    for (const d of dimsOf(res.doc)) expect(overlaps(labelBox(d, res.doc), block), `${d.id} in the title block`).toBe(false);
  });

  it('a frame drawn as one block around the part does not stop the spacing', () => {
    const doc = sheet();
    doc.entities = doc.entities.filter((e) => e.id !== 'note');
    const b = makeBaseProps(doc);
    doc.blocks.FRAME = {
      name: 'FRAME', basePoint: { x: 0, y: 0 },
      entities: [{ ...b, id: 'r', type: 'polyline', vertices: [{ x: -200, y: -200 }, { x: 300, y: -200 }, { x: 300, y: 200 }, { x: -200, y: 200 }], closed: true }] as CadEntity[],
    };
    doc.entities.push({ ...b, id: 'frame', type: 'insert', blockName: 'FRAME', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity);
    const res = applyPreflightFix(doc, 'spaceDims');
    expect(res.changed).toBe(1);
    expect(getPreExportCheck(res.doc).find((c) => c.key === 'dimOverlap')!.count).toBe(0);
  });
});

describe('a closed polyline of two vertices (a line and an arc) is one outline (gns-maal-tekst-02 d)', () => {
  // PLINE: a straight side and a half circle, then Close. Facit: π·50²/2 = 3926.99.
  const facit = (Math.PI * 50 * 50) / 2;
  const dShape = () => {
    const doc = createBlankDocument('D', 'mm');
    doc.entities = [{ ...makeBaseProps(doc), id: 'D', type: 'polyline', vertices: [{ x: 0, y: 0 }, { x: 100, y: 0, bulge: 1 }], closed: true } as CadEntity];
    return doc;
  };

  it('HATCH inside gives the exact area and stays associative with the polyline', () => {
    const doc = dShape();
    const st = startCommand('HATCH', doc, new Set()).nextState!;
    const r = handleCommandPoint(st, { x: 50, y: 10 }, doc, 1);
    const after = r.docPatch!(doc);
    const hatch = after.entities.find((e) => e.type === 'hatch')!;
    expect(getEntityMetrics(hatch, after).area).toBeCloseTo(facit, 6);
    expect(hatch.type === 'hatch' && hatch.associativeIds).toEqual(['D']);
  });

  it('Quick Measure shows the same area as Properties', () => {
    const doc = dShape();
    expect(getEntityMetrics(doc.entities[0], doc).area).toBeCloseTo(facit, 6);
    expect(computeQuickMeasure({ x: 50, y: 10 }, doc).enclosedArea).toBeCloseTo(facit, 6);
  });

  it('two vertices without a bulge are no outline (no hatch in a zero-area loop)', () => {
    const doc = createBlankDocument('Z', 'mm');
    doc.entities = [{ ...makeBaseProps(doc), id: 'Z', type: 'polyline', vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }], closed: true } as CadEntity];
    expect(computeQuickMeasure({ x: 50, y: 0 }, doc).enclosedArea).toBeUndefined();
  });
});

describe('LIST gives the length of a spline and an ellipse, as Properties does (gns-maal-tekst-02 d)', () => {
  const report = (e: Record<string, unknown>) => {
    const doc = createBlankDocument('L', 'mm');
    doc.entities = [{ ...makeBaseProps(doc), id: 'x', ...e } as CadEntity];
    return (startCommand('LIST', doc, new Set(['x'])).logs ?? []).join('\n');
  };

  it('spline through three points on a line: 100.00; closed spline: also its area', () => {
    expect(report({ type: 'spline', points: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 100, y: 0 }], closed: false })).toMatch(/Points=3 {2}Closed=false {2}Length=100\.00$/m);
    expect(report({ type: 'spline', points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }], closed: true })).toMatch(/Closed=true {2}Length=\d+\.\d{2} {2}Area=\d+\.\d{2}$/m);
  });

  it('ellipse 2000 × 1000 (half axes): circumference and area; a quarter: its arc length', () => {
    const e = { type: 'ellipse', center: { x: 0, y: 0 }, rx: 2000, ry: 1000, rotation: 0 };
    expect(report(e)).toMatch(/Circumference=9688\.45 {2}Area=6283185\.31$/m);
    expect(report({ ...e, startAngle: 0, endAngle: Math.PI / 2 })).toMatch(/ArcLen=2422\.11$/m);
  });
});
