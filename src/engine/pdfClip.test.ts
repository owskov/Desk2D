import { describe, expect, it } from 'vitest';
import { createBlankDocument, createPdfUnderlayEntity, makeBaseProps } from '@core/index';
import { pt } from '@geom/index';
import { runCadScript } from '@scripting/scriptRunner';
import { commandHistoryLine, commandPrompt } from '@core/commandDisplay';
import { handleCommandInput, handleCommandPoint, isObjectPickStep, startCommand, type ActiveCommandState } from './commandRunner';
import { commandOptionLabel } from '@core/commandDisplay';
import { resolveCommandName } from '@core/commands';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, trUi } from '@core/i18n';
import { foldPdfClipWord, PDFCLIP_KEYWORDS, pdfClipKeyword, pdfUnderlayLabel } from '@core/pdfClipText';
import { resolveInterruptingCommand } from './symbolDomainCommands';

function hiddenDrawing() {
  const { doc, a, b } = drawing();
  a.visible = false;
  b.visible = false;
  return doc;
}

function drawing(pageCount = 2, pageNumber = 1) {
  const base = createBlankDocument();
  const line = { ...makeBaseProps(base), type: 'line' as const, p1: pt(0, -25), p2: pt(80, -25) };
  base.entities.push(line);
  const size = { width: 100, height: 60 };
  const a = createPdfUnderlayEntity(base, { ...size, pageDimensions: [size, size], fileName: 'A.pdf', pages: [[], []] });
  const b = createPdfUnderlayEntity(a.doc, {
    fileName: 'B.pdf', position: pt(150, 0), pageNumber,
    pages: Array.from({ length: pageCount }, () => []),
    pageDimensions: Array.from({ length: pageCount }, () => size),
  });
  return { doc: b.doc, line, a: a.entity, b: b.entity };
}

