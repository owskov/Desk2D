import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { commandHistoryLine, commandOptionLabel, commandPrompt } from '../libs/core/commandDisplay';
import { getFeatureForCommand, isCommandInPreview, isCommandVisibleInUi } from '../libs/core/featureRegistry';
import { RIBBON_COMMAND_LOCATIONS } from '../libs/core/commandHints';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, type AppLanguage } from '../libs/core/i18n';
import { handleCommandInput, isCommandTextStep, startCommand, type ActiveCommandState, type CommandActionResult } from './commandRunner';

/** A small asymmetric part: an L-shaped outline, a hole and a slot line, placed at (dx, dy) and turned by rot°. */
function part(doc: CadDocument, dx: number, dy: number, rot = 0): string[] {
  const a = (rot * Math.PI) / 180;
  const p = (x: number, y: number) => ({ x: Math.cos(a) * x - Math.sin(a) * y + dx, y: Math.sin(a) * x + Math.cos(a) * y + dy });
  const add = (e: Record<string, unknown>) => {
    const ent = { ...makeBaseProps(doc), ...e } as unknown as CadEntity;
    doc.entities.push(ent);
    return ent.id;
  };
  return [
    add({ type: 'polyline', closed: true, vertices: [p(0, 0), p(30, 0), p(30, 10), p(10, 10), p(10, 20), p(0, 20)] }),
    add({ type: 'circle', center: p(5, 5), radius: 2 }),
    add({ type: 'line', p1: p(15, 3), p2: p(25, 3) }),
  ];
}

function drawing() {
  const doc = createBlankDocument('Find', 'mm');
  const seed = part(doc, 0, 0);
  part(doc, 100, 0, 90);
  part(doc, 200, 50, 17);
  return { doc, seed };
}

const apply = (doc: CadDocument, r: CommandActionResult) => (r.docPatch ? r.docPatch(doc) : doc);

