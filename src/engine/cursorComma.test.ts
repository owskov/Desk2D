// #252: comma text in the field at the cursor goes the command-line way, so it follows the same comma choice.
import { describe, expect, it } from 'vitest';
import { createBlankDocument } from '@core/index';
import { startCommand, type ActiveCommandState } from './commandRunner';
import { cursorCommaText } from './cursorEntry';

const doc = createBlankDocument();
const rotateAngle = { name: 'ROTATE', step: 1, prompt: 'ROTATE Specify rotation angle or [Copy/Reference] <0>:', points: [{ x: 0, y: 0 }], basePoint: { x: 0, y: 0 }, entityIds: ['a'] } as unknown as ActiveCommandState;

describe('comma typed at the cursor (#252)', () => {
  it('sends the distance field as typed when it holds a comma and no angle is typed', () => {
    const circle = startCommand('CIRCLE', doc, new Set()).nextState!;
    expect(cursorCommaText(circle, '12,5', '')).toBe('12,5');
    expect(cursorCommaText(circle, ' 12,5 ', '')).toBe('12,5');
  });

  it('sends the ROTATE angle field as typed, like the command line (User Test check after the merge)', () => {
    expect(cursorCommaText(rotateAngle, '', '12,5')).toBe('12,5');
  });

  it('leaves the rest to the field at the cursor: no comma, distance with an angle, or an angle alone on other steps', () => {
    const line = startCommand('LINE', doc, new Set()).nextState!;
    expect(cursorCommaText(line, '25', '')).toBeNull();
    expect(cursorCommaText(line, '12,5', '90')).toBeNull();
    expect(cursorCommaText(line, '', '12,5')).toBeNull();
    expect(cursorCommaText(rotateAngle, '', '12.5')).toBeNull();
    expect(cursorCommaText(rotateAngle, '', '')).toBeNull();
  });
});
