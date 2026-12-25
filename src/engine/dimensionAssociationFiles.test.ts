import { describe, expect, it } from 'vitest';
import {
  computeDimensionGeometry,
  createBlankDocument,
  refilletPolylineEntity,
  type CadDocument,
  type CadEntity,
  type DimensionEntity,
  type PolylineEntity,
} from '@core/index';
import { repairDimensionVertexRefs, syncAssociativeDimensions } from '@parametric/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { writeDwgR2000 } from '@dwg/r2000Writer';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState } from './commandRunner';

/**
 * maal-kobling-dxf-dwg-01: an associative dimension keeps following its geometry after the drawing was saved as DXF
 * or DWG R2000 and opened again, as it does after .f2d.
 *
 * Answer key (value before → after the geometry edit, in drawing units / degrees):
 *  - DIMLINEAR on a line (0,0)→(40,0); end moved to (60,0):                 40 → 60
 *  - DIMALIGNED on a line (0,0)→(30,40); end moved to (60,80):              50 → 100
 *  - DIMLINEAR on two polyline vertices (0,0)→(25,0); vertex 1 to (45,0):   25 → 45
 *  - DIMRADIUS on a circle R20 at (100,0); radius set to 30:                R20 → R30
 *  - DIMDIAMETER on a circle R20 at (100,0); radius set to 30:              Ø40 → Ø60
 *  - DIMRADIUS on an arc R15 at (0,100), 0°–90°; radius set to 25:          R15 → R25
 *  - DIMDIAMETER on an arc R15 at (0,100); radius set to 25:                Ø30 → Ø50
 *  - DIMRADIUS on a rounded RECTANG corner (fillet 8); fillet set to 12:    R8 → R12
 *  - DIMANGULAR on two lines from (0,0): to (50,0) and (0,50); the second
 *    line's end moved to (50,50):                                           90° → 45°
 *  - DIMORDINATE on a line end (40,0) (X datum 0,0); end moved to (70,0):   40 → 70
 *  - DIMORDINATE on a circle center (100,0) (X); circle moved to (130,0):   100 → 130
 *  - DIMARC on the arc: AC1015 has no arc length dimension, Desk2D writes it as lines and text (value stays ⌒23.56,
 *    the save note says so). Not followed after DXF/DWG.
 */

const TOL = 0.5;

const line = (id: string, x1: number, y1: number, x2: number, y2: number): CadEntity => ({
  id, type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1,
  p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 },
} as CadEntity);
const circle = (id: string, x: number, y: number, r: number): CadEntity => ({
  id, type: 'circle', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1,
  center: { x, y }, radius: r,
} as CadEntity);
const arc = (id: string, x: number, y: number, r: number, a0: number, a1: number): CadEntity => ({
  id, type: 'arc', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1,
  center: { x, y }, radius: r, startAngle: a0, endAngle: a1,
} as CadEntity);
const poly = (id: string, vertices: PolylineEntity['vertices'], closed = false): CadEntity => ({
  id, type: 'polyline', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, vertices, closed,
} as CadEntity);

function commit(prev: CadDocument, next: CadDocument): CadDocument {
  return syncAssociativeDimensions(repairDimensionVertexRefs(prev, next));
}

function run(doc: CadDocument, name: string, steps: (string | { x: number; y: number })[]): CadDocument {
  let state: ActiveCommandState | null = startCommand(name, doc, new Set()).nextState;
  for (const step of steps) {
    if (!state) break;
    const res = typeof step === 'string' ? handleCommandInput(state, step, doc, null, TOL) : handleCommandPoint(state, step, doc, TOL);
    if (res.docPatch) doc = commit(doc, res.docPatch(doc));
    state = res.nextState;
  }
  return doc;
}

const dims = (doc: CadDocument) => doc.entities.filter((e): e is DimensionEntity => e.type === 'dimension');
const value = (doc: CadDocument) => {
  const d = dims(doc);
  expect(d).toHaveLength(1);
  return Number(computeDimensionGeometry(d[0], doc).value.toFixed(4));
};
const near = (a: { x: number; y: number }, x: number, y: number) => Math.abs(a.x - x) < 1e-6 && Math.abs(a.y - y) < 1e-6;

/** Change the geometry the way a user would (same object, new data), and let the drawing commit it. */
function edit(doc: CadDocument, change: (e: CadEntity) => CadEntity): CadDocument {
  return commit(doc, { ...doc, entities: doc.entities.map((e) => (e.type === 'dimension' ? e : change(e))) });
}

interface Case {
  name: string;
  build: () => CadDocument;
  before: number;
  change: (e: CadEntity) => CadEntity;
  after: number;
}

const DEG = Math.PI / 180;
const withDoc = (...entities: CadEntity[]) => ({ ...createBlankDocument(), entities });

