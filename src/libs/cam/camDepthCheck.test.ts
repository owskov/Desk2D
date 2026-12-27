import { describe, expect, it, beforeAll } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from '@core/index';
import {
  camPassCount,
  reachesBottom,
  compareCutDepthToSheet,
  initialSheetThicknessForCam,
  recommendedThroughDepth,
} from './camDepthCheck';
import {
  camConfirmToolDepthLabel,
  camConfirmToolDepthRequiredText,
  camDepthSummaryText,
  camSetThroughDepthButtonText,
} from '../../components/camStudioText';

const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
beforeAll(() => Promise.all(OTHER_LANGS.map((l) => loadAppLanguage(l))));

describe('CNC depth vs sheet thickness check (A1)', () => {
  it('computes exact pass counts matching exportDocumentToGcode in mm and inches', () => {
    expect(camPassCount(6, 1.5)).toBe(4);
    expect(camPassCount(18.3, 3.0)).toBe(7);
    expect(camPassCount(0.25, 0.063)).toBe(4);
    expect(camPassCount(0.76, 0.125)).toBe(7);
    expect(camPassCount(0, 1.5)).toBe(0);
  });

  it('compares cut depth against sheet thickness in mm (FACIT)', () => {
    // 6 mm default depth in 18 mm sheet -> 12 mm shallower, throughDepth 18.3 mm
    const shallow = compareCutDepthToSheet(6, 18, 'mm');
    expect(shallow.status).toBe('shallower');
    expect(shallow.diff).toBeCloseTo(12, 6);
    expect(shallow.excessive).toBe(false);
    expect(shallow.throughDepth).toBe(18.3);

    // 18.3 mm cut depth in 18 mm sheet -> 0.3 mm deeper (normal through-cut)
    const through = compareCutDepthToSheet(18.3, 18, 'mm');
    expect(through.status).toBe('deeper');
    expect(through.diff).toBeCloseTo(0.3, 6);
    expect(through.excessive).toBe(false);

    // 25 mm cut depth in 18 mm sheet -> 7 mm deeper (excessive spoilboard cut)
    const excessive = compareCutDepthToSheet(25, 18, 'mm');
    expect(excessive.status).toBe('deeper');
    expect(excessive.diff).toBeCloseTo(7, 6);
    expect(excessive.excessive).toBe(true);

    // 18 mm cut depth in 18 mm sheet -> equal
    const equal = compareCutDepthToSheet(18, 18, 'mm');
    expect(equal.status).toBe('equal');
    expect(equal.diff).toBe(0);
    expect(equal.throughDepth).toBe(18.3);

    // No sheet thickness entered -> unknown
    const unknown = compareCutDepthToSheet(6, null, 'mm');
    expect(unknown.status).toBe('unknown');
    expect(unknown.throughDepth).toBeNull();
  });

  it('compares cut depth against sheet thickness in inches (FACIT)', () => {
    expect(recommendedThroughDepth(0.75, 'in')).toBe(0.76);
    const shallow = compareCutDepthToSheet(0.25, 0.75, 'in');
    expect(shallow.status).toBe('shallower');
    expect(shallow.diff).toBeCloseTo(0.5, 6);
    expect(shallow.throughDepth).toBe(0.76);

    const through = compareCutDepthToSheet(0.76, 0.75, 'in');
    expect(through.status).toBe('deeper');
    expect(through.diff).toBeCloseTo(0.01, 6);
    expect(through.excessive).toBe(false);

    const excessive = compareCutDepthToSheet(1.0, 0.75, 'in');
    expect(excessive.status).toBe('deeper');
    expect(excessive.excessive).toBe(true);
  });

  it('reads initial sheet thickness from cutListMeta in drawing units and converts to G-code units', () => {
    const docMm = createBlankDocument('panel');
    const entId = createId();
    docMm.entities.push({
      ...makeBaseProps(docMm),
      id: entId,
      type: 'polyline',
      closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }, { x: 0, y: 60 }],
      cutListMeta: { thickness: 18 },
    });
    expect(initialSheetThicknessForCam(docMm, [entId], 'mm')).toBe(18);
    expect(initialSheetThicknessForCam(docMm, [], 'mm')).toBe(18);

    const docIn = createBlankDocument('panel-in');
    docIn.settings.units = 'in';
    const entIn = createId();
    docIn.entities.push({
      ...makeBaseProps(docIn),
      id: entIn,
      type: 'polyline',
      closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3 }, { x: 0, y: 3 }],
      cutListMeta: { thickness: 0.75 },
    });
    expect(initialSheetThicknessForCam(docIn, [entIn], 'in')).toBe(0.75);
  });

  it('renders localized depth summary and confirmation strings in all 13 languages', () => {
    const cases: Array<() => string> = [
      () => camDepthSummaryText({ toolNumber: 1, dia: 3, cutDepth: 6, passes: 4, sheetThickness: 18, units: 'mm', cmp: compareCutDepthToSheet(6, 18, 'mm') }, 'en'),
      () => camDepthSummaryText({ toolNumber: 2, dia: 6, cutDepth: 18.3, passes: 7, sheetThickness: 18, units: 'mm', cmp: compareCutDepthToSheet(18.3, 18, 'mm') }, 'en'),
      () => camDepthSummaryText({ toolNumber: 2, dia: 6, cutDepth: 18, passes: 6, sheetThickness: 18, units: 'mm', cmp: compareCutDepthToSheet(18, 18, 'mm') }, 'en'),
      () => camDepthSummaryText({ toolNumber: 1, dia: 3, cutDepth: 6, passes: 4, sheetThickness: null, units: 'mm', cmp: compareCutDepthToSheet(6, null, 'mm') }, 'en'),
    ];
    expect(cases[0]()).toContain('12 mm less');
    expect(cases[1]()).toContain('0.3 mm deeper');
    expect(cases[2]()).toContain('matches the 18 mm');
    expect(cases[3]()).toContain('6 mm');

    for (const lang of OTHER_LANGS) {
      const sShallow = camDepthSummaryText({ toolNumber: 1, dia: 3, cutDepth: 6, passes: 4, sheetThickness: 18, units: 'mm', cmp: compareCutDepthToSheet(6, 18, 'mm') }, lang);
      expect(sShallow, lang).not.toBe(cases[0]());
      expect(sShallow, lang).toContain('12');
      expect(sShallow, lang).toContain('18');
      const sDeep = camDepthSummaryText({ toolNumber: 2, dia: 6, cutDepth: 18.3, passes: 7, sheetThickness: 18, units: 'mm', cmp: compareCutDepthToSheet(18.3, 18, 'mm') }, lang);
      expect(sDeep, lang).not.toBe(cases[1]());
      expect(sDeep, lang).toContain('0.3');
      const lbl = camConfirmToolDepthLabel(1, 3, 6, 4, 'mm', lang);
      expect(lbl, lang).not.toBe(camConfirmToolDepthLabel(1, 3, 6, 4, 'mm', 'en'));
      const req = camConfirmToolDepthRequiredText(1, 3, 6, 'mm', lang);
      expect(req, lang).not.toBe(camConfirmToolDepthRequiredText(1, 3, 6, 'mm', 'en'));
      const btn = camSetThroughDepthButtonText(18.3, 'mm', lang);
      expect(btn, lang).not.toBe(camSetThroughDepthButtonText(18.3, 'mm', 'en'));
    }
  });
});

describe.each(['mm', 'in'] as const)('through-cut note in %s', unit => {
  it('only warns when the emitted depth reaches known stock, including a mixed job', () => {
    const thickness = unit === 'mm' ? 5.7 : 0.225;
    const shallow = unit === 'mm' ? 3 : 0.12;
    expect(reachesBottom(shallow, null)).toBe(false);
    expect([shallow, thickness, thickness + 0.01].map(z => reachesBottom(z, thickness))).toEqual([false, true, true]);
  });
});
