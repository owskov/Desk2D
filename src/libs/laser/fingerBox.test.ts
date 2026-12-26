import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type PolylineEntity } from '@core/index';
import { pointInPolygon, type Point2D } from '@geom/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { extractNestableParts, nestParts2D } from '../cam/nestingEngine';
import {
  computePlaceEntitiesPreview,
  createPlaceEntitiesCommandState,
  handlePlaceEntitiesInput,
  handlePlaceEntitiesPoint,
  STAMP_PROMPT_FIRST,
  STAMP_PROMPT_NEXT,
} from '../../engine/annotatePlacement';
import { commandHistoryLine, commandOptionLabel, commandPrompt } from '../core/commandDisplay';
import { loadAppLanguage } from '../core/i18n';
import {
  buildFingerBox,
  defaultFingerBoxParams,
  fingerBoxEntities,
  fingerCount,
  offsetRectilinear,
  polygonArea,
  traceCellUnion,
  validateFingerBox,
  type FingerBoxParams,
  type FingerBoxPlate,
  type FingerBoxPlateId,
} from './fingerBox';

const BASE: FingerBoxParams = { width: 100, depth: 80, height: 50, dimensionMode: 'inner', thickness: 3, kerf: 0.2, fingerWidth: 10, lid: true };

function bbox(pts: readonly Point2D[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

function segmentsCross(a: Point2D, b: Point2D, c: Point2D, d: Point2D): boolean {
  const o = (p: Point2D, q: Point2D, r: Point2D) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}

function isSimpleClosed(pts: readonly Point2D[]): boolean {
  const n = pts.length;
  if (n < 4) return false;
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (segmentsCross(pts[i], pts[(i + 1) % n], pts[j], pts[(j + 1) % n])) return false;
    }
  }
  // No repeated vertex (would be a pinch) and every edge axis-aligned with non-zero length.
  const seen = new Set(pts.map((p) => `${p.x.toFixed(9)},${p.y.toFixed(9)}`));
  if (seen.size !== n) return false;
  return pts.every((p, i) => {
    const q = pts[(i + 1) % n];
    const dx = Math.abs(q.x - p.x), dy = Math.abs(q.y - p.y);
    return (dx < 1e-12) !== (dy < 1e-12);
  });
}

/** Intervals of the horizontal line y = yLine that lie inside the polygon. */
function insideIntervals(pts: readonly Point2D[], yLine: number): Array<[number, number]> {
  const xs: number[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    if ((a.y < yLine) !== (b.y < yLine)) xs.push(a.x + ((yLine - a.y) / (b.y - a.y)) * (b.x - a.x));
  }
  xs.sort((p, q) => p - q);
  const out: Array<[number, number]> = [];
  for (let i = 0; i + 1 < xs.length; i += 2) out.push([xs[i], xs[i + 1]]);
  return out;
}

const plate = (plates: readonly FingerBoxPlate[], id: FingerBoxPlateId) => plates.find((p) => p.id === id)!;

