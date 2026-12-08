import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  formatPgp,
  mergeAliases,
  parsePgp,
  readUserAliases,
  suggestCommands,
  validateAliasBinding,
  writeUserAliases,
  type CadDocument,
} from '@core/index';
import { loadStartupLisp, readStartupLisp, upsertStartupLisp, removeStartupLisp } from './lispStartupSuite';
import { runAutoLisp } from './lisp';
import { runCadScript } from './scriptRunner';

/** Regression tests for the automation_scripting review (RAPPORT §2–4). */

function memStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

function beslag(): CadDocument {
  const doc = createBlankDocument('Beslag', 'mm');
  for (let i = 0; i < 6; i++) {
    doc.entities.push({
      id: `h${i}`, type: 'circle', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true,
      center: { x: 35 + i * 50, y: 60 }, radius: 6,
    } as never);
  }
  return doc;
}

const NUMMERER_I = `(defun c:NUMMERER (/ ss i pt)
  (setq ss (ssget "I" '((0 . "CIRCLE"))))
  (setq i 0)
  (repeat (sslength ss)
    (setq pt (cdr (assoc 10 (entget (ssname ss i)))))
    (entmake (list '(0 . "TEXT") (cons 10 pt) '(40 . 8) (cons 1 (itoa (1+ i)))))
    (setq i (1+ i)))
  (princ))`;

describe('§2.7 / §7.1 LISP sees the current selection (noun-first)', () => {
  it('(ssget "I") and (ssget) return the objects selected before the run', () => {
    const doc = beslag();
    const res = runAutoLisp('(list (sslength (ssget "I")) (sslength (ssget)))', doc, undefined, undefined, { selection: ['h1', 'h4'] });
    expect(res.error).toBeUndefined();
    expect(res.lastValue).toEqual([2, 2]);
  });

  it('a defun c: command started with a preselection only works on that selection', () => {
    const doc = beslag();
    const loaded = runAutoLisp(NUMMERER_I, doc);
    const run = runAutoLisp('(c:NUMMERER)', doc, loaded.env, undefined, { selection: ['h0', 'h2'] });
    expect(run.error).toBeUndefined();
    expect(run.doc.entities.filter((e) => e.type === 'text')).toHaveLength(2);
  });

  it('(ssget) with nothing selected returns nil with guidance instead of the whole drawing', () => {
    const res = runAutoLisp('(ssget)', beslag());
    expect(res.lastValue).toBeNull();
    expect(res.output.join(' ')).toMatch(/Select objects on the canvas first/);
  });

  it('ignores stale selection ids', () => {
    const res = runAutoLisp('(sslength (ssget "I"))', beslag(), undefined, undefined, { selection: ['gone', 'h3'] });
    expect(res.lastValue).toBe(1);
  });

  it('.scr scripts pass the preselection to LISP and commands', () => {
    const res = runCadScript('(setq n (sslength (ssget "I")))\n', beslag(), undefined, undefined, ['h0', 'h1', 'h2']);
    expect(res.error).toBeUndefined();
    expect(res.lispEnv?.get('N')).toBe(3);
  });
});

describe('§7.3 errors carry line numbers and guidance', () => {
  it('LISP runtime errors name the line of the failing expression', () => {
    const res = runAutoLisp('(setq a 1)\n\n(car 5)\n', beslag());
    expect(res.error).toMatch(/^Line 3:/);
  });
  it('LISP parse errors name the line', () => {
    const res = runAutoLisp('(setq a 1)\n(setq b (+ 1 2)\n', beslag());
    expect(res.error).toMatch(/^Line 2:/);
  });
  it('.scr unknown command names the line and suggests the closest command', () => {
    const res = runCadScript('CIRCLE 10,10 5\nCIRCEL 20,20 5\n', beslag());
    expect(res.error).toMatch(/^Line 2: Unknown command "CIRCEL"\. Did you mean CIRCLE/);
    expect(res.commandsExecuted).toBe(1);
  });
  it('suggestCommands finds near misses only', () => {
    expect(suggestCommands('CIRCEL')).toContain('CIRCLE');
    expect(suggestCommands('XYZZYQ')).toEqual([]);
  });
});

