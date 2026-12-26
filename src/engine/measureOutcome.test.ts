import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument } from '@core/index';
import { loadAppLanguage } from '@core/i18n';
import { commandOutcomeText } from '@core/commandOutcomeText';
import { outcomeBarCoversPoint } from '@core/commandOutcomePolicy';
import { handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState } from './commandRunner';

// stregtype-indgang-01 (c): DIST and AREA show their result in the result bar with Copy, like the history line.

beforeAll(async () => {
  await loadAppLanguage('da');
});

function run(cmd: string, points: { x: number; y: number }[]) {
  const doc = createBlankDocument();
  let state = startCommand(cmd, doc, new Set()).nextState as ActiveCommandState;
  let last = null as ReturnType<typeof handleCommandPoint> | null;
  for (const p of points) {
    last = handleCommandPoint(state, p, doc, new Set());
    if (last.nextState) state = last.nextState;
  }
  return { doc, state, last: last! };
}

describe('DIST and AREA results in the result bar', () => {
  it('DIST gives the history line, the number to copy and the measured points', () => {
    const { last } = run('DIST', [{ x: 0, y: 0 }, { x: 30, y: 40 }]);
    expect(last.nextState).toBeNull();
    expect(last.logs?.[0]).toMatch(/^DIST: Distance = 50\.00 mm/);
    expect(last.outcome).toMatchObject({ cmd: 'DIST', summary: last.logs?.[0], tone: 'info', measure: { copyText: '50.00' } });
    expect(last.outcome?.measure?.points).toEqual([{ x: 0, y: 0 }, { x: 30, y: 40 }]);
    // The bar shows the same words as the history, in the user's language.
    expect(commandOutcomeText('DIST', last.outcome!.summary, 'da')).toContain('Afstand = 50.00 mm');
    // The number to copy is the number shown.
    expect(commandOutcomeText('DIST', last.outcome!.summary, 'da')).toContain(last.outcome!.measure!.copyText);
  });

  it('follows the drawing precision', () => {
    const doc = createBlankDocument();
    const fine = { ...doc, settings: { ...doc.settings, precision: 4 } };
    let state = startCommand('DIST', fine, new Set()).nextState as ActiveCommandState;
    state = handleCommandPoint(state, { x: 0, y: 0 }, fine, new Set()).nextState as ActiveCommandState;
    const res = handleCommandPoint(state, { x: 1, y: 1 }, fine, new Set());
    expect(res.outcome?.measure?.copyText).toBe('1.4142');
  });

  it('AREA by corners gives the area to copy, on Enter and on Calculate', () => {
    const { doc, state } = run('AREA', [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }]);
    const enter = handleCommandInput(state, '', doc, new Set());
    expect(enter.nextState).toBeNull();
    expect(enter.outcome).toMatchObject({ cmd: 'AREA', measure: { copyText: '25.00' } }); // the triangle 0,0 10,0 10,5
    expect(enter.outcome?.summary).toBe(enter.logs?.[0]);
    const calc = handleCommandInput(state, 'CALC', doc, new Set());
    expect(calc.outcome?.measure?.copyText).toBe('25.00');
  });

  it('moves the bar when it would cover a measured point', () => {
    const viewport = { top: 0, bottom: 600 };
    const bar = { left: 300, right: 700, height: 40 };
    expect(outcomeBarCoversPoint({ viewport, bar, bottom: 12, points: [{ x: 500, y: 570 }] })).toBe(true);
    expect(outcomeBarCoversPoint({ viewport, bar, bottom: 12, points: [{ x: 500, y: 300 }] })).toBe(false);
    expect(outcomeBarCoversPoint({ viewport, bar, bottom: 12, points: [{ x: 100, y: 570 }] })).toBe(false);
  });
});