const CASES: Case[] = [
  {
    name: 'DIMLINEAR on a line',
    build: () => run(withDoc(line('L', 0, 0, 40, 0)), 'DIMLINEAR', [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 20, y: -10 }]),
    before: 40,
    change: (e) => (e.type === 'line' ? { ...e, p2: { x: 60, y: 0 } } : e),
    after: 60,
  },
  {
    name: 'DIMALIGNED on a line',
    build: () => run(withDoc(line('L', 0, 0, 30, 40)), 'DIMALIGNED', [{ x: 0, y: 0 }, { x: 30, y: 40 }, { x: 0, y: 30 }]),
    before: 50,
    change: (e) => (e.type === 'line' ? { ...e, p2: { x: 60, y: 80 } } : e),
    after: 100,
  },
  {
    name: 'DIMLINEAR on polyline vertices',
    build: () => run(withDoc(poly('P', [{ x: 0, y: 0 }, { x: 25, y: 0 }, { x: 25, y: 20 }])), 'DIMLINEAR',
      [{ x: 0, y: 0 }, { x: 25, y: 0 }, { x: 12, y: -10 }]),
    before: 25,
    change: (e) => (e.type === 'polyline' ? { ...e, vertices: e.vertices.map((v, i) => (i === 1 ? { ...v, x: 45 } : v)) } : e),
    after: 45,
  },
  {
    name: 'DIMRADIUS on a circle (the evidence: R20 → R30)',
    build: () => run(withDoc(circle('C', 100, 0, 20)), 'DIMRADIUS', [{ x: 120, y: 0 }, { x: 140, y: 10 }]),
    before: 20,
    change: (e) => (e.type === 'circle' ? { ...e, radius: 30 } : e),
    after: 30,
  },
  {
    name: 'DIMDIAMETER on a circle',
    build: () => run(withDoc(circle('C', 100, 0, 20)), 'DIMDIAMETER', [{ x: 100, y: 20 }, { x: 110, y: 40 }]),
    before: 40,
    change: (e) => (e.type === 'circle' ? { ...e, radius: 30 } : e),
    after: 60,
  },
  {
    name: 'DIMRADIUS on an arc',
    build: () => run(withDoc(arc('A', 0, 100, 15, 0, 90)), 'DIMRADIUS',
      [{ x: 15 * Math.cos(45 * DEG), y: 100 + 15 * Math.sin(45 * DEG) }, { x: 30, y: 130 }]),
    before: 15,
    change: (e) => (e.type === 'arc' ? { ...e, radius: 25 } : e),
    after: 25,
  },
  {
    name: 'DIMDIAMETER on an arc',
    build: () => run(withDoc(arc('A', 0, 100, 15, 0, 90)), 'DIMDIAMETER',
      [{ x: 15 * Math.cos(45 * DEG), y: 100 + 15 * Math.sin(45 * DEG) }, { x: 30, y: 130 }]),
    before: 30,
    change: (e) => (e.type === 'arc' ? { ...e, radius: 25 } : e),
    after: 50,
  },
  {
    name: 'DIMRADIUS on a rounded polyline corner',
    build: () => {
      const d = run(createBlankDocument(), 'RECTANG', ['F', '8', { x: 0, y: 0 }, { x: 100, y: 60 }]);
      return run(d, 'DIMRADIUS', [{ x: 92 + 8 * Math.cos(45 * DEG), y: 52 + 8 * Math.sin(45 * DEG) }, { x: 110, y: 70 }]);
    },
    before: 8,
    change: (e) => (e.type === 'polyline' ? refilletPolylineEntity(e, 12).polyline : e),
    after: 12,
  },
  {
    name: 'DIMANGULAR on two lines',
    build: () => run(withDoc(line('L1', 0, 0, 50, 0), line('L2', 0, 0, 0, 50)), 'DIMANGULAR',
      [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 0, y: 50 }, { x: 20, y: 20 }]),
    before: 90,
    change: (e) => (e.type === 'line' && near(e.p2, 0, 50) ? { ...e, p2: { x: 50, y: 50 } } : e),
    after: 45,
  },
  {
    name: 'DIMORDINATE on a line end',
    build: () => run(withDoc(line('L', 0, 0, 40, 0)), 'DIMORDINATE', [{ x: 40, y: 0 }, { x: 40, y: -20 }]),
    before: 40,
    change: (e) => (e.type === 'line' ? { ...e, p2: { x: 70, y: 0 } } : e),
    after: 70,
  },
  {
    name: 'DIMORDINATE on a circle center',
    build: () => run(withDoc(circle('C', 100, 0, 20)), 'DIMORDINATE', [{ x: 100, y: 0 }, { x: 100, y: -40 }]),
    before: 100,
    change: (e) => (e.type === 'circle' ? { ...e, center: { x: 130, y: 0 } } : e),
    after: 130,
  },
];

type Format = 'f2d' | 'DXF' | 'DWG';
async function reopen(doc: CadDocument, format: Format): Promise<CadDocument> {
  if (format === 'f2d') return deserializeProject(serializeProject(doc));
  if (format === 'DXF') return parseDxf(writeDxf(doc));
  return (await parseDwg(writeDwgR2000(doc), 'reopen.dwg')).doc;
}

describe('associative dimensions after save and reopen (answer key)', () => {
  for (const c of CASES) {
    it(`${c.name}: associative in Desk2D, ${c.before} → ${c.after}`, () => {
      const doc = c.build();
      expect(value(doc)).toBeCloseTo(c.before, 3);
      expect(dims(doc)[0].assocRef1 ?? dims(doc)[0].assocRef2).toBeTruthy();
      expect(value(edit(doc, c.change))).toBeCloseTo(c.after, 3);
    });
    for (const format of ['f2d', 'DXF', 'DWG'] as Format[]) {
      it(`${c.name}: follows the geometry after ${format}, twice`, async () => {
        const once = await reopen(c.build(), format);
        const twice = await reopen(once, format);
        for (const back of [once, twice]) {
          expect(value(back)).toBeCloseTo(c.before, 3);
          expect(value(edit(back, c.change))).toBeCloseTo(c.after, 3);
        }
      });
    }
  }
});
