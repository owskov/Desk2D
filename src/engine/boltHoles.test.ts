import { beforeEach, describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity, type CircleEntity, type LineEntity } from '@core/index';
import { commandHistoryLine } from '@core/commandDisplay';
import { parseDxf, writeDxf } from '@dxf/index';
import { computeCommandPreview, handleCommandInput, handleCommandPoint, startCommand, type CommandActionResult } from './commandRunner';
import { findPitchCircle, holeCenters, resetBoltHolesMode } from './boltHoles';

beforeEach(() => resetBoltHolesMode());

const base = { color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true, layer: '0' };
const circle = (id: string, x: number, y: number, radius: number): CircleEntity => ({ ...base, id, type: 'circle', center: { x, y }, radius });

/** Flange: Ø200 outline, Ø60 centre bore and n holes Ø14 on a Ø150 pitch circle, starting at `start` degrees. */
function flange(n = 8, start = 22.5, opts: { withCenterLayer?: boolean } = {}): CadDocument {
  const doc = createBlankDocument();
  if (opts.withCenterLayer === false) doc.layers = doc.layers.filter((l) => l.name !== 'CENTER');
  const ents: CadEntity[] = [circle('outline', 0, 0, 100), circle('bore', 0, 0, 30)];
  for (let i = 0; i < n; i++) {
    const a = ((start + (360 / n) * i) * Math.PI) / 180;
    ents.push(circle(`h${i}`, 75 * Math.cos(a), 75 * Math.sin(a), 7));
  }
  doc.entities = ents;
  return doc;
}

const holeIds = (doc: CadDocument) => doc.entities.filter((e) => e.id.startsWith('h')).map((e) => e.id);
const apply = (doc: CadDocument, res: CommandActionResult) => (res.docPatch ? res.docPatch(doc) : doc);
const added = (before: CadDocument, after: CadDocument) => after.entities.slice(before.entities.length);

describe('BOLTHOLES pitch circle fit', () => {
  it('finds the pitch circle through 8 holes at 45° and reports the spacing', () => {
    const doc = flange();
    const res = findPitchCircle(holeCenters(doc.entities.filter((e): e is CircleEntity => e.id.startsWith('h'))));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.fit.radius).toBeCloseTo(75, 9);
    expect(res.fit.center.x).toBeCloseTo(0, 9);
    expect(res.fit.center.y).toBeCloseTo(0, 9);
    expect(res.fit.spacingDeg).toBeCloseTo(45, 9);
    expect(res.fit.holes).toHaveLength(8);
  });

  it('leaves the centre bore and outline (one shared centre) out of the fit', () => {
    const doc = flange(4, 45);
    const res = findPitchCircle(holeCenters(doc.entities as CircleEntity[]));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.fit.holes).toHaveLength(4);
    expect(res.fit.middle?.radius).toBe(30);
    expect(res.fit.middle?.outerRadius).toBe(100);
    expect(res.fit.radius).toBeCloseTo(75, 9);
    expect(res.fit.spacingDeg).toBeCloseTo(90, 9);
  });

  it('never guesses: a hole off the circle, a straight row, too few or unequal holes give a clear reason', () => {
    const doc = flange(6, 0);
    const holes = doc.entities.filter((e): e is CircleEntity => e.id.startsWith('h'));
    holes[2] = { ...holes[2], center: { x: holes[2].center.x + 0.5, y: holes[2].center.y } };
    const off = findPitchCircle(holeCenters(holes));
    expect(off.ok).toBe(false);
    if (!off.ok) expect(off.reason).toMatch(/not on one circle: the hole at \(-37\.?\d*, 64\.95\d*\) is 0\.\d+ off \(tolerance 0\.075\)/);

    const row = findPitchCircle(holeCenters([circle('a', 0, 0, 5), circle('b', 10, 0, 5), circle('c', 20, 0, 5), circle('d', 30, 0, 5)]));
    expect(row).toMatchObject({ ok: false, reason: 'The hole centers lie on a straight line, so there is no pitch circle.' });

    const two = findPitchCircle(holeCenters([circle('a', 0, 0, 5), circle('b', 10, 0, 5)]));
    expect(two).toEqual({ ok: false, reason: 'A pitch circle needs at least 3 holes (2 selected).', reasonDa: 'En delecirkel kræver mindst 3 huller (2 valgt).' });

    const mixed = findPitchCircle(holeCenters([circle('a', 75, 0, 7), circle('b', -75, 0, 7), circle('c', 0, 75, 30)]));
    expect(mixed.ok).toBe(false);
    if (!mixed.ok) expect(mixed.reason).toMatch(/Three holes of different sizes/);
  });

  it('accepts drawing coordinates rounded to two decimals', () => {
    const holes = flange().entities.filter((e): e is CircleEntity => e.id.startsWith('h'))
      .map((c) => ({ ...c, center: { x: Math.round(c.center.x * 100) / 100, y: Math.round(c.center.y * 100) / 100 } }));
    const res = findPitchCircle(holeCenters(holes));
    expect(res.ok).toBe(true);
  });
});

