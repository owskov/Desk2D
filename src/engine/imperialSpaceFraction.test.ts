// broek-mellemrum-01 (K1): a space after a whole number in inches/feet never draws a wrong line,
// feet/inch marks (1'-4", 16", 1') explain what works instead in both in and ft, and spaced fractions
// work together with decimal comma + minus (0d15c072c).
import { beforeAll, describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  decideTypedComma,
  feetInchesRefusal,
  loadAppLanguage,
  parseCadInput,
  shouldKeepImperialFractionSpace,
  spacedFractionRefusal,
  suggestCommaHintExamples,
  SUPPORTED_APP_LANGUAGES,
  UI_TRANSLATIONS,
  withInputUnits,
  withTypedCommaMode,
  type AppLanguage,
  type CadUnit,
} from '@core/index';
import { historyRestLine } from '@core/historyRestText';
import { scriptErrorText } from '@core/scriptConsoleText';
import {
  handleCommandInput,
  handleCommandPoint,
  startCommand,
  type ActiveCommandState,
  type CommandActionResult,
} from './commandRunner';
import { commandStepCommaRole } from './commandStepComma';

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

describe('shouldKeepImperialFractionSpace (broek-mellemrum-01)', () => {
  const active = { hasActiveCommand: true };

  it('keeps Space inside the field after a non-zero whole number in inches and feet', () => {
    for (const unit of ['in', 'ft'] as const) {
      for (const text of ['14', '-14', '+14', '@14', '#14', '@-14', '10,14', '10, 14', '14 1/2,6', '10;14', '12,5;14']) {
        expect(shouldKeepImperialFractionSpace(text, unit, active), `${unit}: "${text}"`).toBe(true);
      }
      // Decimal comma mode: comma+digit is a decimal number, NOT an x,y coordinate.
      expect(shouldKeepImperialFractionSpace('12,5', unit, { ...active, commaMode: 'decimal' })).toBe(false);
      expect(shouldKeepImperialFractionSpace('12,5;14', unit, { ...active, commaMode: 'decimal' })).toBe(true);
      expect(shouldKeepImperialFractionSpace('14 1/2,-1', unit, { ...active, commaMode: 'decimal' })).toBe(true);
    }
  });

  it('still lets Space act as Enter immediately for 0, completed fractions, decimals, angles, keywords, empty line, and 2nd Space', () => {
    for (const unit of ['in', 'ft'] as const) {
      for (const text of ['', '0', '0,0', '14,0', '14 1/2,0', '14 ', '@14 ', '14 1/2', '14-1/2', '3/4', '14.5', '10+4', '14 20', '@10<45', '@14 1/2<45', 'C', 'U', 'LINE', '(+ 1 2)']) {
        expect(shouldKeepImperialFractionSpace(text, unit, active), `${unit}: "${text}"`).toBe(false);
      }
      expect(shouldKeepImperialFractionSpace('45', unit, { ...active, isAngleStep: true })).toBe(false);
      expect(shouldKeepImperialFractionSpace('14', unit, { ...active, isTextStep: true })).toBe(false);
      expect(shouldKeepImperialFractionSpace('14', unit, { ...active, isObjectPickStep: true })).toBe(false);
      expect(shouldKeepImperialFractionSpace('6', unit, { ...active, isCountStep: true })).toBe(false);
      expect(shouldKeepImperialFractionSpace('14', unit, { hasActiveCommand: false })).toBe(false);
    }
  });

  it('never changes Space in mm, cm, or m drawings', () => {
    for (const unit of ['mm', 'cm', 'm', null] as const) {
      for (const text of ['14', '-14', '@14', '10,14', '10;14']) {
        expect(shouldKeepImperialFractionSpace(text, unit, active), `${String(unit)}: "${text}"`).toBe(false);
      }
    }
  });
});

