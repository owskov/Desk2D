import { beforeEach, describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity, type CircleEntity, type LineEntity } from '@core/index';
import { commandHistoryLine } from '@core/commandDisplay';
import { parseDxf, writeDxf } from '@dxf/index';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { parseDwg } from '@dwg/reader';
import { computeCommandPreview, handleCommandInput, handleCommandPoint, startCommand, type CommandActionResult } from './commandRunner';
import { findBoltPatterns, findPitchCircle, holeCenters, resetBoltHolesMode, type HoleCenter } from './boltHoles';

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
/** Geometry only (no ids), to compare the preview with what Apply adds. */
const shape = (e: CadEntity) => e.type === 'line' ? { type: e.type, layer: e.layer, linetype: e.linetype, p1: e.p1, p2: e.p2 }
  : e.type === 'circle' ? { type: e.type, layer: e.layer, linetype: e.linetype, center: e.center, radius: e.radius } : { type: e.type };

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
  it('noun-first: previews radial centerlines + pitch circle, applies on the CENTER layer in one undo step and survives DXF', () => {
    const doc = flange();
    const ids = new Set(doc.entities.map((e) => e.id));
    const start = startCommand('BOLTHOLES', doc, ids);
    const state = start.nextState!;
    expect(state.name).toBe('BOLTHOLES');
    expect(state.step).toBe(0);
    // The count is the holes of the pattern; the bore and outline in the middle get the main centerlines (User Test r1 bank-f-060).
    expect(state.prompt).toContain('BOLTHOLES Preview · 8 holes · Radial centerlines + pitch circle Ø150 through 8 holes (8 × 45°)');
    expect(state.prompt).toContain('the circles in the middle get the main centerlines');
    expect(state.options.find((o) => o.keyword === 'BOTH')?.pressed).toBe(true);
    expect(state.promptDa).toBe('BOLTHOLES Forhåndsvisning · 8 huller · Radiale centerlinjer + delecirkel Ø150 gennem 8 huller (8 × 45°) · ' +
      'cirklerne i midten får hovedcenterlinjerne · Klik på huller for at tage dem med eller ud. Enter anvender, Esc annullerer.');
    // Live preview: 8 radial centerlines, 2 main centerlines and the pitch circle, shown without a cursor.
    const preview = computeCommandPreview(state, null, doc);
    expect(preview.entities).toHaveLength(11);
    expect(doc.entities).toHaveLength(10);

    const res = handleCommandInput(state, '', doc, null, 1);
    expect(res.pushUndo).toBe(true);
    expect(res.nextState).toBeNull();
    const after = apply(doc, res);
    const out = added(doc, after);
    expect(out).toHaveLength(11);
    // The preview is exactly what Apply adds.
    expect(out.map(shape)).toEqual(preview.entities.map(shape));
    expect(out.every((e) => e.layer === 'CENTER' && e.linetype === 'CENTER')).toBe(true);
    const pcd = out.find((e): e is CircleEntity => e.type === 'circle')!;
    expect(pcd.radius).toBeCloseTo(75, 9);
    // The hole geometry itself is unchanged.
    expect(after.entities.slice(0, 10)).toEqual(doc.entities);
    expect(res.logs?.[0]).toBe('BOLTHOLES: Added radial centerlines on 8 holes, 2 main centerlines and pitch circle Ø150 through 8 holes (8 × 45°) on the CENTER layer. Ctrl+Z undoes.');

    const back = parseDxf(writeDxf(after));
    const circles = back.entities.filter((e): e is CircleEntity => e.type === 'circle' && e.layer === 'CENTER');
    expect(circles).toHaveLength(1);
    expect(circles[0].radius).toBeCloseTo(75, 6);
    expect(circles[0].linetype).toBe('CENTER');
    expect(back.entities.filter((e) => e.type === 'line' && e.layer === 'CENTER' && e.linetype === 'CENTER')).toHaveLength(10);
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
    // Center marks is already on, so the hint does not advise it (User Test r2).
    expect(start.nextState?.prompt).toContain('Click it to leave it out. ·');
    expect(start.nextState?.promptDa).toContain('Klik på det for at tage det ud. ·');
    const both = handleCommandInput(start.nextState!, 'BOTH', doc, null, 1).nextState!;
    expect(both.prompt).toContain('No pitch circle: The holes are not on one circle');
    expect(both.prompt).toContain('Click it to leave it out, or choose Center marks.');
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
    expect(res.logs).toEqual(['BOLTHOLES: Nothing added. These centerlines and the pitch circle are already in the drawing.']);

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
    expect(logs).toContain('BOLTHOLES: Added radial centerlines on 8 holes, 2 main centerlines and pitch circle Ø150 through 8 holes (8 × 45°) on the CENTER layer. Ctrl+Z undoes.');
    expect(logs).toContain('BOLTHOLES: Added center marks on 8 holes on the CENTER layer. Ctrl+Z undoes.');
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
    expect(commandHistoryLine('BOLTHOLES: Added radial centerlines on 8 holes, 2 main centerlines and pitch circle Ø150 through 8 holes (8 × 45°) on the CENTER layer. Ctrl+Z undoes.', 'da'))
      .toBe('BOLTHOLES: Tilføjede radiale centerlinjer på 8 huller, 2 hovedcenterlinjer og delecirkel Ø150 gennem 8 huller (8 × 45°) på laget CENTER. Ctrl+Z fortryder.');
    expect(commandHistoryLine('BOLTHOLES: Added radial centerlines on 1 hole and 1 main centerline on the CENTER layer. Ctrl+Z undoes.', 'da'))
      .toBe('BOLTHOLES: Tilføjede radiale centerlinjer på 1 hul og 1 hovedcenterlinje på laget CENTER. Ctrl+Z fortryder.');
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
    expect(state.prompt).toContain('· 8 holes ·');
    expect(state.prompt).not.toContain('same center');
    // Center marks puts a cross on every centre, the middle too, but the bore and outline are not holes (User Test r2).
    const marks = handleCommandInput(state, 'MARKS', doc, null, 1).nextState!;
    expect(marks.prompt).toContain('· 8 holes · Center marks · the circles in the middle also get a center mark ·');
    expect(marks.prompt).not.toContain('same center');
    expect(marks.promptDa).toContain('8 huller · Centermærker · cirklerne i midten får også et centermærke ·');
    // Pitch circle only: the circles in the middle are left out of it.
    const only = handleCommandInput(state, 'CIRCLE', doc, null, 1).nextState!;
    expect(only.prompt).toContain('· 8 holes · Pitch circle Ø150 through 8 holes (8 × 45°) · the circles in the middle are left out of the pitch circle');
    expect(only.promptDa).toContain('cirklerne i midten er ikke med i delecirklen');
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
    expect(again.prompt).toContain('Nothing to add: These centerlines and the pitch circle are already in the drawing.');
    expect(again.promptDa).toContain('Intet at tilføje: Disse centerlinjer og delecirklen findes allerede i tegningen.');
  });
});

