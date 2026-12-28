import { beforeAll, describe, expect, it } from 'vitest';
import { COMMAND_CATALOG, createBlankDocument, makeBaseProps, type CadDocument, type LineEntity } from '@core/index';
import { commandHistoryLine } from './commandDisplay';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from './i18n';
import {
  collapseUndoSessionSnapshots,
  formatCopyUndoLabel,
  moveRedoNameToUndo,
  moveUndoNameToRedo,
  nameUndoStep,
  resolveCommandUndoLabel,
  sanitizeUndoLabel,
  undoStepName,
} from './undoStepLabels';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';

const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');

type NodeFs = { readFileSync: (path: string, enc: 'utf8') => string };

function docWithLines(count = 1): CadDocument {
  const doc = createBlankDocument();
  const entities: LineEntity[] = [];
  for (let i = 0; i < count; i++) {
    entities.push({
      ...makeBaseProps(doc),
      id: `l${i + 1}`,
      type: 'line',
      p1: { x: i * 20, y: 0 },
      p2: { x: i * 20 + 10, y: 0 },
    });
  }
  return { ...doc, entities };
}

let runnerSource = '';

beforeAll(async () => {
  await Promise.all(OTHER_LANGS.map((l) => loadAppLanguage(l)));
  const fsModule = 'node:fs';
  const fs = (await import(/* @vite-ignore */ fsModule)) as NodeFs;
  runnerSource = fs.readFileSync('src/engine/commandRunner.ts', 'utf8');
});

