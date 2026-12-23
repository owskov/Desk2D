import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  CadDocument,
  CadEntity,
  createBlankDocument,
  createId,
  getAllBuiltInSymbols,
  InsertEntity,
  loadAppLanguage,
  makeBaseProps,
  MLineEntity,
  ROOMTAG_TEXT,
  roomTagLine,
  roomTagSentence,
  roomTagSummary,
  SUPPORTED_APP_LANGUAGES,
  trUi,
  type RoomTagTextKey,
} from '@core/index';
import { commandHistoryLine, commandOptionLabel, commandPrompt } from '@core/commandDisplay';
import { createRoomAreaTag, findWallOpenings, insertSmartWallOpening } from '@niche/index';
import { handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState } from './commandRunner';
import { computeSymbolDomainPreview, setRoomTagOpeningMm } from './symbolDomainCommands';

/**
 * ROOMTAG across door openings. The test room is 4000 × 3000 mm between the inner wall faces with 115 mm walls and a
 * 900 mm door opening in the bottom wall (x 500…1400). Known figures:
 *   area      = 4.000 m × 3.000 m = 12.00 m² (measured to the wall face; the opening adds nothing, the pocket between
 *               the jambs is outside the room)
 *   perimeter = 2 × (4.000 + 3.000) = 14.00 m (the bridge across the 0.90 m opening is part of it, so the perimeter is
 *               the same as for a closed room; the wall face alone is 13.10 m)
 */
type P = [number, number];

function line(doc: CadDocument, a: P, b: P): CadEntity {
  const e = { ...makeBaseProps(doc), id: createId(), type: 'line', p1: { x: a[0], y: a[1] }, p2: { x: b[0], y: b[1] } } as CadEntity;
  doc.entities.push(e);
  return e;
}

function lineRoom(opts: { door?: [number, number]; jambs?: boolean; single?: boolean; frame?: boolean; wall?: number } = {}): CadDocument {
  const doc = createBlankDocument('Plan', 'mm');
  const t = opts.wall ?? 115;
  const [d0, d1] = opts.door ?? [500, 1400];
  line(doc, [4000, 0], [4000, 3000]);
  line(doc, [4000, 3000], [0, 3000]);
  line(doc, [0, 3000], [0, 0]);
  if (d0 > 0) line(doc, [0, 0], [d0, 0]);
  line(doc, [d1, 0], [4000, 0]);
  if (!opts.single) {
    line(doc, [4000 + t, -t], [4000 + t, 3000 + t]);
    line(doc, [4000 + t, 3000 + t], [-t, 3000 + t]);
    line(doc, [-t, 3000 + t], [-t, -t]);
    if (d0 > 0) line(doc, [-t, -t], [d0, -t]);
    line(doc, [d1, -t], [4000 + t, -t]);
    if (opts.jambs !== false) {
      if (d0 > 0) line(doc, [d0, 0], [d0, -t]);
      line(doc, [d1, 0], [d1, -t]);
    }
  }
  if (opts.frame) {
    doc.entities.push({
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [{ x: -5000, y: -5000 }, { x: 9000, y: -5000 }, { x: 9000, y: 8000 }, { x: -5000, y: 8000 }],
    } as CadEntity);
  }
  return doc;
}

function addDoor(doc: CadDocument, x: number, y: number): InsertEntity {
  const s = getAllBuiltInSymbols().find((v) => v.id === 'DOOR-SINGLE-90')!;
  doc.blocks[s.block.name] = s.block;
  const ins: InsertEntity = { ...makeBaseProps(doc), id: createId(), type: 'insert', blockName: s.block.name, position: { x, y }, scaleX: 10, scaleY: 10, rotation: 0 };
  doc.entities.push(ins);
  return ins;
}

