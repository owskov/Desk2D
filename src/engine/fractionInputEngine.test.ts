// broek-indtastning-01: what 6-3/4 typed as a length gives in real commands and scripts, per drawing unit.
import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadUnit } from '@core/index';
import { runCadScript } from '../libs/scripting/scriptRunner';
import { handleCommandInput, handleCommandPoint, startCommand, type ActiveCommandState, type CommandActionResult } from './commandRunner';

type Doc = ReturnType<typeof createBlankDocument>;
type Step = { pt: { x: number; y: number } } | { text: string; cursor?: { x: number; y: number } };

function apply(doc: Doc, r: CommandActionResult): { st: ActiveCommandState | null; doc: Doc } {
  return { st: r.nextState ?? null, doc: r.docPatch ? (r.docPatch(doc) as Doc) : doc };
}

function runCmd(name: string, units: CadUnit, steps: Step[]) {
  let doc = createBlankDocument('Drawing1', units);
  let r = apply(doc, startCommand(name, doc, new Set()));
  doc = r.doc;
  const logs: string[] = [];
  for (const s of steps) {
    const st = r.st!;
    const res = 'pt' in s ? handleCommandPoint(st, s.pt, doc, 0) : handleCommandInput(st, s.text, doc, s.cursor ?? null, 0);
    logs.push(...(res.logs ?? []));
    r = apply(doc, res);
    doc = r.doc;
  }
  return { doc, st: r.st, logs, added: doc.entities as Array<Record<string, any>> };
}

const len = (e: Record<string, any>) => Math.hypot(e.p2.x - e.p1.x, e.p2.y - e.p1.y);

describe('LINE 100,100 then @6-3/4<0 (K4)', () => {
  it('is 6.75 long in an inch drawing, and the history says how it was read', () => {
    const r = runCmd('LINE', 'in', [{ pt: { x: 100, y: 100 } }, { text: '@6-3/4<0' }]);
    expect(r.added).toHaveLength(1);
    expect(len(r.added[0])).toBeCloseTo(6.75, 9);
    expect(r.logs).toContain('6-3/4 was read as 6 and 3/4 = 6.75. For 6 minus 3/4, type (6)-3/4.');
  });

  it('stays 100 minus 3/4 in a millimetre drawing and says so', () => {
    const r = runCmd('LINE', 'mm', [{ pt: { x: 100, y: 100 } }, { text: '@100-3/4<0' }]);
    expect(len(r.added[0])).toBeCloseTo(99.25, 9);
    expect(r.logs).toContain('100-3/4 was calculated as 100 minus 3/4 = 99.25. For 100 and 3/4, type 100+3/4.');
  });

  it('reads direct lengths, relative points and negatives in an inch drawing', () => {
    const direct = runCmd('LINE', 'in', [{ pt: { x: 0, y: 0 } }, { text: '6-3/4', cursor: { x: 50, y: 0 } }]);
    expect(direct.added[0].p2.x).toBeCloseTo(6.75, 9);
    const rel = runCmd('LINE', 'in', [{ pt: { x: 100, y: 100 } }, { text: '@1-1/2,2-1/4' }]);
    expect(rel.added[0].p2.x).toBeCloseTo(101.5, 9);
    expect(rel.added[0].p2.y).toBeCloseTo(102.25, 9);
    const neg = runCmd('LINE', 'in', [{ pt: { x: 100, y: 100 } }, { text: '@-6-3/4,0' }]);
    expect(neg.added[0].p2.x).toBeCloseTo(93.25, 9);
  });

  it('gives a circle of radius 3/4 and 6-3/4 in an inch drawing', () => {
    expect(runCmd('CIRCLE', 'in', [{ pt: { x: 0, y: 0 } }, { text: '3/4' }]).added[0].radius).toBeCloseTo(0.75, 9);
    expect(runCmd('CIRCLE', 'in', [{ pt: { x: 0, y: 0 } }, { text: '6-3/4' }]).added[0].radius).toBeCloseTo(6.75, 9);
    expect(runCmd('CIRCLE', 'in', [{ pt: { x: 0, y: 0 } }, { text: '6 3/4' }]).added[0].radius).toBeCloseTo(6.75, 9);
  });

  it('keeps clear arithmetic in both units without a note', () => {
    for (const units of ['in', 'mm'] as const) {
      const r = runCmd('CIRCLE', units, [{ pt: { x: 0, y: 0 } }, { text: '10-3' }]);
      expect(r.added[0].radius).toBe(7);
      expect(r.logs.some((l) => /was (read|calculated) as/.test(l))).toBe(false);
    }
  });
});