describe('Named Undo & Redo across all commands (fortryd-navne-01)', () => {
  it('attaches human undoLabel to core drawing and editing commands', () => {
    const doc = docWithLines(2);

    // CIRCLE
    const c0 = startCommand('CIRCLE', doc, new Set());
    const c1 = handleCommandPoint(c0.nextState!, { x: 20, y: 20 }, doc, 5);
    const c2 = handleCommandInput(c1.nextState!, '10', doc, null, 5);
    expect(c2.pushUndo).toBe(true);
    expect(c2.undoLabel).toBe('Circle');

    // LINE
    const l0 = startCommand('LINE', doc, new Set());
    const l1 = handleCommandPoint(l0.nextState!, { x: 0, y: 0 }, doc, 5);
    const l2 = handleCommandPoint(l1.nextState!, { x: 50, y: 0 }, doc, 5);
    expect(l2.pushUndo).toBe(true);
    expect(l2.undoLabel).toBe('Line');

    // RECTANG
    const r0 = startCommand('RECTANG', doc, new Set());
    const r1 = handleCommandPoint(r0.nextState!, { x: 0, y: 0 }, doc, 5);
    const r2 = handleCommandPoint(r1.nextState!, { x: 40, y: 30 }, doc, 5);
    expect(r2.pushUndo).toBe(true);
    expect(r2.undoLabel).toBe('Rectangle');

    // MOVE
    const m0 = startCommand('MOVE', doc, new Set(['l1']));
    const m1 = handleCommandPoint(m0.nextState!, { x: 0, y: 0 }, doc, 5);
    const m2 = handleCommandPoint(m1.nextState!, { x: 20, y: 0 }, doc, 5);
    expect(m2.pushUndo).toBe(true);
    expect(m2.undoLabel).toBe('Move');

    // COPY
    const cp0 = startCommand('COPY', doc, new Set(['l1']));
    const cp1 = handleCommandPoint(cp0.nextState!, { x: 0, y: 0 }, doc, 5);
    const cp2 = handleCommandPoint(cp1.nextState!, { x: 40, y: 0 }, doc, 5);
    expect(cp2.pushUndo).toBe(true);
    expect(cp2.undoLabel).toBe('Copy');

    // ERASE
    const er = startCommand('ERASE', doc, new Set(['l1']));
    expect(er.pushUndo).toBe(true);
    expect(er.undoLabel).toBe('Erase');

    // MIRROR
    const mi0 = startCommand('MIRROR', doc, new Set(['l1']));
    const mi1 = handleCommandPoint(mi0.nextState!, { x: 0, y: 0 }, doc, 5);
    const mi2 = handleCommandPoint(mi1.nextState!, { x: 0, y: 50 }, doc, 5);
    const mi3 = handleCommandInput(mi2.nextState!, 'N', doc, null, 5);
    expect(mi3.pushUndo).toBe(true);
    expect(mi3.undoLabel).toBe('Mirror');
  });

  it('guard: every command in COMMAND_CATALOG has a human undo label translated in all 13 languages without internal codes or empty parens', () => {
    // Non-drawing / UI-only commands that never mutate document undo history may lack a cmdLabel translation.
    const UI_ONLY_EXEMPT = new Set(['AICONNECT']);
    const missingName: string[] = [];
    const badFormat: string[] = [];
    const missingTranslation: string[] = [];

    for (const meta of COMMAND_CATALOG) {
      const label = resolveCommandUndoLabel(meta.name);
      if (!label) {
        missingName.push(meta.name);
        continue;
      }
      if (/^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/.test(label) || /\(\s*\)/.test(label)) {
        badFormat.push(`${meta.name} -> ${label}`);
      }
      if (UI_ONLY_EXEMPT.has(meta.name)) continue;
      for (const lang of OTHER_LANGS) {
        const u = commandHistoryLine(`UNDO: ${label}`, lang);
        const r = commandHistoryLine(`REDO: ${label}`, lang);
        if (u === `UNDO: ${label}` || u.startsWith('UNDO:') || /\(\s*\)/.test(u)) {
          missingTranslation.push(`${lang} UNDO ${meta.name} (${label}) -> ${u}`);
        }
        if (r === `REDO: ${label}` || r.startsWith('REDO:') || /\(\s*\)/.test(r)) {
          missingTranslation.push(`${lang} REDO ${meta.name} (${label}) -> ${r}`);
        }
      }
    }

    expect(missingName, `Commands without undo label: ${missingName.join(', ')}`).toEqual([]);
    expect(badFormat, `Invalid undo labels: ${badFormat.join(', ')}`).toEqual([]);
    expect(missingTranslation, `Untranslated UNDO/REDO labels:\n${missingTranslation.slice(0, 20).join('\n')}`).toEqual([]);
  });

  it('guard: every interactive command handled in commandRunner.ts resolves to a human undo label', () => {
    const INTERNAL_NON_COMMIT = new Set(['BLOCK_PICK', 'UX_PICK']);
    const cases = new Set([...runnerSource.matchAll(/case\s+'([A-Z0-9_-]+)':/g)].map((m) => m[1]));
    const unnamed: string[] = [];
    for (const cmd of cases) {
      if (INTERNAL_NON_COMMIT.has(cmd)) continue;
      const ctx =
        cmd === 'PLACEENTITIES' ? { pendingText: 'FINGERBOX' }
        : cmd === 'CONSTRAIN_PICK' ? { constraintKind: 'horizontal' }
        : undefined;
      const label = resolveCommandUndoLabel(cmd, ctx);
      if (!label || /^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/.test(label)) {
        unnamed.push(`${cmd} -> ${String(label)}`);
      }
    }
    expect(unnamed, `commandRunner.ts cases without undo label: ${unnamed.join(', ')}`).toEqual([]);
  });

  it('falls back cleanly on unknown/internal codes, strips empty parens, and converts raw SKETCHDIM code', () => {
    expect(resolveCommandUndoLabel('UX_PICK')).toBeUndefined();
    expect(resolveCommandUndoLabel('BLOCK_PICK')).toBeUndefined();
    expect(resolveCommandUndoLabel('UNKNOWN_INTERNAL_CMD')).toBeUndefined();
    expect(resolveCommandUndoLabel('')).toBeUndefined();
    expect(resolveCommandUndoLabel(undefined)).toBeUndefined();

    expect(sanitizeUndoLabel('SKETCHDIM')).toBe('Sketch Dimension');
    expect(sanitizeUndoLabel('COPY')).toBe('Copy');
    expect(sanitizeUndoLabel('UX_PICK')).toBeUndefined();
    expect(sanitizeUndoLabel('FOO_BAR')).toBeUndefined();
    expect(sanitizeUndoLabel('Copy ()')).toBe('Copy');
    expect(sanitizeUndoLabel('()')).toBeUndefined();
    expect(sanitizeUndoLabel('   ')).toBeUndefined();

    // Unnamed snapshots keep plain UNDO / REDO fallback text in every language
    const snap = {};
    nameUndoStep(snap, 'UX_PICK');
    expect(undoStepName(snap)).toBeUndefined();
    expect(commandHistoryLine('UNDO', 'da')).toBe('Fortrudt.');
    expect(commandHistoryLine('REDO', 'da')).toBe('Gentaget.');
    expect(commandHistoryLine('UNDO', 'en')).toBe('UNDO');
    expect(commandHistoryLine('REDO', 'en')).toBe('REDO');
  });

  it('translates both UNDO: <label> and REDO: <label> for commands, Copy count, Properties, Layers, Grip edit, Paste, and Scripts in all 13 languages', () => {
    expect(commandHistoryLine('UNDO: Line', 'da')).toBe('Fortrudt: Linje');
    expect(commandHistoryLine('REDO: Line', 'da')).toBe('Gentaget: Linje');
    expect(commandHistoryLine('UNDO: Copy (2 copies)', 'da')).toBe('Fortrudt: Kopiér (2 kopier)');
    expect(commandHistoryLine('REDO: Copy (2 copies)', 'da')).toBe('Gentaget: Kopiér (2 kopier)');
    expect(commandHistoryLine('UNDO: Properties', 'da')).toBe('Fortrudt: Egenskaber');
    expect(commandHistoryLine('REDO: Properties', 'da')).toBe('Gentaget: Egenskaber');
    expect(commandHistoryLine('UNDO: Layers', 'da')).toBe('Fortrudt: Lag');
    expect(commandHistoryLine('UNDO: Grip edit', 'da')).toBe('Fortrudt: Grebsændring');
    expect(commandHistoryLine('REDO: Grip edit', 'da')).toBe('Gentaget: Grebsændring');
    expect(commandHistoryLine('UNDO: Sketch Dimension', 'da')).toBe('Fortrudt: Skitsemål');
    expect(commandHistoryLine('UNDO: Paste from Clipboard', 'da')).toBe('Fortrudt: Indsæt');
    expect(resolveCommandUndoLabel('SCRIPT')).toBe('Run Script');
    expect(resolveCommandUndoLabel('AILASER')).toBe('Laser Studio');
    expect(commandHistoryLine('REDO: Laser Studio', 'da')).toBe('Gentaget: Laser Studio');
    expect(commandHistoryLine('UNDO: Run Script', 'da')).toBe('Fortrudt: Kør script');
    expect(commandHistoryLine('REDO: Line', 'de')).toBe('Wiederholt: Linie');
    expect(commandHistoryLine('REDO: Copy (2 copies)', 'de')).toBe('Wiederholt: Kopieren (2 Kopien)');
    expect(commandHistoryLine('REDO: Copy (2 copies)', 'zh')).toBe('已重做：复制（2 份副本）');

    const labels = [
      'Line', 'Circle', 'Rectangle', 'Move', 'Copy', 'Copy (2 copies)', 'Fillet', 'Stretch',
      'Single Text', 'Properties', 'Layers', 'Grip edit', 'Paste from Clipboard', 'Run Script',
      'CAD LISP Console', 'JS Plugin Console', 'Block Editor', 'Sketch Dimension',
    ];
    for (const lang of OTHER_LANGS) {
      for (const label of labels) {
        const u = commandHistoryLine(`UNDO: ${label}`, lang);
        const r = commandHistoryLine(`REDO: ${label}`, lang);
        expect(u, `${lang} UNDO ${label}`).not.toBe(`UNDO: ${label}`);
        expect(u, `${lang} UNDO ${label}`).not.toMatch(/^UNDO:|\(\s*\)/);
        expect(r, `${lang} REDO ${label}`).not.toBe(`REDO: ${label}`);
        expect(r, `${lang} REDO ${label}`).not.toMatch(/^REDO:|\(\s*\)/);
      }
    }
  });

  it('collapses a multi-copy COPY session into one named undo step while preserving prior steps, marks, and interleaved edits', () => {
    const s0 = { id: 'before-line' };
    const d0 = { id: 'before-copy-1' };
    const d1 = { id: 'after-copy-1' };
    const d2 = { id: 'after-copy-2' };
    nameUndoStep(s0, 'Line');
    nameUndoStep(d0, 'Copy');
    nameUndoStep(d1, 'Copy');
    nameUndoStep(d2, 'Copy');

    // 3 copies -> collapses into 1 step named "Copy (3 copies)", keeping s0 intact
    const res3 = collapseUndoSessionSnapshots([s0, d0, d1, d2], [d0, d1, d2], [0], [1, 3], formatCopyUndoLabel);
    expect(res3.collapsedCount).toBe(3);
    expect(res3.undoStack).toEqual([s0, d0]);
    expect(res3.undoMarks).toEqual([1]);
    expect(undoStepName(s0)).toBe('Line');
    expect(undoStepName(d0)).toBe('Copy (3 copies)');

    // Undo -> Redo -> Undo roundtrip preserves the collapsed label exactly
    const redoSnap = { id: 'after-3-copies' };
    expect(moveUndoNameToRedo(d0, redoSnap)).toBe('Copy (3 copies)');
    const undoSnap2 = { id: 'restored-d0' };
    expect(moveRedoNameToUndo(redoSnap, undoSnap2)).toBe('Copy (3 copies)');
    expect(undoStepName(undoSnap2)).toBe('Copy (3 copies)');

    // 1 copy stays "Copy" with unchanged stack
    const c1 = { id: 'single-copy' };
    nameUndoStep(c1, 'Copy');
    const res1 = collapseUndoSessionSnapshots([s0, c1], [c1], [], [], formatCopyUndoLabel);
    expect(res1.collapsedCount).toBe(1);
    expect(res1.undoStack).toEqual([s0, c1]);
    expect(undoStepName(c1)).toBe('Copy');

    // Interleaved non-COPY edit is never swallowed
    const x0 = { id: 'copy-before-layer' };
    const layerEdit = { id: 'layer-edit' };
    const x1 = { id: 'copy-after-layer-1' };
    const x2 = { id: 'copy-after-layer-2' };
    nameUndoStep(layerEdit, 'Layers');
    const resInter = collapseUndoSessionSnapshots([s0, x0, layerEdit, x1, x2], [x0, x1, x2], [], [], formatCopyUndoLabel);
    expect(resInter.collapsedCount).toBe(2);
    expect(resInter.undoStack).toEqual([s0, x0, layerEdit, x1]);
    expect(undoStepName(layerEdit)).toBe('Layers');
    expect(undoStepName(x1)).toBe('Copy (2 copies)');
  });

  it('scales O(1) with drawing entity count (large drawings do not slow down undo naming or COPY collapse)', () => {
    const smallDocs = Array.from({ length: 40 }, () => docWithLines(20));
    const largeDocs = Array.from({ length: 40 }, () => docWithLines(4000));

    const measure = (docs: CadDocument[]) => {
      const t0 = performance.now();
      for (let round = 0; round < 50; round++) {
        for (const d of docs) nameUndoStep(d, 'Copy');
        const collapsed = collapseUndoSessionSnapshots(docs, docs.slice(-10), [], [], formatCopyUndoLabel);
        const top = collapsed.undoStack[collapsed.undoStack.length - 1];
        const redo = docs[docs.length - 1];
        moveUndoNameToRedo(top, redo);
        moveRedoNameToUndo(redo, top);
      }
      return performance.now() - t0;
    };

    const smallMs = Math.max(0.01, measure(smallDocs));
    const largeMs = measure(largeDocs);
    // 200x more entities should NOT cause linear growth (WeakMap + reference slicing is O(1) in entity count).
    expect(largeMs / smallMs).toBeLessThan(20);
  });
});