/** A closed MLINE whose centre line is 75 mm outside the 4000 × 3000 inner face (150 mm wall). */
function mlineRoom(): { doc: CadDocument; wall: MLineEntity } {
  const doc = createBlankDocument('Plan', 'mm');
  const wall = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'mline',
    points: [{ x: -75, y: -75 }, { x: 4075, y: -75 }, { x: 4075, y: 3075 }, { x: -75, y: 3075 }],
    width: 150,
    justification: 'zero',
    closed: true,
    caps: true,
  } as MLineEntity;
  doc.entities.push(wall);
  return { doc, wall };
}

const CENTRE = { x: 2000, y: 1500 };

afterEach(() => setRoomTagOpeningMm(1200));
beforeAll(async () => {
  await Promise.all(SUPPORTED_APP_LANGUAGES.map((lang) => loadAppLanguage(lang)));
});

describe('ROOMTAG finds a room across door openings', () => {
  it('known figures: 4000 × 3000 room with a 900 mm door = 12.00 m², perimeter 14.00 m across the opening', () => {
    const r = createRoomAreaTag(lineRoom(), CENTRE, 'Bedroom');
    expect(r.tagEntity).toBeDefined();
    expect(r.area).toBeCloseTo(12, 6);
    expect(r.formattedArea).toBe('12.00 m²');
    expect(r.perimeter).toBeCloseTo(14, 6);
    expect(r.formattedPerimeter).toBe('14.00 m');
    expect(r.openings).toHaveLength(1);
    expect(r.openings![0].width).toBeCloseTo(900, 6);
    // the bridge lies on the inner wall face (y = 0), so the area stops at the wall face
    expect(r.openings![0].a.y).toBeCloseTo(0, 6);
    expect(r.openings![0].b.y).toBeCloseTo(0, 6);
    // nothing is added to the drawing except the tag (no helper line is left behind)
    expect(r.doc.entities.filter((e) => e.type === 'line')).toHaveLength(lineRoom().entities.length);
  });

  it('the same 12.00 m² without jambs, with single-line walls, with a frame around the plan and with a door in the corner', () => {
    for (const opts of [{ jambs: false }, { single: true }, { frame: true }, { single: true, frame: true }, { door: [0, 900] as [number, number] }, { door: [0, 900] as [number, number], single: true }]) {
      const r = createRoomAreaTag(lineRoom(opts), CENTRE);
      expect(r.tagEntity, JSON.stringify(opts)).toBeDefined();
      expect(r.area, JSON.stringify(opts)).toBeCloseTo(12, 6);
      expect(r.perimeter, JSON.stringify(opts)).toBeCloseTo(14, 6);
      expect(r.openings?.map((o) => Math.round(o.width)), JSON.stringify(opts)).toEqual([900]);
    }
  });

  it('a closed room is tagged as before: no openings, same area', () => {
    const r = createRoomAreaTag(lineRoom({ door: [500, 500] }), CENTRE);
    expect(r.area).toBeCloseTo(12, 6);
    expect(r.openings ?? []).toHaveLength(0);
  });

  it('MLINE wall with a door cut by WALLOPENING: 12.00 m², also after the door symbol is erased', () => {
    const { doc, wall } = mlineRoom();
    const door = addDoor(doc, 1500, -75);
    const cut = insertSmartWallOpening(doc, wall.id, door.id).doc;
    const withDoor = createRoomAreaTag(cut, CENTRE);
    expect(withDoor.area).toBeCloseTo(12, 6);
    expect(withDoor.perimeter).toBeCloseTo(14, 6);
    const noDoor: CadDocument = { ...cut, entities: cut.entities.filter((e) => e.id !== door.id) };
    const r = createRoomAreaTag(noDoor, CENTRE);
    expect(r.area).toBeCloseTo(12, 6);
    expect(r.perimeter).toBeCloseTo(14, 6);
  });

  it('MLINE walls drawn as one open run with a 900 mm gap (capped ends) close across the gap', () => {
    const doc = createBlankDocument('Plan', 'mm');
    doc.entities.push({
      ...makeBaseProps(doc),
      id: createId(),
      type: 'mline',
      points: [{ x: 1400, y: -75 }, { x: 4075, y: -75 }, { x: 4075, y: 3075 }, { x: -75, y: 3075 }, { x: -75, y: -75 }, { x: 500, y: -75 }],
      width: 150,
      justification: 'zero',
      closed: false,
      caps: true,
    } as MLineEntity);
    const r = createRoomAreaTag(doc, CENTRE);
    expect(r.area).toBeCloseTo(12, 6);
    expect(r.perimeter).toBeCloseTo(14, 6);
    expect(r.openings?.map((o) => Math.round(o.width))).toEqual([900]);
  });

  it('wider than the opening width: no tag, the gap is reported (and closed once the width allows it)', () => {
    const doc = lineRoom({ door: [500, 2300] });
    const r = createRoomAreaTag(doc, CENTRE);
    expect(r.tagEntity).toBeFalsy();
    expect(r.doc).toBe(doc);
    expect(r.gaps?.map((g) => Math.round(g.width))).toEqual([1800]);
    const framed = createRoomAreaTag(lineRoom({ door: [500, 2300], frame: true }), CENTRE);
    expect(framed.tagEntity).toBeFalsy();
    expect(framed.gaps?.map((g) => Math.round(g.width))).toEqual([1800]);
    const wide = createRoomAreaTag(doc, CENTRE, 'Room', { maxOpening: 2000 });
    expect(wide.area).toBeCloseTo(12, 6);
    expect(wide.perimeter).toBeCloseTo(14, 6);
  });

  it('opening width 0 closes nothing', () => {
    const r = createRoomAreaTag(lineRoom(), CENTRE, 'Room', { maxOpening: 0 });
    expect(r.tagEntity).toBeFalsy();
    expect(r.gaps?.map((g) => Math.round(g.width))).toEqual([900]);
  });

  it('never tags an open area: outside the building, or inside the door pocket', () => {
    const outside = createRoomAreaTag(lineRoom(), { x: 2000, y: -2000 });
    expect(outside.tagEntity).toBeFalsy();
    expect(outside.openEnds?.length ?? 0).toBeGreaterThan(0);
    const pocket = createRoomAreaTag(lineRoom(), { x: 900, y: -50 });
    expect(pocket.tagEntity).toBeFalsy();
    expect(pocket.inOpening).toBe(true);
    // a U of walls with no fourth side is not a room
    const u = createBlankDocument('U', 'mm');
    line(u, [0, 0], [4000, 0]);
    line(u, [4000, 0], [4000, 3000]);
    line(u, [0, 0], [0, 3000]);
    const open = createRoomAreaTag(u, CENTRE);
    expect(open.tagEntity).toBeFalsy();
  });

  it('a counter front line and an alcove do not split or shrink a closed room', () => {
    const doc = lineRoom({ door: [500, 500] });
    // counter front 600 mm from the back wall, joined to it at the right end; its left end stops 600 mm short of
    // the side wall: that is not a door between two wall ends, so the room stays one 12.00 m² room
    line(doc, [600, 3000 - 600], [3400, 3000 - 600]);
    line(doc, [3400, 3000 - 600], [3400, 3000]);
    const r = createRoomAreaTag(doc, CENTRE);
    expect(r.area).toBeCloseTo(12, 6);
    expect(r.openings ?? []).toHaveLength(0);
    // a 1000 mm wide, 400 mm deep alcove in the right wall belongs to the room
    const alcove = createBlankDocument('Alcove', 'mm');
    line(alcove, [0, 0], [4000, 0]);
    line(alcove, [4000, 0], [4000, 1000]);
    line(alcove, [4000, 1000], [4400, 1000]);
    line(alcove, [4400, 1000], [4400, 2000]);
    line(alcove, [4400, 2000], [4000, 2000]);
    line(alcove, [4000, 2000], [4000, 3000]);
    line(alcove, [4000, 3000], [0, 3000]);
    line(alcove, [0, 3000], [0, 0]);
    const a = createRoomAreaTag(alcove, CENTRE);
    expect(a.area).toBeCloseTo(12.4, 6);
    expect(a.openings ?? []).toHaveLength(0);
  });

  it('a column, a box or a kitchen island near a wall is no wall end: the room keeps its full area', () => {
    const rect = (doc: CadDocument, x0: number, y0: number, x1: number, y1: number) =>
      doc.entities.push({ ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true, vertices: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] } as CadEntity);
    // the Suite 08 L-shaped room: 6000 × 3000 + 3000 × 2000 = 24 m², minus a 300 × 300 column 1000 mm from two walls
    const l = createBlankDocument('L', 'mm');
    l.entities.push({ ...makeBaseProps(l), id: createId(), type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 3000 }, { x: 3000, y: 3000 }, { x: 3000, y: 5000 }, { x: 0, y: 5000 }] } as CadEntity);
    rect(l, 1000, 1000, 1300, 1300);
    const col = createRoomAreaTag(l, { x: 1400, y: 1150 });
    expect(col.formattedArea).toBe('23.91 m²');
    expect(col.openings ?? []).toHaveLength(0);
    // a 300 × 600 column, and a 600 × 2400 kitchen island 1000 mm from the side wall
    const room = lineRoom({ door: [500, 500] });
    rect(room, 1000, 1000, 1300, 1600);
    rect(room, 2000, 400, 2600, 2800);
    const r = createRoomAreaTag(room, { x: 3300, y: 1500 });
    expect(r.area).toBeCloseTo(12 - 0.18 - 1.44, 6);
    expect(r.openings ?? []).toHaveLength(0);
  });

  it('a click in the band between two wall faces or inside a column is no room (User Test R1 S1)', () => {
    const doc = lineRoom(); // closed wall band: 115 mm between the faces, around the room and the door jambs
    const band = createRoomAreaTag(doc, { x: -57, y: 1500 });
    expect(band.tagEntity).toBeFalsy();
    expect(band.inWall).toBe(true);
    expect(band.doc).toBe(doc);
    const withColumn = lineRoom({ door: [500, 500] });
    withColumn.entities.push({ ...makeBaseProps(withColumn), id: createId(), type: 'polyline', closed: true, vertices: [{ x: 1000, y: 1000 }, { x: 1500, y: 1000 }, { x: 1500, y: 1500 }, { x: 1000, y: 1500 }] } as CadEntity);
    const col = createRoomAreaTag(withColumn, { x: 1250, y: 1250 });
    expect(col.tagEntity).toBeFalsy();
    expect(col.inWall).toBe(true);
    // the room around the column is still tagged, net of the column
    expect(createRoomAreaTag(withColumn, { x: 3000, y: 2000 }).area).toBeCloseTo(11.75, 6);
    // a small but real room (WC 900 × 1200 = 1.08 m²) is tagged
    const wc = createBlankDocument('WC', 'mm');
    wc.entities.push({ ...makeBaseProps(wc), id: createId(), type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 900, y: 0 }, { x: 900, y: 1200 }, { x: 0, y: 1200 }] } as CadEntity);
    expect(createRoomAreaTag(wc, { x: 450, y: 600 }).area).toBeCloseTo(1.08, 6);
  });

  it('a wall pier between two doors closes both openings', () => {
    const doc = createBlankDocument('Pier', 'mm');
    const t = 115;
    line(doc, [4000, 0], [4000, 3000]);
    line(doc, [4000, 3000], [0, 3000]);
    line(doc, [0, 3000], [0, 0]);
    line(doc, [4000 + t, -t], [4000 + t, 3000 + t]);
    line(doc, [4000 + t, 3000 + t], [-t, 3000 + t]);
    line(doc, [-t, 3000 + t], [-t, -t]);
    // bottom wall: 0…500 | door 900 | pier 1400…1900 | door 900 | 2800…4000, with jambs
    for (const [x0, x1] of [[0, 500], [1400, 1900], [2800, 4000]] as Array<[number, number]>) {
      line(doc, [x0 === 0 ? 0 : x0, 0], [x1, 0]);
      line(doc, [x0 === 0 ? -t : x0, -t], [x1 === 4000 ? 4000 + t : x1, -t]);
      if (x0 > 0) line(doc, [x0, 0], [x0, -t]);
      if (x1 < 4000) line(doc, [x1, 0], [x1, -t]);
    }
    const r = createRoomAreaTag(doc, CENTRE);
    expect(r.area).toBeCloseTo(12, 6);
    expect(r.perimeter).toBeCloseTo(14, 6);
    expect(r.openings?.map((o) => Math.round(o.width))).toEqual([900, 900]);
  });

  it('findWallOpenings sees the jambs of the door as one 900 mm opening on the inner face', () => {
    const scan = findWallOpenings(lineRoom(), { maxWidth: 1200 });
    const inner = scan.bridges.filter((b) => Math.abs(b.a.y) < 1e-6 && Math.abs(b.b.y) < 1e-6);
    expect(inner.map((b) => Math.round(b.width))).toEqual([900]);
  });
});