describe('spaced fractions across commands in inches and feet', () => {
  it('draws 14 1/2,-1, @14 1/2<0, 14 1/2 direct, 14 1/2;-1 in LINE, CIRCLE, OFFSET, FILLET', () => {
    for (const unit of ['in', 'ft'] as const) {
      const linePt = runCmd('LINE', unit, [{ pt: { x: 0, y: 0 } }, { text: '14 1/2,-1' }]);
      expect(linePt.added).toHaveLength(1);
      expect(linePt.added[0].p2.x).toBeCloseTo(14.5, 9);
      expect(linePt.added[0].p2.y).toBeCloseTo(-1, 9);

      const linePolar = runCmd('LINE', unit, [{ pt: { x: 0, y: 0 } }, { text: '@14 1/2<0' }]);
      expect(linePolar.added[0].p2.x).toBeCloseTo(14.5, 9);

      const lineDirect = runCmd('LINE', unit, [{ pt: { x: 0, y: 0 } }, { text: '14 1/2', cursor: { x: 50, y: 0 } }]);
      expect(lineDirect.added[0].p2.x).toBeCloseTo(14.5, 9);

      const lineSemi = runCmd('LINE', unit, [{ pt: { x: 0, y: 0 } }, { text: '14 1/2;-1' }]);
      expect(lineSemi.added[0].p2.x).toBeCloseTo(14.5, 9);
      expect(lineSemi.added[0].p2.y).toBeCloseTo(-1, 9);

      const circle = runCmd('CIRCLE', unit, [{ pt: { x: 0, y: 0 } }, { text: '6 3/4' }]);
      expect(circle.added[0].radius).toBeCloseTo(6.75, 9);

      const offset = runCmd('OFFSET', unit, [{ text: '1 1/2' }]);
      expect(offset.st?.numbers?.[0]).toBeCloseTo(1.5, 9);

      const fillet = runCmd('FILLET', unit, [{ text: 'R' }, { text: '1 1/4' }]);
      expect(fillet.st?.numbers?.[0]).toBeCloseTo(1.25, 9);
    }
  });

  it('refuses invalid spaced fractions (14 5/4, 14 20) with a helpful hint and draws nothing', () => {
    for (const unit of ['in', 'ft'] as const) {
      const imp = runCmd('LINE', unit, [{ pt: { x: 0, y: 0 } }, { text: '14 5/4' }]);
      expect(imp.added).toHaveLength(0);
      expect(imp.st?.name).toBe('LINE');
      expect(imp.logs.join(' ')).toContain('14-1/2');
      expect(imp.logs.join(' ')).toContain('14+5/4');

      const pair = runCmd('LINE', unit, [{ pt: { x: 0, y: 0 } }, { text: '14 20' }]);
      expect(pair.added).toHaveLength(0);
      expect(pair.st?.name).toBe('LINE');
      expect(pair.logs.join(' ')).toContain('14-1/2');
    }
    expect(spacedFractionRefusal('14 5/4', 'in', false)).toBeTruthy();
    expect(spacedFractionRefusal('14 20', 'in', false)).toBeTruthy();
    expect(spacedFractionRefusal('14 20', 'mm', false)).toBeNull();
  });
});

describe('feet and inch marks refusal in inch and foot drawings', () => {
  it('explains what works instead for 1\'-4", 16", 1\' in inch drawings', () => {
    for (const bad of ["1'-4\"", '16"', "1'", "1'-2 1/2\"", "@1'-4\"<0", '16",8"']) {
      const r = runCmd('LINE', 'in', [{ pt: { x: 0, y: 0 } }, { text: bad }]);
      expect(r.added, bad).toHaveLength(0);
      expect(r.st?.name, bad).toBe('LINE');
      expect(r.logs[0], bad).toContain(`Invalid input "${bad}"`);
      expect(r.logs[0], bad).toContain('14-1/2');
      expect(r.logs[0], bad).toContain('1 ft = 12 in');
    }
    const circ = runCmd('CIRCLE', 'in', [{ pt: { x: 0, y: 0 } }, { text: '16"' }]);
    expect(circ.added).toHaveLength(0);
    expect(circ.logs[0]).toContain('14-1/2');
  });

  it('explains what works instead for 1\'-4", 16", 1\' in foot drawings', () => {
    for (const bad of ["1'-4\"", '16"', "1'", "@1'<90"]) {
      const r = runCmd('LINE', 'ft', [{ pt: { x: 0, y: 0 } }, { text: bad }]);
      expect(r.added, bad).toHaveLength(0);
      expect(r.st?.name, bad).toBe('LINE');
      expect(r.logs[0], bad).toContain(`Invalid input "${bad}"`);
      expect(r.logs[0], bad).toContain('1-1/2');
      expect(r.logs[0], bad).toContain('1+4/12');
    }
  });

  it('does not interfere with text steps (TEXT) or transparent commands or mm drawings', () => {
    const txt = runCmd('TEXT', 'in', [{ pt: { x: 0, y: 0 } }, { text: "1'-4\"" }]);
    expect(txt.added).toHaveLength(1);
    expect(txt.added[0].text).toBe("1'-4\"");
    expect(feetInchesRefusal("'ZOOM", 'in')).toBeNull();
    expect(feetInchesRefusal('16"', 'mm')).toBeNull();
  });
});

