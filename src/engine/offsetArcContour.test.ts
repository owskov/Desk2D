import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createBlankDocument,
  loadAppLanguage,
  makeBaseProps,
  offsetEntitySymmetric,
  SUPPORTED_APP_LANGUAGES,
  type CadDocument,
  type CircleEntity,
  type PolylineEntity,
} from '@core/index';
import { commandChoiceLabel, commandHistoryLine } from '@core/commandDisplay';
import {
  bulgeToArc,
  closestPointOnArc,
  decomposePolyline,
  distPointToSegment,
  polylineSignedArea,
  type Point2D,
  type PolylineVertex,
} from '@geom/index';
import { planKerfToolpaths } from '@cam/camOps';
import {
  computeCommandPreview,
  handleCommandInput,
  handleCommandPoint,
  startCommand,
  type ActiveCommandState,
} from './commandRunner';

function makeDoc(entities: CadDocument['entities']): CadDocument {
  const doc = createBlankDocument('offset_arc_cmd', 'mm');
  return { ...doc, entities };
}

function mkPoly(doc: CadDocument, id: string, vertices: PolylineVertex[], closed = true): PolylineEntity {
  return { ...makeBaseProps(doc), id, type: 'polyline', vertices, closed };
}

function runSymOffset(
  doc: CadDocument,
  distance: number,
  pickPt: Point2D,
  mode?: 'NONE' | 'LINE' | 'ARC',
): { doc: CadDocument; state: ActiveCommandState | null; logs: string[]; pushUndoCount: number } {
  let d = doc;
  let state = startCommand('SYMOFFSET', d, new Set()).nextState!;
  const logs: string[] = [];
  let pushUndoCount = 0;

  const rDist = handleCommandInput(state, String(distance), d, null, 2);
  if (rDist.docPatch) d = rDist.docPatch(d);
  if (rDist.logs) logs.push(...rDist.logs);
  state = rDist.nextState!;

  if (mode) {
    const rMode = handleCommandInput(state, mode, d, null, 2);
    if (rMode.docPatch) d = rMode.docPatch(d);
    if (rMode.logs) logs.push(...rMode.logs);
    state = rMode.nextState!;
  }

  const rPick = handleCommandPoint(state, pickPt, d, 2);
  if (rPick.docPatch) d = rPick.docPatch(d);
  if (rPick.pushUndo) pushUndoCount++;
  if (rPick.logs) logs.push(...rPick.logs);
  state = rPick.nextState!;

  return { doc: d, state, logs, pushUndoCount };
}

function minDistPolylineToPolyline(
  pathVerts: readonly PolylineVertex[],
  pathClosed: boolean,
  srcVerts: readonly PolylineVertex[],
  srcClosed: boolean,
): number {
  const pathPieces = decomposePolyline(pathVerts, pathClosed);
  const srcPieces = decomposePolyline(srcVerts, srcClosed);
  let best = Infinity;
  const checkPt = (p: Point2D) => {
    for (const sp of srcPieces) {
      const d = sp.kind === 'line' ? distPointToSegment(p, sp.p1, sp.p2) : closestPointOnArc(p, sp.arc).dist;
      if (d < best) best = d;
    }
  };
  for (const pc of pathPieces) {
    if (pc.kind === 'line') {
      for (let k = 0; k <= 12; k++) {
        const t = k / 12;
        checkPt({ x: pc.p1.x + (pc.p2.x - pc.p1.x) * t, y: pc.p1.y + (pc.p2.y - pc.p1.y) * t });
      }
    } else {
      const { center, radius, startAngle, endAngle, clockwise } = pc.arc;
      let sw = clockwise ? startAngle - endAngle : endAngle - startAngle;
      while (sw <= 0) sw += Math.PI * 2;
      const dir = clockwise ? -1 : 1;
      for (let k = 0; k <= 16; k++) {
        const a = startAngle + dir * ((sw * k) / 16);
        checkPt({ x: center.x + radius * Math.cos(a), y: center.y + radius * Math.sin(a) });
      }
    }
  }
  return best;
}

