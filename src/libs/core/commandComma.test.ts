import { describe, expect, it } from 'vitest';
import { isAmbiguousCommaNumber, parseCadInput, withInputUnits, withTypedCommaMode } from './coords';
import {
  COMMAND_COMMA_STORAGE_KEY,
  decideTypedComma,
  isSinglePastedValue,
  promptExpectsNumber,
  readCommandCommaMode,
  writeCommandCommaMode,
} from './commandComma';

const base = { x: 100, y: 100 };

function memStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

describe('comma on the command line (#252)', () => {
  it('keeps the AutoCAD reading outside typed input (scripts, LISP, AI)', () => {
    expect(parseCadInput('12,5', base)).toEqual({ kind: 'point', point: { x: 12, y: 5 } });
    expect(parseCadInput('@10,5', base)).toEqual({ kind: 'point', point: { x: 110, y: 105 } });
    expect(parseCadInput('12,5,3', base)).toEqual({ kind: 'point', point: { x: 12, y: 5 } });
    expect(parseCadInput(',5', base)).toEqual({ kind: 'number', value: 0.5 });
  });

  it('separator: the same results as before, and records that 12,5 was a point', () => {
    const { result, readings } = withTypedCommaMode('separator', () => parseCadInput('12,5', base));
    expect(result).toEqual({ kind: 'point', point: { x: 12, y: 5 } });
    expect(readings).toEqual([{ raw: '12,5', as: 'point', point: { x: 12, y: 5 }, ambiguous: true }]);
    expect(withTypedCommaMode('separator', () => parseCadInput('12.5', base))).toEqual({ result: { kind: 'number', value: 12.5 }, readings: [] });
    expect(withTypedCommaMode('separator', () => parseCadInput('-2,5', base)).result).toEqual({ kind: 'point', point: { x: -2, y: 5 } });
    expect(withTypedCommaMode('separator', () => parseCadInput('12,5,3', base)).readings[0]).toMatchObject({ as: 'point', ambiguous: false });
    expect(withTypedCommaMode('separator', () => parseCadInput('@10,5', base)).result).toEqual({ kind: 'point', point: { x: 110, y: 105 } });
  });

  it('decimal: 12,5 is a number, points use ; and polar < keeps working', () => {
    const num = (t: string) => withTypedCommaMode('decimal', () => parseCadInput(t, base));
    expect(num('12,5').result).toEqual({ kind: 'number', value: 12.5 });
    expect(num('12,5').readings).toEqual([{ raw: '12,5', as: 'number', value: 12.5 }]);
    expect(num('1,250').result).toEqual({ kind: 'number', value: 1.25 });
    expect(num('-2,5').result).toEqual({ kind: 'number', value: -2.5 });
    expect(num(',5').result).toEqual({ kind: 'number', value: 0.5 });
    expect(num('2,5*2').result).toEqual({ kind: 'number', value: 5 });
    expect(num('12.5')).toEqual({ result: { kind: 'number', value: 12.5 }, readings: [] });
    expect(num('10,5;20').result).toEqual({ kind: 'point', point: { x: 10.5, y: 20 } });
    expect(num('@10,5;20').result).toEqual({ kind: 'point', point: { x: 110.5, y: 120 } });
    const polar = num('@10,5<90').result;
    expect(polar.kind).toBe('point');
    if (polar.kind === 'point') {
      expect(polar.point.x).toBeCloseTo(100, 9);
      expect(polar.point.y).toBeCloseTo(110.5, 9);
    }
    // Only points could be meant, but which comma splits x and y is unknown: refused, never guessed.
    expect(num('12,5,3').readings).toEqual([{ raw: '12,5,3', as: 'rejected' }]);
    expect(num('@10,5').readings).toEqual([{ raw: '@10,5', as: 'rejected' }]);
    expect(num('#10,5').readings).toEqual([{ raw: '#10,5', as: 'rejected' }]);
    // Words with commas are left to the command (option lists, names).
    expect(num('A,B').readings).toEqual([]);
  });

  it('decimal: a typed point is never read as a sum (startup-cleanup-sprog-01)', () => {
    const dec = (t: string) => withTypedCommaMode('decimal', () => parseCadInput(t, base));
    const sep = (t: string) => withTypedCommaMode('separator', () => parseCadInput(t, base)).result;
    // Only a point can be meant: read as that point where a point is asked (like 12,5,3), refused with the
    // semicolon hint where a number is asked. Before, 50,-90 was 50.-90 = -40 and LINE drew 40 the wrong way.
    const onlyPoints: Array<[string, { x: number; y: number }]> = [
      ['50,-90', { x: 50, y: -90 }], ['50,+90', { x: 50, y: 90 }], ['-5,-3', { x: -5, y: -3 }],
      ['@50,-90', { x: 150, y: 10 }], ['#50,-90', { x: 50, y: -90 }], ['50, -90', { x: 50, y: -90 }],
      ['10.5,-3', { x: 10.5, y: -3 }], ['50,(-90)', { x: 50, y: -90 }],
    ];
    for (const [t, point] of onlyPoints) {
      const { result, readings } = dec(t);
      expect(result.kind, t).not.toBe('number');
      expect(readings, t).toEqual([{ raw: t, as: 'rejected' }]);
      expect(decideTypedComma(readings, 'decimal', 'point'), t).toEqual({ kind: 'submit', mode: 'separator', asPoint: true });
      expect(decideTypedComma(readings, 'decimal', 'number-only'), t).toEqual({ kind: 'refuse' });
      expect(decideTypedComma(readings, 'decimal', 'number-or-point'), t).toEqual({ kind: 'refuse' });
      expect(sep(t), t).toMatchObject({ kind: 'point', point });
    }
    // 12,5,-3 is never a number and follows the rule for 12,5,3 at every step.
    expect(dec('12,5,-3').readings).toEqual([{ raw: '12,5,-3', as: 'rejected' }]);
    for (const role of ['point', 'number-only', 'number-or-point'] as const) {
      expect(decideTypedComma(dec('12,5,-3').readings, 'decimal', role), role).toEqual(decideTypedComma(dec('12,5,3').readings, 'decimal', role));
    }
    // x;y is always the point; real arithmetic with decimal commas still works.
    expect(dec('12,5;-3').result).toEqual({ kind: 'point', point: { x: 12.5, y: -3 } });
    expect(dec('12,5-3').result).toEqual({ kind: 'number', value: 9.5 });
    expect(dec('-(2,5+1)').result).toEqual({ kind: 'number', value: -3.5 });
    expect(dec('2,5*-1').result).toEqual({ kind: 'number', value: -2.5 });
    expect(dec('A,B').readings).toEqual([]);
    // In an inch drawing a fraction before the comma is still x: 1/2,-3 is (0.5, -3), never 1/2.-3.
    withInputUnits('in', () => {
      for (const [t, x] of [['1/2,-3', 0.5], ['6-3/4,-3', 6.75]] as const) {
        const { result, readings } = dec(t);
        expect(result.kind, t).not.toBe('number');
        expect(readings, t).toEqual([{ raw: t, as: 'rejected' }]);
        expect(sep(t), t).toMatchObject({ kind: 'point', point: { x, y: -3 } });
      }
    });
  });

  it('restores the AutoCAD reading after a typed call, also when it throws', () => {
    expect(() => withTypedCommaMode('decimal', () => { throw new Error('x'); })).toThrow('x');
    expect(parseCadInput('12,5', base)).toEqual({ kind: 'point', point: { x: 12, y: 5 } });
  });

  it('finds the text that is both a point and a decimal number', () => {
    for (const t of ['12,5', '-2,5', '1,250', '+3,0']) expect(isAmbiguousCommaNumber(t)).toBe(true);
    for (const t of ['12.5', ',5', '12,5,3', '@10,5', '10,5<45', '10,5;20', '12, 5', 'A,B']) expect(isAmbiguousCommaNumber(t)).toBe(false);
  });

  it('tells number steps from point steps by their prompt', () => {
    const numberSteps = [
      'CIRCLE Specify radius or [Diameter]:',
      'CIRCLE Specify diameter of circle:',
      'TEXT Enter text height:',
      'SCALE Specify scale factor or [Copy/Reference]:',
      'ROTATE Specify rotation angle or [Copy/Reference]:',
      'RECTANG Specify length (width X):',
      'RECTANG (Width=12) Specify height (Y):',
      'OFFSET Specify distance <10> or click object · Layer: Current [Source/Current]:',
      'OFFSET (Dist=5) Select next object to offset or type new distance · Layer: Current [Source/Current]:',
      'FILLET Enter fillet radius (0 or more) <5>:',
      'POLYGON Enter number of sides <6>, [Edge], or click center:',
      'ELLIPSE Specify distance to other axis:',
      'CHAMFER Enter first chamfer distance:',
      'LENGTHEN Enter delta length (positive or negative):',
      'PLACEBLOCK: Enter uniform scale factor <1>:',
      'CALIBRATE (measured 12.000 mm): Type the TRUE distance between the two points:',
      'ROTATE 2/2 · Ref 30° · Click direction or type absolute angle + Enter',
    ];
    const pointSteps = [
      'LINE Specify next point or [Undo]:',
      'LINE Specify first point:',
      'TEXT Specify start point (Height=12) or [Height/Center]:',
      'RECTANG Specify first corner point or [Chamfer/Fillet/Rotation]:',
      'RECTANG Specify opposite corner or [Dimensions/Rotation]:',
      'CIRCLE (2P) Specify second endpoint of diameter:',
      'DIMANGULAR Specify angle vertex point:',
      'DIMARC Specify arc length dimension location:',
      'CALIBRATE: Pick the second point of the known distance:',
      'UCS Specify new origin point or [World/Angle]:',
      'CHAMFER (D1=1, D2=1) Select first line or [Distance]:',
      'TCOUNT (3 objects): Pick a numbering below, or type prefix,start,step[,digits,suffix,x|y]',
      '',
    ];
    for (const p of numberSteps) expect([p, promptExpectsNumber(p)]).toEqual([p, true]);
    for (const p of pointSteps) expect([p, promptExpectsNumber(p)]).toEqual([p, false]);
  });

  it('asks once only where one number is expected and nothing is chosen yet', () => {
    const amb = [{ raw: '12,5', as: 'point' as const, point: { x: 12, y: 5 }, ambiguous: true }];
    expect(decideTypedComma(amb, null, true)).toEqual({ kind: 'ask' });
    expect(decideTypedComma(amb, null, false)).toEqual({ kind: 'submit', mode: 'separator' });
    expect(decideTypedComma(amb, 'separator', true)).toEqual({ kind: 'submit', mode: 'separator' });
    expect(decideTypedComma([{ raw: '12,5,3', as: 'point', point: { x: 12, y: 5 }, ambiguous: false }], null, true))
      .toEqual({ kind: 'submit', mode: 'separator' });
    expect(decideTypedComma([{ raw: '12,5', as: 'number', value: 12.5 }], 'decimal', true)).toEqual({ kind: 'submit', mode: 'decimal' });
    // Single-comma coordinate-only forms (1.5,2.5 / @10,5) stay points where a point is asked (#172 svar);
    // multi-comma forms (12,5,0 / @12,5,0) are always refused in decimal mode so they never become 3D points (K1).
    for (const raw of ['@10,5', '1.5,2.5']) {
      expect(decideTypedComma([{ raw, as: 'rejected' }], 'decimal', false)).toEqual({ kind: 'submit', mode: 'separator', asPoint: true });
      expect(decideTypedComma([{ raw, as: 'rejected' }], 'decimal', true)).toEqual({ kind: 'refuse' });
    }
    for (const raw of ['12,5,0', '@12,5,0', '12,5,3']) {
      expect(decideTypedComma([{ raw, as: 'rejected' }], 'decimal', false)).toEqual({ kind: 'refuse' });
      expect(decideTypedComma([{ raw, as: 'rejected' }], 'decimal', true)).toEqual({ kind: 'refuse' });
    }
    // 100,100 at "Specify center point": the number 100.1 is refused by the step, so the text is kept with a hint.
    expect(decideTypedComma([{ raw: '100,100', as: 'number', value: 100.1 }], 'decimal', false, true)).toEqual({ kind: 'refuse' });
    expect(decideTypedComma([{ raw: '100,100', as: 'point', point: { x: 100, y: 100 }, ambiguous: true }], 'separator', false, true))
      .toEqual({ kind: 'submit', mode: 'separator' });
    expect(decideTypedComma([], null, true)).toEqual({ kind: 'submit', mode: 'separator' });
  });

  it('only coordinates are refused as numbers in decimal mode: 12,5,0 and 1.5,2.5 are never a number', () => {
    for (const raw of ['12,5,0', '1.5,2.5', '@10,5', '12,5,3']) {
      const { result, readings } = withTypedCommaMode('decimal', () => parseCadInput(raw, base));
      expect([raw, result.kind, readings[0]?.as]).toEqual([raw, 'keyword', 'rejected']);
    }
    for (const raw of ['12,5,0', '1.5,2.5', '@10,5']) {
      const { result } = withTypedCommaMode('separator', () => parseCadInput(raw, base));
      expect([raw, result.kind]).toEqual([raw, 'point']);
    }
  });

  it('a pasted single value is read like typed text; pasted lists keep x,y (#172 svar)', () => {
    for (const t of ['12,5', '12,5\n', '12,5\r\n', ' \t12,5 ', '@10,5<45', '100,50\n']) expect([t, isSinglePastedValue(t)]).toEqual([t, true]);
    for (const t of ['LINE 0,0 10,10', '0,0\n10,10', '12,5 3', '', '   \n']) expect([t, isSinglePastedValue(t)]).toEqual([t, false]);
  });

  it('remembers the choice on this device', () => {
    const s = memStore();
    expect(readCommandCommaMode(s)).toBeNull();
    writeCommandCommaMode('decimal', s);
    expect(s.m.get(COMMAND_COMMA_STORAGE_KEY)).toBe('decimal');
    expect(readCommandCommaMode(s)).toBe('decimal');
    s.setItem(COMMAND_COMMA_STORAGE_KEY, 'junk');
    expect(readCommandCommaMode(s)).toBeNull();
    expect(readCommandCommaMode(null)).toBeNull();
  });
});