describe('BOLTHOLES radial centerlines on a bolt pattern (F-060)', () => {
  const EPS = 1e-6;
  /** A pattern of n holes on a pitch circle of radius pr around (cx, cy), first hole at `start` degrees. */
  function pattern(n: number, start: number, opts: { cx?: number; cy?: number; pr?: number; radii?: number[]; prefix?: string } = {}) {
    const { cx = 0, cy = 0, pr = 75, prefix = 'h' } = opts;
    return Array.from({ length: n }, (_, i) => {
      const a = ((start + (360 / n) * i) * Math.PI) / 180;
      return circle(`${prefix}${i}`, cx + pr * Math.cos(a), cy + pr * Math.sin(a), opts.radii?.[i % opts.radii.length] ?? 7);
    });
  }
  const runBoth = (doc: CadDocument, ids: Iterable<string>) => {
    // Both, chosen explicitly: the tool remembers the last applied choice in the session.
    const state = handleCommandInput(startCommand('BOLTHOLES', doc, new Set(ids)).nextState!, 'BOTH', doc, null, 1).nextState!;
    const preview = computeCommandPreview(state, null, doc).entities;
    const res = handleCommandInput(state, '', doc, null, 1);
    const after = apply(doc, res);
    return { state, preview, res, after, out: added(doc, after) };
  };
  const lines = (ents: readonly CadEntity[]) => ents.filter((e): e is LineEntity => e.type === 'line');
  const cross = (ax: number, ay: number, bx: number, by: number) => ax * by - ay * bx;
  /** Two lines on top of each other (collinear and overlapping): a double line. */
  function overlapping(a: LineEntity, b: LineEntity) {
    const dx = a.p2.x - a.p1.x, dy = a.p2.y - a.p1.y, len = Math.hypot(dx, dy);
    const off = (p: { x: number; y: number }) => Math.abs(cross(dx, dy, p.x - a.p1.x, p.y - a.p1.y)) / len;
    if (off(b.p1) > 1e-3 || off(b.p2) > 1e-3) return false;
    const t = (p: { x: number; y: number }) => ((p.x - a.p1.x) * dx + (p.y - a.p1.y) * dy) / (len * len);
    const [t1, t2] = [t(b.p1), t(b.p2)].sort((x, y) => x - y);
    return Math.min(1, t2) - Math.max(0, t1) > 1e-6;
  }
  function noDoubleLines(ents: readonly CadEntity[]) {
    const ls = lines(ents);
    for (let i = 0; i < ls.length; i++) for (let j = i + 1; j < ls.length; j++) {
      expect(overlapping(ls[i], ls[j]), `lines ${i} and ${j} overlap: ${JSON.stringify([ls[i].p1, ls[i].p2, ls[j].p1, ls[j].p2])}`).toBe(false);
    }
  }
  /** Check the layout against the reference drawing for a pattern around c with pitch radius pr. */
  function expectRadialLayout(out: readonly CadEntity[], holes: readonly CircleEntity[], c: { x: number; y: number }, pr: number, outline = 0) {
    expect(out.every((e) => e.layer === 'CENTER' && e.linetype === 'CENTER')).toBe(true);
    const pcd = out.filter((e): e is CircleEntity => e.type === 'circle');
    expect(pcd).toHaveLength(1);
    expect(pcd[0].center.x).toBeCloseTo(c.x, 6);
    expect(pcd[0].center.y).toBeCloseTo(c.y, 6);
    expect(pcd[0].radius).toBeCloseTo(pr, 6);
    const ls = lines(out);
    // Main centerlines: one horizontal and one vertical through the centre, past the pattern and the outline.
    const reach = Math.max(outline, pr + Math.max(...holes.map((h) => h.radius)) * 1.5);
    const horizontal = ls.filter((l) => Math.abs(l.p1.y - c.y) < EPS && Math.abs(l.p2.y - c.y) < EPS && Math.min(l.p1.x, l.p2.x) < c.x - reach && Math.max(l.p1.x, l.p2.x) > c.x + reach);
    const vertical = ls.filter((l) => Math.abs(l.p1.x - c.x) < EPS && Math.abs(l.p2.x - c.x) < EPS && Math.min(l.p1.y, l.p2.y) < c.y - reach && Math.max(l.p1.y, l.p2.y) > c.y + reach);
    expect(horizontal).toHaveLength(1);
    expect(vertical).toHaveLength(1);
    // Every hole has exactly one centerline through its centre along the ray from the pitch centre,
    // reaching a little past its edge on both sides. No horizontal/vertical cross of its own.
    for (const h of holes) {
      const ux = (h.center.x - c.x) / pr, uy = (h.center.y - c.y) / pr;
      const through = ls.filter((l) => {
        const on = (p: { x: number; y: number }) => Math.abs(cross(ux, uy, p.x - c.x, p.y - c.y)) < 1e-6;
        return on(l.p1) && on(l.p2) && Math.min(ux * (l.p1.x - c.x) + uy * (l.p1.y - c.y), ux * (l.p2.x - c.x) + uy * (l.p2.y - c.y)) <= pr - h.radius * 1.1 &&
          Math.max(ux * (l.p1.x - c.x) + uy * (l.p1.y - c.y), ux * (l.p2.x - c.x) + uy * (l.p2.y - c.y)) >= pr + h.radius * 1.1;
      });
      expect(through.length, `centerline through the hole at ${JSON.stringify(h.center)}`).toBe(1);
      const short = ls.filter((l) => Math.hypot(l.p2.x - l.p1.x, l.p2.y - l.p1.y) < 3.5 * h.radius &&
        Math.hypot((l.p1.x + l.p2.x) / 2 - h.center.x, (l.p1.y + l.p2.y) / 2 - h.center.y) < EPS);
      // Only the radial line may be centred on the hole; an axis-parallel cross would add a second short line.
      expect(short.length).toBeLessThanOrEqual(1);
      if (short.length) {
        const l = short[0];
        expect(Math.abs(cross(l.p2.x - l.p1.x, l.p2.y - l.p1.y, ux, uy))).toBeLessThan(1e-6);
        // Half a hole radius past the edge on both sides.
        expect(Math.hypot(l.p2.x - l.p1.x, l.p2.y - l.p1.y)).toBeCloseTo(2 * 1.5 * h.radius, 6);
      }
    }
    noDoubleLines(out);
  }

  it.each([[3, 90], [4, 45], [6, 30], [8, 22.5], [4, 17], [6, 11]])('%i holes from %s°: pitch circle, one radial centerline per hole and two main centerlines', (n, start) => {
    const doc = createBlankDocument();
    doc.entities = pattern(n, start);
    const { out, preview, res } = runBoth(doc, holeIds(doc));
    expect(res.pushUndo).toBe(true);
    expect(out.map(shape)).toEqual(preview.map(shape));
    expectRadialLayout(out, doc.entities as CircleEntity[], { x: 0, y: 0 }, 75);
    // A hole on a main centerline shares that line.
    const onAxis = (doc.entities as CircleEntity[]).filter((h) => Math.abs(h.center.x) < EPS || Math.abs(h.center.y) < EPS).length;
    expect(lines(out)).toHaveLength(n + 2 - onAxis);
  });

  it('a hole on a main centerline gets no second line there (0°, 90°, 180°, 270°)', () => {
    const doc = flange(8, 0);
    const { out, res } = runBoth(doc, holeIds(doc));
    // 4 holes on the axes share the main centerlines, 4 holes at 45° get their own: 6 lines + pitch circle.
    expect(lines(out)).toHaveLength(6);
    expectRadialLayout(out, doc.entities.filter((e): e is CircleEntity => e.id.startsWith('h')), { x: 0, y: 0 }, 75);
    expect(res.logs?.[0]).toBe('BOLTHOLES: Added radial centerlines on 8 holes, 2 main centerlines and pitch circle Ø150 through 8 holes (8 × 45°) on the CENTER layer. Ctrl+Z undoes.');
  });

  it('the main centerlines reach past the flange outline around the center bore', () => {
    const doc = flange(6, 30);
    const { out } = runBoth(doc, doc.entities.map((e) => e.id));
    expectRadialLayout(out, doc.entities.filter((e): e is CircleEntity => e.id.startsWith('h')), { x: 0, y: 0 }, 75, 100);
    // The centre bore gets no cross of its own: the main centerlines are its centerlines. The holes at 90° and
    // 270° share the vertical one: 4 radial lines + 2 main centerlines.
    expect(lines(out)).toHaveLength(6);
  });

  it('running it twice adds nothing, also with holes on the main centerlines', () => {
    for (const start of [0, 22.5]) {
      const doc = flange(8, start);
      const once = runBoth(doc, doc.entities.map((e) => e.id)).after;
      const again = runBoth(once, once.entities.filter((e) => !e.layer.startsWith('CENTER')).map((e) => e.id));
      expect(again.preview).toHaveLength(0);
      expect(again.res.docPatch).toBeUndefined();
      expect(again.res.logs).toEqual(['BOLTHOLES: Nothing added. These centerlines and the pitch circle are already in the drawing.']);
      // Center marks afterwards: holes on the main centerlines get only the missing half of a cross.
      const state = handleCommandInput(startCommand('BOLTHOLES', once, new Set(holeIds(once))).nextState!, 'MARKS', once, null, 1).nextState!;
      const marks = added(once, apply(once, handleCommandInput(state, '', once, null, 1)));
      noDoubleLines([...once.entities, ...marks]);
    }
  });

  it('a rotated pattern keeps the radial lines on the rays and the main centerlines horizontal and vertical', () => {
    const doc = createBlankDocument();
    doc.entities = pattern(6, 13, { cx: 40, cy: -25, pr: 50 });
    const { out } = runBoth(doc, holeIds(doc));
    expectRadialLayout(out, doc.entities as CircleEntity[], { x: 40, y: -25 }, 50);
  });

  it('holes of different diameters each get a radial line sized to their own hole', () => {
    const doc = createBlankDocument();
    doc.entities = pattern(6, 0, { radii: [4, 7, 10] });
    const { out } = runBoth(doc, holeIds(doc));
    expectRadialLayout(out, doc.entities as CircleEntity[], { x: 0, y: 0 }, 75);
  });

  it('a counterbored hole gets one radial line past the counterbore', () => {
    const doc = createBlankDocument();
    const holes = pattern(4, 45);
    const bores = pattern(4, 45, { prefix: 'cb', radii: [11] });
    doc.entities = [...holes, ...bores];
    const { out } = runBoth(doc, doc.entities.map((e) => e.id));
    expect(lines(out)).toHaveLength(6);
    expectRadialLayout(out, bores, { x: 0, y: 0 }, 75);
  });

  it('two patterns in one selection: each gets its own pitch circle, radial and main centerlines (User Test r1)', () => {
    const doc = createBlankDocument();
    doc.entities = [...pattern(6, 30, { prefix: 'ha' }), circle('ca', 0, 0, 100), ...pattern(4, 45, { cx: 300, pr: 50, prefix: 'hb' }), circle('cb', 300, 0, 70)];
    const { state, out, preview, res } = runBoth(doc, doc.entities.map((e) => e.id));
    expect(state.prompt).toContain('BOLTHOLES Preview · 10 holes · Radial centerlines + 2 pitch circles Ø150 through 6 holes (6 × 60°) + Ø100 through 4 holes (4 × 90°)');
    expect(state.prompt).toContain('the circles in the middle get the main centerlines');
    expect(state.promptDa).toContain('10 huller · Radiale centerlinjer + 2 delecirkler Ø150 gennem 6 huller (6 × 60°) + Ø100 gennem 4 huller (4 × 90°)');
    expect(out.map(shape)).toEqual(preview.map(shape));
    // No cross on either outline: each centre gets the main centerlines of its pattern.
    expectRadialLayout(out.filter((e) => e.type === 'line' ? Math.max(e.p1.x, e.p2.x) < 150 : (e as CircleEntity).center.x < 150),
      doc.entities.filter((e): e is CircleEntity => e.id.startsWith('ha')), { x: 0, y: 0 }, 75, 100);
    expectRadialLayout(out.filter((e) => e.type === 'line' ? Math.min(e.p1.x, e.p2.x) > 150 : (e as CircleEntity).center.x > 150),
      doc.entities.filter((e): e is CircleEntity => e.id.startsWith('hb')), { x: 300, y: 0 }, 50, 70);
    expect(res.logs?.[0]).toBe('BOLTHOLES: Added radial centerlines on 10 holes, 4 main centerlines and 2 pitch circles Ø150 through 6 holes (6 × 60°) + Ø100 through 4 holes (4 × 90°) on the CENTER layer. Ctrl+Z undoes.');
    expect(commandHistoryLine(res.logs![0], 'da')).toBe('BOLTHOLES: Tilføjede radiale centerlinjer på 10 huller, 4 hovedcenterlinjer og 2 delecirkler Ø150 gennem 6 huller (6 × 60°) + Ø100 gennem 4 huller (4 × 90°) på laget CENTER. Ctrl+Z fortryder.');
    expect(findPitchCircle(holeCenters(doc.entities as CircleEntity[])).ok).toBe(false);
    // Two concentric rings share one pair of main centerlines.
    const rings = createBlankDocument();
    rings.entities = [...pattern(8, 22.5, { prefix: 'o' }), ...pattern(4, 45, { pr: 40, radii: [5], prefix: 'i' })];
    const r = runBoth(rings, rings.entities.map((e) => e.id));
    expect(r.state.prompt).toContain('2 pitch circles');
    expect(lines(r.out)).toHaveLength(8 + 4 + 2);
    noDoubleLines(r.out);
    // Center marks still puts a plain cross on every centre, the middles included.
    const marks = handleCommandInput(state, 'MARKS', doc, null, 1).nextState!;
    expect(lines(computeCommandPreview(marks, null, doc).entities)).toHaveLength(24);
  });

  it('a pitch circle and centerlines drawn earlier are not taken for holes on a second run (User Test r1)', () => {
    const doc = flange(8, 0);
    const once = runBoth(doc, doc.entities.map((e) => e.id)).after;
    const state = startCommand('BOLTHOLES', once, new Set(once.entities.map((e) => e.id))).nextState!;
    expect(state.prompt).toContain('· 8 holes · Radial centerlines + pitch circle Ø150 through 8 holes');
    expect(state.prompt).toContain('Nothing to add');
    expect(state.prompt).not.toContain('same center');
    // Its own centerlines are not reported as objects that were ignored (User Test r2).
    expect(state.prompt).not.toContain('ignored');
  });

  it('two flanges with bores like the reference, side by side on one axis, each get their own pattern (own check r2)', () => {
    // The flange centres and a hole are almost on one line; that huge circle must not be taken for a pattern.
    const doc = createBlankDocument();
    doc.entities = [circle('oa', 0, 0, 110), circle('ba', 0, 0, 70), ...pattern(12, 15, { pr: 90, prefix: 'ha' }),
      circle('ob', 300, 0, 80), circle('bb', 300, 0, 30), ...pattern(6, 30, { cx: 300, pr: 60, radii: [6], prefix: 'hb' })];
    const { state, out, preview } = runBoth(doc, doc.entities.map((e) => e.id));
    expect(state.prompt).toContain('BOLTHOLES Preview · 18 holes · Radial centerlines + 2 pitch circles Ø180 through 12 holes (12 × 30°) + Ø120 through 6 holes (6 × 60°)');
    expect(out.map(shape)).toEqual(preview.map(shape));
    expectRadialLayout(out.filter((e) => e.type === 'line' ? Math.max(e.p1.x, e.p2.x) < 200 : (e as CircleEntity).center.x < 200),
      doc.entities.filter((e): e is CircleEntity => e.id.startsWith('ha')), { x: 0, y: 0 }, 90, 110);
    expectRadialLayout(out.filter((e) => e.type === 'line' ? Math.min(e.p1.x, e.p2.x) > 200 : (e as CircleEntity).center.x > 200),
      doc.entities.filter((e): e is CircleEntity => e.id.startsWith('hb')), { x: 300, y: 0 }, 60, 80);
    noDoubleLines(out);
  });

  it('finds every flange in random selections of two to four flanges (own check r2)', () => {
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const counts = [3, 4, 5, 6, 8, 10, 12];
    let tried = 0;
    for (let t = 0; t < 300; t++) {
      const centers: HoleCenter[] = [];
      const want: number[] = [];
      const flanges = 2 + Math.floor(rnd() * 3);
      for (let f = 0; f < flanges; f++) {
        const cx = f * 400 + (rnd() - 0.5) * 100, cy = (rnd() - 0.5) * 300, pr = 40 + rnd() * 80;
        const n = counts[Math.floor(rnd() * counts.length)], start = rnd() * 360;
        if (rnd() < 0.7) centers.push({ center: { x: cx, y: cy }, radius: pr / 2, outerRadius: pr / 2, count: 2 });
        for (let i = 0; i < n; i++) {
          const a = ((start + (360 / n) * i) * Math.PI) / 180;
          centers.push({ center: { x: cx + pr * Math.cos(a), y: cy + pr * Math.sin(a) }, radius: 5, outerRadius: 5, count: 1 });
        }
        want.push(n);
      }
      if (centers.length < 6 || centers.length > 48) continue;
      tried++;
      const got = findBoltPatterns(centers)?.map((f) => f.holes.length).sort((a, b) => a - b);
      expect(got, `case ${t}`).toEqual(want.sort((a, b) => a - b));
    }
    expect(tried).toBeGreaterThan(200);
  });

  it('with one hole off the circle the bore and outline are still not counted as a hole (User Test r3)', () => {
    const doc = flange(12, 15);
    const h1 = doc.entities.find((e) => e.id === 'h1') as CircleEntity;
    h1.center = { x: h1.center.x + 2, y: h1.center.y };
    const state = startCommand('BOLTHOLES', doc, new Set(doc.entities.map((e) => e.id))).nextState!;
    expect(state.prompt).toContain('BOLTHOLES Preview · 12 holes · Center marks · No pitch circle: The holes are not on one circle: the hole at (' +
      h1.center.x.toFixed(3).replace(/\.?0+$/, '') + ',');
    expect(state.prompt).toContain('the circles in the middle also get a center mark ·');
    expect(state.prompt).not.toContain('same center');
    expect(state.promptDa).toContain('12 huller · Centermærker · Ingen delecirkel:');
    expect(state.promptDa).toContain('cirklerne i midten får også et centermærke ·');
    const res = handleCommandInput(state, '', doc, null, 1);
    expect(res.logs?.[0]).toBe('BOLTHOLES: Added center marks on 12 holes and a center mark in the middle on the CENTER layer. Ctrl+Z undoes.');
    expect(lines(added(doc, apply(doc, res)))).toHaveLength(26);
    // Both without a pitch circle: the same count and note.
    const both = handleCommandInput(state, 'BOTH', doc, null, 1).nextState!;
    expect(both.prompt).toContain('· 12 holes ·');
    expect(both.prompt).toContain('the circles in the middle also get a center mark');
    // Leaving the off hole out gives the pattern back.
    const left = startCommand('BOLTHOLES', doc, new Set(doc.entities.filter((e) => e.id !== 'h1').map((e) => e.id))).nextState!;
    expect(left.prompt).toContain('· 11 holes ·');
  });

  it('Center marks counts the bolt holes, not the outline and bore, and says the middle gets a mark too (User Test r2)', () => {
    const doc = flange(12, 15);
    const start = startCommand('BOLTHOLES', doc, new Set(doc.entities.map((e) => e.id))).nextState!;
    const state = handleCommandInput(start, 'MARKS', doc, null, 1).nextState!;
    expect(state.prompt).toContain('BOLTHOLES Preview · 12 holes · Center marks · the circles in the middle also get a center mark ·');
    expect(state.prompt).not.toContain('same center');
    expect(state.promptDa).toContain('12 huller · Centermærker · cirklerne i midten får også et centermærke ·');
    const res = handleCommandInput(state, '', doc, null, 1);
    expect(res.logs?.[0]).toBe('BOLTHOLES: Added center marks on 12 holes and a center mark in the middle on the CENTER layer. Ctrl+Z undoes.');
    expect(commandHistoryLine(res.logs![0], 'da')).toBe('BOLTHOLES: Tilføjede centermærker på 12 huller og et centermærke i midten på laget CENTER. Ctrl+Z fortryder.');
    expect(lines(added(doc, apply(doc, res)))).toHaveLength(26);
    // Two flanges: one mark in each middle.
    const two = createBlankDocument();
    two.entities = [...pattern(6, 30, { prefix: 'ha' }), circle('ca', 0, 0, 100), ...pattern(4, 45, { cx: 300, pr: 50, prefix: 'hb' }), circle('cb', 300, 0, 70)];
    const s2 = handleCommandInput(startCommand('BOLTHOLES', two, new Set(two.entities.map((e) => e.id))).nextState!, 'MARKS', two, null, 1).nextState!;
    expect(s2.prompt).toContain('· 10 holes · Center marks · the circles in the middle also get center marks ·');
    const r2 = handleCommandInput(s2, '', two, null, 1);
    expect(r2.logs?.[0]).toBe('BOLTHOLES: Added center marks on 10 holes and center marks in 2 middles on the CENTER layer. Ctrl+Z undoes.');
    expect(commandHistoryLine(r2.logs![0], 'da')).toBe('BOLTHOLES: Tilføjede centermærker på 10 huller og centermærker i 2 midter på laget CENTER. Ctrl+Z fortryder.');
  });

  it('without a valid pitch circle, and in Center marks, each hole keeps its plain center mark', () => {
    const doc = flange();
    const h1 = doc.entities.find((e) => e.id === 'h1') as CircleEntity;
    h1.center = { x: h1.center.x + 2, y: h1.center.y };
    const off = startCommand('BOLTHOLES', doc, new Set(holeIds(doc))).nextState!;
    const crosses = lines(computeCommandPreview(off, null, doc).entities);
    expect(crosses).toHaveLength(16);
    expect(crosses.every((l) => Math.abs(l.p1.x - l.p2.x) < EPS || Math.abs(l.p1.y - l.p2.y) < EPS)).toBe(true);
    const ok = flange();
    const marks = handleCommandInput(startCommand('BOLTHOLES', ok, new Set(holeIds(ok))).nextState!, 'MARKS', ok, null, 1).nextState!;
    const out = added(ok, apply(ok, handleCommandInput(marks, '', ok, null, 1)));
    expect(out).toHaveLength(16);
    expect(out.every((e) => e.type === 'line' && (Math.abs(e.p1.x - e.p2.x) < EPS || Math.abs(e.p1.y - e.p2.y) < EPS))).toBe(true);
  });

  it('holes inside a block: the centerlines are placed in world coordinates around the inserted pattern', () => {
    const doc = flange(6, 30);
    const holes = doc.entities.filter((e): e is CircleEntity => e.id.startsWith('h'));
    doc.blocks.FLANGE_HOLES = { name: 'FLANGE_HOLES', basePoint: { x: 0, y: 0 }, entities: holes } as CadDocument['blocks'][string];
    doc.entities = [{ ...base, id: 'ins', type: 'insert', blockName: 'FLANGE_HOLES', position: { x: 10, y: 5 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity];
    const { out } = runBoth(doc, ['ins']);
    expectRadialLayout(out, holes.map((h) => ({ ...h, center: { x: h.center.x + 10, y: h.center.y + 5 } })), { x: 10, y: 5 }, 75);
  });

  it('the centerlines are saved and reopened the same in .f2d, DXF and DWG', async () => {
    const doc = flange(8, 0);
    const { after } = runBoth(doc, doc.entities.map((e) => e.id));
    const want = after.entities.filter((e) => e.layer === 'CENTER').map(shape);
    expect(want).toHaveLength(7);
    const round = (d: CadDocument) => d.entities.filter((e) => e.layer === 'CENTER').map((e) => {
      const s = shape(e) as Record<string, unknown>;
      const n = (v: number) => Math.round(v * 1e6) / 1e6 || 0;
      const r = (p: { x: number; y: number }) => ({ x: n(p.x), y: n(p.y) });
      if (e.type === 'line') return { ...s, p1: r(e.p1), p2: r(e.p2) };
      if (e.type === 'circle') return { ...s, center: r(e.center), radius: n(e.radius) };
      return s;
    });
    const f2d = deserializeProject(serializeProject(after));
    expect(round(f2d)).toEqual(round(after));
    const dxf = parseDxf(writeDxf(after));
    expect(round(dxf)).toEqual(round(after));
    const dwg = (await parseDwg(serializeDrawingDwg(after).bytes, 'Flange.dwg')).doc;
    expect(round(dwg)).toEqual(round(after));
    for (const d of [f2d, dxf, dwg]) {
      expect(d.layers.find((l) => l.name === 'CENTER')?.linetype).toBe('CENTER');
      noDoubleLines(d.entities.filter((e) => e.layer === 'CENTER'));
    }
  });
});
