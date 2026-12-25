import { describe, expect, it } from 'vitest';
import { createBlankDocument, withTypedCommaMode } from '@core/index';
import { writtenHistoryLine } from '@core/historyMessage';
import { handleCommandInput, type ActiveCommandState } from './commandRunner';

// array-centrum-og-markering-01 (K1): where a panel or dialog waits for one point on the drawing (polar array center,
// block base point, MTEXT position), a typed point is used exactly like a click: x,y, @dx,dy from the point in the
// fields, polar distance<angle and the comma rules of every other command. Anything else says so and keeps waiting.
describe('UX_PICK typed point', () => {
  const doc = createBlankDocument('TypedPick', 'mm');
  const pick = (mode: string, base = { x: 230, y: 100 }): ActiveCommandState => ({
    name: 'UX_PICK',
    mode,
    step: 0,
    points: [],
    options: [],
    basePoint: base,
    prompt: 'ARRAY: Click the center on the drawing or type x,y (OSNAP active · Esc to cancel):',
  });
  const type = (state: ActiveCommandState, text: string) => handleCommandInput(state, text, doc, { x: 999, y: 999 }, 1);
  const near = (p: { x: number; y: number } | undefined, x: number, y: number) =>
    Boolean(p) && Math.abs(p!.x - x) < 1e-9 && Math.abs(p!.y - y) < 1e-9;

  it('reads x,y, @dx,dy, polar and x;y as the point, like a click', () => {
    const cases: Array<[string, number, number]> = [
      ['230,100', 230, 100],
      ['@10,0', 240, 100],
      ['@70<180', 160, 100],
      ['100<0', 100, 0],
      ['230.5;100', 230.5, 100],
      ['-20,-5', -20, -5],
    ];
    for (const [text, x, y] of cases) {
      const r = type(pick('array-center'), text);
      expect(near(r.uxPickPoint, x, y), `${text} → ${JSON.stringify(r.uxPickPoint)}`).toBe(true);
      expect(r.nextState).toBeNull();
      expect(r.docPatch).toBeUndefined();
    }
  });

  it('uses the same point for the block base point and the MTEXT position', () => {
    expect(near(type(pick('block-base', { x: 0, y: 0 }), '50,25').uxPickPoint, 50, 25)).toBe(true);
    expect(near(type(pick('mtext-point', { x: 10, y: 10 }), '@5,5').uxPickPoint, 15, 15)).toBe(true);
  });

  it('follows the comma choice: decimal comma reads x;y, and 230,100 is refused like in other commands', () => {
    const dec = withTypedCommaMode('decimal', () => type(pick('array-center'), '230,5;100'));
    expect(near(dec.result.uxPickPoint, 230.5, 100)).toBe(true);
    const refused = withTypedCommaMode('decimal', () => type(pick('array-center'), '230,100'));
    expect(refused.result.uxPickPoint).toBeUndefined();
    expect(refused.result.nextState?.name).toBe('UX_PICK');
    expect((refused.result.logs ?? [])[0]).toMatch(/^Invalid input "230,100" for ARRAY\./);
  });

  it('says why a text is no point, keeps waiting, and the message is translated', () => {
    const r = type(pick('array-center'), 'abc');
    expect(r.uxPickPoint).toBeUndefined();
    expect(r.nextState?.name).toBe('UX_PICK');
    expect(r.nextState?.mode).toBe('array-center');
    const lines = r.logs ?? [];
    expect(lines[0]).toBe('Invalid input "abc" for ARRAY.');
    expect(lines.join('\n')).toContain('@dx,dy');
    for (const line of lines) expect(writtenHistoryLine(line, 'da')).not.toBe(line);
    const block = type(pick('block-base'), 'xyz');
    expect((block.logs ?? [])[0]).toBe('Invalid input "xyz" for BLOCK.');
  });

  it('Enter alone ends the pick and keeps the point in the fields', () => {
    const r = type(pick('array-center'), '');
    expect(r.nextState).toBeNull();
    expect(r.uxPickPoint).toBeUndefined();
    expect(r.uxPickEnd).toBe(true);
  });

  it('leaves the path-curve pick alone (it wants a curve, not a point)', () => {
    const r = type(pick('array-path'), '230,100');
    expect(r.uxPickPoint).toBeUndefined();
  });
});
