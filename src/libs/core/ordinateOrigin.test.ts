import { describe, expect, it } from 'vitest';
import {
  computeDimensionGeometry,
  createBlankDocument,
  mirrorEntity,
  rotateEntity,
  scaleEntity,
  stretchEntity,
  transformEntityByMatrix,
  translateEntity,
  type CadDocument,
  type DimensionEntity,
} from '@core/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { ordinateIsX } from '@dwg/reader';
import { writeDwgR2000 } from '@dwg/r2000Writer';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { exportDocumentToSvg } from '@export/svgExporter';
import { exportMultiLayoutPdf } from '@export/multiPagePdf';
import { handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { repairDimensionVertexRefs, syncAssociativeDimensions } from '../parametric/associative';

/**
 * Ordinate dimensions measure from their own origin (DXF group 10 / DWG def_pt: the UCS origin when the dimension
 * was made) along the axes of that UCS (DXF group 51 = minus the UCS X angle). AutoCAD shows the distance without a
 * sign. Without an origin (old .f2d files) the origin is 0,0 and the axes are the world axes.
 */

const fsName = 'node:fs';
const readCorpus = async (rel: string) => {
  const fs = (await import(/* @vite-ignore */ fsName)) as { readFileSync: (p: string) => Uint8Array };
  return new Uint8Array(fs.readFileSync('test-lab/corpus/public/' + rel));
};

const DEG = Math.PI / 180;
const rot = (p: { x: number; y: number }, a: number) => ({ x: p.x * Math.cos(a) - p.y * Math.sin(a), y: p.x * Math.sin(a) + p.y * Math.cos(a) });

type OrdOpts = { origin?: [number, number]; h51?: number; feature: [number, number]; leader: [number, number]; x: boolean; text?: [number, number]; override?: string };

/** A minimal AutoCAD-shaped DXF with one ordinate DIMENSION. */
function ordinateDxf(o: OrdOpts): string {
  const [ox, oy] = o.origin ?? [0, 0];
  const text = o.text ?? o.leader;
  const moved = o.text ? 128 : 0;
  const p: Array<[number, string | number]> = [
    [0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1015'], [9, '$INSUNITS'], [70, 4], [0, 'ENDSEC'],
    [0, 'SECTION'], [2, 'ENTITIES'],
    [0, 'DIMENSION'], [5, '1A'], [100, 'AcDbEntity'], [8, '0'], [100, 'AcDbDimension'],
    [10, ox], [20, oy], [30, 0], [11, text[0]], [21, text[1]], [31, 0],
    [70, 6 | 32 | (o.x ? 64 : 0) | moved],
    ...(o.override !== undefined ? ([[1, o.override]] as Array<[number, string]>) : []),
    ...(o.h51 !== undefined ? ([[51, o.h51]] as Array<[number, number]>) : []),
    [3, 'Standard'],
    [100, 'AcDbOrdinateDimension'], [13, o.feature[0]], [23, o.feature[1]], [33, 0], [14, o.leader[0]], [24, o.leader[1]], [34, 0],
    [0, 'ENDSEC'], [0, 'EOF'],
  ];
  return p.map(([c, v]) => `${c}\n${v}`).join('\n') + '\n';
}

function ordinatesOf(doc: CadDocument): DimensionEntity[] {
  const all = [...doc.entities, ...Object.values(doc.blocks).flatMap((b) => b.entities)];
  return all.filter((e): e is DimensionEntity => e.type === 'dimension' && e.dimType === 'ordinate');
}
const labelOf = (dim: DimensionEntity, doc: CadDocument) => computeDimensionGeometry(dim, doc).label;
const only = (doc: CadDocument) => {
  const ords = ordinatesOf(doc);
  expect(ords).toHaveLength(1);
  return ords[0];
};
const openDxf = (o: OrdOpts) => {
  const doc = parseDxf(ordinateDxf(o), 'ordinate.dxf');
  return { doc, dim: only(doc) };
};

const A3 = { origin: [100, 50], feature: [130, 80], leader: [130, 120], x: true } satisfies OrdOpts;
const A4 = { origin: [100, 50], feature: [130, 80], leader: [170, 80], x: false } satisfies OrdOpts;
const featA6 = (() => { const f = rot({ x: 40, y: 25 }, 30 * DEG); return [10 + f.x, 10 + f.y] as [number, number]; })();
const leadA6X = (() => { const f = rot({ x: 40, y: 45 }, 30 * DEG); return [10 + f.x, 10 + f.y] as [number, number]; })();
const leadA6Y = (() => { const f = rot({ x: 70, y: 25 }, 30 * DEG); return [10 + f.x, 10 + f.y] as [number, number]; })();
const A6X = { origin: [10, 10], h51: -30, feature: featA6, leader: leadA6X, x: true } satisfies OrdOpts;
const A6Y = { origin: [10, 10], h51: -30, feature: featA6, leader: leadA6Y, x: false } satisfies OrdOpts;

describe('ordinate dimensions measure from their own origin (facit A)', () => {
  it('A3/A4: DXF origin 100,50 gives 30.00 (plain value as in received AutoCAD file)', () => {
    let { doc, dim } = openDxf(A3);
    expect(labelOf(dim, doc)).toBe('30.00');
    ({ doc, dim } = openDxf(A4));
    expect(labelOf(dim, doc)).toBe('30.00');
  });

  it('A5: a feature below and left of the origin shows the distance without a sign', () => {
    let { doc, dim } = openDxf({ ...A3, feature: [70, 20], leader: [70, -20] });
    expect(labelOf(dim, doc)).toBe('30.00');
    ({ doc, dim } = openDxf({ ...A4, feature: [70, 20], leader: [30, 20] }));
    expect(labelOf(dim, doc)).toBe('30.00');
  });

  it('A6: a rotated UCS (group 51 = -30) measures along the rotated axes', () => {
    let { doc, dim } = openDxf(A6X);
    expect(labelOf(dim, doc)).toBe('40.00');
    ({ doc, dim } = openDxf(A6Y));
    expect(labelOf(dim, doc)).toBe('25.00');
  });

  it('A7: moved text (group 11 away from the leader, flag 128) keeps the value', () => {
    const { doc, dim } = openDxf({ ...A3, text: [160, 140] });
    expect(dim.ordinateAxis).toBe('x');
    expect(labelOf(dim, doc)).toBe('30.00');
  });

  it('A8/A9: hand-written text keeps <> as the measured value and plain text as typed', () => {
    let { doc, dim } = openDxf({ ...A3, override: '<> mm' });
    expect(labelOf(dim, doc)).toBe('30.00 mm');
    ({ doc, dim } = openDxf({ ...A3, override: 'HUL A' }));
    expect(labelOf(dim, doc)).toBe('HUL A');
  });

  it('A10/A11: an old .f2d ordinate without an origin measures from 0,0 (no sign, as AutoCAD)', () => {
    const doc = createBlankDocument();
    const old = { id: 'o', type: 'dimension', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, dimType: 'ordinate', ordinateAxis: 'y', p1: { x: 25, y: 40 }, p2: { x: 60, y: 40 }, textPos: { x: 60, y: 40 } } as DimensionEntity;
    doc.entities.push(old);
    const reopened = deserializeProject(serializeProject(doc));
    expect(labelOf(only(reopened), reopened)).toBe('Y=40.00');
    const neg = { ...old, p1: { x: -25, y: -40 }, p2: { x: -60, y: -40 }, textPos: { x: -60, y: -40 } };
    expect(labelOf(neg, doc)).toBe('Y=40.00');
  });

  it('A1/A2: the public R2018 sample opens with the AutoCAD values', async () => {
    const { doc } = await parseDwg(await readCorpus('dwg/r2018-ac1032-sample.dwg'), 'r2018-ac1032-sample.dwg');
    // The two ordinates use a style with DIMDSEP 44: AutoCAD LT 2027 shows 102,59 and 353,38 (Core Console check).
    expect(ordinatesOf(doc).map((d) => labelOf(d, doc))).toEqual(['102,59', '353,38']);
  });

  it('A12: without Flags 2 the stored measurement picks the axis from the origin and the rotation', () => {
    const origin = { x: 10, y: 10 };
    const f = { x: featA6[0], y: featA6[1] };
    const h = -30 * DEG; // DWG horiz_dir in radians
    expect(ordinateIsX({ measurement: 40, definitionPoint: origin, dimensionType: 166 }, f, undefined, h)).toBe(true);
    expect(ordinateIsX({ measurement: 25, definitionPoint: origin, dimensionType: 166 }, f, undefined, h)).toBe(false);
    // The sample's origin: measured from 0,0 neither value fits; from the origin it does.
    const o2 = { x: 313.18995700794306, y: 111.23549508976566 };
    expect(ordinateIsX({ measurement: 102.59461481181886, definitionPoint: o2, dimensionType: 166 }, { x: 660.8717072035513, y: 8.640880277946811 }, undefined)).toBe(false);
    expect(ordinateIsX({ measurement: 353.38145101848755, definitionPoint: o2, dimensionType: 38 }, { x: 666.5714080264308, y: 2.9411794550679886 }, undefined)).toBe(true);
  });
});

describe('ordinate origin survives saving (facit B)', () => {
  const groups = (dxf: string) => {
    const lines = dxf.split(/\r?\n/).map((l) => l.trim());
    const start = lines.findIndex((l, i) => l === 'DIMENSION' && lines[i - 1] === '0' && lines.slice(i, i + 80).includes('AcDbOrdinateDimension'));
    const out = new Map<number, string>();
    for (let i = start + 1; i < lines.length - 1; i += 2) {
      const c = Number(lines[i]);
      if (c === 0) break;
      if (!out.has(c)) out.set(c, lines[i + 1]);
    }
    return out;
  };

  it.each([['A3', A3, '30.00'], ['A4', A4, '30.00'], ['A6X', A6X, '40.00'], ['A6Y', A6Y, '25.00'], ['A7', { ...A3, text: [160, 140] }, '30.00']] as const)(
    'B1/B2 %s: DXF and .f2d round trips keep origin, rotation and value', (_name, o, label) => {
      const { doc } = openDxf(o as OrdOpts);
      const saved = writeDxf(doc);
      const g = groups(saved);
      expect(Number(g.get(10))).toBeCloseTo((o as OrdOpts).origin![0], 9);
      expect(Number(g.get(20))).toBeCloseTo((o as OrdOpts).origin![1], 9);
      if ((o as OrdOpts).h51 !== undefined) expect(Number(g.get(51))).toBeCloseTo((o as OrdOpts).h51!, 9);
      else expect(g.has(51)).toBe(false);
      // The anonymous *D block (what AutoCAD draws) carries the same value.
      expect(saved).toContain(label);
      const again = parseDxf(saved, 'saved.dxf');
      expect(labelOf(only(again), again)).toBe(label);
      const f2d = deserializeProject(serializeProject(again));
      expect(labelOf(only(f2d), f2d)).toBe(label);
      const twice = parseDxf(writeDxf(f2d), 'twice.dxf');
      expect(labelOf(only(twice), twice)).toBe(label);
    },
  );

  it('B4: an old ordinate without an origin writes group 10 = 0,0 and no group 51', () => {
    const doc = createBlankDocument();
    doc.entities.push({ id: 'o', type: 'dimension', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, dimType: 'ordinate', ordinateAxis: 'x', p1: { x: 25, y: 40 }, p2: { x: 25, y: 90 }, textPos: { x: 25, y: 90 } } as DimensionEntity);
    const g = groups(writeDxf(doc));
    expect(Number(g.get(10))).toBe(0);
    expect(Number(g.get(20))).toBe(0);
    expect(g.has(51)).toBe(false);
  });

  it('B3: the R2018 sample saved as DWG (R2000) and reopened shows the same values', async () => {
    const { doc } = await parseDwg(await readCorpus('dwg/r2018-ac1032-sample.dwg'), 'r2018-ac1032-sample.dwg');
    const bytes = writeDwgR2000(doc);
    const { doc: back } = await parseDwg(bytes, 'saved.dwg');
    const ords = ordinatesOf(back);
    if (ords.length) expect(ords.map((d) => labelOf(d, back))).toEqual(['102,59', '353,38']);
    else {
      // Written as plain geometry: the ordinate labels are text.
      const labels = [...back.entities, ...Object.values(back.blocks).flatMap((b) => b.entities)]
        .flatMap((e) => (e.type === 'text' || e.type === 'mtext' ? [e.text] : []))
        .filter((t) => /^(102,59|353,38)$/.test(t));
      expect(labels.sort()).toEqual(['102,59', '353,38']);
    }
  });

  it('D: SVG export shows the measured value', () => {
    const { doc } = openDxf(A6X);
    const svg = exportDocumentToSvg(doc);
    expect(svg).toContain('40.00');
  });

  it('D: PDF export (print and Plot) shows the measured value', () => {
    const { doc } = openDxf(A6X);
    const pdf = Array.from(exportMultiLayoutPdf(doc), (b) => String.fromCharCode(b)).join('');
    expect(pdf).toContain('(40.00)');
    expect(pdf).not.toContain('(32.14)'); // the old value, measured from 0,0
  });
});

describe('making and changing ordinate dimensions (facit C)', () => {
  const make = (doc: CadDocument, feature: { x: number; y: number }, leader: { x: number; y: number }) => {
    let st = startCommand('DIMORDINATE', doc, new Set()).nextState!;
    st = handleCommandPoint(st, feature, doc, 1).nextState!;
    const next = handleCommandPoint(st, leader, doc, 1).docPatch!(doc);
    return { doc: next, dim: ordinatesOf(next).at(-1)! };
  };

  it('C1: DIMORDINATE with the world UCS measures from 0,0 as before', () => {
    const { doc, dim } = make(createBlankDocument(), { x: 130, y: 80 }, { x: 130, y: 120 });
    expect(labelOf(dim, doc)).toBe('X=130.00');
  });

  it('C2/C4: DIMORDINATE uses the UCS origin; changing the UCS later does not change it', () => {
    const base = { ...createBlankDocument(), ucs: { origin: { x: 100, y: 50 }, rotation: 0 } };
    const { doc, dim } = make(base, { x: 130, y: 80 }, { x: 130, y: 120 });
    expect(dim.ordinateOrigin).toEqual({ x: 100, y: 50 });
    expect(labelOf(dim, doc)).toBe('X=30.00');
    const later = { ...doc, ucs: { origin: { x: 0, y: 0 }, rotation: 0 } };
    expect(labelOf(dim, later)).toBe('X=30.00');
  });

  it('C3: DIMORDINATE with a UCS rotated 30° measures along the UCS axes', () => {
    const base = { ...createBlankDocument(), ucs: { origin: { x: 10, y: 10 }, rotation: 30 * DEG } };
    const f = { x: featA6[0], y: featA6[1] };
    let r = make(base, f, { x: leadA6X[0], y: leadA6X[1] });
    expect(labelOf(r.dim, r.doc)).toBe('X=40.00');
    r = make(base, f, { x: leadA6Y[0], y: leadA6Y[1] });
    expect(labelOf(r.dim, r.doc)).toBe('Y=25.00');
    // Saved as DXF: group 51 = -30.
    const again = parseDxf(writeDxf(r.doc), 'c3.dxf');
    expect(labelOf(only(again), again)).toBe('Y=25.00');
  });

  describe('C5-C10: transforms keep the AutoCAD value (origin and axes follow the dimension)', () => {
    const cases = [['A3', A3, 30], ['A6X', A6X, 40], ['A6Y', A6Y, 25]] as const;
    it.each(cases)('%s', (_n, o, v) => {
      const { doc, dim } = openDxf(o as OrdOpts);
      const val = (d: DimensionEntity) => computeDimensionGeometry(d, doc).value;
      expect(val(dim)).toBeCloseTo(v, 9);
      expect(val(translateEntity(dim, 5, 7))).toBeCloseTo(v, 9); // MOVE / COPY
      expect(val(rotateEntity(dim, { x: 3, y: -4 }, 90 * DEG))).toBeCloseTo(v, 9);
      expect(val(rotateEntity(dim, { x: 3, y: -4 }, 30 * DEG))).toBeCloseTo(v, 9);
      expect(val(mirrorEntity(dim, { x: 0, y: 0 }, { x: 1, y: 1 }))).toBeCloseTo(v, 9);
      expect(val(mirrorEntity(dim, { x: 7, y: 0 }, { x: 7, y: 10 }))).toBeCloseTo(v, 9);
      expect(val(scaleEntity(dim, { x: 1, y: 2 }, 2))).toBeCloseTo(v * 2, 9);
      const c = Math.cos(40 * DEG), s = Math.sin(40 * DEG);
      const m = transformEntityByMatrix(dim, { a: c, b: s, c: -s, d: c, e: 12, f: -3 }) as DimensionEntity;
      expect(val(m)).toBeCloseTo(v, 9);
      // STRETCH with everything inside the window is a move.
      expect(val(stretchEntity(dim, { minX: -1e4, minY: -1e4, maxX: 1e4, maxY: 1e4 }, { x: 9, y: 4 }))).toBeCloseTo(v, 9);
    });
  });

  it('C5/C10/C11 associative: the dimension stays on its geometry; moving the geometry moves only the feature', () => {
    // DIMORDINATE on a line end in a UCS at 100,50 binds the feature to the line.
    let doc = { ...createBlankDocument(), ucs: { origin: { x: 100, y: 50 }, rotation: 0 } };
    doc.entities.push({ id: 'L', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 100, y: 120 }, p2: { x: 200, y: 120 } } as never);
    ({ doc } = make(doc, { x: 200, y: 120 }, { x: 200, y: 170 }));
    const dimId = ordinatesOf(doc)[0].id;
    expect(ordinatesOf(doc)[0].assocRef1?.entityId).toBe('L');
    const commit = (prev: CadDocument, next: CadDocument) => syncAssociativeDimensions(repairDimensionVertexRefs(prev, next));
    const value = (d: CadDocument) => computeDimensionGeometry(ordinatesOf(d)[0], d).value;
    expect(value(doc)).toBeCloseTo(100, 9);
    // Only the dimension: it goes back onto the unchanged line, and so does its origin.
    const alone = commit(doc, { ...doc, entities: doc.entities.map((e) => (e.id === dimId ? translateEntity(e, 50, 20) : e)) });
    expect(value(alone)).toBeCloseTo(100, 9);
    const rotatedAlone = commit(doc, { ...doc, entities: doc.entities.map((e) => (e.id === dimId ? rotateEntity(e, { x: 0, y: 0 }, 30 * DEG) : e)) });
    expect(value(rotatedAlone)).toBeCloseTo(100, 9);
    // The whole drawing: the value stays.
    const all = commit(doc, { ...doc, entities: doc.entities.map((e) => translateEntity(e, 50, 20)) });
    expect(value(all)).toBeCloseTo(100, 9);
    // Only the line: the feature follows, the origin stays (associativity).
    const geometry = commit(doc, { ...doc, entities: doc.entities.map((e) => (e.id === 'L' ? translateEntity(e, 10, 0) : e)) });
    expect(value(geometry)).toBeCloseTo(110, 9);
  });

  it('C11/C12: moving only the feature point measures from the same origin', () => {
    const { doc, dim } = openDxf(A3);
    const moved = { ...dim, p1: { x: dim.p1.x + 10, y: dim.p1.y } };
    expect(labelOf(moved, doc)).toBe('40.00');
  });
});