const NOTCH_R10_VERTS: PolylineVertex[] = [
  { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 },
  { x: 60, y: 60, bulge: -1 }, { x: 40, y: 60 }, { x: 0, y: 60 },
];

const DOME_R10_VERTS: PolylineVertex[] = [
  { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 },
  { x: 60, y: 60, bulge: 1 }, { x: 40, y: 60 }, { x: 0, y: 60 },
];

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OFFSET, SYMOFFSET & CAM/KERFCOMP on arc contours between straight segments', () => {
  it('OFFSET preserves R=5 arc on notchR10 at d=5 (R/2) and succeeds outward at d=10 & d=15', () => {
    const base = createBlankDocument('notch_cmd', 'mm');
    const notch = mkPoly(base, 'notch', NOTCH_R10_VERTS, true);
    const doc = makeDoc([notch]);

    for (const d of [5, 10, 15]) {
      const s0 = startCommand('OFFSET', doc, new Set());
      const s1 = handleCommandInput(s0.nextState!, String(d), doc, null, 2);
      const s2 = handleCommandPoint(s1.nextState!, { x: 50, y: 0 }, doc, 2);
      const preview = computeCommandPreview(s2.nextState!, { x: 50, y: -30 }, doc);
      expect(preview.entities, `preview d=${d}`).toHaveLength(1);

      const commit = handleCommandPoint(s2.nextState!, { x: 50, y: -30 }, doc, 2);
      expect(commit.docPatch, `commit d=${d}`).toBeDefined();
      const created = commit.docPatch!(doc).entities[1] as PolylineEntity;
      const arcs = created.vertices
        .map((v, i) => (v.bulge ? bulgeToArc(v, created.vertices[(i + 1) % created.vertices.length], v.bulge) : null))
        .filter((a): a is NonNullable<typeof a> => a !== null);

      if (d === 5) {
        expect(arcs).toHaveLength(3);
        expect(Math.abs(polylineSignedArea(created.vertices, true))).toBeCloseTo(7600, 1);
      } else if (d === 10) {
        expect(arcs).toHaveLength(2);
        expect(Math.abs(polylineSignedArea(created.vertices, true))).toBeCloseTo(9557.08, 1);
      } else {
        expect(arcs).toHaveLength(2);
        expect(Math.abs(polylineSignedArea(created.vertices, true))).toBeGreaterThan(11000);
      }
    }
  });

  it('SYMOFFSET creates both sides on notchR10 at d=5 and d=10 without dropping the outward side', () => {
    const base = createBlankDocument('sym_notch', 'mm');
    const notch = mkPoly(base, 'notch', NOTCH_R10_VERTS, true);
    const doc = makeDoc([notch]);

    for (const d of [5, 10]) {
      const run = runSymOffset(doc, d, { x: 50, y: 0 });
      expect(run.doc.entities, `SYMOFFSET notchR10 d=${d}`).toHaveLength(3); // source + inward + outward
      const areas = run.doc.entities
        .slice(1)
        .map((e) => Math.abs(polylineSignedArea((e as PolylineEntity).vertices, true)))
        .sort((a, b) => a - b);
      if (d === 5) {
        expect(areas[0]).toBeCloseTo(4293.74, 1);
        expect(areas[1]).toBeCloseTo(7600, 1);
      } else {
        expect(areas[0]).toBeCloseTo(2954.33, 1);
        expect(areas[1]).toBeCloseTo(9557.08, 1);
      }
      // Must NOT warn about omitted side when both sides succeeded
      expect(run.logs.some((l) => /no room/i.test(l))).toBe(false);
    }
  });

  it.each([6, 7])('warns about the split inward side of a notched strip at %i mm', async (distance) => {
    const doc = createBlankDocument('notch', 'mm');
    doc.entities.push(mkPoly(doc, 'strip', [
      { x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 16 },
      { x: 65, y: 16, bulge: -1 }, { x: 55, y: 16 }, { x: 0, y: 16 },
    ]));
    const start = startCommand('SYMOFFSET', doc, new Set()).nextState!;
    const ready = handleCommandInput(start, String(distance), doc, null, 2).nextState!;
    const pick = handleCommandPoint(ready, { x: 20, y: 0 }, doc, 2);
    expect(pick.docPatch!(doc).entities).toHaveLength(4);
    expect(pick.pushUndo).toBe(true);
    expect(pick.outcome).toMatchObject({ tone: 'warn', summary: pick.logs!.at(-1) });
    expect(pick.outcome!.summary).toMatch(/inward.*split.*2/i);
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      const text = commandHistoryLine(pick.outcome!.summary, lang);
      if (lang !== 'en') expect(text).not.toContain('split into');
      expect(text).toContain(String(distance));
      expect(text).toContain('2');
    }
  });

  it('localizes all three end styles without changing their keywords', async () => {
    const { options } = startCommand('SYMOFFSET', createBlankDocument(), new Set()).nextState!;
    expect(options.map(o => o.keyword)).toEqual(['LINE', 'ARC', 'NONE']);
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      const labels = options.map(o => commandChoiceLabel(o, 'SYMOFFSET', lang));
      expect(new Set(labels).size).toBe(3);
      if (lang !== 'en') for (const opt of options) expect(labels, lang).not.toContain(opt.label);
    }
  });

  it('SYMOFFSET never silently omits a side: explicitly reports when inward or one side has no room', () => {
    const base = createBlankDocument('sym_partial', 'mm');

    // 1) Closed 20x20 square at d=15 -> outward exists, inward has no room
    const smallSq = mkPoly(base, 'sq', [
      { x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 },
    ], true);
    const sqRun = runSymOffset(makeDoc([smallSq]), 15, { x: 10, y: 0 });
    expect(sqRun.doc.entities).toHaveLength(2); // source + outward only
    expect(sqRun.pushUndoCount).toBe(1);
    expect(sqRun.logs.some((l) => /inward side has no room|only the outward side|one side/i.test(l))).toBe(true);

    // 2) Circle R=10 at d=15 -> outward R=25 exists, inward has no room
    const circle: CircleEntity = {
      ...makeBaseProps(base),
      id: 'c1',
      type: 'circle',
      center: { x: 50, y: 50 },
      radius: 10,
    };
    const circRun = runSymOffset(makeDoc([circle]), 15, { x: 60, y: 50 });
    expect(circRun.doc.entities).toHaveLength(2);
    expect(circRun.pushUndoCount).toBe(1);
    expect(circRun.logs.some((l) => /inward side has no room|only the outward side|one side/i.test(l))).toBe(true);

    // 3) Open U-channel of width 20 at d=15 -> outside succeeds, inside collapses
    const openU = mkPoly(base, 'u1', [
      { x: 0, y: 100 }, { x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 100 },
    ], false);
    const openRun = runSymOffset(makeDoc([openU]), 15, { x: 10, y: 0 });
    expect(openRun.doc.entities).toHaveLength(2);
    expect(openRun.pushUndoCount).toBe(1);
    expect(openRun.logs.some((l) => /other side has no room|only one side|no room/i.test(l))).toBe(true);

    // 4) Self-intersecting bowtie -> refused with clear self-crossing message
    const bowtie = mkPoly(base, 'bow', [
      { x: 0, y: 0 }, { x: 100, y: 100 }, { x: 100, y: 0 }, { x: 0, y: 100 },
    ], true);
    const bowRun = runSymOffset(makeDoc([bowtie]), 10, { x: 10, y: 10 });
    expect(bowRun.doc.entities).toHaveLength(1);
    expect(bowRun.pushUndoCount).toBe(0);
    expect(bowRun.logs.some((l) => /crosses itself/i.test(l))).toBe(true);
  });

  it('SYMOFFSET capped open arc polyline builds clean closed wall contour', () => {
    const base = createBlankDocument('sym_wall', 'mm');
    const openArcWall = mkPoly(base, 'w1', [
      { x: 0, y: 0 }, { x: 40, y: 0, bulge: -1 }, { x: 60, y: 0 }, { x: 100, y: 0 },
    ], false);
    const created = offsetEntitySymmetric(openArcWall, 4, 'line', makeDoc([openArcWall]));
    expect(created).toHaveLength(1);
    const wallPoly = created[0] as PolylineEntity;
    expect(wallPoly.closed).toBe(true);
    expect(Math.abs(polylineSignedArea(wallPoly.vertices, true))).toBeGreaterThan(700);
  });

  it('KERFCOMP / CNC toolpath on notchR10 and domeR10 never gouges into the workpiece', () => {
    const base = createBlankDocument('kerf_notch', 'mm');
    const notch = mkPoly(base, 'notch', NOTCH_R10_VERTS, true);

    // 6mm bit (halfKerf=3 < R/2), 10mm bit (halfKerf=5 = R/2), 20mm bit (halfKerf=10 = R): valid non-gouging toolpaths
    for (const bitDia of [6, 10, 20]) {
      const halfKerf = bitDia / 2;
      const plan = planKerfToolpaths(makeDoc([notch]), undefined, bitDia);
      expect(plan.result.outerCompensated, `notch bitDia=${bitDia}`).toBe(1);
      expect(plan.result.collapsedIds, `notch bitDia=${bitDia}`).toHaveLength(0);
      const kerf = plan.result.createdEntities[0] as PolylineEntity;
      const minD = minDistPolylineToPolyline(kerf.vertices, true, notch.vertices, true);
      expect(minD, `notch bitDia=${bitDia} minDist`).toBeGreaterThanOrEqual(halfKerf - 0.01);
    }

    // 30mm bit (halfKerf=15 > R=10): cutter cannot enter R=10 concave notch -> refused cleanly
    const oversized = planKerfToolpaths(makeDoc([notch]), undefined, 30);
    expect(oversized.result.outerCompensated).toBe(0);
    expect(oversized.result.collapsedIds).toContain(notch.id);

    // Dome plate as outer contour (convex dome grows outward): all bit diameters succeed without gouging
    const dome = mkPoly(base, 'dome', DOME_R10_VERTS, true);
    for (const bitDia of [6, 10, 20, 30]) {
      const halfKerf = bitDia / 2;
      const plan = planKerfToolpaths(makeDoc([dome]), undefined, bitDia);
      expect(plan.result.outerCompensated, `dome bitDia=${bitDia}`).toBe(1);
      const kerf = plan.result.createdEntities[0] as PolylineEntity;
      const minD = minDistPolylineToPolyline(kerf.vertices, true, dome.vertices, true);
      expect(minD, `dome bitDia=${bitDia} minDist`).toBeGreaterThanOrEqual(halfKerf - 0.01);
    }
  });

  it('translates all new SYMOFFSET partial/refusal messages across all 13 languages without competing CAD names', async () => {
    const base = createBlankDocument('sym_i18n', 'mm');
    const smallSq = mkPoly(base, 'sq', [
      { x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 },
    ], true);
    const openU = mkPoly(base, 'u1', [
      { x: 0, y: 100 }, { x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 100 },
    ], false);
    const bowtie = mkPoly(base, 'bow', [
      { x: 0, y: 0 }, { x: 100, y: 100 }, { x: 100, y: 0 }, { x: 0, y: 100 },
    ], true);

    const sampleLogs = [
      runSymOffset(makeDoc([smallSq]), 15, { x: 10, y: 0 }).logs.at(-1)!,
      runSymOffset(makeDoc([openU]), 15, { x: 10, y: 0 }).logs.at(-1)!,
      runSymOffset(makeDoc([bowtie]), 10, { x: 10, y: 10 }).logs.at(-1)!,
    ];

    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      for (const line of sampleLogs) {
        const translated = commandHistoryLine(line, lang);
        if (lang !== 'en') {
          expect(translated, `lang=${lang} line=${line}`).not.toBe(line);
        }
        expect(translated.length).toBeGreaterThan(8);
        expect(translated).not.toMatch(/autocad|draftsight|qcad|librecad|bricscad/i);
      }
    }
  });
});
