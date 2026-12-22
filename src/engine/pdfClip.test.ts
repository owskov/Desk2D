import { describe, expect, it } from 'vitest';
import { createBlankDocument, createPdfUnderlayEntity, makeBaseProps } from '@core/index';
import { pt } from '@geom/index';
import { runCadScript } from '@scripting/scriptRunner';
import { commandHistoryLine, commandPrompt } from '@core/commandDisplay';
import { handleCommandInput, handleCommandPoint, isObjectPickStep, startCommand, type ActiveCommandState } from './commandRunner';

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
      expect(handleCommandInput(pick, 'NEXT', doc, null, 1).nextState).toBe(pick);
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
    for (const result of [
      handleCommandPoint(pick, pt(350, 150), doc, 1),
      handleCommandPoint(pick, pt(30, -25), doc, 1),
      handleCommandInput(pick, '', doc, null, 1),
      handleCommandInput(pick, 'NEXT', doc, null, 1),
      handleCommandPoint(pick, pt(148, 20), doc, 1),
    ]) {
      expect(result.nextState).toBe(pick);
      expect(result.docPatch).toBeUndefined();
      expect(result.pushUndo).toBeFalsy();
      expect(result.selection).toBeUndefined();
    }
    const hit = handleCommandPoint(pick, pt(148, 20), doc, 3);
    expect(hit).toEqual(startCommand('PDFCLIP', doc, new Set([line.id, b.id])));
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
    const pick = startCommand('PDFCLIP', doc, new Set([a.id])).nextState!;
    expect(pick.mode).toBe('PICKOBJ');
    expect(handleCommandPoint(pick, pt(20, 20), doc, 1).nextState).toBe(pick);
    expect(startCommand('PDFCLIP', doc, new Set([a.id, b.id])).nextState?.entityIds).toEqual([b.id]);
    b.visible = false;
    expect(startCommand('PDFCLIP', doc, new Set()).nextState).toBeNull();
    expect(startCommand('PDFCLIP', createBlankDocument(), new Set()).logs?.join()).toContain('PDFATTACH');
  });
});

describe('PDFCLIP page changes', () => {
  it.each([
    { count: 2, page: 1, inputs: ['PREV', 'PAGE 1', 'P 1', '1'] },
    { count: 2, page: 2, inputs: ['NEXT', 'PAGE 2', 'P 2', '2'] },
    { count: 1, page: 1, inputs: ['PREV', 'NEXT', 'PAGE 1', 'P 1', '1'] },
  ])('finishes without editing on page $page of $count when the page stays the same', ({ count, page, inputs }) => {
    const { doc, b } = drawing(count, page);
    b.clipPolygon = [pt(160, 10), pt(225, 10), pt(225, 45), pt(160, 45)];
    const original = structuredClone(doc);
    const selected = new Set([b.id]);
    for (const input of inputs) {
      const state = startCommand('PDFCLIP', doc, selected).nextState!;
      const result = handleCommandInput(state, input, doc, null, 1);
      expect(result, input).toEqual({
        nextState: null,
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
  const english = /\b(Pick|Click|Specify|Enter|Applied|Switched|already|Removed|has no|Invalid|Make a|No PDF|No selectable|Missing|no longer|out of range|locked layer|Next Page|Prev Page|Page #)\b/;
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
    seen(startCommand('PDFCLIP', locked.doc, new Set()));
    expect(line).toBeDefined();
    expect(shown.filter(Boolean).length).toBeGreaterThan(14);
    for (const text of shown) expect(text).not.toMatch(english);
    expect(shown).toContain('Næste side');
    expect(shown.join('\n')).toContain('"B"');
  });

  it('explains a click on a locked PDF underlay and keeps picking', () => {
    const { doc, a } = drawing();
    doc.layers.push({ ...doc.layers[0], name: 'Locked', locked: true });
    a.layer = 'Locked';
    const pick = startCommand('PDFCLIP', doc, new Set()).nextState!;
    const miss = handleCommandPoint(pick, pt(20, 20), doc, 1);
    expect(miss.nextState).toBe(pick);
    expect(miss.docPatch).toBeUndefined();
    expect(miss.logs?.join()).toContain('locked layer');
    expect(da(miss.logs![0])).toContain('låst lag');
  });
});
