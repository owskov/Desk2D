import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBlankDocument, type CadDocument } from '@core/index';
import * as scripting from './index';
import { runCadScript, type CadScriptResult } from './index';

/** script-lang-koersel-01: a long but real .scr runs to the end and can be stopped; LISP keeps its 10 s limit. */

const circles = (d: CadDocument) => d.entities.filter((e) => e.type === 'circle');

/** Each clock reading moves time forward by `stepMs`, so "slow PC" runs are exact and fast. */
function slowClock(stepMs: number) {
  let t = 0;
  return vi.spyOn(performance, 'now').mockImplementation(() => (t += stepMs));
}

type Sliced = (
  code: string,
  doc: CadDocument,
  opts?: {
    sliceMs?: number;
    onProgress?: (p: { line: number; total: number }) => void;
    shouldStop?: () => boolean;
    pause?: () => Promise<void>;
    hostHistory?: scripting.HostHistoryState;
    lispEnv?: Map<string, unknown>;
    selection?: Iterable<string>;
    aliases?: Record<string, string>;
    lispTimeLimitMs?: number;
  },
) => Promise<CadScriptResult>;
const sliced = (): Sliced => {
  const fn = (scripting as unknown as { runCadScriptInSlices?: Sliced }).runCadScriptInSlices;
  expect(typeof fn, 'runCadScriptInSlices is exported').toBe('function');
  return fn!;
};
const now = () => Promise.resolve();

afterEach(() => {
  vi.restoreAllMocks();
});

describe('script-lang-koersel-01 · a .scr runs to the end, however long', () => {
  it('a long .scr finishes on a slow PC (no time limit for the script itself)', () => {
    slowClock(1); // 1 ms per clock reading: the old 10 s limit hit after about 10 000 commands
    const code = Array.from({ length: 12000 }, (_, k) => (k % 2 ? 'ORTHO OFF' : 'ORTHO ON')).join('\n') + '\n';
    const res = runCadScript(code, createBlankDocument('T'));
    expect(res.error).toBeUndefined();
    expect(res.commandsExecuted).toBe(12000);
  });

  it('there is no step limit on a .scr (more than 250 000 inputs)', () => {
    const code = Array.from({ length: 130000 }, (_, k) => (k % 2 ? 'ORTHO OFF' : 'ORTHO ON')).join('\n') + '\n';
    const res = runCadScript(code, createBlankDocument('T'));
    expect(res.error).toBeUndefined();
    expect(res.commandsExecuted).toBe(130000);
  });

  it('LISP inside a .scr gets 10 s per expression, not 10 s for the whole script', () => {
    slowClock(1);
    const code = Array.from({ length: 20 }, (_, k) => `(repeat 200 (setq a ${k}))\nCIRCLE ${k * 10},0 1`).join('\n') + '\n';
    // 20 ms per expression on this clock; together the expressions take far longer than 20 ms.
    const res = runCadScript(code, createBlankDocument('T'), undefined, undefined, undefined, undefined, 20);
    expect(res.error).toBeUndefined();
    expect(circles(res.doc)).toHaveLength(20);
  });

  it('a LISP command (c:NAME) called from a .scr also gets its own 10 s per call', () => {
    slowClock(1);
    const code = '(defun c:BUSY () (repeat 200 (setq a 1)) (princ))\n' + Array.from({ length: 20 }, (_, k) => `BUSY\nCIRCLE ${k * 10},0 1`).join('\n') + '\n';
    const res = runCadScript(code, createBlankDocument('T'), undefined, undefined, undefined, undefined, 20);
    expect(res.error).toBeUndefined();
    expect(circles(res.doc)).toHaveLength(20);
  });

  it('an endless LISP loop inside a .scr still stops after 10 s with the same message, keeping what ran before', () => {
    slowClock(100);
    const res = runCadScript('CIRCLE 0,0 1\n(while T (setq a 1))\nCIRCLE 5,5 1\n', createBlankDocument('T'));
    expect(res.error).toBe('Line 2: CAD LISP Error: Time limit (10 s) exceeded (possible infinite loop).');
    expect(res.commandsExecuted).toBe(1);
    expect(circles(res.doc)).toHaveLength(1);
  });

  it('a LISP file still stops after 10 s with the same message', () => {
    slowClock(100);
    const res = scripting.runAutoLisp('(command "CIRCLE" \'(0 0) 1)\n(while T (setq a 1))\n', createBlankDocument('T'));
    expect(res.error).toBe('Line 2: Time limit (10 s) exceeded (possible infinite loop).');
  });
});