describe('§2.6 / §4 ALIASEDIT validates the target', () => {
  it('rejects unknown targets with suggestions', () => {
    const v = validateAliasBinding('HUL', 'CIRCEL');
    expect(v.ok).toBe(false);
    expect(v.suggestions).toContain('CIRCLE');
  });
  it('accepts built-in commands and loaded LISP commands', () => {
    expect(validateAliasBinding('hul', 'circle')).toMatchObject({ ok: true, alias: 'HUL', target: 'CIRCLE', targetKind: 'command' });
    expect(validateAliasBinding('NR', 'NUMMERER').ok).toBe(false);
    expect(validateAliasBinding('NR', 'NUMMERER', { lispCommands: { NUMMERER: 'NUMMERER' } })).toMatchObject({ ok: true, targetKind: 'lisp' });
  });
  it('flags overriding a built-in alias so the UI must confirm', () => {
    expect(validateAliasBinding('L', 'CIRCLE')).toMatchObject({ ok: true, overrides: { kind: 'builtin', current: 'LINE' } });
    expect(validateAliasBinding('L', 'LINE').overrides).toBeUndefined();
  });
  it('rejects malformed shortcuts', () => {
    expect(validateAliasBinding('A B', 'LINE').ok).toBe(false);
    expect(validateAliasBinding('', 'LINE').ok).toBe(false);
  });
  it('rejects an oversized LISP target before reporting that the shortcut was saved', () => {
    const target = 'A'.repeat(65);
    const binding = validateAliasBinding('NR', target, { lispCommands: { [target]: target } });
    expect(binding).toMatchObject({ ok: false, error: expect.stringContaining('64 characters') });
    expect(parsePgp(`NR, *${target}\nHUL, *CIRCLE`)).toEqual({ aliases: { HUL: 'CIRCLE' }, skipped: 1 });
  });
});

describe('§2.8 aliases for every drawing + .pgp', () => {
  it('stores user aliases and merges them under drawing aliases', () => {
    const st = memStorage();
    writeUserAliases({ hul: 'circle', __proto__: 'LINE' } as Record<string, string>, st);
    expect(readUserAliases(st)).toEqual({ HUL: 'CIRCLE' });
    expect(mergeAliases({ HUL: 'CIRCLE', X: 'LINE' }, { X: 'EXPLODE' })).toEqual({ HUL: 'CIRCLE', X: 'EXPLODE' });
    expect(mergeAliases(undefined, undefined)).toBeUndefined();
  });
  it('round-trips acad.pgp format', () => {
    const text = formatPgp({ HUL: 'CIRCLE', NR: 'NUMMERER' });
    expect(parsePgp(text).aliases).toEqual({ HUL: 'CIRCLE', NR: 'NUMMERER' });
    const parsed = parsePgp('; comment\nA,   *ARC\nBAD LINE HERE\nC, *CIRCLE ; trailing\n');
    expect(parsed.aliases).toEqual({ A: 'ARC', C: 'CIRCLE' });
    expect(parsed.skipped).toBe(1);
  });
});

describe('§4 LISP commands survive new drawings (startup suite)', () => {
  it('reads, replaces and removes a startup file by its full name', () => {
    const st = memStorage();
    const name = `${'a'.repeat(122)}.lsp`;
    expect(upsertStartupLisp(name, NUMMERER_I, st).ok).toBe(true);
    expect(readStartupLisp(st)).toEqual([{ name, code: NUMMERER_I }]);
    expect(upsertStartupLisp(name, '(princ)', st).ok).toBe(true);
    expect(readStartupLisp(st)).toEqual([{ name, code: '(princ)' }]);
    expect(removeStartupLisp(name, st).ok).toBe(true);
    expect(readStartupLisp(st)).toEqual([]);
  });
  it('loads definitions without changing the drawing', () => {
    const st = memStorage();
    upsertStartupLisp('nummerer.lsp', `${NUMMERER_I}\n(command "CIRCLE" '(0 0) 5)`, st);
    const files = readStartupLisp(st);
    expect(files.map((f) => f.name)).toEqual(['nummerer.lsp']);
    const doc = createBlankDocument('Drawing1', 'mm');
    const loaded = loadStartupLisp(doc, files);
    expect(loaded.commands).toEqual({ NUMMERER: 'NUMMERER' });
    expect(doc.entities).toHaveLength(0);
    const run = runAutoLisp('(c:NUMMERER)', beslag(), loaded.env, undefined, { selection: ['h0'] });
    expect(run.doc.entities.filter((e) => e.type === 'text')).toHaveLength(1);
    removeStartupLisp('NUMMERER.LSP', st);
    expect(readStartupLisp(st)).toEqual([]);
  });
});

describe('council round 1 — LISP line numbers and result text', () => {
  it('tokenizer errors name the line of the broken token, not the previous one', () => {
    const res = runAutoLisp('(setq a 1)\n(setq b 2)\n(princ "abc)\n', beslag());
    expect(res.error).toMatch(/^Line 3:/);
  });
});

