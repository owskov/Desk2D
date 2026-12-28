import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type LineEntity, type PolylineEntity } from '@core/index';
import { RIBBON_COMMAND_LOCATIONS, hasVisibleRibbonLocation } from '@core/commandHints';
import { centerLineFirstPick, handleCommandPoint, startCommand } from './commandRunner';

// tegn-pline-ellipse-01 (K6 in finde-ux-20261225-1320): after the first pick CENTERLINE asked for the second line
// without showing which line it took, so a click near a closed shape gave a skewed diagonal. The canvas now marks
// the first line (or the picked polyline edge) as selected while the second is picked.

function doc(): CadDocument {
  const d = createBlankDocument('CL', 'mm');
  const base = makeBaseProps(d);
  const l1: LineEntity = { ...base, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } };
  const rect: PolylineEntity = {
    ...base, id: 'r', type: 'polyline', closed: true,
    vertices: [{ x: 0, y: 20 }, { x: 100, y: 20 }, { x: 100, y: 60 }, { x: 0, y: 60 }],
  };
  return { ...d, entities: [l1, rect] };
}

describe('CENTERLINE marks the first line', () => {
  it('nothing before the first pick, the picked line after it', () => {
    const d = doc();
    const s0 = startCommand('CENTERLINE', d, new Set()).nextState!;
    expect(centerLineFirstPick(s0, d)).toBeNull();
    const s1 = handleCommandPoint(s0, { x: 50, y: 0.2 }, d, 1).nextState!;
    expect(s1.prompt).toBe('CENTERLINE Select second line:');
    expect(centerLineFirstPick(s1, d)).toMatchObject({ type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } });
  });

  it('only the picked edge of a closed polyline, not the whole shape', () => {
    const d = doc();
    const s0 = startCommand('CENTERLINE', d, new Set()).nextState!;
    const s1 = handleCommandPoint(s0, { x: 100.2, y: 40 }, d, 1).nextState!;
    expect(centerLineFirstPick(s1, d)).toMatchObject({ type: 'line', p1: { x: 100, y: 20 }, p2: { x: 100, y: 60 } });
    expect(centerLineFirstPick({ ...s1, name: 'FILLET' }, d)).toBeNull();
  });
});

describe('Ribbon places for MEASURE, UNION and SUBTRACT', () => {
  it('MEASURE is on Home next to DIVIDE; UNION and SUBTRACT are on Home and Insert with Preview', () => {
    const where = (cmd: string) => RIBBON_COMMAND_LOCATIONS[cmd].map((h) => h.location);
    expect(where('MEASURE')).toEqual(['home']);
    expect(where('UNION')).toEqual(['home', 'insert']);
    expect(where('SUBTRACT')).toEqual(['home', 'insert']);
    expect(hasVisibleRibbonLocation('MEASURE', false, false)).toBe(true);
    expect(hasVisibleRibbonLocation('UNION', true, false)).toBe(true);
  });
});