describe('scripts (SCR)', () => {
  it('read 6-3/4 as a fraction in an inch drawing and as 100 minus 3/4 in millimetres', () => {
    const inch = runCadScript('LINE 100,100 @6-3/4<0 \n', createBlankDocument('Drawing1', 'in'));
    expect(inch.error).toBeUndefined();
    expect(len(inch.doc.entities[0] as never)).toBeCloseTo(6.75, 9);
    const metric = runCadScript('LINE 100,100 @100-3/4<0 \n', createBlankDocument('Drawing1', 'mm'));
    expect(len(metric.doc.entities[0] as never)).toBeCloseTo(99.25, 9);
    expect(metric.logs).toContain('100-3/4 was calculated as 100 minus 3/4 = 99.25. For 100 and 3/4, type 100+3/4.');
  });

  it('stop at 6 3/4 written with a space instead of drawing two segments', () => {
    const r = runCadScript('LINE 100,100 6 3/4 \n', createBlankDocument('Drawing1', 'in'));
    expect(r.error).toBe('Line 1: Invalid input "3/4" after "6": a space ends the input like Enter. Type 6-3/4 without a space.');
    expect(r.doc.entities).toHaveLength(0);
    const polar = runCadScript('PLINE 100,100 @6 3/4<0 \n', createBlankDocument('Drawing1', 'in'));
    expect(polar.error).toMatch(/Type @6-3\/4<0 without a space\.$/);
  });

  it('still run a radius of 3/4 after a centre point', () => {
    const r = runCadScript('CIRCLE 0,0 3/4\n', createBlankDocument('Drawing1', 'in'));
    expect(r.error).toBeUndefined();
    expect((r.doc.entities[0] as never as { radius: number }).radius).toBeCloseTo(0.75, 9);
  });
});

describe.each(['in', 'ft'] as const)('marked lengths in %s', unit => {
  const scale = unit === 'in' ? 1 : 1 / 12;
  it('uses the entire expression for relative points, radius, diameter and offset', () => {
    const origin = { pt: { x: 0, y: 0 } };
    const line = runCmd('LINE', unit, [origin, { text: "@16'-0\",5/16\"" }]);
    expect(line.added[0].p2.x).toBeCloseTo(192 * scale, 10);
    expect(line.added[0].p2.y).toBeCloseTo(5 / 16 * scale, 10);
    expect(runCmd('CIRCLE', unit, [origin, { text: '1′-4 5/16″' }]).added[0].radius).toBeCloseTo(16.3125 * scale, 10);
    expect(runCmd('CIRCLE', unit, [origin, { text: 'D' }, { text: '5/16"' }]).added[0].radius).toBeCloseTo(5 / 32 * scale, 10);
    expect(runCmd('OFFSET', unit, [{ text: '5/16"' }]).doc.settings.offsetDist).toBeCloseTo(5 / 16 * scale, 10);
    for (const text of ['1/0"', "1'\"", "1'--4", '1"xx']) {
      expect(runCmd('CIRCLE', unit, [origin, { text }]).added).toHaveLength(0);
    }
    const original = createBlankDocument('Part', unit).settings.offsetDist;
    for (const text of ['0"', '-1"', '5/0"']) expect(runCmd('OFFSET', unit, [{ text }]).doc.settings.offsetDist).toBe(original);
  });
});

it('explains unmarked LINE subtraction and suggests explicit feet without changing arithmetic', () => {
  const start = { pt: { x: 0, y: 0 } };
  const entry = { text: '16-0', cursor: { x: 1, y: 0 } };
  const inches = runCmd('LINE', 'in', [start, entry]);
  expect(len(inches.added[0])).toBe(16);
  expect(inches.logs.join(' ')).toContain(`16-0 = 16 in`);
  expect(inches.logs.join(' ')).toContain(`16'-0" = 192 in`);
  for (const text of ['16 ft', '16ft']) {
    const bad = runCmd('LINE', 'in', [start, { ...entry, text }]);
    expect(bad.added).toHaveLength(0);
    expect(bad.logs.join(' ')).toContain(`16'-0"`);
  }
  for (const [text, suggested] of [['@16ft<0', "@16'<0"], ['@5in<90', '@5"<90'], ['@16 ft,0', "@16',0"]]) {
    const bad = runCmd('LINE', 'in', [start, { ...entry, text }]);
    expect(bad.added).toHaveLength(0);
    expect(bad.logs.join(' ')).toContain('Try again · ' + suggested);
  }
  const metric = runCmd('LINE', 'mm', [start, entry]);
  expect(len(metric.added[0])).toBe(16);
  expect(metric.logs.join(' ')).not.toContain('16 in');
});