describe('FINDBLOCKS command', () => {
  it('is a standard command on the Insert tab with its own feature group, with Preview off and on', () => {
    expect(getFeatureForCommand('FINDBLOCKS').id).toBe('find_blocks');
    expect(isCommandInPreview('FINDBLOCKS')).toBe(false);
    expect(isCommandVisibleInUi('FINDBLOCKS', false)).toBe(true);
    expect(isCommandVisibleInUi('FINDBLOCKS', true)).toBe(true);
    expect(RIBBON_COMMAND_LOCATIONS.FINDBLOCKS).toEqual([{ location: 'insert', feature: 'find_blocks' }]);
  });

  it('verb-first: asks for one copy on the canvas, and stays in the step on Enter with nothing picked', () => {
    const { doc } = drawing();
    const start = startCommand('FINDBLOCKS', doc, new Set());
    expect(start.nextState?.mode).toBe('SELECT');
    expect(start.nextState?.prompt).toBe('FINDBLOCKS: Select one copy of the repeated geometry on the canvas (click, or W/C window), then press Enter:');
    expect(start.docPatch).toBeUndefined();
    const empty = handleCommandInput(start.nextState!, '', doc, null, 1);
    expect(empty.nextState?.mode).toBe('SELECT');
    expect(empty.logs).toEqual(['FINDBLOCKS: Select at least one object — one copy of the geometry that repeats.']);
  });

  it('verb-first: Enter after picking one copy searches and highlights the copies', () => {
    const { doc, seed } = drawing();
    const start = startCommand('FINDBLOCKS', doc, new Set());
    const picked: ActiveCommandState = { ...start.nextState!, entityIds: seed };
    const res = handleCommandInput(picked, '', doc, null, 1);
    expect(res.nextState?.mode).toBe('FINDBLOCKS_NAME');
    expect(res.nextState?.prompt).toBe('FINDBLOCKS: Copies found: 2 (highlighted). Block name <Block_1> or [Tolerance]:');
    expect(res.selection?.size).toBe(9);
    expect(res.docPatch).toBeUndefined();
  });

  it('noun-first: Enter converts all copies in one undo step and selects the new inserts', () => {
    const { doc, seed } = drawing();
    const found = startCommand('FINDBLOCKS', doc, new Set(seed));
    expect(found.nextState?.options.map((o) => o.keyword)).toEqual(['CONVERT', 'T']);
    const done = handleCommandInput(found.nextState!, '', doc, null, 1);
    expect(done.nextState).toBeNull();
    expect(done.pushUndo).toBe(true);
    expect(done.undoLabel).toBe('Find Blocks "Block_1" (3)');
    expect(done.outcome).toMatchObject({ cmd: 'FINDBLOCKS', tone: 'success' });
    expect(done.logs).toEqual(['FINDBLOCKS: Block "Block_1" created — inserts: 3 (your selection + copies found: 2).']);
    const after = apply(doc, done);
    expect(after.entities.map((e) => e.type)).toEqual(['insert', 'insert', 'insert']);
    expect([...done.selection!]).toEqual(after.entities.map((e) => e.id));
    expect(after.blocks.Block_1.entities).toHaveLength(3);
    // The patch replaces the drawing; the source document stays as it was for Undo.
    expect(doc.entities).toHaveLength(9);
  });

  it('frames the copies and the result the same way in an inch drawing as in a mm drawing', () => {
    // The same drawing in mm and in inches (every size / 25.4): the view must not zoom out further in inches.
    const windows = (units: 'mm' | 'in') => {
      const k = units === 'in' ? 1 / 25.4 : 1;
      const doc = createBlankDocument('Find', units);
      const seed = part(doc, 0, 0);
      part(doc, 100, 0, 90);
      part(doc, 200, 50, 17);
      for (const e of doc.entities) {
        if (e.type === 'polyline') e.vertices = e.vertices.map((v) => ({ ...v, x: v.x * k, y: v.y * k }));
        if (e.type === 'circle') { e.center = { x: e.center.x * k, y: e.center.y * k }; e.radius *= k; }
        if (e.type === 'line') { e.p1 = { x: e.p1.x * k, y: e.p1.y * k }; e.p2 = { x: e.p2.x * k, y: e.p2.y * k }; }
      }
      const found = startCommand('FINDBLOCKS', doc, new Set(seed));
      const done = handleCommandInput(found.nextState!, '', doc, null, 1);
      const scaled = (r: CommandActionResult) => {
        const w = r.zoomAction && typeof r.zoomAction === 'object' && 'window' in r.zoomAction ? r.zoomAction.window : null;
        return w ? w.map((p) => ({ x: p.x / k, y: p.y / k })) : null;
      };
      return { found: scaled(found), done: scaled(done) };
    };
    const mm = windows('mm');
    const inch = windows('in');
    for (const step of ['found', 'done'] as const) {
      expect(mm[step]).not.toBeNull();
      inch[step]!.forEach((p, i) => {
        expect(p.x).toBeCloseTo(mm[step]![i].x, 6);
        expect(p.y).toBeCloseTo(mm[step]![i].y, 6);
      });
    }
  });

  it('takes a typed name, refuses taken and invalid names, and the Create Block chip converts', () => {
    const { doc, seed } = drawing();
    doc.blocks.Taken = { name: 'Taken', basePoint: { x: 0, y: 0 }, entities: [] };
    const state = startCommand('FINDBLOCKS', doc, new Set(seed)).nextState!;
    expect(handleCommandInput(state, 'taken', doc, null, 1).logs).toEqual(['FINDBLOCKS: Block "taken" already exists. Type another name.']);
    expect(handleCommandInput(state, 'a/b', doc, null, 1).nextState).toBe(state);
    const named = handleCommandInput(state, 'Bracket 40', doc, null, 1);
    expect(Object.keys(apply(doc, named).blocks)).toContain('Bracket 40');
    const chip = handleCommandInput(state, 'CONVERT', doc, null, 1);
    expect(Object.keys(apply(doc, chip).blocks)).toContain('Block_1');
  });

  it('Tolerance changes the search, and no copies offers a ten times larger tolerance', () => {
    const doc = createBlankDocument('Tol', 'mm');
    const seed = part(doc, 0, 0);
    const other = part(doc, 100, 0);
    const line = doc.entities.find((e) => e.id === other[2])!;
    if (line.type === 'line') line.p2 = { x: line.p2.x + 0.0005, y: line.p2.y };

    const none = startCommand('FINDBLOCKS', doc, new Set(seed));
    expect(none.nextState?.mode).toBe('FINDBLOCKS_TOL');
    expect(none.outcome).toMatchObject({ zero: true, cmd: 'FINDBLOCKS' });
    expect(none.nextState?.prompt).toMatch(/^FINDBLOCKS: No copies found\. Enter a larger tolerance <0\.000\d+>, or press Esc:$/);
    expect(handleCommandInput(none.nextState!, 'abc', doc, null, 1).logs).toEqual(['FINDBLOCKS: Type a positive number, for example 0.001.']);
    const wider = handleCommandInput(none.nextState!, '0,001', doc, null, 1);
    expect(wider.nextState?.mode).toBe('FINDBLOCKS_NAME');
    expect(wider.nextState?.numbers?.[0]).toBe(0.001);

    const ask = handleCommandInput(wider.nextState!, 't', doc, null, 1);
    expect(ask.nextState?.prompt).toBe('FINDBLOCKS: Enter the tolerance in drawing units <0.001>:');
    const back = handleCommandInput(ask.nextState!, '', doc, null, 1);
    expect(back.nextState?.prompt).toBe('FINDBLOCKS: Copies found: 1 (highlighted). Block name <Block_1> or [Tolerance]:');
  });

  it('leaves out objects it cannot compare and keeps the rest picked', () => {
    const { doc, seed } = drawing();
    const text = { ...makeBaseProps(doc), type: 'text', position: { x: 0, y: 0 }, text: 'A', height: 2, rotation: 0 } as unknown as CadEntity;
    doc.entities.push(text);
    const res = startCommand('FINDBLOCKS', doc, new Set([...seed, text.id]));
    expect(res.nextState?.mode).toBe('SELECT');
    expect([...res.selection!].sort()).toEqual([...seed].sort());
    expect(res.logs?.[0]).toBe('FINDBLOCKS: Only lines, polylines, arcs, circles, ellipses and points can be compared. Left out: 1. Press Enter to search with the rest, or pick other objects.');
    const next = handleCommandInput({ ...res.nextState!, entityIds: [...seed] }, '', doc, null, 1);
    expect(next.nextState?.mode).toBe('FINDBLOCKS_NAME');
  });

  it('works only in model space', () => {
    const { doc, seed } = drawing();
    const paper = { ...doc, activeSpace: 'layout-1' } as CadDocument;
    expect(startCommand('FINDBLOCKS', paper, new Set(seed)).logs).toEqual(['FINDBLOCKS: Switch to the Model tab to find repeated geometry.']);
  });
});

