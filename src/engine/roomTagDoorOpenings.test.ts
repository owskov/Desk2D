import { createEmptyFloorPlanSheetMm } from '@core/drawingTemplates';
import { serializeProject, deserializeProject } from '@export/projectIO';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  CadDocument,
  CadEntity,
  createBlankDocument,
  createId,
  detectEnclosedLoops,
  getAllBuiltInSymbols,
  InsertEntity,
  loadAppLanguage,
  makeBaseProps,
  MLineEntity,
  PolylineEntity,
  ROOMTAG_TEXT,
  roomTagLine,
  roomTagSentence,
  roomTagSummary,
  SUPPORTED_APP_LANGUAGES,
  trUi,
  type CadUnit,
  type RoomTagTextKey,
} from '@core/index';
import { commandHistoryLine } from '@core/commandDisplay';
import {
  createRoomAreaTag,
  DEFAULT_ROOM_OPENING_MM,
  insertSmartWallOpening,
  roomOpeningLimitInUnits,
} from '@niche/index';
import { handleCommandPoint, recordRepeatingCommandStep, redoInActiveCommand, startCommand, undoActiveCommand, type ActiveCommandState } from './commandRunner';
import { applyRoomTagIncludeNeighbor, roomTagStateAfterIncludeNeighbor, setRoomTagOpeningMm } from './symbolDomainCommands';

type P = [number, number];

function addLine(doc: CadDocument, a: P, b: P, layer = '0'): CadEntity {
  const e = { ...makeBaseProps(doc), layer, id: createId(), type: 'line', p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } } as CadEntity;
  doc.entities.push(e);
  return e;
}

function addClosedPoly(doc: CadDocument, pts: P[], layer = '0'): PolylineEntity {
  const e: PolylineEntity = {
    ...makeBaseProps(doc),
    layer,
    id: createId(),
    type: 'polyline',
    closed: true,
    vertices: pts.map(([x, y]) => ({ x, y })),
  };
  doc.entities.push(e);
  return e;
}

/** Independent shoelace polygon area (with optional holes subtracted). */
function independentPolygonArea(outer: P[], holes: P[][] = []): number {
  const ring = (pts: P[]) => {
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[(i + 1) % pts.length];
      s += x1 * y2 - x2 * y1;
    }
    return Math.abs(s) / 2;
  };
  return ring(outer) - holes.reduce((acc, h) => acc + ring(h), 0);
}

/**
 * Two rooms inside an 8000 x 5000 outer wall (ROOM A = 4800 x 5000 = 24.00 m2, ROOM B = 3200 x 5000 = 16.00 m2)
 * divided by a single-line partition at x = 4800 with one door opening of `doorWidth` mm.
 * Mirrors the PDF-imported floor plan from Finding 6 (`outerAsPolyline = true`) and also a 4-LINE outer wall (`false`).
 */
function twoRoomsSingleLine(doorWidth: number, opts: { outerAsPolyline?: boolean; units?: CadUnit; scale?: number; doorCenterY?: number } = {}): CadDocument {
  const units = opts.units ?? 'mm';
  const s = opts.scale ?? 1;
  const doc = createBlankDocument('TwoRoomsSingle', units);
  const W = 8000 * s;
  const H = 5000 * s;
  const X = 4800 * s;
  const cy = (opts.doorCenterY ?? 1650) * s;
  const d0 = cy - (doorWidth * s) / 2;
  const d1 = cy + (doorWidth * s) / 2;
  if (opts.outerAsPolyline !== false) {
    addClosedPoly(doc, [[0, 0], [W, 0], [W, H], [0, H]]);
  } else {
    addLine(doc, [0, 0], [W, 0]);
    addLine(doc, [W, 0], [W, H]);
    addLine(doc, [W, H], [0, H]);
    addLine(doc, [0, H], [0, 0]);
  }
  if (d0 > 0) addLine(doc, [X, 0], [X, d0]);
  if (d1 < H) addLine(doc, [X, d1], [X, H]);
  return doc;
}

/**
 * Two rooms inside a double-line outer wall (150 mm thick), divided by a double-line partition (150 mm thick)
 * at x = 4725..4875 (inner ROOM A = 4725 x 5000 = 23.625 m2, inner ROOM B = 3125 x 5000 = 15.625 m2)
 * with a door opening of `doorWidth` mm. Supports jambs, no jambs, or closed wall rectangles.
 */