describe('PDFCLIP object selection', () => {
  it('asks which PDF to edit when multiple eligible underlays are selected', () => {
    const { doc, line, a, b } = drawing();
    for (const ids of [[a.id, b.id], [b.id, line.id, a.id]]) {
      const start = startCommand('PDFCLIP', doc, new Set(ids));
      expect(start.nextState?.mode).toBe('PICKOBJ');
      expect(start.nextState?.entityIds).toBeUndefined();
      expect(start.selection).toBeUndefined();
      const pick = start.nextState!;
      expect(handleCommandInput(pick, 'NEXT', doc, null, 1).nextState).toEqual({ ...pick, prompt: 'PDFCLIP: Click a PDF underlay in the drawing, or press Esc to cancel:' });
      expect(handleCommandPoint(pick, pt(350, 150), doc, 1).nextState).toBe(pick);
      const target = handleCommandPoint(pick, pt(170, 20), doc, 1).nextState!;
      expect(target.entityIds).toEqual([b.id]);
      const change = handleCommandInput(target, 'NEXT', doc, null, 1);
      expect(change.docPatch!(doc).entities).toEqual([line, a, { ...b, pageNumber: 2 }]);
    }
  });

  it('keeps picking through misses and text, then clips only the clicked PDF', () => {
    const { doc, line, b } = drawing();
    const pick = startCommand('PDFCLIP', doc, new Set([line.id])).nextState!;
    expect(isObjectPickStep(pick)).toBe(true);
    const hint = { ...pick, prompt: 'PDFCLIP: Click a PDF underlay in the drawing, or press Esc to cancel:' };
    for (const [result, next] of [
      [handleCommandPoint(pick, pt(350, 150), doc, 1), pick],
      [handleCommandPoint(pick, pt(30, -25), doc, 1), pick],
      [handleCommandInput(pick, '', doc, null, 1), pick],
      [handleCommandInput(pick, 'NEXT', doc, null, 1), hint],
      [handleCommandInput(pick, 'hello', doc, null, 1), hint],
      [handleCommandPoint(pick, pt(148, 20), doc, 1), pick],
    ] as const) {
      expect(result.nextState).toEqual(next);
      expect(result.docPatch).toBeUndefined();
      expect(result.pushUndo).toBeFalsy();
      expect(result.selection).toBeUndefined();
    }
    const hit = handleCommandPoint(pick, pt(148, 20), doc, 3);
    const { stepUndoStack: _stepUndo, ...hitState } = hit.nextState!;
    expect({ ...hit, nextState: hitState }).toEqual(startCommand('PDFCLIP', doc, new Set([line.id, b.id])));
    expect(hit.nextState?.entityIds).toEqual([b.id]);
    const first = handleCommandPoint(hit.nextState!, pt(160, 10), doc, 1);
    const last = handleCommandPoint(first.nextState!, pt(225, 45), doc, 1);
    expect(last.nextState).toBeNull();
    expect(last.pushUndo).toBe(true);
    expect(last.docPatch!(doc).entities).toEqual([
      ...doc.entities.slice(0, 2),
      { ...b, clipPolygon: [pt(160, 10), pt(225, 10), pt(225, 45), pt(160, 45)] },
    ]);
  });

  it('only removes an existing clip and leaves history alone if the PDF is already unclipped', () => {
    const { doc, b } = drawing();
    const start = startCommand('PDFCLIP', doc, new Set([b.id])).nextState!;
    const first = handleCommandPoint(start, pt(160, 10), doc, 1);
    const clipped = handleCommandPoint(first.nextState!, pt(225, 45), doc, 1).docPatch!(doc);
    const off = handleCommandInput(start, 'OFF', clipped, null, 1);
    expect(off.pushUndo).toBe(true);
    expect(off.docPatch!(clipped).entities).toEqual(doc.entities);

    for (const token of ['OFF', 'REMOVE', 'CLEAR']) {
      const result = handleCommandInput(start, token, doc, null, 1);
      expect(result.nextState).toBeNull();
      expect(result.docPatch).toBeUndefined();
      expect(result.pushUndo).toBeFalsy();
      expect(result.selection).toBeUndefined();
      expect(result.logs?.join()).toContain('has no clipping boundary');
    }
  });

  it('skips inaccessible PDFs in both preselection and picking', () => {
    const { doc, a, b } = drawing();
    doc.layers.push({ ...doc.layers[0], name: 'Locked', locked: true });
    a.layer = 'Locked';
    const pick = startCommand('PDFCLIP', doc, new Set()).nextState!;
    expect(pick.mode).toBe('PICKOBJ');
    expect(handleCommandPoint(pick, pt(20, 20), doc, 1).docPatch).toBeUndefined();
    expect(handleCommandPoint(pick, pt(20, 20), doc, 1).nextState?.mode).toBe('PICKOBJ');
    expect(startCommand('PDFCLIP', doc, new Set([a.id, b.id])).nextState?.entityIds).toEqual([b.id]);
    b.visible = false;
    // The only visible PDF is locked: PDFCLIP names it and offers to unlock instead of ending.
    expect(startCommand('PDFCLIP', doc, new Set()).nextState).toMatchObject({ mode: 'PICKOBJ', entityIds: [a.id], options: [{ keyword: 'UNLOCK' }] });
    expect(startCommand('PDFCLIP', hiddenDrawing(), new Set()).nextState).toBeNull();
    expect(startCommand('PDFCLIP', hiddenDrawing(), new Set()).logs?.join()).toContain('Make a PDF underlay visible');
    expect(startCommand('PDFCLIP', createBlankDocument(), new Set()).logs?.join()).toContain('PDFATTACH');
  });
});