describe('FINDBLOCKS block name step (User Test r1)', () => {
  it('treats the name as free text, so Space is part of the name and a bad name is refused whole', () => {
    const { doc, seed } = drawing();
    const found = startCommand('FINDBLOCKS', doc, new Set(seed));
    expect(isCommandTextStep(found.nextState!)).toBe(true);
    const tol = handleCommandInput(found.nextState!, 'T', doc, null, 1);
    expect(isCommandTextStep(tol.nextState!)).toBe(false);
    const bad = handleCommandInput(found.nextState!, 'Stuhl 1/2*', doc, null, 1);
    expect(bad.docPatch).toBeUndefined();
    expect(bad.nextState?.mode).toBe('FINDBLOCKS_NAME');
    expect(bad.logs?.[0]).toMatch(/cannot be empty, start with \* or contain/);
    const spaced = handleCommandInput(found.nextState!, 'Chair 1', doc, null, 1);
    expect(apply(doc, spaced).blocks['Chair 1']?.entities).toHaveLength(3);
  });
});

describe('FINDBLOCKS text in every UI language', () => {
  beforeAll(async () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) await loadAppLanguage(lang);
  });

  const prompts = [
    'FINDBLOCKS: Select one copy of the repeated geometry on the canvas (click, or W/C window), then press Enter:',
    'FINDBLOCKS: Copies found: 12 (highlighted). Block name <Block_1> or [Tolerance]:',
    'FINDBLOCKS: No copies found. Enter a larger tolerance <0.0005>, or press Esc:',
    'FINDBLOCKS: Enter the tolerance in drawing units <0.001>:',
  ];
  const logs = [
    'FINDBLOCKS: Block "Door 90" created — inserts: 13 (your selection + copies found: 12).',
    'FINDBLOCKS: Block "Door 90" already exists. Type another name.',
    'FINDBLOCKS: Block "Door 90" could not be created. Type another name.',
    'FINDBLOCKS: Only lines, polylines, arcs, circles, ellipses and points can be compared. Left out: 2. Press Enter to search with the rest, or pick other objects.',
    'FINDBLOCKS: Select at least one object — one copy of the geometry that repeats.',
    'FINDBLOCKS: Select at least one visible object on an unlocked layer.',
    'FINDBLOCKS: Constraints, associative dimensions, hatches or arrays use some of the selected objects. Select other objects, or remove those links first.',
    'FINDBLOCKS: No other exact copies found. Copies must have the same size, layer, colour and linetype, and mirrored copies do not count. Select a single copy only, or enter a larger tolerance.',
    'FINDBLOCKS: Switch to the Model tab to find repeated geometry.',
    'FINDBLOCKS: Exit Trace first, then find repeated geometry.',
    'FINDBLOCKS: A block name cannot be empty, start with * or contain < > / \\ " : ; ? * | = `. Type another name.',
    'FINDBLOCKS: Type a positive number, for example 0.001.',
  ];

  for (const lang of SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en')) {
    it(`${lang}: prompts, messages and option chips are translated and keep names and numbers`, () => {
      for (const p of prompts) {
        const out = commandPrompt({ prompt: p }, lang);
        expect(out, `${lang} prompt: ${p}`).not.toBe(p);
        expect(out.startsWith('FINDBLOCKS'), out).toBe(true);
      }
      expect(commandPrompt({ prompt: prompts[1] }, lang)).toContain('12');
      expect(commandPrompt({ prompt: prompts[1] }, lang)).toContain('<Block_1>');
      expect(commandPrompt({ prompt: prompts[2] }, lang)).toContain('<0.0005>');
      for (const line of logs) {
        const out = commandHistoryLine(line, lang);
        expect(out, `${lang} log: ${line}`).not.toBe(line);
        expect(out.startsWith('FINDBLOCKS'), out).toBe(true);
      }
      const created = commandHistoryLine(logs[0], lang);
      expect(created).toContain('Door 90');
      expect(created).toContain('12');
      expect(created).toContain('13');
      // User Test r1: the Undo line after Find Blocks stayed English in Danish.
      const undo = commandHistoryLine('UNDO: Find Blocks "Door 90" (13)', lang);
      expect(undo, `${lang} undo`).not.toBe('UNDO: Find Blocks "Door 90" (13)');
      // The UNDO prefix is shown in the UI language as on every Undo line (#284), so it is the one an unknown label gets.
      const prefix = commandHistoryLine('UNDO: zz', lang).slice(0, -'zz'.length);
      expect(undo.startsWith(prefix) && undo.includes('"Door 90"') && undo.includes('(13)'), undo).toBe(true);
      expect(undo.slice(prefix.length), undo).not.toContain('Find Blocks');
      if (lang !== 'da') expect(commandOptionLabel('Tolerance', 'FINDBLOCKS', lang)).not.toBe('Tolerance');
      expect(commandOptionLabel('Create Block', 'FINDBLOCKS', lang)).not.toBe('Create Block');
    });
  }

  it('leaves English and unknown lines unchanged', () => {
    expect(commandHistoryLine(logs[0], 'en')).toBe(logs[0]);
    expect(commandHistoryLine('FINDBLOCKS: something else', 'da')).toBe('FINDBLOCKS: something else');
  });
});