function twoRoomsDoubleLine(
  doorWidth: number,
  opts: { jambs?: boolean; outerAsPolyline?: boolean; wall?: number; doorCenterY?: number; asWallRects?: boolean } = {},
): CadDocument {
  const doc = createBlankDocument('TwoRoomsDouble', 'mm');
  const t = opts.wall ?? 150;
  const W = 8000;
  const H = 5000;
  const xL = 4800 - t / 2;
  const xR = 4800 + t / 2;
  const cy = opts.doorCenterY ?? 1650;
  const d0 = cy - doorWidth / 2;
  const d1 = cy + doorWidth / 2;
  // Outer wall (both faces)
  if (opts.outerAsPolyline) {
    addClosedPoly(doc, [[-t, -t], [W + t, -t], [W + t, H + t], [-t, H + t]]);
    addClosedPoly(doc, [[0, 0], [W, 0], [W, H], [0, H]]);
  } else {
    addClosedPoly(doc, [[-t, -t], [W + t, -t], [W + t, H + t], [-t, H + t]]);
    addLine(doc, [0, 0], [xL, 0]);
    addLine(doc, [xR, 0], [W, 0]);
    addLine(doc, [W, 0], [W, H]);
    addLine(doc, [W, H], [xR, H]);
    addLine(doc, [xL, H], [0, H]);
    addLine(doc, [0, H], [0, 0]);
  }
  if (opts.asWallRects) {
    if (d0 > 0) addClosedPoly(doc, [[xL, 0], [xR, 0], [xR, d0], [xL, d0]]);
    if (d1 < H) addClosedPoly(doc, [[xL, d1], [xR, d1], [xR, H], [xL, H]]);
  } else {
    if (d0 > 0) {
      addLine(doc, [xL, 0], [xL, d0]);
      addLine(doc, [xR, 0], [xR, d0]);
      if (opts.jambs !== false) addLine(doc, [xL, d0], [xR, d0]);
    }
    if (d1 < H) {
      addLine(doc, [xL, d1], [xL, H]);
      addLine(doc, [xR, d1], [xR, H]);
      if (opts.jambs !== false) addLine(doc, [xL, d1], [xR, d1]);
    }
  }
  return doc;
}

afterEach(() => setRoomTagOpeningMm(DEFAULT_ROOM_OPENING_MM));
beforeAll(async () => {
  await Promise.all(SUPPORTED_APP_LANGUAGES.map((lang) => loadAppLanguage(lang)));
});

