import { describe, expect, it } from 'vitest';
import { createBlankDocument, createPdfUnderlayEntity, makeBaseProps } from '@core/index';
import { pt } from '@geom/index';
import { handleCommandInput, handleCommandPoint, isObjectPickStep, startCommand } from './commandRunner';

function drawing() {
  const base = createBlankDocument();
  const line = { ...makeBaseProps(base), type: 'line' as const, p1: pt(0, -25), p2: pt(80, -25) };
  base.entities.push(line);
  const size = { width: 100, height: 60 };
  const a = createPdfUnderlayEntity(base, { ...size, pageDimensions: [size, size], fileName: 'A.pdf', pages: [[], []] });
  const b = createPdfUnderlayEntity(a.doc, { ...size, pageDimensions: [size, size], fileName: 'B.pdf', pages: [[], []], position: pt(150, 0) });
  return { doc: b.doc, line, a: a.entity, b: b.entity };
}

describe('PDFCLIP object selection', () => {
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