describe('council round 1 — result summary counts every kind of change', async () => {
  const { diffDrawing, describeDrawingDiff } = await import('../../components/ScriptConsolePanel');
  it('reports new, changed and deleted objects (not "no drawing changes" after a move/delete)', () => {
    const before = beslag();
    const after = { ...before, entities: before.entities.slice(1).map((e, i) => (i === 0 ? { ...e } : e)) };
    after.entities.push({ ...before.entities[0], id: 'n1' });
    const d = diffDrawing(before, after);
    expect(d).toEqual({ created: ['n1'], changed: 1, changedIds: [after.entities[0].id], deleted: 1, layers: 0 });
    expect(describeDrawingDiff({ created: 1, changed: 1, deleted: 1 })).toBe('1 new object, 1 changed, 1 deleted');
    expect(describeDrawingDiff({ created: 0, changed: 0, deleted: 0 })).toBe('no drawing changes');
  });
});

describe('council round 2 — startup files without browser storage', () => {
  it('reports that saving is impossible instead of pretending it worked', () => {
    const res = upsertStartupLisp('a.lsp', '(defun c:a () (princ))', null);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/does not allow saving/);
  });
});

describe('council round 3 — .scr uses command shortcuts', () => {
  it('explains why a shortcut to an unloaded LISP command cannot run', () => {
    for (const [target, message] of [
      ['NUMMERER', /^Line 1: NR runs NUMMERER, which is not available/],
      ['C:NUMMERER', /^Line 1: NR runs the LISP command NUMMERER, which is not loaded/],
    ] as const) {
      const res = runCadScript('NR\n', beslag(), undefined, undefined, undefined, { NR: target });
      expect(res.error).toMatch(message);
      expect(res.error).toMatch(/\.lsp file first/);
    }
  });
  it('explains an unknown legacy shortcut target without assuming that it is LISP', () => {
    const doc = { ...beslag(), customAliases: { OLD: 'EXTERNALCAD' } };
    const res = runCadScript('OLD\n', doc, undefined, undefined, undefined, doc.customAliases);
    expect(res.error).toMatch(/^Line 1: OLD runs EXTERNALCAD, which is not available/);
    expect(res.error).toMatch(/If this is a LISP command/);
  });
  it('runs a user alias like the command line does', () => {
    const before = beslag().entities.length;
    const res = runCadScript('HUL 20,20 5\n', beslag(), undefined, undefined, undefined, { HUL: 'CIRCLE' });
    expect(res.error).toBeUndefined();
    expect(res.doc.entities.length).toBe(before + 1);
  });
});

describe('council round 4 — shortcuts in .scr and LISP targets', () => {
  it('a shortcut works right after a single POINT', () => {
    const before = beslag().entities.length;
    const res = runCadScript('POINT 1,1\nHUL 20,20 5\n', beslag(), undefined, undefined, undefined, { HUL: 'CIRCLE' });
    expect(res.error).toBeUndefined();
    expect(res.doc.entities.length).toBe(before + 2);
  });

  it('a shortcut to a LISP command named like a built-in never runs the built-in', async () => {
    const { validateAliasBinding } = await import('@core/index');
    const plain = validateAliasBinding('HUL', 'CIRCLE', { lispCommands: { CIRCLE: 'c:CIRCLE' } });
    expect(plain.target).toBe('CIRCLE'); // a plain built-in name keeps meaning the built-in
    expect(validateAliasBinding('HUL', 'C:CIRCLE', {}).error).toMatch(/not loaded/);
    const v = validateAliasBinding('HUL', 'C:CIRCLE', { lispCommands: { CIRCLE: 'c:CIRCLE' } });
    expect(v.ok).toBe(true);
    expect(v.target).toBe('C:CIRCLE');
    const before = beslag().entities.length;
    const res = runCadScript('HUL 20,20 5\n', beslag(), undefined, undefined, undefined, { HUL: 'C:CIRCLE' });
    expect(res.error).toMatch(/LISP command CIRCLE, which is not loaded/);
    expect(res.doc.entities.length).toBe(before);
  });
});

describe('council round 5 — a plain built-in shortcut never turns into LISP', () => {
  it('HUL → CIRCLE draws a built-in circle even with c:CIRCLE loaded in .scr', () => {
    const lsp = runAutoLisp('(defun c:CIRCLE () (princ "lisp"))', beslag());
    const before = beslag().entities.length;
    const res = runCadScript('HUL 20,20 5\n', beslag(), undefined, lsp.env as never, undefined, { HUL: 'CIRCLE' });
    expect(res.error).toBeUndefined();
    expect(res.doc.entities.length).toBe(before + 1);
  });
});

