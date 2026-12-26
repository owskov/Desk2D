/**
 * sammenlign-panel-01: DWG Compare says what changed, in the drawing's unit and decimals and in the app language.
 *
 * Facit: the synthetic flange plate in test-lab/fixtures/comparePanelFixture.mjs (rev 1 older, rev 2 newer).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compareDrawings, type DwgCompareChangedPair, type DwgCompareResult } from '@core/index';
import { loadAppLanguage } from '@core/i18n';
import { compareChangeText, compareResultToCsv } from '@export/index';
import { parseDxf } from '@dxf/index';
import { makeFlangeDxf } from '../../../test-lab/fixtures/comparePanelFixture.mjs';

const opts = { detectMoves: true, detectChanges: true, skipHiddenLayers: true } as const;
const rev1 = () => parseDxf(makeFlangeDxf(1), 'flange-rev1');
const rev2 = () => parseDxf(makeFlangeDxf(2), 'flange-rev2');
const fmt = { lang: 'en', units: 'mm', precision: 2, decimalMark: '.' } as const;
const texts = (res: DwgCompareResult, currentIsNewer = false) =>
  (res.changed ?? []).map((c: DwgCompareChangedPair) => {
    const t = compareChangeText(c, currentIsNewer, fmt);
    return `${c.to.type} ${t.label}: ${t.values}`;
  });

describe('DWG Compare result: what changed (sammenlign-panel-01)', () => {
  beforeAll(async () => {
    await loadAppLanguage('da');
    await loadAppLanguage('pl');
  });

  it('a dimension that measures another length is one change with its old and new value, not removed + added', () => {
    const res = compareDrawings(rev1(), rev2(), 1e-6, opts);
    expect(res.onlyInA.filter((e) => e.type === 'dimension')).toHaveLength(0);
    expect(res.onlyInB.filter((e) => e.type === 'dimension')).toHaveLength(0);
    // The value as the dimension shows it on the drawing (its style's decimals).
    expect(texts(res)).toContain('dimension Value: 200.00 → 220.00 mm');
  });

  it('circles by diameter, arcs by radius, texts with old and new text, in mm', () => {
    const list = texts(compareDrawings(rev1(), rev2(), 1e-6, opts));
    expect(list).toEqual(expect.arrayContaining([
      'circle Diameter: Ø40 → Ø50 mm',
      'arc Radius: R15 → R20 mm',
      'circle Diameter: Ø10 → Ø12 mm',
      'line Length: 200 → 220 mm',
      'text Text: “FLANGE PLATE REV 1 STEEL S235 t=8” → “FLANGE PLATE REV 2 STEEL S355 t=8”',
    ]));
  });

  it('read the other way round (this drawing is the newer one), the values still go older → newer', () => {
    const list = texts(compareDrawings(rev2(), rev1(), 1e-6, opts), true);
    expect(list).toEqual(expect.arrayContaining(['dimension Value: 200.00 → 220.00 mm', 'circle Diameter: Ø40 → Ø50 mm']));
  });

  it('two dimensions from the same point stay removed + added: a wrong pair is worse than none', () => {
    const a = rev1();
    const b = rev2();
    const dim = b.entities.find((e) => e.type === 'dimension')!;
    // A second new dimension from (0, 0): two candidates, no pair.
    b.entities.push({ ...dim, id: 'second', p2: { x: 150, y: 0 } } as typeof dim);
    const res = compareDrawings(a, b, 1e-6, opts);
    expect((res.changed ?? []).some((c) => c.kind === 'dimension')).toBe(false);
  });

  it('decimals follow the drawing (at most its precision, no trailing zeros) and the decimal mark the language', () => {
    const c = compareDrawings(rev1(), rev2(), 1e-6, opts).changed!.find((x) => x.kind === 'radius' && x.to.type === 'arc')!;
    const odd = { ...c, valueA: 15.123456, valueB: 20.5 };
    expect(compareChangeText(odd, false, { ...fmt, precision: 2 }).values).toBe('R15.12 → R20.5 mm');
    expect(compareChangeText(odd, false, { ...fmt, precision: 0 }).values).toBe('R15 → R21 mm');
    expect(compareChangeText(odd, false, { ...fmt, decimalMark: ',', units: 'in' }).values).toBe('R15,12 → R20,5 in');
  });

  it('CSV in the app language, with its separator and decimal comma (Danish)', () => {
    const res = compareDrawings(rev1(), rev2(), 1e-6, opts);
    const csv = compareResultToCsv(res, { current: 'flange-rev1', compared: 'flange-rev2' }, ';', { lang: 'da', units: 'mm', precision: 2 });
    const [head, ...rows] = csv.split('\r\n');
    expect(head).toBe('Status;Type;Blok / tekst;Lag;X;Y;Handle;Detaljer');
    expect(csv).not.toMatch(/\b(REMOVED|ADDED|MOVED|CHANGED|UNCHANGED)\b/);
    expect(csv).toContain('Ø40 → Ø50 mm');
    expect(csv).toContain('Flyttet;Linje;;PART;220;0;;flyttet X 20 / Y 0');
    // Dimension rows carry the value, as the dimension shows it; never a bare "Dimension 0;0".
    expect(rows.some((r) => r.startsWith('Ændret;Mål;;DIM;') && r.endsWith('200,00 → 220,00 mm'))).toBe(true);
  });

  it('CSV in Polish names the types and statuses in Polish', () => {
    const res = compareDrawings(rev1(), rev2(), 1e-6, opts);
    const csv = compareResultToCsv(res, { current: 'flange-rev1', compared: 'flange-rev2' }, ';', { lang: 'pl', units: 'mm', precision: 2 });
    expect(csv).not.toMatch(/\b(CHANGED|Circle|Dimension|Details)\b/);
  });
});
