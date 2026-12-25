import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps } from '@core/index';
import { handleCommandPoint, startCommand } from './commandRunner';

function makeRectWithGap(gapMm: number) {
  const doc = createBlankDocument('HatchRefusalTest');
  const base = makeBaseProps(doc);
  doc.entities = [
    { ...base, id: createId('l'), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
    { ...base, id: createId('l'), type: 'line', p1: { x: 100, y: 0 }, p2: { x: 100, y: 80 } },
    { ...base, id: createId('l'), type: 'line', p1: { x: 100, y: 80 }, p2: { x: 0, y: 80 } },
    { ...base, id: createId('l'), type: 'line', p1: { x: 0, y: 80 }, p2: { x: 0, y: gapMm } },
  ];
  return doc;
}

describe('HATCH / GRADIENT refused clicks — persistence only when a gap is marked', () => {
  it('HATCH click in open space with no boundary or leak points is NOT persistent', () => {
    const doc = createBlankDocument('EmptyHatch');
    const started = startCommand('HATCH', doc, new Set());
    expect(started.nextState?.name).toBe('HATCH');
    const res = handleCommandPoint(started.nextState!, { x: 50, y: 50 }, doc, 5);
    expect(res.outcome).toBeDefined();
    expect(res.outcome!.cmd).toBe('HATCH');
    expect(res.outcome!.tone).toBe('warn');
    expect(res.outcome!.zero).toBe(true);
    expect(res.outcome!.gapPoints).toEqual([]);
    expect(res.outcome!.persistent).toBe(false);
  });

  it('HATCH click inside an open contour with leak points stays persistent for the gap-bridge button', () => {
    const doc = makeRectWithGap(0.8);
    const started = startCommand('HATCH', doc, new Set());
    const res = handleCommandPoint(started.nextState!, { x: 50, y: 40 }, doc, 5);
    expect(res.outcome?.gapPoints?.length).toBeGreaterThan(0);
    expect(res.outcome?.persistent).toBe(true);
  });

  it('GRADIENT click in open space with no boundary or leak points is NOT persistent', () => {
    const doc = createBlankDocument('EmptyGradient');
    const started = startCommand('GRADIENT', doc, new Set());
    expect(started.nextState?.name).toBe('GRADIENT');
    const res = handleCommandPoint(started.nextState!, { x: 50, y: 50 }, doc, 5);
    expect(res.outcome).toBeDefined();
    expect(res.outcome!.cmd).toBe('GRADIENT');
    expect(res.outcome!.tone).toBe('warn');
    expect(res.outcome!.zero).toBe(true);
    expect(res.outcome!.gapPoints).toEqual([]);
    expect(res.outcome!.persistent).toBe(false);
  });
});