describe('BOLTHOLES command', () => {
  it('noun-first: previews marks + pitch circle, applies on the CENTER layer in one undo step and survives DXF', () => {
    const doc = flange();
    const ids = new Set(doc.entities.map((e) => e.id));
    const start = startCommand('BOLTHOLES', doc, ids);
    const state = start.nextState!;
    expect(state.name).toBe('BOLTHOLES');
    expect(state.step).toBe(0);
    expect(state.prompt).toContain('9 holes');
    expect(state.prompt).toContain('9 holes · Center marks + pitch circle Ø150 through 8 holes (8 × 45°)');
    expect(state.prompt).toContain('the center bore is left out of the pitch circle');
    expect(state.options.find((o) => o.keyword === 'BOTH')?.pressed).toBe(true);
    expect(state.promptDa).toBe('BOLTHOLES Forhåndsvisning · 9 huller · Centermærker + delecirkel Ø150 gennem 8 huller (8 × 45°) · ' +
      'centerboringen er ikke med i delecirklen · 1 cirkel har samme centrum som et andet hul og får samme centermærke · Klik på huller for at tage dem med eller ud. Enter anvender, Esc annullerer.');
    // Live preview: 9 crosses (2 lines each) + the pitch circle, shown without a cursor.
    const preview = computeCommandPreview(state, null, doc);
    expect(preview.entities).toHaveLength(19);
    expect(doc.entities).toHaveLength(10);

    const res = handleCommandInput(state, '', doc, null, 1);
    expect(res.pushUndo).toBe(true);
    expect(res.nextState).toBeNull();
    const after = apply(doc, res);
    const out = added(doc, after);
    expect(out).toHaveLength(19);
    expect(out.every((e) => e.layer === 'CENTER' && e.linetype === 'CENTER')).toBe(true);
    const pcd = out.find((e): e is CircleEntity => e.type === 'circle')!;
    expect(pcd.radius).toBeCloseTo(75, 9);
    // The hole geometry itself is unchanged.
    expect(after.entities.slice(0, 10)).toEqual(doc.entities);
    expect(res.logs?.[0]).toBe('BOLTHOLES: Added center marks on 9 holes and pitch circle Ø150 through 8 holes (8 × 45°) on the CENTER layer. Ctrl+Z undoes.');

    const back = parseDxf(writeDxf(after));
    const circles = back.entities.filter((e): e is CircleEntity => e.type === 'circle' && e.layer === 'CENTER');
    expect(circles).toHaveLength(1);
    expect(circles[0].radius).toBeCloseTo(75, 6);
    expect(circles[0].linetype).toBe('CENTER');
    expect(back.entities.filter((e) => e.type === 'line' && e.layer === 'CENTER' && e.linetype === 'CENTER')).toHaveLength(18);
  });

  it('verb-first: no selection asks for the holes on the canvas, Enter with nothing keeps asking, then previews', () => {
    const doc = flange();
    const start = startCommand('BOLTHOLES', doc, new Set());
    let state = start.nextState!;
    expect(state.mode).toBe('SELECT');
    expect(state.prompt).toBe('BOLTHOLES: Click the edge of each hole or drag a box around the holes, then press Enter:');
    const empty = handleCommandInput(state, '', doc, null, 1);
    expect(empty.nextState?.name).toBe('BOLTHOLES');
    expect(empty.nextState?.mode).toBe('SELECT');
    expect(empty.docPatch).toBeUndefined();
    // Click four holes on their edge.
    for (const id of ['h0', 'h2', 'h4', 'h6']) {
      const c = doc.entities.find((e) => e.id === id) as CircleEntity;
      state = handleCommandPoint(state, { x: c.center.x + c.radius, y: c.center.y }, doc, 0.5).nextState!;
    }
    expect(state.entityIds).toEqual(['h0', 'h2', 'h4', 'h6']);
    const preview = handleCommandInput(state, '', doc, null, 1);
    expect(preview.nextState?.step).toBe(0);
    expect(preview.nextState?.prompt).toContain('pitch circle Ø150 through 4 holes (4 × 90°)');
  });

  it('a selection without circles goes back to picking with an explanation', () => {
    const doc = flange();
    const line: LineEntity = { ...base, id: 'L', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } };
    doc.entities.push(line);
    const res = startCommand('BOLTHOLES', doc, new Set(['L']));
    expect(res.nextState?.mode).toBe('SELECT');
    expect(res.logs).toEqual(['BOLTHOLES: The selection has no circles. Click the holes, then press Enter.']);
  });

  it('switches between center marks, pitch circle and both with a live preview', () => {
    const doc = flange();
    const state = startCommand('BOLTHOLES', doc, new Set(holeIds(doc))).nextState!;
    const marks = handleCommandInput(state, 'MARKS', doc, null, 1).nextState!;
    expect(marks.options.find((o) => o.keyword === 'MARKS')?.pressed).toBe(true);
    expect(computeCommandPreview(marks, null, doc).entities).toHaveLength(16);
    const only = handleCommandInput(marks, 'CIRCLE', doc, null, 1).nextState!;
    expect(computeCommandPreview(only, null, doc).entities.map((e) => e.type)).toEqual(['circle']);
    const res = handleCommandInput(only, 'APPLY', doc, null, 1);
    expect(added(doc, apply(doc, res)).map((e) => e.type)).toEqual(['circle']);
  });

  it('clicking a hole in the preview removes or adds it and updates the preview', () => {
    const doc = flange();
    const state = startCommand('BOLTHOLES', doc, new Set(holeIds(doc))).nextState!;
    const h3 = doc.entities.find((e) => e.id === 'h3') as CircleEntity;
    const less = handleCommandPoint(state, { x: h3.center.x, y: h3.center.y + h3.radius }, doc, 0.5);
    expect(less.nextState?.entityIds).not.toContain('h3');
    expect(less.nextState?.prompt).toContain('pitch circle Ø150 through 7 holes');
    expect(less.nextState?.prompt).not.toContain('×');
    const again = handleCommandPoint(less.nextState!, { x: h3.center.x, y: h3.center.y + h3.radius }, doc, 0.5);
    expect(again.nextState?.prompt).toContain('8 × 45°');
  });

  it('a hole off the circle blocks the pitch circle with a clear message; Center marks still works', () => {
    const doc = flange();
    const h1 = doc.entities.find((e) => e.id === 'h1') as CircleEntity;
    h1.center = { x: h1.center.x + 2, y: h1.center.y };
    const start = startCommand('BOLTHOLES', doc, new Set(holeIds(doc)));
    expect(start.nextState?.options.find((o) => o.keyword === 'MARKS')?.pressed).toBe(true);
    // The reason is in the preview itself, not only in the history (User Test r1).
    expect(start.nextState?.prompt).toContain('Center marks · No pitch circle: The holes are not on one circle: the hole at');
    expect(start.nextState?.promptDa).toContain('Centermærker · Ingen delecirkel: Hullerne ligger ikke på én cirkel');
    const both = handleCommandInput(start.nextState!, 'BOTH', doc, null, 1).nextState!;
    expect(both.prompt).toContain('No pitch circle: The holes are not on one circle');
    const blocked = handleCommandInput(both, '', doc, null, 1);
    expect(blocked.docPatch).toBeUndefined();
    expect(blocked.nextState?.name).toBe('BOLTHOLES');
    expect(blocked.logs?.[0]).toMatch(/^BOLTHOLES: Nothing added\. No pitch circle:/);
    const marks = handleCommandInput(both, 'MARKS', doc, null, 1).nextState!;
    const res = handleCommandInput(marks, '', doc, null, 1);
    expect(added(doc, apply(doc, res))).toHaveLength(16);
  });

  it('adds the CENTER layer when missing, so nothing lands on a cutting layer', () => {
    const doc = flange(8, 22.5, { withCenterLayer: false });
    doc.currentLayer = '0';
    const state = startCommand('BOLTHOLES', doc, new Set(holeIds(doc))).nextState!;
    const after = apply(doc, handleCommandInput(state, '', doc, null, 1));
    expect(after.layers.find((l) => l.name === 'CENTER')?.linetype).toBe('CENTER');
    expect(added(doc, after).every((e) => e.layer === 'CENTER')).toBe(true);
  });

  it('does not duplicate marks or the pitch circle that are already there, and a locked CENTER layer blocks Apply', () => {
    const doc = flange();
    const state = startCommand('BOLTHOLES', doc, new Set(holeIds(doc))).nextState!;
    const once = apply(doc, handleCommandInput(state, '', doc, null, 1));
    const again = startCommand('BOLTHOLES', once, new Set(holeIds(once))).nextState!;
    expect(computeCommandPreview(again, null, once).entities).toHaveLength(0);
    const res = handleCommandInput(again, '', once, null, 1);
    expect(res.docPatch).toBeUndefined();
    expect(res.logs).toEqual(['BOLTHOLES: Nothing added. These center marks and the pitch circle are already in the drawing.']);

    const locked = flange();
    locked.layers = locked.layers.map((l) => (l.name === 'CENTER' ? { ...l, locked: true } : l));
    const s = startCommand('BOLTHOLES', locked, new Set(holeIds(locked))).nextState!;
    const r = handleCommandInput(s, '', locked, null, 1);
    expect(r.docPatch).toBeUndefined();
    expect(r.logs?.[0]).toMatch(/CENTER layer is locked/);
  });

  it('Cancel and Esc-style cancel add nothing', () => {
    const doc = flange();
    const state = startCommand('BOLTHOLES', doc, new Set(holeIds(doc))).nextState!;
    const res = handleCommandInput(state, 'CANCEL', doc, null, 1);
    expect(res.nextState).toBeNull();
    expect(res.docPatch).toBeUndefined();
  });

  it('uses the holes inside a selected block', () => {
    const doc = flange();
    const holes = doc.entities.filter((e) => e.id.startsWith('h'));
    doc.blocks.FLANGE_HOLES = { name: 'FLANGE_HOLES', basePoint: { x: 0, y: 0 }, entities: holes } as CadDocument['blocks'][string];
    doc.entities = [{ ...base, id: 'ins', type: 'insert', blockName: 'FLANGE_HOLES', position: { x: 10, y: 5 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity];
    const state = startCommand('BOLTHOLES', doc, new Set(['ins'])).nextState!;
    expect(state.prompt).toContain('pitch circle Ø150 through 8 holes');
    const after = apply(doc, handleCommandInput(state, '', doc, null, 1));
    const pcd = added(doc, after).find((e): e is CircleEntity => e.type === 'circle')!;
    expect(pcd.center.x).toBeCloseTo(10, 9);
    expect(pcd.center.y).toBeCloseTo(5, 9);
  });
});

describe('BOLTHOLES remembers the last choice in the session', () => {
  it('starts the next run with the mode that was applied last', () => {
    const doc = flange();
    const state = startCommand('BOLTHOLES', doc, new Set(holeIds(doc))).nextState!;
    const marks = handleCommandInput(state, 'MARKS', doc, null, 1).nextState!;
    handleCommandInput(marks, '', doc, null, 1);
    const next = startCommand('BOLTHOLES', doc, new Set(holeIds(doc))).nextState!;
    expect(next.options.find((o) => o.keyword === 'MARKS')?.pressed).toBe(true);
  });
});

describe('BOLTHOLES messages in Danish (User Test r1)', () => {
  // Every line BOLTHOLES writes to the command history, collected from real runs.
  function allLogs(): string[] {
    const logs: string[] = [];
    const take = (res: CommandActionResult) => { logs.push(...(res.logs ?? [])); return res; };
    const doc = flange();
    const ids = new Set(holeIds(doc));
    const preview = (mode: string) => take(handleCommandInput(startCommand('BOLTHOLES', doc, ids).nextState!, mode, doc, null, 1)).nextState!;
    let after = doc;
    for (const mode of ['BOTH', 'MARKS', 'CIRCLE']) {
      const state = take(handleCommandInput(startCommand('BOLTHOLES', after, ids).nextState!, mode, after, null, 1)).nextState!;
      after = apply(after, take(handleCommandInput(state, '', after, null, 1)));
    }
    for (const mode of ['BOTH', 'MARKS', 'CIRCLE']) {
      const state = handleCommandInput(startCommand('BOLTHOLES', after, ids).nextState!, mode, after, null, 1).nextState!;
      take(handleCommandInput(state, '', after, null, 1));
    }
    take(handleCommandInput(preview('BOTH'), 'CANCEL', doc, null, 1));
    take(handleCommandInput(preview('BOTH'), 'XYZ', doc, null, 1));
    take(handleCommandPoint(preview('BOTH'), { x: 500, y: 500 }, doc, 0.5));
    const one = startCommand('BOLTHOLES', doc, new Set(['h0'])).nextState!;
    take(handleCommandPoint(one, { x: 75 * Math.cos(Math.PI / 8) + 7, y: 75 * Math.sin(Math.PI / 8) }, doc, 0.5));
    take(handleCommandInput(handleCommandInput(startCommand('BOLTHOLES', doc, new Set(['h0', 'h1'])).nextState!, 'CIRCLE', doc, null, 1).nextState!, '', doc, null, 1));
    const off = flange();
    (off.entities.find((e) => e.id === 'h1') as CircleEntity).center.x += 2;
    take(handleCommandInput(handleCommandInput(startCommand('BOLTHOLES', off, ids).nextState!, 'BOTH', off, null, 1).nextState!, '', off, null, 1));
    const locked = flange();
    locked.layers = locked.layers.map((l) => (l.name === 'CENTER' ? { ...l, locked: true } : l));
    take(handleCommandInput(startCommand('BOLTHOLES', locked, ids).nextState!, '', locked, null, 1));
    take(handleCommandInput(startCommand('BOLTHOLES', doc, new Set()).nextState!, '', doc, null, 1));
    const lines = doc.entities.concat([{ ...base, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 } } as LineEntity]);
    take(startCommand('BOLTHOLES', { ...doc, entities: lines }, new Set(['l1'])));
    return logs.filter((l) => l.startsWith('BOLTHOLES'));
  }

  it('shows the result and every other BOLTHOLES message in Danish', () => {
    const logs = allLogs();
    expect(logs).toContain('BOLTHOLES: Added center marks on 8 holes and pitch circle Ø150 through 8 holes (8 × 45°) on the CENTER layer. Ctrl+Z undoes.');
    expect(new Set(logs).size).toBeGreaterThanOrEqual(12);
    for (const line of logs) {
      const da = commandHistoryLine(line, 'da');
      expect(da, line).not.toBe(line);
      expect(da, line).not.toMatch(/\b(holes?|Added|Nothing|pitch|circle|Click|press|layer)\b/);
    }
    expect(commandHistoryLine('BOLTHOLES: Added center marks on 9 holes and pitch circle Ø150 through 8 holes (8 × 45°) on the CENTER layer. Ctrl+Z undoes.', 'da'))
      .toBe('BOLTHOLES: Tilføjede centermærker på 9 huller og delecirkel Ø150 gennem 8 huller (8 × 45°) på laget CENTER. Ctrl+Z fortryder.');
    expect(commandHistoryLine('BOLTHOLES: Added pitch circle Ø102.956 through 4 holes (4 × 90°) on the CENTER layer. Ctrl+Z undoes.', 'da'))
      .toBe('BOLTHOLES: Tilføjede delecirkel Ø102,956 gennem 4 huller (4 × 90°) på laget CENTER. Ctrl+Z fortryder.');
    expect(commandHistoryLine('BOLTHOLES: Added center marks on 1 hole on the CENTER layer. Ctrl+Z undoes.', 'da'))
      .toBe('BOLTHOLES: Tilføjede centermærker på 1 hul på laget CENTER. Ctrl+Z fortryder.');
  });

  it('says what is already there for the chosen mode', () => {
    const logs = allLogs();
    expect(logs).toContain('BOLTHOLES: Nothing added. These center marks are already in the drawing.');
    expect(logs).toContain('BOLTHOLES: Nothing added. This pitch circle is already in the drawing.');
  });
});

