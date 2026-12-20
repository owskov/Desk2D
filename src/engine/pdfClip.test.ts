import { describe, expect, it } from 'vitest';
import { createBlankDocument, createPdfUnderlayEntity, makeBaseProps } from '@core/index';
import { pt } from '@geom/index';
import { runCadScript } from '@scripting/scriptRunner';
import { handleCommandInput, handleCommandPoint, isObjectPickStep, startCommand } from './commandRunner';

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