describe('ROOMTAG door openings between two rooms (rumareal-doeraabning-01)', () => {
  it('repro: single-line partition with 700, 900, and 1200 mm door openings measures only the clicked room (polyline and line outer walls)', () => {
    for (const outerAsPolyline of [true, false]) {
      for (const width of [700, 900, 1200]) {
        const doc = twoRoomsSingleLine(width, { outerAsPolyline });
        const beforeCount = doc.entities.length;
        const b = createRoomAreaTag(doc, { x: 6400, y: 2500 }, 'Room B');
        expect(b.tagEntity, `single-line outerPoly=${outerAsPolyline} w=${width}`).toBeTruthy();
        expect(b.area, `Room B area w=${width}`).toBeCloseTo(16, 4);
        expect(b.formattedArea).toBe('16.00 m²');
        expect(b.perimeter).toBeCloseTo(16.4, 4);
        expect(b.openings?.map((o) => Math.round(o.width))).toEqual([width]);
        expect(b.hasNeighbor).toBe(true);
        // No extra wall/bridge lines added to the drawing — only the two room tag texts
        expect(b.doc.entities.filter((e) => e.type === 'line')).toHaveLength(doc.entities.filter((e) => e.type === 'line').length);
        expect(b.doc.entities).toHaveLength(beforeCount + 2);

        // Clicking Room A after tagging Room B tags Room A (24.00 m2) independently
        const a = createRoomAreaTag(b.doc, { x: 2400, y: 2500 }, 'Room A');
        expect(a.tagEntity, `Room A w=${width}`).toBeTruthy();
        expect(a.area).toBeCloseTo(24, 4);
        expect(a.formattedArea).toBe('24.00 m²');
      }
    }
  });

  it('repro: double-line partition with 700, 900, and 1200 mm door openings (jambs, no jambs, polyline outer, wall rects) measures only the clicked room', () => {
    for (const width of [700, 900, 1200]) {
      for (const variant of [
        { jambs: true, outerAsPolyline: false },
        { jambs: false, outerAsPolyline: false },
        { jambs: true, outerAsPolyline: true },
        { asWallRects: true, outerAsPolyline: true },
      ]) {
        const doc = twoRoomsDoubleLine(width, variant);
        const beforeLines = doc.entities.filter((e) => e.type === 'line').length;
        const b = createRoomAreaTag(doc, { x: 6400, y: 2500 }, 'Room B');
        const label = `double w=${width} ${JSON.stringify(variant)}`;
        expect(b.tagEntity, label).toBeTruthy();
        // Inner ROOM B is (8000 - 4875) x 5000 = 3125 x 5000 mm = 15.625 m2
        expect(b.area, label).toBeCloseTo(15.625, 4);
        expect(b.formattedArea, label).toBe('15.63 m²');
        expect(b.openings?.map((o) => Math.round(o.width)), label).toEqual([width]);
        expect(b.hasNeighbor, label).toBe(true);
        expect(b.doc.entities.filter((e) => e.type === 'line'), label).toHaveLength(beforeLines);
      }
    }
  });

  it('command feedback names the closed opening width, marks the room, and offers one-click Include next room', () => {
    const doc = twoRoomsSingleLine(900, { outerAsPolyline: true });
    const st = startCommand('ROOMTAG', doc, new Set()).nextState!;
    const r = handleCommandPoint(st, { x: 6400, y: 2500 }, doc, 5);
    expect(r.docPatch).toBeDefined();
    expect(r.logs?.[0]).toContain('16.00 m²');
    expect(r.logs?.[0]).toContain('900 mm');
    expect(r.outcome?.tone).toBe('success');
    expect(r.outcome?.summary).toContain('900 mm');
    expect(r.outcome?.roomTagIncludeNeighbor).toBeDefined();
    expect(r.outcome?.roomTagIncludeNeighbor?.replacedIds).toHaveLength(2);
    expect(r.nextState?.roomTagMarks?.closed).toHaveLength(1);
    // One-click "Include next room" replaces the Room B tag with the combined 40.00 m2 area without adding wall lines
    const taggedDoc = r.docPatch!(doc);
    const merged = applyRoomTagIncludeNeighbor(taggedDoc, r.outcome!.roomTagIncludeNeighbor!);
    expect(merged).not.toBeNull();
    expect(merged!.summary).toContain('40.00 m²');
    expect(merged!.summary).toContain('900 mm');
    expect(merged!.doc.entities.filter((e) => e.type === 'line')).toHaveLength(doc.entities.filter((e) => e.type === 'line').length);
    const areaTexts = merged!.doc.entities.filter((e) => e.type === 'text' && /m²/.test(e.text)).map((e) => (e.type === 'text' ? e.text : ''));
    expect(areaTexts).toEqual(['40.00 m²']);

    // Double-line partition: one-click "Include next room" also opens BOTH face bridges and merges across the door pocket
    const dblDoc = twoRoomsDoubleLine(900, { jambs: true, outerAsPolyline: false });
    const dblSt = startCommand('ROOMTAG', dblDoc, new Set()).nextState!;
    const dblRes = handleCommandPoint(dblSt, { x: 6400, y: 2500 }, dblDoc, 5);
    expect(dblRes.outcome?.roomTagIncludeNeighbor).toBeDefined();
    const dblMerged = applyRoomTagIncludeNeighbor(dblRes.docPatch!(dblDoc), dblRes.outcome!.roomTagIncludeNeighbor!);
    expect(dblMerged).not.toBeNull();
    // Room A (23.625) + door pocket (0.15 * 0.9 = 0.135) + Room B (15.625) = 39.385 m2 (toFixed(2) -> 39.38)
    expect(dblMerged!.summary).toMatch(/39\.3[89] m²/);

    // All 13 languages translate the new ROOMTAG texts and button label
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang === 'en') continue;
      expect(trUi('Include next room', lang), `button ${lang}`).not.toBe('Include next room');
      expect(commandHistoryLine(r.logs![0], lang), `history ${lang}`).toContain('900 mm');
      expect(roomTagSummary(r.outcome!.summary, lang), `summary ${lang}`).not.toContain('only this room is measured');
      expect(roomTagSummary(merged!.summary, lang), `merged ${lang}`).not.toContain('Included the next room');
    }
  });

  it('ambiguous cases: wide opening (kitchen-living > 1200 mm) measures whole area and names the opening without silently guessing', () => {
    for (const doc of [twoRoomsSingleLine(1800, { outerAsPolyline: true }), twoRoomsDoubleLine(2200, { jambs: true })]) {
      const r = createRoomAreaTag(doc, { x: 6400, y: 2500 }, 'Kitchen-Living');
      expect(r.tagEntity).toBeTruthy();
      expect(r.area).toBeGreaterThan(35); // whole area, not split silently
      expect(r.openings ?? []).toHaveLength(0);
      expect(r.ambiguousOpenings?.length).toBeGreaterThanOrEqual(1);
      expect(r.ambiguousReason).toBe('wide');
      const st = startCommand('ROOMTAG', doc, new Set()).nextState!;
      const cmdRes = handleCommandPoint(st, { x: 6400, y: 2500 }, doc, 5);
      expect(cmdRes.outcome?.summary).toMatch(/1800 mm|2200 mm/);
      expect(cmdRes.outcome?.roomTagIncludeNeighbor).toBeUndefined();
      expect(cmdRes.nextState?.roomTagMarks?.gaps.length).toBeGreaterThanOrEqual(1);
    }
  });

  it('ambiguous cases: multiple openings between the same two rooms measure whole area and report the openings', () => {
    // 8000 x 5000 plan with two 900 mm openings in the same partition wall between Room A and Room B
    const doc = createBlankDocument('MultiOpenings', 'mm');
    addClosedPoly(doc, [[0, 0], [8000, 0], [8000, 5000], [0, 5000]]);
    addLine(doc, [4800, 0], [4800, 1000]);
    // 900 mm opening 1000..1900
    addLine(doc, [4800, 1900], [4800, 3100]);
    // 900 mm opening 3100..4000
    addLine(doc, [4800, 4000], [4800, 5000]);
    const r = createRoomAreaTag(doc, { x: 6400, y: 2500 }, 'Open Plan');
    expect(r.tagEntity).toBeTruthy();
    expect(r.area).toBeCloseTo(40, 4);
    expect(r.ambiguousOpenings?.length).toBeGreaterThanOrEqual(2);
    expect(r.ambiguousReason).toBe('multiple');
  });

  it('independent area verification in mm, m, and inches, plus slanted partition wall and interior column', () => {
    // 1) Meters: 8.0 x 5.0 m, partition at x = 4.8 m with 0.9 m door
    expect(roomOpeningLimitInUnits('m')).toBeCloseTo(1.2, 6);
    const mDoc = twoRoomsSingleLine(900, { units: 'm', scale: 0.001 });
    const mRes = createRoomAreaTag(mDoc, { x: 6.4, y: 2.5 }, 'Rum B');
    const expectedM = independentPolygonArea([[4.8, 0], [8.0, 0], [8.0, 5.0], [4.8, 5.0]]);
    expect(mRes.area).toBeCloseTo(expectedM, 6);
    expect(mRes.openings?.[0].width).toBeCloseTo(0.9, 6);

    // 2) Inches: 240 x 180 in (= 300 ft2 total), partition at x = 144 in with 36 in door (36 in <= 47.24 in)
    // Room B = 96 x 180 in = 17280 in2 = 120.00 ft2
    expect(roomOpeningLimitInUnits('in')).toBeCloseTo(1200 / 25.4, 6);
    const inDoc = createBlankDocument('InchesPlan', 'in');
    addClosedPoly(inDoc, [[0, 0], [240, 0], [240, 180], [0, 180]]);
    addLine(inDoc, [144, 0], [144, 60]);
    addLine(inDoc, [144, 96], [144, 180]);
    const inRes = createRoomAreaTag(inDoc, { x: 190, y: 90 }, 'Room B');
    const expectedFt2 = independentPolygonArea([[144, 0], [240, 0], [240, 180], [144, 180]]) / 144;
    expect(inRes.area).toBeCloseTo(expectedFt2, 5);
    expect(inRes.formattedArea).toBe('120.00 ft²');
    expect(inRes.openings?.[0].width).toBeCloseTo(36, 4);

    // 3) Slanted partition wall (from (4000,0) to (5500,5000)) with a 900 mm door along the slant, plus a 500x500 column in Room B
    const slantDoc = createBlankDocument('SlantCol', 'mm');
    addClosedPoly(slantDoc, [[0, 0], [8000, 0], [8000, 5000], [0, 5000]]);
    const sx = 1500, sy = 5000, sLen = Math.hypot(sx, sy);
    const ux = sx / sLen, uy = sy / sLen;
    const tA = 1800, tB = 2700; // 900 mm opening along the slanted wall
    addLine(slantDoc, [4000, 0], [4000 + ux * tA, uy * tA]);
    addLine(slantDoc, [4000 + ux * tB, uy * tB], [5500, 5000]);
    // 500 x 500 mm column inside Room B
    addClosedPoly(slantDoc, [[6200, 2000], [6700, 2000], [6700, 2500], [6200, 2500]]);
    const slantRes = createRoomAreaTag(slantDoc, { x: 7000, y: 2500 }, 'Slanted B');
    const expectedSlantM2 =
      independentPolygonArea(
        [[4000, 0], [8000, 0], [8000, 5000], [5500, 5000]],
        [[[6200, 2000], [6700, 2000], [6700, 2500], [6200, 2500]]],
      ) / 1e6;
    expect(slantRes.area).toBeCloseTo(expectedSlantM2, 4);
    expect(slantRes.openings?.map((o) => Math.round(o.width))).toEqual([900]);
  });

  it('AREA/BOUNDARY/HATCH boundary detection is unchanged and MLINE with real door (WALLOPENING) keeps exact same area', () => {
    // 1) detectEnclosedLoops (used by HATCH and BOUNDARY) still sees the full unbridged 40 m2 area
    const doc = twoRoomsSingleLine(900, { outerAsPolyline: true });
    const rawLoops = detectEnclosedLoops(doc, { x: 6400, y: 2500 });
    expect(rawLoops).toBeTruthy();
    const rawAreaM2 = independentPolygonArea(rawLoops![0].map((p) => [p.x, p.y] as P)) / 1e6;
    expect(rawAreaM2).toBeCloseTo(40, 4);

    // 2) MLINE walls + real door via WALLOPENING (plantegning-aabninger-01): unchanged area
    const mDoc = createBlankDocument('MlinePlan', 'mm');
    const outerWall: MLineEntity = {
      ...makeBaseProps(mDoc),
      id: createId(),
      type: 'mline',
      points: [{ x: -75, y: -75 }, { x: 8075, y: -75 }, { x: 8075, y: 5075 }, { x: -75, y: 5075 }],
      width: 150,
      justification: 'zero',
      closed: true,
      caps: true,
    };
    const partWall: MLineEntity = {
      ...makeBaseProps(mDoc),
      id: createId(),
      type: 'mline',
      points: [{ x: 4800, y: 0 }, { x: 4800, y: 5000 }],
      width: 150,
      justification: 'zero',
      closed: false,
      caps: true,
    };
    mDoc.entities.push(outerWall, partWall);
    const doorSym = getAllBuiltInSymbols().find((v) => v.id === 'DOOR-SINGLE-90')!;
    mDoc.blocks[doorSym.block.name] = doorSym.block;
    const door: InsertEntity = {
      ...makeBaseProps(mDoc),
      id: createId(),
      type: 'insert',
      blockName: doorSym.block.name,
      position: { x: 4800, y: 2500 },
      scaleX: 10,
      scaleY: 10,
      rotation: Math.PI / 2,
    };
    mDoc.entities.push(door);
    const withOpening = insertSmartWallOpening(mDoc, partWall.id, door.id).doc;
    const r = createRoomAreaTag(withOpening, { x: 6400, y: 2500 }, 'MLINE Room B');
    expect(r.tagEntity).toBeTruthy();
    expect(r.area).toBeCloseTo(15.625, 3);
  });

  it('5,000-object floor plan stays near-linear relative to a 500-object plan', () => {
    const buildGridPlan = (targetEntities: number): CadDocument => {
      const doc = twoRoomsSingleLine(900, { outerAsPolyline: true });
      // Add many non-overlapping background grid/furniture lines away from the test room
      let n = doc.entities.length;
      let col = 0;
      while (n < targetEntities) {
        const bx = 12000 + (col % 50) * 1000;
        const by = Math.floor(col / 50) * 1000;
        addLine(doc, [bx, by], [bx + 600, by]);
        n++;
        col++;
      }
      return doc;
    };
    const small = buildGridPlan(500);
    const large = buildGridPlan(5000);
    // Warm up JIT
    createRoomAreaTag(small, { x: 6400, y: 2500 }, 'Warm');
    const t0 = performance.now();
    const rSmall = createRoomAreaTag(small, { x: 6400, y: 2500 }, 'Small');
    const dtSmall = Math.max(1, performance.now() - t0);
    const t1 = performance.now();
    const rLarge = createRoomAreaTag(large, { x: 6400, y: 2500 }, 'Large');
    const dtLarge = performance.now() - t1;
    expect(rSmall.area).toBeCloseTo(16, 4);
    expect(rLarge.area).toBeCloseTo(16, 4);
    // Relative scaling check (never a brittle fixed ms threshold): 10x objects must stay well below quadratic (100x)
    expect(dtLarge / dtSmall).toBeLessThan(35);
  });

  it('extra edge cases: corner door, 3-room hallway, bedroom+kitchen-living, half-wall divider, exterior+interior doors, column kept on merge', () => {
    // 1) Corner door in single-line partition (0..900 mm open at bottom)
    const cornerDoc = twoRoomsSingleLine(900, { outerAsPolyline: true, doorCenterY: 450 });
    const cornerRes = createRoomAreaTag(cornerDoc, { x: 6400, y: 2500 }, 'Corner B');
    expect(cornerRes.area).toBeCloseTo(16, 4);
    expect(cornerRes.hasNeighbor).toBe(true);

    // 2) 3-room plan: Bedroom (0..3000) | 900 mm door | Hall (3000..5000) | 900 mm door | Living (5000..8000), height 5000
    const threeDoc = createBlankDocument('ThreeRooms', 'mm');
    addClosedPoly(threeDoc, [[0, 0], [8000, 0], [8000, 5000], [0, 5000]]);
    addLine(threeDoc, [3000, 0], [3000, 1200]);
    addLine(threeDoc, [3000, 2100], [3000, 5000]);
    addLine(threeDoc, [5000, 0], [5000, 1200]);
    addLine(threeDoc, [5000, 2100], [5000, 5000]);
    const hall = createRoomAreaTag(threeDoc, { x: 4000, y: 2500 }, 'Hall');
    expect(hall.area).toBeCloseTo(10, 4); // 2 x 5 m = 10 m2 (two DIFFERENT neighbors -> both closed)
    expect(hall.openings?.map((o) => Math.round(o.width))).toEqual([900, 900]);
    expect(hall.hasNeighbor).toBe(true);

    // 3) Bedroom (900 mm door) + Living + wide 2000 mm opening to Kitchen
    const mixDoc = createBlankDocument('MixPlan', 'mm');
    addClosedPoly(mixDoc, [[0, 0], [8000, 0], [8000, 5000], [0, 5000]]);
    addLine(mixDoc, [3000, 0], [3000, 1200]);
    addLine(mixDoc, [3000, 2100], [3000, 5000]); // 900 mm bedroom door
    addLine(mixDoc, [5000, 0], [5000, 1000]);
    addLine(mixDoc, [5000, 3000], [5000, 5000]); // 2000 mm kitchen-living opening
    const living = createRoomAreaTag(mixDoc, { x: 4000, y: 2500 }, 'Living-Kitchen');
    expect(living.area).toBeCloseTo(25, 4); // Living (10) + Kitchen (15) = 25 m2; Bedroom (15) stays out!
    expect(living.openings?.map((o) => Math.round(o.width))).toEqual([900]);
    expect(living.ambiguousOpenings?.map((o) => Math.round(o.width))).toEqual([2000]);
    expect(living.ambiguousReason).toBe('wide');

    // 4) Half-wall kitchen-living divider (2500 mm wall, 2500 mm open passage)
    const halfDoc = createBlankDocument('HalfWall', 'mm');
    addClosedPoly(halfDoc, [[0, 0], [8000, 0], [8000, 5000], [0, 5000]]);
    addLine(halfDoc, [4800, 2500], [4800, 5000]);
    const halfRes = createRoomAreaTag(halfDoc, { x: 6400, y: 2500 }, 'Alrum');
    expect(halfRes.area).toBeCloseTo(40, 4);
    expect(halfRes.ambiguousOpenings?.map((o) => Math.round(o.width))).toEqual([2500]);
    expect(halfRes.ambiguousReason).toBe('wide');

    // 5) Open exterior door (900 mm) AND open interior door (900 mm): Room B = 16 m2, Include next room = 40 m2 (exterior stays closed)
    const extDoc = createBlankDocument('ExtInt', 'mm');
    addLine(extDoc, [0, 0], [1000, 0]);
    addLine(extDoc, [1900, 0], [8000, 0]); // 900 mm exterior door in Room A
    addLine(extDoc, [8000, 0], [8000, 5000]);
    addLine(extDoc, [8000, 5000], [0, 5000]);
    addLine(extDoc, [0, 5000], [0, 0]);
    addLine(extDoc, [4800, 0], [4800, 1200]);
    addLine(extDoc, [4800, 2100], [4800, 5000]); // 900 mm interior door
    const extSt = startCommand('ROOMTAG', extDoc, new Set()).nextState!;
    const extClick = handleCommandPoint(extSt, { x: 6400, y: 2500 }, extDoc, 5);
    expect(extClick.logs?.[0]).toContain('16.00 m²');
    expect(extClick.outcome?.roomTagIncludeNeighbor).toBeDefined();
    const extMerged = applyRoomTagIncludeNeighbor(extClick.docPatch!(extDoc), extClick.outcome!.roomTagIncludeNeighbor!);
    expect(extMerged?.summary).toContain('40.00 m²');

    // 6) Column inside Room B stays subtracted both before and after Include next room
    const colDoc = twoRoomsSingleLine(900, { outerAsPolyline: true });
    addClosedPoly(colDoc, [[6200, 2000], [6600, 2000], [6600, 2400], [6200, 2400]]); // 0.16 m2 column
    const colSt = startCommand('ROOMTAG', colDoc, new Set()).nextState!;
    const colClick = handleCommandPoint(colSt, { x: 7200, y: 2500 }, colDoc, 5);
    expect(colClick.logs?.[0]).toContain('15.84 m²');
    const colMerged = applyRoomTagIncludeNeighbor(colClick.docPatch!(colDoc), colClick.outcome!.roomTagIncludeNeighbor!);
    expect(colMerged?.summary).toContain('39.84 m²');
  });

  it('User Test R1 regressions: Include next room absorbs already-tagged neighbor without overlap and Undo restores tagged count', () => {
    const dblDoc = twoRoomsDoubleLine(900, { jambs: true, outerAsPolyline: false });
    const s0 = startCommand('ROOMTAG', dblDoc, new Set()).nextState!;
    // Tag Room A first (count -> 1)
    const rA = handleCommandPoint(s0, { x: 2000, y: 2500 }, dblDoc, 5);
    const docAfterA = rA.docPatch!(dblDoc);
    expect(rA.nextState?.numbers?.[0]).toBe(1);
    // Tag Room B second (count -> 2)
    const rB = handleCommandPoint(rA.nextState!, { x: 6400, y: 2500 }, docAfterA, 5);
    const docAfterB = rB.docPatch!(docAfterA);
    expect(rB.nextState?.numbers?.[0]).toBe(2);
    expect(docAfterB.entities.filter((e) => e.type === 'text' && /m²/.test(e.text))).toHaveLength(2);

    // Click "Include next room": replaces BOTH Room B and already-tagged Room A with ONE clean combined tag (no overlap)
    const merged = applyRoomTagIncludeNeighbor(docAfterB, rB.outcome!.roomTagIncludeNeighbor!);
    expect(merged).not.toBeNull();
    expect(merged!.absorbedTags).toBe(1);
    const mergedAreaTexts = merged!.doc.entities.filter((e) => e.type === 'text' && /m²/.test(e.text));
    const mergedNameTexts = merged!.doc.entities.filter((e) => e.type === 'text' && e.layer === 'A-ROOM' && !/m²/.test(e.text));
    expect(mergedAreaTexts).toHaveLength(1);
    expect(mergedNameTexts).toHaveLength(1);

    // Active ROOMTAG state updates count from 2 -> 1 and records on commandUndoHistory so Undo restores "(2 tagged)"
    const afterMergeState = recordRepeatingCommandStep(
      rB.nextState!,
      roomTagStateAfterIncludeNeighbor(rB.nextState!, merged!.absorbedTags, merged!.doc.settings.units),
    )!;
    expect(afterMergeState.numbers?.[0]).toBe(1);
    expect(afterMergeState.prompt).toContain('(1 tagged)');

    // Undo of "Include next room" while ROOMTAG is still active restores "(2 tagged)" (not "(1 tagged)")
    const undone = undoActiveCommand(afterMergeState, merged!.doc, null, 5);
    expect(undone.nextState?.numbers?.[0]).toBe(2);
    expect(undone.nextState?.prompt).toContain('(2 tagged)');
    expect(undone.nextState?.roomTagMarks?.closed).toHaveLength(1);
    const redone = redoInActiveCommand(undone.nextState!, merged!.doc);
    expect(redone?.numbers?.[0]).toBe(1);
    expect(redone?.roomTagMarks).toBeUndefined();
  });

  it('every ROOMTAG sentence key translates in all 13 languages', () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang === 'en') continue;
      for (const key of Object.keys(ROOMTAG_TEXT) as RoomTagTextKey[]) {
        if (key === 'taggedCount') continue;
        const vars: Record<string, string> = {};
        for (const m of ROOMTAG_TEXT[key].matchAll(/\{(\w+)\}/g)) {
          vars[m[1]] = m[1] === 'count' ? '3' : m[1] === 'name' ? 'Kitchen' : '900 mm';
        }
        const line = roomTagLine(roomTagSentence(key, vars));
        if (key.startsWith('pick') || key.startsWith('ask')) continue;
        expect(commandHistoryLine(line, lang), `${lang}.${key}`).not.toBe(line);
      }
    }
  });
});