describe('council round 6 — "." forces the built-in in .scr', () => {
  it('.CIRCLE ignores a user shortcut named CIRCLE', () => {
    const before = beslag().entities.length;
    const aliases = { CIRCLE: 'C:NOPE' };
    expect(runCadScript('CIRCLE 20,20 5\n', beslag(), undefined, undefined, undefined, aliases).error).toMatch(/not loaded/);
    const res = runCadScript('_.CIRCLE 20,20 5\n', beslag(), undefined, undefined, undefined, aliases);
    expect(res.error).toBeUndefined();
    expect(res.doc.entities.length).toBe(before + 1);
  });
});

describe('council round 6 — "." forces the built-in on the command line too', () => {
  it('resolveCommandName skips shortcuts for .NAME and _.NAME', async () => {
    const { resolveCommandName } = await import('@core/index');
    const aliases = { CIRCLE: 'LINE' };
    expect(resolveCommandName('CIRCLE', aliases)).toBe('LINE');
    expect(resolveCommandName('.CIRCLE', aliases)).toBe('CIRCLE');
    expect(resolveCommandName('_.CIRCLE', aliases)).toBe('CIRCLE');
  });
});

describe('council round 6 — startup files on a drawing saved on a layout', () => {
  it('keeps the definitions even when top-level code draws', () => {
    const st = memStorage();
    upsertStartupLisp('nummerer.lsp', `${NUMMERER_I}\n(command "CIRCLE" '(0 0) 5)`, st);
    const doc = { ...createBlankDocument('Drawing1', 'mm'), activeSpace: 'layout-1' };
    const loaded = loadStartupLisp(doc, readStartupLisp(st));
    expect(loaded.errors).toEqual([]);
    expect(loaded.commands).toEqual({ NUMMERER: 'NUMMERER' });
  });
});

describe('council round 7 — "." also skips shortcuts with inline options', () => {
  it('.MYZOOM E does not resolve through MYZOOM → ZOOM', async () => {
    const { resolveCommandName } = await import('@core/index');
    expect(resolveCommandName('MYZOOM E', { MYZOOM: 'ZOOM' })).not.toBeNull();
    expect(resolveCommandName('.MYZOOM E', { MYZOOM: 'ZOOM' })).toBeNull();
  });
});

describe('council round 8 — .pgp files over 500 lines and LISP env keys', () => {
  it('parsePgp keeps more than 500 entries so the importer can report the limit itself', () => {
    const text = Array.from({ length: 550 }, (_, i) => `A${i}, *LINE`).join('\n');
    expect(Object.keys(parsePgp(text).aliases)).toHaveLength(550);
  });
  it('a defun c:NAME is stored under C:NAME (the console Run buttons check this key)', () => {
    const lsp = runAutoLisp('(defun c:nummerer () (princ))', beslag());
    expect((lsp.env as Map<string, unknown>).has('C:NUMMERER')).toBe(true);
  });
});

describe('council round 9 — shortcuts after UNDO and transparent shortcuts in .scr', () => {
  it('UNDO followed by a shortcut runs to the end', () => {
    const before = beslag().entities.length;
    const res = runCadScript('CIRCLE 0,0 4\nUNDO\nHUL 10,0 4\n', beslag(), undefined, undefined, undefined, { HUL: 'CIRCLE' });
    expect(res.error).toBeUndefined();
    expect(res.doc.entities.length).toBe(before + 1);
  });
  it("a transparent 'shortcut works inside LINE", () => {
    const res = runCadScript("LINE 0,0 'MYZOOM E 10,0\n\n", beslag(), undefined, undefined, undefined, { MYZOOM: 'ZOOM' });
    expect(res.error).toBeUndefined();
  });
});

describe('council round 10 — UNDO followed by a shortcut to a loaded LISP command', () => {
  it('CIRCLE, UNDO, NR (→ NUMMERER) runs to the end', () => {
    const lsp = runAutoLisp('(defun c:NUMMERER () (princ "ok"))', beslag());
    const before = beslag().entities.length;
    const res = runCadScript('CIRCLE 0,0 4\nUNDO\nNR\n', beslag(), undefined, lsp.env as never, undefined, { NR: 'NUMMERER' });
    expect(res.error).toBeUndefined();
    expect(res.doc.entities.length).toBe(before);
  });
});
