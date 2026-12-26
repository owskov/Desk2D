import { describe, expect, it } from 'vitest';
import ribbonSource from '../../components/Ribbon.tsx?raw';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { computeDimensionGeometry, entityBBox, resolveDimStyle } from './entityOps';
import { createEmptyFloorPlanSheetMm, createWorkshopPartMm, DRAWING_TEMPLATES } from './drawingTemplates';
import { createFloorPlanSample, createMechanicalFlangeSample } from './samples';
import { CadDocument, CadUnit, createBlankDocument, LayoutConfig, PaperSizeName } from './types';

/**
 * K1 (skabelon-kontorplan-enhed): the floor plan template was drawn in centimetres but declared as
 * millimetres, so a 9 m office measured 900 mm and its 1:50 sheet came out ten times too small.
 * This facit pins every built-in template and example to its real-world size, so a unit slip in
 * geometry, dimension text, area text, labels or the sheet scale fails here.
 */

type P = { x: number; y: number };
interface Facit {
  /** Value of the option in the Ribbon "Drawings…" list. */
  option: string;
  create: () => CadDocument;
  unit: CadUnit;
  /** Size of the model geometry without annotation, in millimetres. */
  size?: { width: number; height: number; layers: string[] };
  /** Distances between two snap points of the geometry, in millimetres. */
  measures: { what: string; a: P; b: P; mm: number }[];
  /** Every "… m²" text, with the room corners that AREA picks. */
  areas: { text: string; corners: P[] }[];
  /** Every text that names a length ("2300mm"), with the geometry it describes. */
  lengths: { text: string; a: P; b: P }[];
  /** Blocks that stand for a door: their leaf and swing must match the stated width. */
  doors: { block: string; mm: number }[];
}

const MM: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
const PAPER_MM: Record<PaperSizeName, [number, number]> = {
  A4: [297, 210], A3: [420, 297], A2: [594, 420], A1: [841, 594], A0: [1189, 841], Letter: [279.4, 215.9], ArchD: [914.4, 609.6],
  'ANSI B': [431.8, 279.4], 'ANSI C': [558.8, 431.8], 'ANSI D': [863.6, 558.8],
};

const FACIT: Facit[] = [
  {
    option: 'floorplan',
    create: createFloorPlanSample,
    unit: 'mm',
    size: { width: 9000, height: 6000, layers: ['A-WALL'] },
    measures: [
      { what: 'outer width', a: { x: 0, y: 0 }, b: { x: 9000, y: 0 }, mm: 9000 },
      { what: 'outer depth', a: { x: 9000, y: 0 }, b: { x: 9000, y: 6000 }, mm: 6000 },
      { what: 'outer wall', a: { x: 0, y: 0 }, b: { x: 250, y: 250 }, mm: Math.hypot(250, 250) },
      { what: 'studio inner width', a: { x: 250, y: 250 }, b: { x: 5200, y: 250 }, mm: 4950 },
      { what: 'partition', a: { x: 5200, y: 250 }, b: { x: 5360, y: 250 }, mm: 160 },
      { what: 'studio door opening', a: { x: 5200, y: 2300 }, b: { x: 5200, y: 3200 }, mm: 900 },
    ],
    areas: [{ text: '27.2 m²', corners: [{ x: 250, y: 250 }, { x: 5200, y: 250 }, { x: 5200, y: 5750 }, { x: 250, y: 5750 }] }],
    lengths: [{ text: 'DOUBLE-GLAZED WINDOW 2300mm', a: { x: 1100, y: 5750 }, b: { x: 3400, y: 5750 } }],
    doors: [{ block: 'DOOR-900', mm: 900 }],
  },
  {
    option: 'flange',
    create: createMechanicalFlangeSample,
    unit: 'mm',
    size: { width: 262 + 98, height: 196, layers: ['0'] },
    measures: [
      { what: 'section flange thickness', a: { x: 225, y: -98 }, b: { x: 247, y: -98 }, mm: 22 },
      { what: 'section length at the bore', a: { x: 225, y: -34 }, b: { x: 262, y: -34 }, mm: 37 },
      { what: 'keyway width', a: { x: -6, y: 40 }, b: { x: 6, y: 40 }, mm: 12 },
    ],
    areas: [],
    lengths: [],
    doors: [],
  },
  { option: 'blank-mm', create: () => createBlankDocument('Blank', 'mm'), unit: 'mm', measures: [], areas: [], lengths: [], doors: [] },
  { option: 'blank-in', create: () => createBlankDocument('Blank', 'in'), unit: 'in', measures: [], areas: [], lengths: [], doors: [] },
  { option: 'floorplan-empty-mm', create: () => createEmptyFloorPlanSheetMm('Plan'), unit: 'mm', measures: [], areas: [], lengths: [], doors: [] },
  { option: 'workshop-part-mm', create: () => createWorkshopPartMm('Part'), unit: 'mm', measures: [], areas: [], lengths: [], doors: [] },
];

