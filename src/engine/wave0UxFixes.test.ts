import { describe, expect, it } from 'vitest';
import { createBlankDocument } from '@core/types';
import { resolveSheetTitle, paperLayoutsForPublishing } from '@core/paperSheet';
import { startCommand, handleCommandPoint, handleCommandInput, isCommandTextStep } from './commandRunner';

describe('UX Wave 0 regression invariants', () => {
  it('resolveSheetTitle resolves active drawing name instead of UNTITLED DRAWING for Plot PDF', () => {
    const doc = createBlankDocument('Workshop_Bracket_Plan.dxf');
    const initial = paperLayoutsForPublishing(doc)[0];
    expect(initial.title).toBe('UNTITLED DRAWING');
    expect(resolveSheetTitle(initial, doc.name)).toBe('Workshop_Bracket_Plan');
  });

  it('TEXT command point pick enters text step recognized by isCommandTextStep (contextual placeholder)', () => {
    const doc = createBlankDocument('Test');
    const s0 = startCommand('TEXT', doc, new Set());
    expect(s0.nextState).toBeTruthy();
    expect(isCommandTextStep(s0.nextState!)).toBe(false);
    const s1 = handleCommandPoint(s0.nextState!, { x: 10, y: 20 }, doc, 1);
    expect(s1.nextState).toBeTruthy();
    // tekst-i-drejet-ucs-01: height, then rotation (Enter keeps each); a word typed there is the text, spaces included.
    expect(isCommandTextStep(s1.nextState!)).toBe(false);
    expect(isCommandTextStep(s1.nextState!, 'Hello')).toBe(true);
    expect(isCommandTextStep(s1.nextState!, '5')).toBe(false);
    const s2 = handleCommandInput(s1.nextState!, '', doc, null, 1);
    const s3 = handleCommandInput(s2.nextState!, '', doc, null, 1);
    expect(isCommandTextStep(s3.nextState!)).toBe(true);
  });

  it('PLINE commits all drawn segments cleanly when finished with >= 2 vertices (matching Esc keep-segments)', () => {
    const doc = createBlankDocument('Test');
    const s0 = startCommand('PLINE', doc, new Set());
    const s1 = handleCommandPoint(s0.nextState!, { x: 0, y: 0 }, doc, 1);
    const s2 = handleCommandPoint(s1.nextState!, { x: 50, y: 0 }, doc, 1);
    const s3 = handleCommandPoint(s2.nextState!, { x: 50, y: 40 }, doc, 1);
    expect(s3.nextState?.polyVerts?.length).toBe(3);

    const finished = handleCommandInput(s3.nextState!, '', doc, null, 0);
    expect(finished.nextState).toBeNull();
    expect(finished.pushUndo).toBe(true);
    expect(finished.docPatch).toBeTypeOf('function');
    const nextDoc = finished.docPatch!(doc);
    expect(nextDoc.entities.length).toBe(1);
    expect(nextDoc.entities[0].type).toBe('polyline');
    if (nextDoc.entities[0].type === 'polyline') {
      expect(nextDoc.entities[0].vertices).toHaveLength(3);
    }
  });
});