describe('script-lang-koersel-01 · long scripts run in slices with progress and Stop', () => {
  const mixed = [
    '; mixed script',
    '-LAYER M ROR C 1 ROR ',
    'LINE 0,0 100,0 100,50 ',
    '',
    'CIRCLE 50,25 10',
    '(setq r 7)',
    'CIRCLE 0,0 !r',
    'TEXT 0,0 5 0 Rør Ø12',
    'LINE',
    '10,10',
    '20,20',
    '',
    'UNDO 1',
    'CIRCLE 200,0 (* 2 5)',
    'ERASE L ',
    'CIRCLE 300,0 3',
  ].join('\n') + '\n';

  const strip = (r: CadScriptResult) => ({
    error: r.error,
    commandsExecuted: r.commandsExecuted,
    logs: r.logs,
    entities: r.doc.entities.map(({ id: _id, ...e }) => e),
    layers: r.doc.layers,
    currentLayer: r.doc.currentLayer,
    undo: r.undoStack?.length,
    lispR: r.lispEnv?.get('R'),
  });

  it('gives exactly the same result as one run, also in the smallest slices', async () => {
    const base = createBlankDocument('T');
    const whole = runCadScript(mixed, base);
    const parts = await sliced()(mixed, base, { sliceMs: 0, pause: now });
    expect(strip(parts)).toEqual(strip(whole));
    expect(whole.error).toBeUndefined();
    expect(circles(whole.doc).length).toBeGreaterThan(1);
  });

  it('same result with the host history, a selection and shortcuts (ALIASEDIT)', async () => {
    let base = runCadScript('CIRCLE 0,0 5\nCIRCLE 20,0 5\n', createBlankDocument('T')).doc;
    base = { ...base };
    const hostHistory: scripting.HostHistoryState = { undoStack: [createBlankDocument('T')], redoStack: [] };
    const selection = [base.entities[0].id];
    const code = 'HUL 40,0 2\nMOVE 0,0 0,10 \nERASE L \nHUL 60,0 2\n';
    const aliases = { HUL: 'CIRCLE' };
    const whole = runCadScript(code, base, hostHistory, undefined, selection, aliases);
    const parts = await sliced()(code, base, { sliceMs: 0, pause: now, hostHistory, selection, aliases });
    expect(strip(parts)).toEqual(strip(whole));
    expect(whole.error).toBeUndefined();
  });

  it('reports progress as line n of m, rising to the last line', async () => {
    const code = Array.from({ length: 50 }, (_, k) => `CIRCLE ${k},0 1`).join('\n');
    const seen: Array<{ line: number; total: number }> = [];
    const res = await sliced()(code, createBlankDocument('T'), { sliceMs: 0, pause: now, onProgress: (p) => seen.push(p) });
    expect(res.error).toBeUndefined();
    expect(seen.length).toBeGreaterThan(10);
    expect(seen.every((p) => p.total === 50)).toBe(true);
    for (let k = 1; k < seen.length; k++) expect(seen[k].line).toBeGreaterThanOrEqual(seen[k - 1].line);
    expect(seen[seen.length - 1].line).toBe(50);
  });

  it('Stop ends the run between two commands, keeps what ran and names the line', async () => {
    const code = Array.from({ length: 50 }, (_, k) => `CIRCLE ${k * 10},0 1`).join('\n') + '\n';
    let calls = 0;
    const res = await sliced()(code, createBlankDocument('T'), { sliceMs: 0, pause: now, shouldStop: () => ++calls > 20 });
    const m = /^Line (\d+): Stopped by the user before this line\.$/.exec(res.error ?? '');
    expect(m, res.error).not.toBeNull();
    const line = Number(m![1]);
    expect(line).toBeGreaterThan(5);
    expect(line).toBeLessThan(50);
    expect(res.commandsExecuted).toBe(line - 1);
    expect(circles(res.doc)).toHaveLength(line - 1);
  });

  it('Stop never leaves a command half-done: an open LINE over several lines is finished first', async () => {
    const code = 'CIRCLE 0,0 1\nLINE\n0,0\n10,0\n20,10\n\nCIRCLE 5,5 1\nCIRCLE 9,9 1\n';
    let progress = 0;
    const res = await sliced()(code, createBlankDocument('T'), {
      sliceMs: 0,
      pause: now,
      onProgress: (p) => (progress = p.line),
      shouldStop: () => progress >= 4, // asked while LINE waits for its next point
    });
    expect(res.error).toBe('Line 7: Stopped by the user before this line.');
    expect(res.doc.entities.map((e) => e.type)).toEqual(['circle', 'line', 'line']);
  });
});

describe('script-lang-koersel-01 · Stop and discard messages', () => {
  it('the panel says what ran is kept, in the UI language, also in the command history', async () => {
    const { ranBeforeErrorText, scriptErrorText, scriptHistoryLine } = await import('@core/scriptConsoleText');
    const { loadAppLanguage } = await import('@core/i18n');
    await Promise.all((['da', 'de', 'fr'] as const).map((l) => loadAppLanguage(l)));
    const en = ranBeforeErrorText(`Line 12: ${scripting.SCRIPT_STOPPED_MESSAGE}`, 11);
    expect(en).toBe('Line 12: Stopped by the user before this line. (11 command(s) ran and are kept as one undo step)');
    expect(scriptErrorText(en, 'da')).toBe('Linje 12: Stoppet af brugeren før denne linje. (11 kommandoer blev kørt og beholdes som ét Fortryd)');
    expect(scriptErrorText(ranBeforeErrorText(`Line 2: ${scripting.SCRIPT_STOPPED_MESSAGE}`, 1), 'de')).toBe(
      'Zeile 2: Vom Benutzer vor dieser Zeile gestoppt. (1 Befehl wurde ausgeführt und bleibt als ein Rückgängig-Schritt erhalten)',
    );
    expect(scriptHistoryLine(`Script stopped: ${en}`, 'da')).toBe(`Scriptet stoppede: ${scriptErrorText(en, 'da')}`);
    expect(scriptHistoryLine(`Run Script: ${en}`, 'da')).toBe(`Kør script: ${scriptErrorText(en, 'da')}`);
    // An error is still an error.
    expect(ranBeforeErrorText('Line 3: Unknown command "CIRCEL".', 2)).toBe('Line 3: Unknown command "CIRCEL". (2 command(s) ran before the error)');
    expect(scriptErrorText('Script result discarded: the drawing changed while the script ran. Nothing was changed. Run it again.', 'fr')).toBe(
      "Résultat du script ignoré : le dessin a changé pendant l'exécution du script. Rien n'a été modifié. Exécutez-le à nouveau.",
    );
  });
});