describe('ROOMTAG command: markers, opening width and messages', () => {
  const start = (doc: CadDocument): ActiveCommandState => startCommand('ROOMTAG', doc, new Set()).nextState!;

  it('a tagged room reports area, perimeter and the closed opening, and marks the bridge', () => {
    const doc = lineRoom();
    const r = handleCommandPoint(start(doc), CENTRE, doc, 5);
    expect(r.docPatch).toBeDefined();
    expect(r.logs?.[0]).toContain('12.00 m², perimeter 14.00 m.');
    expect(r.logs?.[0]).toContain('Door opening 900 mm closed along the wall face');
    expect(r.outcome?.tone).toBe('success');
    expect(r.outcome?.gapPoints).toHaveLength(2);
    expect(r.nextState?.roomTagMarks?.closed).toHaveLength(1);
    const preview = computeSymbolDomainPreview(r.nextState!, CENTRE, doc, 1);
    expect(preview?.rubberBands).toEqual([{ p1: r.nextState!.roomTagMarks!.closed[0][0], p2: r.nextState!.roomTagMarks!.closed[0][1], color: '#22c55e', dashed: true }]);
  });

  it('a gap that is too wide: no tag, a warning that stays, markers on the gap and a zoom target', () => {
    const doc = lineRoom({ door: [500, 2300] });
    const r = handleCommandPoint(start(doc), CENTRE, doc, 5);
    expect(r.docPatch).toBeUndefined();
    expect(r.logs?.[0]).toMatch(/^ROOMTAG: No closed room found here\. The opening marked on the drawing \(1800 mm\) is wider than 1200 mm/);
    expect(r.outcome).toMatchObject({ cmd: 'ROOMTAG', tone: 'warn', persistent: true, zero: true });
    expect(r.outcome?.gapPoints).toHaveLength(2);
    expect(r.nextState?.roomTagMarks?.gaps).toHaveLength(1);
    const preview = computeSymbolDomainPreview(r.nextState!, CENTRE, doc, 1);
    expect(preview?.rubberBands.map((b) => b.color)).toEqual(['#f59e0b']);
    expect(preview?.entities.filter((e) => e.type === 'circle')).toHaveLength(2);
  });

  it('W sets the opening width (kept for the next start); then the wide room is tagged', () => {
    const doc = lineRoom({ door: [500, 2300] });
    let st = handleCommandInput(start(doc), 'W', doc, null, 5).nextState!;
    expect(st.mode).toBe('WIDTH');
    expect(st.prompt).toBe('ROOMTAG: Widest opening to close (0 = none) <1200 mm>:');
    const set = handleCommandInput(st, '2000', doc, null, 5);
    expect(set.logs?.[0]).toBe('ROOMTAG: Openings up to 2000 mm are now closed along the wall face.');
    st = set.nextState!;
    expect(st.mode).toBe('PICK');
    expect(start(doc).prompt).toContain('openings up to 2000 mm are closed');
    const r = handleCommandPoint(st, CENTRE, doc, 5);
    expect(r.docPatch).toBeDefined();
    expect(r.logs?.[0]).toContain('12.00 m²');
    expect(handleCommandInput(handleCommandInput(st, 'W', doc, null, 5).nextState!, 'abc', doc, null, 5).logs?.[0]).toContain('Type a width such as');
  });

  it('no room outside the building: the open wall ends are marked', () => {
    const doc = lineRoom();
    const r = handleCommandPoint(start(doc), { x: 2000, y: -2000 }, doc, 5);
    expect(r.docPatch).toBeUndefined();
    expect(r.logs?.[0]).toContain('No closed room found here.');
    expect(r.nextState?.roomTagMarks?.ends.length ?? 0).toBeGreaterThan(0);
  });

  it('every ROOMTAG sentence is translated in every UI language, keeping names and measurements', () => {
    const sample = (key: RoomTagTextKey) => {
      const vars: Record<string, string> = {};
      for (const m of ROOMTAG_TEXT[key].matchAll(/\{(\w+)\}/g)) vars[m[1]] = m[1] === 'count' ? '3' : m[1] === 'name' ? 'Kitchen' : '900 mm';
      return { vars, text: roomTagSentence(key, vars) };
    };
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang === 'en') continue;
      for (const key of Object.keys(ROOMTAG_TEXT) as RoomTagTextKey[]) {
        if (key === 'taggedCount') continue;
        const { vars, text } = sample(key);
        const english = key === 'pick' || key === 'pickNoOpenings' ? `ROOMTAG "Kitchen" (3 tagged): ${text}` : roomTagLine(text);
        const shown = key.startsWith('pick') || key.startsWith('ask') ? commandPrompt({ prompt: english }, lang) : commandHistoryLine(english, lang);
        expect(shown, `${lang}.${key}`).not.toBe(english);
        for (const v of Object.values(vars)) expect(shown, `${lang}.${key}`).toContain(v);
      }
      // a real two-sentence result and the outcome strip
      const res = handleCommandPoint(start(lineRoom()), CENTRE, lineRoom(), 5);
      const shown = commandHistoryLine(res.logs![0], lang);
      expect(shown).not.toContain('perimeter');
      expect(shown).toContain('14.00 m');
      expect(roomTagSummary(res.outcome!.summary, lang)).not.toContain('Door opening');
      expect(commandOptionLabel('Opening width…', 'ROOMTAG', lang)).not.toBe('Opening width…');
    }
  });

  it('a click in a wall says so and tags nothing; the default room name is in the app language', () => {
    const doc = lineRoom();
    const r = handleCommandPoint(start(doc), { x: -57, y: 1500 }, doc, 5);
    expect(r.docPatch).toBeUndefined();
    expect(r.logs?.[0]).toBe('ROOMTAG: No closed room found here. This point is inside a wall or a column (too narrow or too small for a room) — click inside the room.');
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const name = trUi('Room', lang, 'roomname');
      if (lang === 'en') expect(name).toBe('Room');
      else expect(name, lang).not.toBe('Room');
    }
    expect(trUi('Room', 'es', 'roomname')).toBe('Estancia');
    expect(trUi('Room', 'da', 'roomname')).toBe('Rum');
  });

  it('German example: the wide-gap warning reads in German', () => {
    const doc = lineRoom({ door: [500, 2300] });
    const r = handleCommandPoint(start(doc), CENTRE, doc, 5);
    expect(commandHistoryLine(r.logs![0], 'de')).toBe(
      'ROOMTAG: Hier wurde kein geschlossener Raum gefunden. Die in der Zeichnung markierte Öffnung (1800 mm) ist breiter als 1200 mm: Wählen Sie Öffnungsbreite (W), um breitere Öffnungen zu schließen, oder schließen Sie sie mit einer Wand oder Linie.',
    );
  });
});