describe('decimal comma + minus compatibility with 0d15c072c', () => {
  const base = { x: 100, y: 100 };

  it('treats 14 1/2,-1 and 14 1/2,5 as point-only in decimal mode (point on point steps, refused on number steps)', () => {
    for (const unit of ['in', 'ft'] as const) {
      withInputUnits(unit, () => {
        for (const [raw, want] of [
          ['14 1/2,-1', { x: 14.5, y: -1 }],
          ['14 1/2,5', { x: 14.5, y: 5 }],
          ['@14 1/2,-1', { x: 114.5, y: 99 }],
          ['6-3/4,-3', { x: 6.75, y: -3 }],
          ['50,-90', { x: 50, y: -90 }],
          ['50, -90', { x: 50, y: -90 }],
          ['50,(-90)', { x: 50, y: -90 }],
        ] as const) {
          const dec = withTypedCommaMode('decimal', () => parseCadInput(raw, base));
          expect(dec.result.kind, `${unit} ${raw}`).not.toBe('number');
          expect(dec.readings, `${unit} ${raw}`).toEqual([{ raw, as: 'rejected' }]);
          expect(decideTypedComma(dec.readings, 'decimal', 'point'), `${unit} ${raw}`).toEqual({
            kind: 'submit',
            mode: 'separator',
            asPoint: true,
          });
          expect(decideTypedComma(dec.readings, 'decimal', 'number-only'), `${unit} ${raw}`).toEqual({ kind: 'refuse' });
          expect(decideTypedComma(dec.readings, 'decimal', 'number-or-point'), `${unit} ${raw}`).toEqual({ kind: 'refuse' });
          const sep = withTypedCommaMode('separator', () => parseCadInput(raw, base)).result;
          expect(sep, `${unit} ${raw}`).toMatchObject({ kind: 'point', point: want });
        }
        // Real decimal-comma arithmetic and semicolon points still work.
        expect(withTypedCommaMode('decimal', () => parseCadInput('12,5-3', base)).result).toEqual({ kind: 'number', value: 9.5 });
        expect(withTypedCommaMode('decimal', () => parseCadInput('-(2,5+1)', base)).result).toEqual({ kind: 'number', value: -3.5 });
        expect(withTypedCommaMode('decimal', () => parseCadInput('14 1/2;-1', base)).result).toEqual({
          kind: 'point',
          point: { x: 14.5, y: -1 },
        });
      });
    }
    expect(suggestCommaHintExamples('14 1/2,-1').semicolon).toBe('14 1/2;-1');
    expect(suggestCommaHintExamples('6-3/4,-3').semicolon).toBe('6-3/4;-3');
  });

  it('refuses 14 1/2,-1 on OFFSET in decimal mode', () => {
    const doc = createBlankDocument('Drawing1', 'in');
    const st = startCommand('OFFSET', doc, new Set()).nextState!;
    expect(commandStepCommaRole(st)).toBe('number-only');
    const run = withTypedCommaMode('decimal', () => handleCommandInput(st, '14 1/2,-1', doc, null, 0));
    expect(run.readings.some((r) => r.as === 'number')).toBe(false);
    expect(decideTypedComma(run.readings, 'decimal', 'number-only')).toEqual({ kind: 'refuse' });
  });
});

describe('new refusal messages in all 13 languages', () => {
  const OTHER = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
  beforeAll(async () => {
    await Promise.all(OTHER.map((l) => loadAppLanguage(l)));
  });

  it('translates feet/inch and spaced-fraction refusal lines in all 13 languages with Sie (de) and usted (es)', () => {
    const samples = [
      feetInchesRefusal("1'-4\"", 'in')!,
      feetInchesRefusal("1'-4\"", 'ft')!,
      spacedFractionRefusal('14 5/4', 'in', false)!,
      spacedFractionRefusal('14 20', 'in', false)!,
    ];
    for (const s of samples) expect(s).toBeTruthy();
    for (const lang of OTHER) {
      for (const s of samples) {
        const translated = historyRestLine(s, lang);
        expect(translated, `${lang}: ${s}`).toBeTruthy();
        expect(translated, `${lang}: ${s}`).not.toBe(s);
        const scr = scriptErrorText(`Line 1: ${s}`, lang);
        expect(scr, `${lang} script: ${s}`).not.toBe(`Line 1: ${s}`);
      }
    }
    // Sie on German, usted on Spanish
    const deIn = historyRestLine(samples[0], 'de')!;
    const deFt = historyRestLine(samples[1], 'de')!;
    const esIn = historyRestLine(samples[0], 'es')!;
    const esFt = historyRestLine(samples[1], 'es')!;
    expect(deIn).toContain('Geben Sie');
    expect(deFt).toContain('Geben Sie');
    expect(esIn).toContain('Escriba');
    expect(esFt).toContain('Escriba');
    // Also verify no other CAD program names leaked into the new keys.
    for (const lang of OTHER) {
      const dict = UI_TRANSLATIONS[lang] ?? {};
      for (const s of samples) {
        const t = historyRestLine(s, lang) ?? '';
        expect(t).not.toMatch(/AutoCAD|BricsCAD|LibreCAD|QCAD|DraftSight/i);
      }
      expect(dict).toBeTruthy();
    }
  });
});