const num = (s: string) => Number(s.replace(',', '.'));
const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

function snapPoints(doc: CadDocument): P[] {
  const pts: P[] = [];
  for (const e of doc.entities) {
    if (e.type === 'polyline') pts.push(...e.vertices);
    else if (e.type === 'line') pts.push(e.p1, e.p2);
    else if (e.type === 'circle' || e.type === 'arc') pts.push(e.center);
    else if (e.type === 'insert') pts.push(e.position);
  }
  return pts;
}

function texts(doc: CadDocument): { text: string; height: number }[] {
  const out: { text: string; height: number }[] = [];
  for (const e of doc.entities) {
    if (e.type === 'text' || e.type === 'mtext') out.push({ text: e.text, height: e.height });
    else if (e.type === 'leader') out.push({ text: e.text, height: e.textHeight });
    else if (e.type === 'dimension') {
      const ds = resolveDimStyle(e, doc);
      out.push({ text: computeDimensionGeometry(e, doc).label, height: ds.textHeight * (e.dimScale ?? ds.scale ?? 1) });
    }
  }
  return out;
}

/** Millimetres on paper per drawing unit, as the PDF plots the sheet (see renderModelWindow). */
function paperMmPerUnit(doc: CadDocument, layout: LayoutConfig): number {
  const u = MM[doc.settings.units];
  if (layout.scale > 0) return u / layout.scale;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const e of doc.entities) {
    if (e.type === 'xline' || e.type === 'ray') continue;
    const b = entityBBox(e, doc);
    minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY); maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY);
  }
  const [a, b] = PAPER_MM[layout.paperSize];
  const [w, h] = layout.orientation === 'landscape' ? [Math.max(a, b), Math.min(a, b)] : [Math.min(a, b), Math.max(a, b)];
  const innerW = w - 20 - 2.8;
  const innerH = h - 20 - (layout.showTitleBlock ? 22 : 0) - 2.8;
  return Math.min(innerW / (maxX - minX), innerH / (maxY - minY)) * 0.9;
}

function areaLog(doc: CadDocument, corners: P[]): number {
  let st = startCommand('AREA', doc, new Set()).nextState!;
  for (const c of corners) st = handleCommandPoint(st, c, doc, 0.01).nextState!;
  const log = handleCommandInput(st, '', doc, null, 0).logs?.[0] ?? '';
  const m = /Area = ([\d.]+) (\w+)²/.exec(log);
  expect(m, log).toBeTruthy();
  expect(m![2]).toBe(doc.settings.units);
  return Number(m![1]);
}