describe('FINGERBOX engine — plates, sizes and outlines', () => {
  it('builds 6 plates with a lid and 5 without, each with the right finished size', () => {
    const withLid = buildFingerBox(BASE);
    expect(withLid.ok).toBe(true);
    expect(withLid.plates.map((p) => p.id)).toEqual(['bottom', 'top', 'front', 'back', 'left', 'right']);
    expect(withLid.outer).toEqual({ width: 106, depth: 86, height: 56 });
    expect(withLid.inner).toEqual({ width: 100, depth: 80, height: 50 });
    const expected: Record<FingerBoxPlateId, [number, number]> = {
      bottom: [106, 86], top: [106, 86], front: [106, 56], back: [106, 56], left: [86, 56], right: [86, 56],
    };
    for (const p of withLid.plates) {
      const b = bbox(p.outline);
      expect([b.w, b.h], p.id).toEqual(expected[p.id]);
      expect([p.width, p.height]).toEqual(expected[p.id]);
      // The cut path is kerf larger in each direction (kerf / 2 on every side).
      const c = bbox(p.cutPath);
      expect(c.w).toBeCloseTo(b.w + BASE.kerf, 9);
      expect(c.h).toBeCloseTo(b.h + BASE.kerf, 9);
    }

    const open = buildFingerBox({ ...BASE, lid: false });
    expect(open.plates.map((p) => p.id)).toEqual(['bottom', 'front', 'back', 'left', 'right']);
    expect(open.outer).toEqual({ width: 106, depth: 86, height: 53 });
    expect(open.inner.height).toBe(50);
    expect(bbox(plate(open.plates, 'front').outline).h).toBe(53);
  });

  it('outside dimensions are kept as the outside size', () => {
    const r = buildFingerBox({ ...BASE, dimensionMode: 'outer', width: 120, depth: 90, height: 60 });
    expect(r.outer).toEqual({ width: 120, depth: 90, height: 60 });
    expect(r.inner).toEqual({ width: 114, depth: 84, height: 54 });
    expect(bbox(plate(r.plates, 'front').outline).w).toBe(120);
  });

  it('every plate is one closed, simple, counter-clockwise rectilinear outline', () => {
    for (const params of [BASE, { ...BASE, lid: false }, { ...BASE, width: 31, depth: 200, height: 12, fingerWidth: 4 }, { ...BASE, kerf: 0 }]) {
      const r = buildFingerBox(params);
      expect(r.ok).toBe(true);
      for (const p of r.plates) {
        expect(p.pieces, p.id).toBe(1);
        expect(polygonArea(p.outline)).toBeGreaterThan(0);
        expect(polygonArea(p.cutPath)).toBeGreaterThan(0);
        expect(isSimpleClosed(p.outline), `${p.id} outline`).toBe(true);
        expect(isSimpleClosed(p.cutPath), `${p.id} cut path`).toBe(true);
      }
    }
  });

  it('uses an odd number of equal fingers close to the wanted width', () => {
    expect(fingerCount(100, 10)).toBe(11); // 9.09 is closer to 10 than 11.11
    expect(fingerCount(100, 20)).toBe(5);
    expect(fingerCount(20, 10)).toBe(3);
    const r = buildFingerBox(BASE);
    expect(r.fingers!.x).toEqual({ count: 11, width: 100 / 11, length: 100 });
    expect(r.fingers!.y.count % 2).toBe(1);
    expect(r.fingers!.z.length).toBe(50);
  });
});

describe('FINGERBOX engine — joints fit', () => {
  /** Where each plate sits in the box: 3D point → plate-local 2D point, when the point lies in that plate's layer. */
  function toPlate(id: FingerBoxPlateId, o: { width: number; depth: number; height: number }, t: number, x: number, y: number, z: number): Point2D | null {
    switch (id) {
      case 'bottom': return z < t ? { x, y } : null;
      case 'top': return z > o.height - t ? { x, y } : null;
      case 'front': return y < t ? { x, y: z } : null;
      case 'back': return y > o.depth - t ? { x, y: z } : null;
      case 'left': return x < t ? { x: y, y: z } : null;
      case 'right': return x > o.width - t ? { x: y, y: z } : null;
    }
  }

  for (const lid of [true, false]) {
    it(`every point of the box wall belongs to exactly one plate (no gap, no overlap) — ${lid ? 'with lid' : 'open top'}`, () => {
      const r = buildFingerBox({ ...BASE, width: 40, depth: 30, height: 20, fingerWidth: 6, lid });
      const o = r.outer, t = BASE.thickness;
      // Off-grid sampling step so no sample lands exactly on a cell boundary.
      const step = 0.37;
      let checked = 0;
      for (let x = 0.05; x < o.width; x += step) {
        for (let y = 0.05; y < o.depth; y += step) {
          for (let z = 0.05; z < o.height; z += step) {
            const inShell = x < t || x > o.width - t || y < t || y > o.depth - t || z < t || (lid && z > o.height - t);
            if (!inShell) continue;
            const owners = r.plates.filter((p) => {
              const q = toPlate(p.id, o, t, x, y, z);
              return q !== null && pointInPolygon(q, p.outline as Point2D[]);
            });
            expect(owners.length, `(${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)}) → ${owners.map((p) => p.id).join(',') || 'none'}`).toBe(1);
            checked++;
          }
        }
      }
      expect(checked).toBeGreaterThan(10000);
    });
  }

  it('kerf-compensated tabs are finger + kerf wide and slots finger − kerf, so both cut to the finger width', () => {
    const kerf = 0.2;
    const r = buildFingerBox({ ...BASE, kerf });
    const w = r.fingers!.x.width;
    const t = BASE.thickness;
    // Bottom plate along its front edge (y = t/2): its fingers are the odd segments.
    const bottom = plate(r.plates, 'bottom');
    const bottomTabs = insideIntervals(bottom.cutPath, t / 2).map(([a, b]) => b - a);
    expect(bottomTabs.length).toBe((r.fingers!.x.count - 1) / 2);
    for (const tab of bottomTabs) expect(tab).toBeCloseTo(w + kerf, 9);
    // Front plate along its bottom edge (y = t/2): the gaps between its fingers are the slots for the bottom.
    const front = plate(r.plates, 'front');
    const frontSolid = insideIntervals(front.cutPath, t / 2);
    const slots = frontSolid.slice(1).map(([a], i) => a - frontSolid[i][1]);
    expect(slots.length).toBe(bottomTabs.length);
    for (const slot of slots) expect(slot).toBeCloseTo(w - kerf, 9);
    // After the beam removes kerf / 2 on both sides, tab and slot are both exactly the finger width.
    for (let i = 0; i < slots.length; i++) {
      expect(bottomTabs[i] - kerf).toBeCloseTo(w, 9);
      expect(slots[i] + kerf).toBeCloseTo(w, 9);
    }
    // Simulated cut: insetting the cut path by kerf / 2 gives back the finished outline exactly.
    for (const p of r.plates) {
      const back = offsetRectilinear(p.cutPath, -kerf / 2);
      back.forEach((q, i) => {
        expect(q.x).toBeCloseTo(p.outline[i].x, 9);
        expect(q.y).toBeCloseTo(p.outline[i].y, 9);
      });
    }
  });

  it('kerf 0 draws the finished outline unchanged', () => {
    const r = buildFingerBox({ ...BASE, kerf: 0 });
    for (const p of r.plates) expect(p.cutPath).toEqual(p.outline);
  });

  it('touching cells give separate loops (left-most turn at a pinch)', () => {
    const loops = traceCellUnion([0, 1, 2], [0, 1, 2], (i, j) => i === j);
    expect(loops.length).toBe(2);
    for (const l of loops) expect(l.length).toBe(4);
  });
});