describe('PDFCLIP page changes', () => {
  it.each([
    { count: 2, page: 1, inputs: ['PREV', 'PAGE 1', 'P 1', '1'] },
    { count: 2, page: 2, inputs: ['NEXT', 'PAGE 2', 'P 2', '2'] },
    { count: 1, page: 1, inputs: ['PREV', 'NEXT', 'PAGE 1', 'P 1', '1'] },
  ])('stays open without editing on page $page of $count when the page stays the same', ({ count, page, inputs }) => {
    const { doc, b } = drawing(count, page);
    b.clipPolygon = [pt(160, 10), pt(225, 10), pt(225, 45), pt(160, 45)];
    const original = structuredClone(doc);
    const selected = new Set([b.id]);
    for (const input of inputs) {
      const state = startCommand('PDFCLIP', doc, selected).nextState!;
      const result = handleCommandInput(state, input, doc, null, 1);
      expect(result, input).toEqual({
        nextState: { ...state, prompt: `PDFCLIP (B, p.${page}/${count}): Pick first clip corner, or [OFF/NEXT/PREV/PAGE <n>]:` },
        logs: [`PDFCLIP: "B" is already on page ${page}/${count}.`],
      });
    }
    expect(doc).toEqual(original);
    expect([...selected]).toEqual([b.id]);
  });

  it.each(['PAGE', 'P'])('keeps the %s prompt on invalid input and preserves redo on the current page', (keyword) => {
    const { doc, b } = drawing();
    const state = startCommand('PDFCLIP', doc, new Set([b.id])).nextState!;
    const prompt = handleCommandInput(state, keyword, doc, null, 1).nextState!;
    const invalid = handleCommandInput(prompt, '3', doc, null, 1);
    expect(invalid.nextState).toBe(prompt);
    expect(invalid.docPatch).toBeUndefined();
    expect(invalid.pushUndo).toBeUndefined();
    const next = handleCommandInput(state, 'NEXT', doc, null, 1).docPatch!(doc);
    const redo = runCadScript(`PDFCLIP ${keyword} 1\nREDO\n`, doc, { undoStack: [], redoStack: [next] }, undefined, [b.id]);
    expect(redo.error).toBeUndefined();
    expect(redo.doc.entities).toEqual(next.entities);
    expect(redo.undoStack).toEqual([doc]);
    expect(redo.redoStack).toEqual([]);
  });

  it.each([
    { page: 1, input: 'NEXT', target: 2 },
    { page: 2, input: 'PREV', target: 1 },
    { page: 1, input: 'PAGE 2', target: 2 },
    { page: 2, input: 'P 1', target: 1 },
  ])('changes only the selected PDF with one undo step for $input', ({ page, input, target }) => {
    const { doc, b } = drawing(2, page);
    b.clipPolygon = [pt(160, 10), pt(225, 10), pt(225, 45), pt(160, 45)];
    const original = structuredClone(doc);
    const result = runCadScript(`PDFCLIP ${input}\n`, doc, { undoStack: [], redoStack: [], undoAuto: false }, undefined, [b.id]);
    expect(result.error).toBeUndefined();
    expect(result.undoStack).toEqual([original]);
    expect(result.redoStack).toEqual([]);
    expect(result.doc.layers).toEqual(original.layers);
    expect(result.doc.entities).toEqual(original.entities.map(e => e.id === b.id ? { ...e, pageNumber: target } : e));
  });
});

