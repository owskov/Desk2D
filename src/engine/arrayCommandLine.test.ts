import { describe, expect, it } from 'vitest';
import { createBlankDocument, ucsToWorld, updateAssociativeArray, type CadDocument, type CadEntity, type UcsState } from '@core/index';
import { runCadScript } from '../libs/scripting/scriptRunner';
import { runAutoLisp } from '../libs/scripting/lisp';
import { handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState, type CommandActionResult } from './commandRunner';

// array-fra-script-01 (K1 in finde-ux-20261225-0347): "-ARRAY L  R 2 6 1280 456" in a .scr gave
// »Unknown command "R"« and drew 1 of 12 mounting holes. The answer key below was written first: 12 holes, rows
// 1280 apart and columns 456 apart from the first hole, also in a turned UCS, from a script, the command line and LISP.

type Circle = Extract<CadEntity, { type: 'circle' }>;
const circles = (d: CadDocument) => d.entities.filter((e): e is Circle => e.type === 'circle');
const sorted = (pts: { x: number; y: number }[]) =>
  [...pts].map((p) => ({ x: Math.round(p.x * 1e6) / 1e6, y: Math.round(p.y * 1e6) / 1e6 })).sort((a, b) => a.x - b.x || a.y - b.y);

function docWith(ucs?: UcsState, extra: CadEntity[] = []): CadDocument {
  const doc = createBlankDocument('Array');
  return { ...doc, ...(ucs ? { ucs } : {}), entities: [...extra] as CadDocument['entities'] };
}

/** The 12 hole centers, given in the UCS and returned in world coordinates. */
function holeKey(first: { x: number; y: number }, ucs?: UcsState) {
  const out: { x: number; y: number }[] = [];
  for (let r = 0; r < 2; r++) for (let c = 0; c < 6; c++) out.push(ucsToWorld({ x: first.x + c * 456, y: first.y + r * 1280 }, ucs));
  return sorted(out);
}

const TURNED: UcsState = { origin: { x: 1000, y: 500 }, rotation: (30 * Math.PI) / 180 };