describe('FINGERBOX engine — layout, entities, NEST and DXF', () => {
  function placedDoc(params: FingerBoxParams = BASE): { doc: CadDocument; ents: PolylineEntity[] } {
    const doc = createBlankDocument();
    const r = buildFingerBox(params, doc.settings.units);
    const ents = fingerBoxEntities(r, doc, { x: 500, y: 200 });
    return { doc: { ...doc, entities: [...doc.entities, ...ents] }, ents };
  }

  it('lays the plates out without overlap, with at least the gap between cut paths', () => {
    const r = buildFingerBox(BASE);
    const boxes = r.plates.map((p) => bbox(p.cutPath.map((q) => ({ x: q.x + p.origin.x, y: q.y + p.origin.y }))));
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j];
        const sepX = Math.max(b.minX - a.maxX, a.minX - b.maxX);
        const sepY = Math.max(b.minY - a.maxY, a.minY - b.maxY);
        expect(Math.max(sepX, sepY)).toBeGreaterThanOrEqual(r.layout.gap - r.layout.gap * 1e-9 - BASE.kerf);
      }
    }
    const all = bbox(boxes.flatMap((b) => [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.maxY }]));
    expect(all.minX).toBeCloseTo(0, 9);
    expect(all.minY).toBeCloseTo(0, 9);
    expect(all.maxX).toBeCloseTo(r.layout.width, 9);
    expect(all.maxY).toBeCloseTo(r.layout.height, 9);
  });

  it('creates one closed polyline per plate on the current layer', () => {
    const { doc, ents } = placedDoc();
    expect(ents).toHaveLength(6);
    expect(new Set(ents.map((e) => e.id)).size).toBe(6);
    for (const e of ents) {
      expect(e.type).toBe('polyline');
      expect(e.closed).toBe(true);
      expect(e.layer).toBe(doc.currentLayer);
    }
  });

  it('NEST finds all six plates as parts and places them on one sheet', () => {
    const { doc, ents } = placedDoc();
    const ids = ents.map((e) => e.id);
    const extracted = extractNestableParts(doc, ids);
    expect(extracted.parts).toHaveLength(6);
    expect(extracted.skipped).toHaveLength(0);
    const res = nestParts2D(doc, ids, { sheetWidth: 600, sheetHeight: 400, spacing: 3, quality: 'fast' });
    expect(res.placements.length).toBe(6);
    expect(res.unplacedIds).toHaveLength(0);
  });

  it('DXF export round-trips every plate as the same closed polyline', () => {
    const { doc, ents } = placedDoc();
    const back = parseDxf(writeDxf(doc), 'box.dxf');
    const polys = back.entities.filter((e): e is PolylineEntity => e.type === 'polyline');
    expect(polys).toHaveLength(6);
    for (const src of ents) {
      const match = polys.find((p) => p.vertices.length === src.vertices.length &&
        p.vertices.every((v, i) => Math.abs(v.x - src.vertices[i].x) < 1e-6 && Math.abs(v.y - src.vertices[i].y) < 1e-6));
      expect(match, 'plate found after DXF round trip').toBeTruthy();
      expect(match!.closed).toBe(true);
    }
  });

  it('placing on the canvas adds all plates in one undo step and selects them', () => {
    const doc = createBlankDocument();
    const r = buildFingerBox(BASE, doc.settings.units);
    const ents = fingerBoxEntities(r, doc);
    const st = createPlaceEntitiesCommandState({ label: 'FINGERBOX', entities: ents, anchor: { x: 0, y: 0 }, noun: 'box plates', returnTo: { dialog: 'fingerBox', draftKey: 'FINGERBOX' } });
    const res = handlePlaceEntitiesPoint(st, { x: 250, y: 100 }, doc);
    expect(res.pushUndo).toBe(true);
    const after = res.docPatch!(doc);
    expect(after.entities.length - doc.entities.length).toBe(6);
    expect(res.selection?.size).toBe(6);
    expect(res.clearDialogDraft).toBe('FINGERBOX');
    const placed = after.entities.slice(doc.entities.length) as PolylineEntity[];
    const b = bbox(placed.flatMap((e) => e.vertices));
    expect(b.minX).toBeCloseTo(250, 9);
    expect(b.minY).toBeCloseTo(100, 9);
  });

  it('stamps copies until Enter, one Undo step each, with R rotating 90° about the anchor (AGENTS.md §7.2)', () => {
    let doc = createBlankDocument();
    const r = buildFingerBox(BASE, doc.settings.units);
    const ents = fingerBoxEntities(r, doc);
    let st = createPlaceEntitiesCommandState({ label: 'FINGERBOX', entities: ents, anchor: { x: 0, y: 0 }, noun: 'box plates (6)', returnTo: { dialog: 'fingerBox', draftKey: 'FINGERBOX' }, stamp: true });
    expect(st.prompt).toBe(`FINGERBOX: ${STAMP_PROMPT_FIRST}`);
    expect(st.options?.map((o) => o.keyword)).toEqual(['R', 'BACK', 'CANCEL']);
    // Before anything is placed, Enter still cancels and Back reopens the dialog.
    expect(handlePlaceEntitiesInput(st, 'BACK', doc, null).openDialog).toBe('fingerBox');

    const first = handlePlaceEntitiesPoint(st, { x: 0, y: 0 }, doc);
    expect(first.pushUndo).toBe(true);
    expect(first.clearDialogDraft).toBe('FINGERBOX');
    expect(first.nextState?.placeStamp).toEqual({ rotation: 0, placed: 1 });
    expect(first.nextState?.placeReturn).toBeUndefined();
    expect(first.nextState?.prompt).toBe(`FINGERBOX: ${STAMP_PROMPT_NEXT}`);
    expect(first.nextState?.options?.map((o) => o.keyword)).toEqual(['R', 'DONE']);
    doc = first.docPatch!(doc);
    st = first.nextState!;

    const turned = handlePlaceEntitiesInput(st, 'R', doc, null);
    expect(turned.nextState?.placeStamp?.rotation).toBe(90);
    expect(turned.logs).toEqual(['FINGERBOX: Rotation 90°.']);
    expect(handlePlaceEntitiesInput(st, 'R-90', doc, null).nextState?.placeStamp?.rotation).toBe(270);
    st = turned.nextState!;
    // The ghost turns with it: the 90° copy swaps the layout's width and height.
    const ghost = computePlaceEntitiesPreview(st, { x: 1000, y: 0 }, doc).entities as PolylineEntity[];
    const g = bbox(ghost.flatMap((e) => e.vertices));
    const flat = bbox(ents.flatMap((e) => (e as PolylineEntity).vertices));
    expect(g.maxX - g.minX).toBeCloseTo(flat.maxY - flat.minY, 6);
    expect(g.maxY - g.minY).toBeCloseTo(flat.maxX - flat.minX, 6);
    // …and its lower-left corner stays at the cursor, so the copy does not swing back over the first one.
    expect(g.minX).toBeCloseTo(1000, 6);
    expect(g.minY).toBeCloseTo(0, 6);

    const second = handlePlaceEntitiesPoint(st, { x: 1000, y: 0 }, doc);
    expect(second.pushUndo).toBe(true);
    expect(second.clearDialogDraft).toBeUndefined();
    expect(second.logs?.[0]).toMatch(/^FINGERBOX: Placed box plates \(6\) at \(1000\.\d+, 0\.\d+\), rotated 90°\.$/);
    const doc2 = second.docPatch!(doc);
    expect(doc2.entities.length).toBe(12);
    expect(new Set(doc2.entities.map((e) => e.id)).size).toBe(12);
    expect([...second.selection!].every((id) => !doc.entities.some((e) => e.id === id))).toBe(true);

    const done = handlePlaceEntitiesInput(second.nextState!, '', doc2, null);
    expect(done.nextState).toBeNull();
    expect(done.docPatch).toBeUndefined();
    expect(done.logs).toEqual(['FINGERBOX: Done — copies placed: 2.']);
  });

  it('shows the stamping prompt, its choices and its results in Danish', async () => {
    await loadAppLanguage('da');
    expect(commandPrompt({ prompt: `FINGERBOX: ${STAMP_PROMPT_FIRST}` }, 'da')).toBe('FINGERBOX: Klik for at placere (OSNAP til), eller skriv x,y · R drejer 90° · Esc går tilbage til dialogen:');
    expect(commandPrompt({ prompt: `FINGERBOX: ${STAMP_PROMPT_NEXT}` }, 'da')).toBe('FINGERBOX: Klik for at placere en kopi til, eller skriv x,y · R drejer 90° · Enter eller Esc afslutter:');
    expect(commandOptionLabel('‹ Back to dialog', 'PLACEENTITIES', 'da')).toBe('‹ Tilbage til dialogen');
    expect(commandOptionLabel('Rotate 90°', 'PLACEENTITIES', 'da')).toBe('Rotér 90°');
    expect(commandOptionLabel('Done', 'PLACEENTITIES', 'da')).toBe('Færdig');
    const da = (line: string) => commandHistoryLine(line, 'da');
    expect(da(`FINGERBOX: ${STAMP_PROMPT_NEXT}`)).toBe('FINGERBOX: Klik for at placere en kopi til, eller skriv x,y · R drejer 90° · Enter eller Esc afslutter:');
    expect(da('FINGERBOX: Placed box plates (6) at (12.50, 30.00).')).toBe('FINGERBOX: Placerede æskeplader (6) ved (12.50, 30.00).');
    expect(da('FINGERBOX: Placed box plates (5) at (1.00, 2.00), rotated 90°.')).toBe('FINGERBOX: Placerede æskeplader (5) ved (1.00, 2.00), drejet 90°.');
    expect(da('FINGERBOX: Rotation 180°.')).toBe('FINGERBOX: Drejning 180°.');
    expect(da('FINGERBOX: Click on the canvas or type x,y. Esc cancels.')).toBe('FINGERBOX: Klik på lærredet, eller skriv x,y. Esc afbryder.');
    expect(da('FINGERBOX: Done — copies placed: 3.')).toBe('FINGERBOX: Færdig — placerede kopier: 3.');
    expect(da('FINGERBOX: Nothing placed — back in the dialog with your values.')).toBe('FINGERBOX: Intet placeret — tilbage i dialogen med dine værdier.');
    expect(da('FINGERBOX: Opened the finger-joint box generator — enter the size, material and kerf, then Place on Canvas.')).toMatch(/^FINGERBOX: Æskegeneratoren er åbnet/);
  });
});

