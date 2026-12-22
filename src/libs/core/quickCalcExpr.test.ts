import { describe, expect, it } from 'vitest';
import { evaluateQuickCalc } from './quickCalcExpr';

const ok = (expr: string, unit: Parameters<typeof evaluateQuickCalc>[1] = 'mm') => {
  const r = evaluateQuickCalc(expr, unit);
  if (!r.ok) throw new Error(`${expr}: ${r.reason}`);
  return r;
};

describe('evaluateQuickCalc', () => {
  it('keeps plain arithmetic unitless', () => {
    const r = ok('(260-2*15)/2/25.4');
    expect(r.dim).toBe(0);
    expect(r.hasUnits).toBe(false);
    expect(r.value).toBeCloseTo(4.527559, 6);
    expect(ok('1250/4 + 32.5').value).toBe(345);
    expect(ok('12,5 * 2').value).toBe(25);
  });

  it('converts lengths with units to the drawing unit', () => {
    expect(ok('3.75 in').value).toBeCloseTo(95.25, 9);
    expect(ok('3.75in', 'mm').dim).toBe(1);
    expect(ok('3.75 in + 10 mm').value).toBeCloseTo(105.25, 9);
    expect(ok('115 mm', 'in').value).toBeCloseTo(4.527559, 6);
    expect(ok('(260 mm - 2*15 mm)/2', 'in').value).toBeCloseTo(4.527559, 6);
    expect(ok('((260-2*15)/2) mm', 'in').value).toBeCloseTo(4.527559, 6);
    expect(ok('1 ft + 6"', 'in').value).toBeCloseTo(18, 9);
    expect(ok("2' ", 'mm').value).toBeCloseTo(609.6, 9);
    expect(ok('1.2 m - 20 cm').value).toBeCloseTo(1000, 9);
    expect(ok('-3 mm').value).toBe(-3);
  });

  it('gives areas in the drawing unit squared and ratios without unit', () => {
    const area = ok('10 mm * 2 cm');
    expect(area.dim).toBe(2);
    expect(area.value).toBeCloseTo(200, 9);
    expect(ok('1 in * 1 in', 'mm').value).toBeCloseTo(645.16, 9);
    const ratio = ok('1 in / 1 mm');
    expect(ratio.dim).toBe(0);
    expect(ratio.hasUnits).toBe(true);
    expect(ratio.value).toBeCloseTo(25.4, 9);
  });

  it('refuses unit mixes and bad syntax', () => {
    expect(evaluateQuickCalc('', 'mm')).toEqual({ ok: false, reason: 'empty' });
    expect(evaluateQuickCalc('3.75 in + 10', 'mm')).toEqual({ ok: false, reason: 'units' });
    expect(evaluateQuickCalc('115/25.4 in', 'mm')).toEqual({ ok: false, reason: 'units' });
    expect(evaluateQuickCalc('1 mm * 1 mm * 1 mm', 'mm')).toEqual({ ok: false, reason: 'units' });
    expect(evaluateQuickCalc('3.75 kg', 'mm')).toEqual({ ok: false, reason: 'syntax' });
    expect(evaluateQuickCalc('2 +', 'mm')).toEqual({ ok: false, reason: 'syntax' });
    expect(evaluateQuickCalc('(2', 'mm')).toEqual({ ok: false, reason: 'syntax' });
    expect(evaluateQuickCalc('4/0', 'mm')).toEqual({ ok: false, reason: 'syntax' });
    expect(evaluateQuickCalc('mm', 'mm')).toEqual({ ok: false, reason: 'syntax' });
    expect(evaluateQuickCalc('2 mm mm', 'mm')).toEqual({ ok: false, reason: 'syntax' });
  });
});