describe('PDFCLIP in Danish', () => {
  const english = /\b(Pick|Click|Specify|Enter|Applied|Switched|already|Removed|has no|Invalid|Make a|No PDF|No selectable|Missing|no longer|out of range|locked layer|Next Page|Prev Page|Page #|OFF|NEXT|PREV|PAGE|UNLOCK|Unlock)\b/;
  const da = (line: string) => commandHistoryLine(line, 'da');

  it('translates every prompt, option and message of the flow', () => {
    const { doc, line, a, b } = drawing();
    const shown: string[] = [];
    const seen = <T extends { nextState?: ActiveCommandState | null; logs?: string[] }>(r: T): T => {
      if (r.nextState) {
        shown.push(commandPrompt(r.nextState, 'da'));
        for (const o of r.nextState.options ?? []) shown.push(o.labelDa ?? '');
      }
      shown.push(...(r.logs ?? []).map(da));
      return r;
    };
    const pick = seen(startCommand('PDFCLIP', doc, new Set([a.id, b.id]))).nextState!;
    seen(handleCommandPoint(pick, pt(350, 150), doc, 1));
    seen(handleCommandInput(pick, 'xyz', doc, null, 1));
    const target = seen(handleCommandPoint(pick, pt(170, 20), doc, 1)).nextState!;
    const first = seen(handleCommandPoint(target, pt(160, 10), doc, 1)).nextState!;
    const clipped = seen(handleCommandPoint(first, pt(225, 45), doc, 1)).docPatch!(doc);
    seen(handleCommandInput(target, 'abc', doc, null, 1));
    seen(handleCommandInput(target, 'PAGE', doc, null, 1));
    seen(handleCommandInput(target, 'PAGE 1', doc, null, 1));
    seen(handleCommandInput(target, 'PAGE 2', doc, null, 1));
    seen(handleCommandInput(target, 'PAGE 9', doc, null, 1));
    seen(handleCommandInput(target, 'OFF', doc, null, 1));
    seen(handleCommandInput(target, 'OFF', clipped, null, 1));
    seen(startCommand('PDFCLIP', createBlankDocument(), new Set()));
    const locked = drawing();
    locked.doc.layers.push({ ...locked.doc.layers[0], name: 'Locked', locked: true });
    locked.a.layer = 'Locked';
    locked.b.layer = 'Locked';
    const all = seen(startCommand('PDFCLIP', locked.doc, new Set())).nextState!;
    const one = seen(handleCommandPoint(all, pt(20, 20), locked.doc, 1)).nextState!;
    seen(handleCommandInput(one, '', locked.doc, null, 1));
    seen(handleCommandInput(one, 'UNLOCK', locked.doc, null, 1));
    seen(startCommand('PDFCLIP', locked.doc, new Set([locked.a.id])));
    seen(handleCommandInput(target, 'NEXT', doc, null, 1));
    seen(handleCommandInput(target, 'PREV', doc, null, 1));
    seen(startCommand('PDFCLIP', hiddenDrawing(), new Set()));
    expect(line).toBeDefined();
    expect(shown.filter(Boolean).length).toBeGreaterThan(14);
    for (const text of shown) expect(text).not.toMatch(english);
    expect(shown).toContain('Næste side');
    expect(shown).toContain('Lås laget op');
    expect(shown).toContain('PDFCLIP (B, s.1/2): Klik første hjørne af afskæringen, eller [FJERN/NÆSTE/FORRIGE/SIDE <n>]:');
    expect(shown.join('\n')).toContain('"B"');
  });

  it('explains a click on a locked PDF underlay and keeps picking', () => {
    const { doc, a } = drawing();
    doc.layers.push({ ...doc.layers[0], name: 'Locked', locked: true });
    a.layer = 'Locked';
    const pick = startCommand('PDFCLIP', doc, new Set()).nextState!;
    const miss = handleCommandPoint(pick, pt(20, 20), doc, 1);
    expect(miss.nextState).toMatchObject({ name: 'PDFCLIP', mode: 'PICKOBJ', entityIds: [a.id] });
    expect(miss.docPatch).toBeUndefined();
    expect(miss.logs?.join()).toContain('locked layer "Locked"');
    expect(da(miss.logs![0])).toBe('PDFCLIP: "A" ligger på det låste lag "Locked". Vælg [OPLÅS] for at låse laget op og fortsætte.');
    expect(commandPrompt(miss.nextState!, 'da')).toBe('PDFCLIP: "A" ligger på det låste lag "Locked". Lås det op med [OPLÅS], eller klik på et andet PDF-underlag:');
  });
});

function lockedDrawing() {
  const d = drawing();
  d.doc.layers.push({ ...d.doc.layers[0], name: 'Locked', locked: true });
  d.a.layer = 'Locked';
  return d;
}

describe('PDFCLIP on a locked underlay (S3)', () => {
  it('names the lock of a selected underlay and unlocks it with one click (noun-first)', () => {
    const { doc, a, b } = lockedDrawing();
    const start = startCommand('PDFCLIP', doc, new Set([a.id]));
    const locked = start.nextState!;
    expect(locked).toMatchObject({ mode: 'PICKOBJ', entityIds: [a.id], options: [{ label: 'Unlock Layer', labelDa: 'Lås laget op', keyword: 'UNLOCK' }] });
    expect(isObjectPickStep(locked)).toBe(true);
    expect(locked.prompt).toBe('PDFCLIP: "A" is on the locked layer "Locked". Unlock it with [UNLOCK], or click another PDF underlay:');
    expect(start.logs).toEqual(['PDFCLIP: "A" is on the locked layer "Locked". Choose [UNLOCK] to unlock the layer and continue.']);
    // Enter and other text keep waiting; nothing changes.
    for (const input of ['', 'hello']) {
      const r = handleCommandInput(locked, input, doc, null, 1);
      expect(r.nextState).toBe(locked);
      expect(r.docPatch).toBeUndefined();
    }
    // Another underlay can still be clicked instead.
    expect(handleCommandPoint(locked, pt(170, 20), doc, 1).nextState?.entityIds).toEqual([b.id]);
    for (const keyword of ['UNLOCK', 'unlock', 'OPLÅS', 'oplås', 'Entsperren']) {
      const r = handleCommandInput(locked, keyword, doc, null, 1);
      expect(r.pushUndo, keyword).toBe(true);
      const unlocked = r.docPatch!(doc);
      expect(unlocked.layers.find((l) => l.name === 'Locked')?.locked).toBe(false);
      expect(unlocked.entities).toEqual(doc.entities);
      expect(r.nextState).toMatchObject({ name: 'PDFCLIP', step: 0, entityIds: [a.id] });
      expect(r.nextState?.mode).toBeUndefined();
      expect(r.logs?.[0]).toBe('PDFCLIP: Unlocked layer "Locked". Ctrl+Z locks it again.');
      // The unlocked underlay can be clipped right away.
      const first = handleCommandPoint(r.nextState!, pt(10, 10), unlocked, 1).nextState!;
      expect(handleCommandPoint(first, pt(40, 40), unlocked, 1).docPatch!(unlocked).entities[1]).toMatchObject({ clipPolygon: [pt(10, 10), pt(40, 10), pt(40, 40), pt(10, 40)] });
    }
  });

  it('offers the unlock when every visible underlay is locked (verb-first) and Esc stays possible', () => {
    const { doc, b } = lockedDrawing();
    b.layer = 'Locked';
    const all = startCommand('PDFCLIP', doc, new Set()).nextState!;
    expect(all.prompt).toBe('PDFCLIP: Every visible PDF underlay is on a locked layer. Click the one to unlock, or press Esc to cancel:');
    const picked = handleCommandPoint(all, pt(170, 20), doc, 1).nextState!;
    expect(picked).toMatchObject({ mode: 'PICKOBJ', entityIds: [b.id] });
    expect(picked.prompt).toBe('PDFCLIP: "B" is on the locked layer "Locked". Unlock it with [UNLOCK], or press Esc to cancel:');
    expect(commandPrompt(picked, 'da')).toBe('PDFCLIP: "B" ligger på det låste lag "Locked". Lås det op med [OPLÅS], eller tryk Esc for at afbryde:');
  });
});

describe('PDFCLIP page changes in one run (S4)', () => {
  it('stays open after each page change, so several changes and a clip follow in the same run', () => {
    const { doc, b } = drawing(3, 1);
    let current = doc;
    let state = startCommand('PDFCLIP', current, new Set([b.id])).nextState!;
    const undo: number[] = [];
    for (const [input, page] of [['NEXT', 2], ['NEXT', 3], ['NEXT', 3], ['PREV', 2], ['SIDE 1', 1], ['næste', 2]] as const) {
      const r = handleCommandInput(state, input, current, null, 1);
      expect(r.nextState?.name, input).toBe('PDFCLIP');
      expect(r.nextState?.prompt).toBe(`PDFCLIP (B, p.${page}/3): Pick first clip corner, or [OFF/NEXT/PREV/PAGE <n>]:`);
      if (r.docPatch) { current = r.docPatch(current); undo.push(page); }
      expect(r.pushUndo ?? false).toBe(!!r.docPatch);
      expect(current.entities[2]).toMatchObject({ pageNumber: page });
      state = r.nextState!;
    }
    expect(undo).toEqual([2, 3, 2, 1, 2]);
    const first = handleCommandPoint(state, pt(160, 10), current, 1).nextState!;
    const clip = handleCommandPoint(first, pt(225, 45), current, 1);
    expect(clip.nextState).toBeNull();
    expect(clip.docPatch!(current).entities[2]).toMatchObject({ pageNumber: 2, clipPolygon: [pt(160, 10), pt(225, 10), pt(225, 45), pt(160, 45)] });
  });

  it('keeps Enter as the way to finish after a page change', () => {
    const { doc, b } = drawing();
    const state = startCommand('PDFCLIP', doc, new Set([b.id])).nextState!;
    const next = handleCommandInput(state, 'NEXT', doc, null, 1);
    const enter = handleCommandInput(next.nextState!, '', next.docPatch!(doc), null, 1);
    expect(enter.nextState).toBeNull();
    expect(enter.docPatch).toBeUndefined();
  });

  it('runs several page changes and then the next script command', () => {
    const { doc, b } = drawing(3, 1);
    const run = runCadScript('PDFCLIP NEXT NEXT PREV\nERASE\n', doc, { undoStack: [], redoStack: [], undoAuto: false }, undefined, [b.id]);
    expect(run.error).toBeUndefined();
    expect(run.undoStack).toHaveLength(4);
    expect(run.doc.entities.map((e) => e.id)).toEqual(doc.entities.filter((e) => e.id !== b.id).map((e) => e.id));
    expect(run.undoStack?.[3].entities[2]).toMatchObject({ pageNumber: 2 });
  });

  it('lets a typed command end PDFCLIP, but not its own keywords in any language', () => {
    const { doc, b } = drawing();
    const state = startCommand('PDFCLIP', doc, new Set([b.id])).nextState!;
    expect(resolveInterruptingCommand(state, 'LINE')).toBe('LINE');
    for (const input of ['NEXT', 'P', 'P 2', 'PAGE 2', '2', 'SIDE 2', 'NÆSTE', 'forrige', 'FJERN', 'UNLOCK', 'OPLÅS', 'Seite 2', '下一页', 'sonraki', '']) {
      expect(resolveInterruptingCommand(state, input), input).toBeNull();
    }
  });
});

describe('PDFCLIP in every app language (S2)', () => {
  it('translates the Properties panel note shown for a selected underlay on a locked layer', async () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang === 'en') continue;
      await loadAppLanguage(lang);
      for (const key of ['Selected object is on a locked layer (read-only).', 'Some selected objects are on locked layers and will be skipped.']) {
        expect(trUi(key, lang), `${lang} ${key}`).not.toBe(key);
      }
    }
  });

  it('has one meaning per keyword across all languages and no clash with a command name', () => {
    const seen = new Map<string, string>();
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const words = PDFCLIP_KEYWORDS[lang];
      expect(new Set(Object.values(words).map(foldPdfClipWord)).size, lang).toBe(5);
      for (const [slot, word] of Object.entries(words)) {
        const folded = foldPdfClipWord(word);
        expect(seen.get(folded) ?? slot, `${lang} ${word}`).toBe(slot);
        seen.set(folded, slot);
        expect(pdfClipKeyword(word), word).not.toBeNull();
        expect(pdfClipKeyword(word.toLowerCase()), word).toBe(pdfClipKeyword(word));
        expect(resolveCommandName(word), word).toBeNull();
      }
    }
  });

  it('shows prompts, options, messages and the canvas label in each language, and accepts its typed keywords', async () => {
    const { doc, b } = drawing();
    b.clipPolygon = [pt(160, 10), pt(225, 10), pt(225, 45), pt(160, 45)];
    const corner = startCommand('PDFCLIP', doc, new Set([b.id]));
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      const k = PDFCLIP_KEYWORDS[lang];
      const prompt = commandPrompt(corner.nextState!, lang);
      expect(prompt, lang).toContain(`[${k.off}/${k.next}/${k.prev}/${k.pageWord} <n>]`);
      expect(prompt).toContain('B');
      const start = commandHistoryLine(corner.logs![0], lang);
      expect(start).toContain(k.off);
      expect(start).toMatch(/["“]B["”]/);
      if (lang !== 'en') {
        expect(prompt, lang).not.toMatch(/Pick first clip corner|\bOFF\b|\bNEXT\b|\bPREV\b/);
        expect(pdfUnderlayLabel('B', 1, 2, lang)).not.toBe('PDF: B (p.1/2)');
        for (const label of ['Next Page', 'Prev Page', 'Page #']) expect(commandOptionLabel(label, 'PDFCLIP', lang), `${lang} ${label}`).not.toBe(label);
        expect(commandOptionLabel('Unlock Layer', 'PDFCLIP', lang)).not.toBe('Unlock Layer');
      }
      for (const [word, page] of [[k.next, 2], [`${k.pageWord} 2`, 2]] as const) {
        const r = handleCommandInput(corner.nextState!, word, doc, null, 1);
        expect(r.docPatch!(doc).entities[2], `${lang} ${word}`).toMatchObject({ pageNumber: page });
        expect(commandHistoryLine(r.logs![0], lang)).toContain('2/2');
      }
      const off = handleCommandInput(corner.nextState!, k.off, doc, null, 1);
      expect(off.docPatch!(doc).entities[2], lang).toEqual({ ...b, clipPolygon: undefined });
      const page = handleCommandInput(corner.nextState!, k.pageWord, doc, null, 1).nextState!;
      expect(commandPrompt(page, lang)).toMatch(/1–2/);
    }
    expect(pdfUnderlayLabel('B', 1, 2, 'en')).toBe('PDF: B (p.1/2)');
    expect(pdfUnderlayLabel('B', 1, 2, 'da')).toBe('PDF: B (s.1/2)');
    expect(pdfUnderlayLabel('B', 1, 2, 'de')).toBe('PDF: B (S.1/2)');
  });

  it('still accepts the English keywords in every language', () => {
    const { doc, b } = drawing();
    const state = startCommand('PDFCLIP', doc, new Set([b.id])).nextState!;
    for (const input of ['NEXT', 'next', 'PAGE 2', 'P 2', '2']) {
      expect(handleCommandInput(state, input, doc, null, 1).docPatch!(doc).entities[2], input).toMatchObject({ pageNumber: 2 });
    }
    expect(handleCommandInput(state, 'PAGE', doc, null, 1).nextState?.prompt).toBe('PDFCLIP (B): Enter page number (1–2):');
  });
});