describe('built-in templates and examples have real-world sizes (K1 skabelon-kontorplan-enhed)', () => {
  const options = DRAWING_TEMPLATES.map((t) => ({ value: t.id, label: t.label }));

  it('lists every template of the Drawings… menu in the facit, with the unit its label promises', () => {
    expect(ribbonSource).toContain('BLANK_DRAWING_TEMPLATES');
    expect(ribbonSource).toContain('SAMPLE_DRAWING_TEMPLATES');
    expect(options.map((o) => o.value).sort()).toEqual(FACIT.map((f) => f.option).sort());
    for (const o of options) {
      const f = FACIT.find((x) => x.option === o.value)!;
      const promised = /\((mm|cm|m|in|ft)(?:,[^)]*)?\)\s*$/.exec(o.label)?.[1];
      expect(promised, o.label).toBe(f.unit);
      const doc = f.create();
      expect(doc.settings.units, o.label).toBe(f.unit);
      expect(doc.dimStyle.name, o.label).toBe(doc.dimStyles?.[0]?.name);
    }
  });

  for (const f of FACIT) {
    describe(f.option, () => {
      it('has the stated overall size and measures', () => {
        const doc = f.create();
        const u = MM[doc.settings.units];
        if (f.size) {
          let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
          for (const e of doc.entities) {
            if (!f.size.layers.includes(e.layer) || e.type === 'dimension') continue;
            const b = entityBBox(e, doc);
            minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY); maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY);
          }
          expect((maxX - minX) * u).toBeCloseTo(f.size.width, 3);
          expect((maxY - minY) * u).toBeCloseTo(f.size.height, 3);
        }
        const pts = snapPoints(doc);
        for (const m of f.measures) {
          for (const p of [m.a, m.b]) {
            expect(pts.some((q) => near(q.x, p.x / u) && near(q.y, p.y / u)), `${m.what}: (${p.x}, ${p.y}) is no snap point`).toBe(true);
          }
          expect(Math.hypot(m.b.x - m.a.x, m.b.y - m.a.y), m.what).toBeCloseTo(m.mm, 6);
        }
      });

      it('shows dimension texts that match the measured geometry', () => {
        const doc = f.create();
        const u = MM[doc.settings.units];
        for (const e of doc.entities) {
          if (e.type !== 'dimension') continue;
          const g = computeDimensionGeometry(e, doc);
          const shown = /(\d+(?:[.,]\d+)?)/.exec(g.label.replace(/<>/, ''));
          expect(shown, g.label).toBeTruthy();
          // A "Ø" override on a radius dimension states the diameter.
          const measured = e.dimType === 'radius' && /Ø/.test(e.textOverride ?? '') ? g.value * 2 : g.value;
          expect(num(shown![1]), `dimension "${g.label}"`).toBeCloseTo(measured, doc.dimStyle.precision);
          if (doc.settings.units === 'mm' && f.size) expect(measured * u, g.label).toBeLessThanOrEqual(Math.max(f.size.width, f.size.height) + 1e-6);
        }
      });

      it('states areas that AREA gives on the room and lengths that the geometry has', () => {
        const doc = f.create();
        const u = MM[doc.settings.units];
        const pts = snapPoints(doc);
        for (const t of texts(doc)) {
          for (const m of t.text.matchAll(/(\d+(?:[.,]\d+)?)\s*m²/g)) {
            const facit = f.areas.find((a) => t.text.includes(a.text));
            expect(facit, `area text "${t.text}" is not in the facit`).toBeTruthy();
            for (const c of facit!.corners) expect(pts.some((q) => near(q.x, c.x / u) && near(q.y, c.y / u)), `room corner (${c.x}, ${c.y})`).toBe(true);
            const m2 = (areaLog(doc, facit!.corners.map((c) => ({ x: c.x / u, y: c.y / u }))) * u * u) / 1e6;
            const decimals = (m[1].split(/[.,]/)[1] ?? '').length;
            expect(m2.toFixed(decimals), `AREA on the room of "${t.text}"`).toBe(num(m[1]).toFixed(decimals));
          }
          for (const m of t.text.matchAll(/(\d+(?:[.,]\d+)?)\s*(mm|cm|m)(?![²\w])/g)) {
            const facit = f.lengths.find((l) => t.text.includes(l.text));
            expect(facit, `length text "${t.text}" is not in the facit`).toBeTruthy();
            for (const p of [facit!.a, facit!.b]) expect(pts.some((q) => near(q.x, p.x / u) && near(q.y, p.y / u)), `(${p.x}, ${p.y})`).toBe(true);
            expect(Math.hypot(facit!.b.x - facit!.a.x, facit!.b.y - facit!.a.y), t.text).toBeCloseTo(num(m[1]) * MM[m[2] as CadUnit], 6);
          }
        }
        for (const a of f.areas) expect(texts(doc).some((t) => t.text.includes(a.text)), a.text).toBe(true);
        for (const l of f.lengths) expect(texts(doc).some((t) => t.text.includes(l.text)), l.text).toBe(true);
      });

      it('has doors as wide as they say', () => {
        const doc = f.create();
        const u = MM[doc.settings.units];
        for (const d of f.doors) {
          const block = doc.blocks[d.block];
          expect(block, d.block).toBeTruthy();
          const swing = block.entities.find((e) => e.type === 'arc');
          expect(swing?.type === 'arc' && swing.radius * u, `${d.block} swing`).toBeCloseTo(d.mm, 6);
          const leaf = block.entities.find((e) => e.type === 'polyline');
          const ys = leaf?.type === 'polyline' ? leaf.vertices.map((v) => v.y) : [0];
          expect((Math.max(...ys) - Math.min(...ys)) * u, `${d.block} leaf`).toBeCloseTo(d.mm, 6);
          expect(doc.entities.some((e) => e.type === 'insert' && e.blockName === d.block && e.scaleX === 1 && e.scaleY === 1)).toBe(true);
        }
        for (const e of doc.entities) {
          if (e.type === 'insert' && /DOOR/i.test(e.blockName)) expect(f.doors.some((d) => d.block === e.blockName), e.blockName).toBe(true);
        }
      });

      it('puts every door in a wall opening exactly as wide as the door', () => {
        const doc = f.create();
        // Wall material by the even-odd rule over the closed wall outlines (outer and inner faces, partitions).
        const walls = doc.entities.flatMap((e) => (e.type === 'polyline' && e.closed && /WALL/i.test(e.layer) ? [e.vertices] : []));
        const inside = (p: P, poly: readonly P[]) => {
          let odd = false;
          for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
            const a = poly[i], b = poly[j];
            if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) odd = !odd;
          }
          return odd;
        };
        const inWall = (p: P) => walls.filter((w) => inside(p, w)).length % 2 === 1;
        for (const e of doc.entities) {
          if (e.type !== 'insert' || !/DOOR/i.test(e.blockName)) continue;
          const swing = doc.blocks[e.blockName].entities.find((b) => b.type === 'arc');
          const width = swing?.type === 'arc' ? swing.radius * e.scaleX : 0;
          const ax = { x: Math.cos(e.rotation), y: Math.sin(e.rotation) };
          const at = (along: number, across: number) => ({
            x: e.position.x + ax.x * along - ax.y * across,
            y: e.position.y + ax.y * along + ax.x * across,
          });
          const where = `${e.blockName} at ${e.position.x},${e.position.y}`;
          // The wall is on one side of the hinge line; 80 mm reaches into a 160 mm partition and a 250 mm wall.
          const side = [80, -80].find((s) => inWall(at(-40, s)));
          expect(side, `${where}: no wall beside the hinge`).toBeDefined();
          expect(inWall(at(width + 40, side!)), `${where}: no wall beside the free end, the opening is wider than the door`).toBe(true);
          for (let t = 0.05; t < 1; t += 0.1) {
            expect(inWall(at(t * width, side!)), `${where}: wall across the opening at ${Math.round(t * width)} mm`).toBe(false);
          }
        }
      });

      it('prints its texts between 1.8 and 7 mm high on every sheet', () => {
        const doc = f.create();
        for (const layout of doc.layouts) {
          const k = paperMmPerUnit(doc, layout);
          for (const t of texts(doc)) {
            const mm = t.height * k;
            expect(mm, `"${t.text}" on ${layout.name}`).toBeGreaterThanOrEqual(1.8);
            expect(mm, `"${t.text}" on ${layout.name}`).toBeLessThanOrEqual(7);
          }
        }
      });
    });
  }

  it('plots the floor plan at 1:50 on A3 and A4, framed on the plan at the start', () => {
    const doc = createFloorPlanSample();
    expect(doc.layouts.map((l) => [l.paperSize, l.scale])).toEqual([['A3', 50], ['A4', 50]]);
    expect(doc.camera.x).toBeCloseTo(4500, 6);
    expect(doc.camera.y).toBeCloseTo(3100, 6);
    // About 960 px across the 9 m plan: the same view as before, now in millimetres.
    expect(doc.camera.zoom * 9000).toBeGreaterThan(300);
    expect(doc.camera.zoom * 9000).toBeLessThan(1200);
    // New hatches, text and the grid follow the plan's scale, not a 1:1 part.
    expect(doc.settings.hatchScale).toBe(40);
    expect(doc.settings.textHeight).toBe(180);
    expect(doc.settings.gridSpacing).toBe(500);
    expect(doc.settings.annotativeScale).toBe(50);
    expect(doc.dimStyles?.length).toBe(3);
    for (const ds of doc.dimStyles ?? []) {
      expect(ds.scale, ds.name).toBe(50);
      expect(ds.textHeight * (ds.scale ?? 1), ds.name).toBeCloseTo(160, 6);
    }
  });
});