describe('-ARRAY from a script (K1)', () => {
  it('-ARRAY L  R 2 6 1280 456 makes 12 holes at the right centers, as one associative array', () => {
    const res = runCadScript('CIRCLE 100,100 5\n-ARRAY L  R 2 6 1280 456\nCIRCLE 0,-500 3\n', docWith());
    expect(res.error).toBeUndefined();
    const holes = circles(res.doc).filter((c) => c.radius === 5);
    expect(holes).toHaveLength(12);
    expect(sorted(holes.map((c) => c.center))).toEqual(holeKey({ x: 100, y: 100 }));
    // The script goes on after the array: the next line is a command again.
    expect(circles(res.doc).filter((c) => c.radius === 3)).toHaveLength(1);
    const ids = new Set(holes.map((c) => c.arrayMeta?.arrayId));
    expect(ids.size).toBe(1);
    expect(holes[0].arrayMeta).toMatchObject({ kind: 'rect', rows: 2, cols: 6, rowSpacing: 1280, colSpacing: 456 });
  });

  it('in a turned UCS the rows and columns follow the UCS axes and the first hole stays where it was typed', () => {
    const res = runCadScript('CIRCLE 100,100 5\n-ARRAY L  R 2 6 1280 456\n', docWith(TURNED));
    expect(res.error).toBeUndefined();
    const holes = circles(res.doc);
    expect(holes).toHaveLength(12);
    expect(sorted(holes.map((c) => c.center))).toEqual(holeKey({ x: 100, y: 100 }, TURNED));
    expect(holes[0].arrayMeta?.angle).toBeCloseTo(TURNED.rotation, 12);
    // ARRAYEDIT keeps the turn: 3 rows make 18 holes, still along the UCS axes.
    const edited = updateAssociativeArray(res.doc, holes[0].arrayMeta!.arrayId, { rows: 3 });
    expect(edited.error).toBeUndefined();
    const after = sorted(circles(edited.doc).map((c) => c.center));
    expect(after).toHaveLength(18);
    expect(after).toContainEqual(sorted([ucsToWorld({ x: 100 + 5 * 456, y: 100 + 2 * 1280 }, TURNED)])[0]);
  });

  it('Enter at every prompt uses the Array panel defaults: rectangular, 3 × 4, 50 apart in millimetres', () => {
    const res = runCadScript('CIRCLE 0,0 5\n-ARRAY\nL\n\n\n\n\n\n\n', docWith());
    expect(res.error).toBeUndefined();
    const cs = circles(res.doc);
    expect(cs).toHaveLength(12);
    expect(cs[0].arrayMeta).toMatchObject({ kind: 'rect', rows: 3, cols: 4, rowSpacing: 50, colSpacing: 50 });
  });

  it('selects with P and ALL as well as L, and -AR is the same command', () => {
    const p = runCadScript('CIRCLE 0,0 5\nMOVE L  0,0 0,0\n-AR P  R 1 3 10 20\n', docWith());
    expect(p.error).toBeUndefined();
    expect(sorted(circles(p.doc).map((c) => c.center))).toEqual(sorted([{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 40, y: 0 }]));
    const all = runCadScript('CIRCLE 0,0 5\nCIRCLE 0,10 5\n-ARRAY ALL  R 1 2 1 100\n', docWith());
    expect(all.error).toBeUndefined();
    expect(circles(all.doc)).toHaveLength(4);
  });

  it('PO: center, count, angle to fill and Yes/No; the center is typed in the UCS', () => {
    const res = runCadScript('CIRCLE 100,0 5\n-ARRAY L  PO 0,0 12 360 N\n', docWith(TURNED));
    expect(res.error).toBeUndefined();
    const cs = circles(res.doc);
    expect(cs).toHaveLength(12);
    const center = ucsToWorld({ x: 0, y: 0 }, TURNED);
    for (const c of cs) expect(Math.hypot(c.center.x - center.x, c.center.y - center.y)).toBeCloseTo(100, 6);
    expect(cs[0].arrayMeta).toMatchObject({ kind: 'polar', count: 12, fillAngleDeg: 360, rotateItems: false });
    expect(cs[0].arrayMeta?.center?.x).toBeCloseTo(center.x, 9);
    // Enter for count, angle and rotate: 6 items over 360°, turned with the array.
    const d = runCadScript('CIRCLE 100,0 5\n-ARRAY L  PO 0,0\n\n\n\n', docWith());
    expect(d.error).toBeUndefined();
    expect(circles(d.doc)[0].arrayMeta).toMatchObject({ kind: 'polar', count: 6, fillAngleDeg: 360, rotateItems: true });
  });

  it('PA: the path as a point on it or L, then Count or Distance and Align', () => {
    const path = { id: 'path', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 1000, y: 0 } } as CadEntity;
    const byCount = runCadScript('CIRCLE 0,0 5\n-ARRAY L  PA 500,0 C 5 N\n', docWith(undefined, [path]));
    expect(byCount.error).toBeUndefined();
    const cs = circles(byCount.doc);
    expect(cs.length).toBeGreaterThan(1);
    expect(cs[0].arrayMeta).toMatchObject({ kind: 'path', pathEntityId: 'path', pathMode: 'count', rotateItems: false });
    for (const c of cs) expect(c.center.y).toBeCloseTo(0, 9);
    const byDist = runCadScript('CIRCLE 0,0 5\n-ARRAY L  PA 500,0 D 250 Y\n', docWith(undefined, [path]));
    expect(byDist.error).toBeUndefined();
    expect(sorted(circles(byDist.doc).map((c) => c.center)).map((p) => p.x)).toEqual([0, 250, 500, 750, 1000]);
    expect(circles(byDist.doc)[0].arrayMeta).toMatchObject({ pathMode: 'distance', pathSpacing: 250 });
  });

  it('ARRAY, ARRAYRECT, ARRAYPOLAR and ARRAYPATH in a script use the same prompts; the last three skip the type', () => {
    const arr = runCadScript('CIRCLE 100,100 5\nARRAY L  R 2 6 1280 456\n', docWith());
    expect(arr.error).toBeUndefined();
    expect(circles(arr.doc)).toHaveLength(12);
    const rect = runCadScript('CIRCLE 100,100 5\nARRAYRECT L  2 6 1280 456\n', docWith());
    expect(rect.error).toBeUndefined();
    expect(sorted(circles(rect.doc).map((c) => c.center))).toEqual(holeKey({ x: 100, y: 100 }));
    const polar = runCadScript('CIRCLE 100,0 5\nARRAYPOLAR L  0,0 4 360 Y\n', docWith());
    expect(polar.error).toBeUndefined();
    expect(circles(polar.doc)).toHaveLength(4);
    const path = { id: 'path', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 1000, y: 0 } } as CadEntity;
    const pa = runCadScript('CIRCLE 0,0 5\n_ARRAYPATH L  L D 500 Y\n', docWith(undefined, [path]));
    expect(pa.error).toBeUndefined();
    expect(circles(pa.doc)).toHaveLength(3);
  });

  it('a wrong answer stops the script at that line and says what is expected', () => {
    const res = runCadScript('CIRCLE 0,0 5\n-ARRAY L  R abc 6 1 1\n', docWith());
    expect(res.error).toBe('Line 2: Invalid input "abc" for -ARRAY.');
    expect(res.logs).toContain('-ARRAY: Enter a whole number from 1 to 100, or press Enter for the value in <>.');
    expect(circles(res.doc)).toHaveLength(1);
  });
});