describe('BOLTHOLES names the right hole and explains shared centers (User Test r2)', () => {
  it('names the moved hole, not the center bore, when one hole is off the pattern', () => {
    const doc = createBlankDocument();
    doc.entities = [circle('bore', 0, 0, 15), circle('a', 45, 25, 5), circle('b', -45, 25, 5), circle('c', -45, -25, 5), circle('d', 60, -35, 5)];
    const res = findPitchCircle(holeCenters(doc.entities as CircleEntity[]));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toMatch(/^The holes are not on one circle: the hole at \(60, -35\) is /);
    expect(res.reasonDa).toMatch(/^Hullerne ligger ikke på én cirkel: hullet ved \(60; -35\) afviger /);
    // Leaving the named hole out gives the pitch circle through the other three, with the bore left out.
    const fixed = findPitchCircle(holeCenters(doc.entities.filter((e) => e.id !== 'd') as CircleEntity[]));
    expect(fixed.ok && fixed.fit.holes.length).toBe(3);
    expect(fixed.ok && fixed.fit.radius * 2).toBeCloseTo(102.956, 3);
  });

  it('shows the box selection count in Danish', () => {
    expect(commandHistoryLine('BOLTHOLES: 11 object(s) selected.', 'da')).toBe('BOLTHOLES: 11 objekter valgt.');
    expect(commandHistoryLine('BOLTHOLES: 1 object(s) selected.', 'da')).toBe('BOLTHOLES: 1 objekt valgt.');
    expect(commandHistoryLine('BOLTHOLES: 11 object(s) selected.', 'en')).toBe('BOLTHOLES: 11 object(s) selected.');
  });

  it('says that the outline around the center bore is counted with it', () => {
    const doc = flange();
    const state = startCommand('BOLTHOLES', doc, new Set(doc.entities.map((e) => e.id))).nextState!;
    expect(state.prompt).toContain('· 9 holes ·');
    expect(state.prompt).toContain('1 circle shares its center with another hole and gets the same center mark');
    expect(state.promptDa).toContain('1 cirkel har samme centrum som et andet hul og får samme centermærke');
  });
});