describe('Replacing complete room labels', () => {
  for (const [w, h, gap, name, total] of [
    [1400, 3000, 900, 'Hall / Kontor', '18.60 m²'],
    [850, 1700, 700, 'Teknisk rum', '9.61 m²'],
  ] as const) {
    for (const neighborFirst of [false, true]) {
      it(`replaces all parts, including outside leaders, width ${w}, same-name neighbor first ${neighborFirst}`, () => {
        let doc = createEmptyFloorPlanSheetMm('Rooms');
        const x = 4800;
        addClosedPoly(doc, [[0, 0], [x + w, 0], [x + w, h], [0, h]]);
        addLine(doc, [x, 0], [x, (h - gap) / 2]);
        addLine(doc, [x, (h + gap) / 2], [x, h]);
        const state = { ...startCommand('ROOMTAG', doc, new Set()).nextState!, pendingText: name };
        const first = handleCommandPoint(state, { x: x + w / 2, y: h / 2 }, doc, 5);
        doc = first.docPatch!(doc);
        const parts = doc.entities.filter(e => e.layer === 'A-ROOM');
        expect(parts.filter(e => e.type === 'text').length).toBeGreaterThan(2);
        expect(parts.some(e => e.type === 'leader')).toBe(w === 850);
        let offer = first.outcome!.roomTagIncludeNeighbor!;
        if (neighborFirst) {
          doc = deserializeProject(serializeProject(doc));
          const other = handleCommandPoint(first.nextState!, { x: 2000, y: h / 2 }, doc, 5);
          doc = other.docPatch!(doc);
          offer = other.outcome!.roomTagIncludeNeighbor!;
        }
        const original = doc.entities.slice();
        const merged = applyRoomTagIncludeNeighbor(doc, offer)!;
        expect(merged.absorbedTags).toBe(Number(neighborFirst));
        expect(doc.entities).toEqual(original);
        for (const opened of [merged.doc, deserializeProject(serializeProject(merged.doc)), parseDxf(writeDxf(merged.doc))]) {
          const label = opened.entities.filter(e => e.layer === 'A-ROOM');
          expect(label.map(e => e.type === 'text' ? e.text : e.type)).toEqual([name, total]);
        }
        const notes: CadEntity[] = [
          { ...makeBaseProps(doc), type: 'text', layer: 'A-ROOM', text: '4.20 m²', position: { x: 1200, y: 450 }, height: 120, rotation: 0, align: 'center' },
          { ...makeBaseProps(doc), type: 'leader', layer: 'A-ROOM', points: [{ x: 1200, y: 240 }, { x: 1300, y: 420 }], text: '', textHeight: 120, arrowSize: 10 },
        ];
        const withNotes = applyRoomTagIncludeNeighbor({ ...doc, entities: [...doc.entities, ...notes] }, offer)!;
        for (const note of notes) expect(withNotes.doc.entities).toContain(note);
        const changed = { ...doc, entities: doc.entities.map(e => e.id === offer.replacedIds[0] && e.type === 'text' ? { ...e, text: 'Manual note' } : e) };
        expect(applyRoomTagIncludeNeighbor(changed, offer)).toBeNull();
        const stale = { ...doc, entities: doc.entities.filter(e => e.id !== offer.replacedIds[0]) };
        expect(applyRoomTagIncludeNeighbor(stale, offer)).toBeNull();
      });
    }
  }
});