describe('-ARRAY on the command line', () => {
  /** Types each answer as the command line does and collects every result. */
  function typeAll(doc: CadDocument, selected: string[], answers: string[]) {
    const results: CommandActionResult[] = [];
    let res = startCommand('-ARRAY', doc, new Set(selected));
    results.push(res);
    let state: ActiveCommandState | null = res.nextState;
    let cur = doc;
    for (const a of answers) {
      if (!state) break;
      res = handleCommandInput(state, a, cur, null, 1);
      results.push(res);
      if (res.docPatch) cur = res.docPatch(cur);
      state = res.nextState;
    }
    return { doc: cur, results, state };
  }

  it('noun-first: the type comes at once, and the whole array is one undo step', () => {
    const doc = docWith(undefined, [{ id: 'h', type: 'circle', layer: '0', center: { x: 100, y: 100 }, radius: 5 } as CadEntity]);
    const { doc: out, results, state } = typeAll(doc, ['h'], ['R', '2', '6', '1280', '456']);
    expect(state).toBeNull();
    expect(results[0].nextState?.prompt).toBe('-ARRAY Enter array type [Rectangular/POlar/PAth] <Rectangular>:');
    expect(results.filter((r) => r.docPatch)).toHaveLength(1);
    expect(results.filter((r) => r.pushUndo)).toHaveLength(1);
    expect(sorted(circles(out).map((c) => c.center))).toEqual(holeKey({ x: 100, y: 100 }));
    expect(results.at(-1)!.selection?.size).toBe(0);
  });

  it('verb-first: Select objects first, then the same prompts; ARRAY itself still opens the panel', () => {
    const doc = docWith(undefined, [{ id: 'h', type: 'circle', layer: '0', center: { x: 0, y: 0 }, radius: 5 } as CadEntity]);
    const start = startCommand('-ARRAY', doc, new Set());
    expect(start.nextState).toMatchObject({ name: '-ARRAY', mode: 'SELECT' });
    const picked = handleCommandPoint(start.nextState!, { x: 5, y: 0 }, doc, 1);
    const done = handleCommandInput(picked.nextState!, '', doc, null, 1);
    expect(done.nextState?.mode).toBe('TYPE');
    expect(startCommand('ARRAY', doc, new Set(['h'])).openDialog).toBe('array');
  });

  it('a click picks the path; a click on one of the sources says why it is not used', () => {
    const doc = docWith(undefined, [
      { id: 'h', type: 'circle', layer: '0', center: { x: 0, y: 0 }, radius: 5 } as CadEntity,
      { id: 'p', type: 'line', layer: '0', p1: { x: 0, y: 50 }, p2: { x: 400, y: 50 } } as CadEntity,
    ]);
    const { state } = typeAll(doc, ['h'], ['PA']);
    const onSource = handleCommandPoint(state!, { x: 5, y: 0 }, doc, 1);
    expect(onSource.nextState?.mode).toBe('PA_PATH');
    expect(onSource.logs).toEqual(['-ARRAY: That is one of the objects being arrayed. Pick another curve as the path.']);
    const onPath = handleCommandPoint(state!, { x: 200, y: 50 }, doc, 1);
    expect(onPath.nextState?.mode).toBe('PA_METHOD');
  });
});