describe('BOLTHOLES keeps the choice through Pick holes (User Test r3)', () => {
  it('Pitch circle stays chosen after Pick holes, a 4th hole and Enter', () => {
    const doc = flange();
    const start = startCommand('BOLTHOLES', doc, new Set(['h0', 'h2', 'h4'])).nextState!;
    const pitchOnly = handleCommandInput(start, 'CIRCLE', doc, null, 1).nextState!;
    let pick = handleCommandInput(pitchOnly, 'PICK', doc, null, 1).nextState!;
    expect(pick.mode).toBe('SELECT');
    const h6 = doc.entities.find((e) => e.id === 'h6') as CircleEntity;
    pick = handleCommandPoint(pick, { x: h6.center.x + h6.radius, y: h6.center.y }, doc, 0.5).nextState!;
    const preview = handleCommandInput(pick, '', doc, null, 1).nextState!;
    expect(preview.entityIds).toHaveLength(4);
    expect(preview.options.find((o) => o.keyword === 'CIRCLE')?.pressed).toBe(true);
    expect(preview.prompt).toContain('· Pitch circle Ø150 through 4 holes');
    const res = handleCommandInput(preview, '', doc, null, 1);
    const out = added(doc, apply(doc, res));
    expect(out).toHaveLength(1);
    expect(out[0].type).toBe('circle');
  });

  it('says in the preview when everything is already in the drawing', () => {
    const doc = flange();
    const ids = new Set(holeIds(doc));
    const once = apply(doc, handleCommandInput(startCommand('BOLTHOLES', doc, ids).nextState!, '', doc, null, 1));
    const again = startCommand('BOLTHOLES', once, ids).nextState!;
    expect(again.prompt).toContain('Nothing to add: These center marks and the pitch circle are already in the drawing.');
    expect(again.promptDa).toContain('Intet at tilføje: Disse centermærker og delecirklen findes allerede i tegningen.');
  });
});