describe('FINGERBOX engine — validation', () => {
  const codes = (p: Partial<FingerBoxParams>) => validateFingerBox({ ...BASE, ...p }).map((i) => `${i.field}:${i.code}:${i.severity}`);

  it('warns when the material is no thicker than the cut, in the drawing units', () => {
    expect(codes({ thickness: 0.01 })).toContain('thickness:thin-material:warning');
    expect(validateFingerBox({ ...defaultFingerBoxParams('in'), thickness: 0.006 }, 'in'))
      .toContainEqual(expect.objectContaining({ field: 'thickness', code: 'thin-material' }));
    expect(codes({ thickness: 0.21 })).toEqual([]);
  });

  it('rejects a requested finger wider than the shortest inside edge', () => {
    expect(codes({ fingerWidth: 51 })).toContain('fingerWidth:finger-too-wide:error');
    expect(codes({ dimensionMode: 'outer', lid: false, fingerWidth: 48 })).toContain('fingerWidth:finger-too-wide:error');
    expect(buildFingerBox({ ...defaultFingerBoxParams('in'), fingerWidth: 2.5 }, 'in').plates).toHaveLength(0);
  });

  it('accepts the defaults in every unit', () => {
    for (const u of ['mm', 'cm', 'm', 'in', 'ft'] as const) {
      const r = buildFingerBox(defaultFingerBoxParams(u), u);
      expect(r.ok, u).toBe(true);
      expect(r.warnings, u).toHaveLength(0);
    }
  });

  it('rejects empty, zero and negative values with the field to fix', () => {
    expect(codes({ width: Number.NaN })).toContain('width:not-a-number:error');
    expect(codes({ depth: 0 })).toContain('depth:not-positive:error');
    expect(codes({ thickness: -3 })).toContain('thickness:not-positive:error');
    expect(codes({ fingerWidth: 0 })).toContain('fingerWidth:not-positive:error');
    expect(codes({ kerf: -0.1 })).toContain('kerf:kerf-negative:error');
    const r = buildFingerBox({ ...BASE, height: 0 });
    expect(r.ok).toBe(false);
    expect(r.plates).toHaveLength(0);
  });

  it('explains an outside size that is not larger than the walls', () => {
    const issues = validateFingerBox({ ...BASE, dimensionMode: 'outer', width: 6, depth: 80, height: 50 });
    expect(issues[0]).toMatchObject({ field: 'width', code: 'outer-too-small', values: { min: 6 } });
  });

  it('explains an edge that is too short for three fingers', () => {
    const issues = validateFingerBox({ ...BASE, height: 2 });
    expect(issues[0]).toMatchObject({ field: 'height', code: 'edge-too-short', severity: 'error' });
    expect(issues[0].values.min).toBeCloseTo(3, 9);
  });

  it('points to the kerf when a large cut makes the joints impossible', () => {
    const issues = validateFingerBox({ ...BASE, kerf: 50 });
    expect(issues[0]).toMatchObject({ field: 'kerf', code: 'kerf-too-wide' });
    expect(buildFingerBox({ ...BASE, kerf: issues[0].values.max! * 0.9 }).ok).toBe(true);
  });

  it('rejects a kerf as wide as half a finger and an absurd finger count', () => {
    expect(codes({ kerf: 6 })).toContain('kerf:kerf-too-wide:error');
    expect(codes({ width: 5000, fingerWidth: 1 })).toContain('fingerWidth:too-many-fingers:error');
  });

  it('warns (without blocking) about fingers narrower than the material and an unusual laser kerf', () => {
    const narrow = buildFingerBox({ ...BASE, fingerWidth: 2 });
    expect(narrow.ok).toBe(true);
    expect(narrow.warnings.map((w) => w.code)).toContain('fingers-narrow');
    const big = buildFingerBox({ ...BASE, kerf: 0.8 });
    expect(big.ok).toBe(true);
    expect(big.warnings.map((w) => w.code)).toContain('kerf-large');
  });

  it('states the typical kerf range in the drawing units (User Test r1 B2: inch range read "0.05–0.0118 in")', () => {
    const inch = buildFingerBox({ ...defaultFingerBoxParams('in'), kerf: 0.05 }, 'in');
    const w = inch.warnings.find((x) => x.code === 'kerf-large');
    expect(w).toBeDefined();
    expect(w!.values.typicalMin).toBeCloseTo(0.05 / 25.4, 6);
    expect(w!.values.typicalMax).toBeCloseTo(0.3 / 25.4, 6);
    expect(w!.values.typicalMin!).toBeLessThan(w!.values.typicalMax!);
    expect(w!.values.kerf!).toBeGreaterThan(w!.values.typicalMax!);
    const mm = buildFingerBox({ ...BASE, kerf: 0.8 }).warnings.find((x) => x.code === 'kerf-large');
    expect(mm!.values.typicalMin).toBeCloseTo(0.05, 9);
    expect(mm!.values.typicalMax).toBeCloseTo(0.3, 9);
  });
});