describe('-ARRAY from LISP', () => {
  it('(command "-ARRAY" (entlast) "" "R" 2 6 1280 456) gives the 12 holes, also in a turned UCS', () => {
    for (const ucs of [undefined, TURNED]) {
      const res = runAutoLisp('(command "CIRCLE" "100,100" 5) (command "-ARRAY" (entlast) "" "R" 2 6 1280 456)', docWith(ucs));
      expect(res.error).toBeFalsy();
      expect(sorted(circles(res.doc).map((c) => c.center))).toEqual(holeKey({ x: 100, y: 100 }, ucs));
    }
  });

  it('(command "ARRAYPOLAR" …) answers the prompts too', () => {
    const res = runAutoLisp('(command "CIRCLE" "100,0" 5) (command "ARRAYPOLAR" (entlast) "" "0,0" 8 360 "Y")', docWith());
    expect(res.error).toBeFalsy();
    expect(circles(res.doc)).toHaveLength(8);
  });
});

describe('-ARRAY prompts and messages in every UI language', () => {
  it('each step and each history line is shown in the UI language, with the keys to type kept', async () => {
    const { commandPrompt } = await import('../libs/core/commandDisplay');
    const { writtenHistoryLine } = await import('../libs/core/historyMessage');
    const { loadAppLanguage, SUPPORTED_APP_LANGUAGES } = await import('../libs/core/i18n');
    const doc = docWith(undefined, [
      { id: 'h', type: 'circle', layer: '0', center: { x: 0, y: 0 }, radius: 5 } as CadEntity,
      { id: 'p', type: 'line', layer: '0', p1: { x: 0, y: 50 }, p2: { x: 400, y: 50 } } as CadEntity,
    ]);
    const states: ActiveCommandState[] = [];
    const walk = (answers: string[]) => {
      let s = startCommand('-ARRAY', doc, new Set(['h'])).nextState;
      states.push(s!);
      const logs: string[] = [];
      for (const a of answers) {
        const r = /^\d+,\d+$/.test(a) && s?.mode === 'PA_PATH'
          ? handleCommandPoint(s!, { x: Number(a.split(',')[0]), y: Number(a.split(',')[1]) }, doc, 1)
          : handleCommandInput(s!, a, doc, null, 1);
        logs.push(...(r.logs ?? []));
        if (!r.nextState) break;
        s = r.nextState;
        states.push(s);
      }
      return logs;
    };
    const logs = [
      ...walk(['R', 'x', '2', '6', '0', '10', '20']),
      ...walk(['PO', 'abc', '0,0', '1', '6', '0', '360', 'X', 'Y']),
      ...walk(['PA', 'Q', '5,0', '200,50', 'X', 'D', '-1', '50', 'X', 'Y']),
      ...walk(['Z']),
    ].filter((l) => l.startsWith('-ARRAY: '));
    expect(new Set(logs).size).toBeGreaterThanOrEqual(10);
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang === 'en') continue;
      await loadAppLanguage(lang);
      for (const s of states) {
        const shown = commandPrompt(s, lang);
        expect(shown, `${lang}: ${s.prompt}`).not.toBe(s.prompt);
        expect(shown.startsWith('-ARRAY')).toBe(true);
        // The buttons are shown in the UI language with the key to type: "Sti (PA)", "Ja (Y)".
        if (s.mode === 'TYPE') expect(shown, `${lang}: ${shown}`).toContain('(PA)');
        if (s.mode === 'PO_ROTATE' || s.mode === 'PA_ALIGN') expect(shown, `${lang}: ${shown}`).toContain('(Y)');
        if (s.mode === 'PA_METHOD') expect(shown, `${lang}: ${shown}`).toContain('(C)');
      }
      for (const line of logs) {
        const shown = writtenHistoryLine(line, lang);
        expect(shown, `${lang}: ${line}`).toBeTruthy();
        expect(shown).not.toBe(line);
      }
    }
  });
});
