import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  makeBaseProps,
  withTypedCommaMode,
  isSinglePastedValue,
  SUPPORTED_APP_LANGUAGES,
  loadAppLanguage,
  tUi,
  formatUi,
} from './index';
import {
  decideTypedComma,
  prefersDecimalCommaLanguage,
  suggestCommaHintExamples,
  formatDecimalDistanceNote,
} from './commandComma';
import { handleCommandInput, handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { commandStepCommaRole } from '../../engine/commandStepComma';
import { runCadScript } from '../scripting/index';

describe('Point 14: decimal comma safety, selection, distance note & language default', () => {
  it('14a: decimal mode NEVER reads @12,5,0 or any multi-comma input as a 3D point across LINE/MOVE/COPY/PLINE/RECTANG/CIRCLE', () => {
    for (const raw of ['@12,5,0', '12,5,0', '12,5,3', '@10,5,0', '10,5,20,5']) {
      const dec = decideTypedComma([{ raw, as: 'rejected' }], 'decimal', 'point', false, true);
      expect(dec, `decimal mode must refuse ${raw}`).toEqual({ kind: 'refuse' });
    }
    // Single-comma coordinate-only forms like 1.5,2.5 or @10,5 still work where a point is asked,
    // while multi-comma forms are always refused with a semicolon hint.
    expect(decideTypedComma([{ raw: '1.5,2.5', as: 'rejected' }], 'decimal', 'point', false, true))
      .toEqual({ kind: 'submit', mode: 'separator', asPoint: true });
    expect(suggestCommaHintExamples('@12,5,0').semicolon).toBe('@12,5;0');
    expect(suggestCommaHintExamples('12,5,0').semicolon).toBe('12,5;0');

    // Verify engine dry-run + decideTypedComma across LINE, MOVE, COPY, PLINE, RECTANG, CIRCLE:
    const baseDoc = createBlankDocument();
    const line = { ...makeBaseProps(baseDoc), id: 'l1', type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } };
    baseDoc.entities.push(line);

    const checkRefused = (cmd: string, startPt: { x: number; y: number } | null, preselect = false) => {
      const sel = new Set(preselect ? ['l1'] : []);
      let st = startCommand(cmd, baseDoc, sel).nextState!;
      if (startPt) st = handleCommandPoint(st, startPt, baseDoc, 2).nextState!;
      const run = withTypedCommaMode('decimal', () => handleCommandInput(st, '@12,5,0', baseDoc, { x: 50, y: 0 }, 2));
      const role = commandStepCommaRole(st);
      const decision = decideTypedComma(run.readings, 'decimal', role, false, true);
      expect(decision, `${cmd} @12,5,0`).toEqual({ kind: 'refuse' });
    };

    checkRefused('LINE', { x: 0, y: 0 });
    checkRefused('PLINE', { x: 0, y: 0 });
    checkRefused('MOVE', { x: 0, y: 0 }, true);
    checkRefused('COPY', { x: 0, y: 0 }, true);
    checkRefused('RECTANG', { x: 0, y: 0 });
    checkRefused('CIRCLE', null);

    // Scripts (.scr) must still work unchanged with 3D/comma coordinates!
    const scr = withTypedCommaMode('decimal', () => runCadScript('LINE\n0,0\n@12,5,0\n\n', createBlankDocument())).result;
    const scrLine = scr.doc.entities.find((e) => e.type === 'line');
    expect(scrLine && scrLine.type === 'line' ? scrLine.p2 : null).toEqual({ x: 12, y: 5 });

    // Single pasted value vs multi-value paste:
    expect(isSinglePastedValue('@12,5,0')).toBe(true);
    expect(isSinglePastedValue('0,0\n@12,5,0')).toBe(false);
  });

  it('14c: direct distance entry in decimal mode formats a clear distance note in all 13 languages', async () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      const note = formatDecimalDistanceNote('10,20', 10.2, lang, (k, vars) => formatUi(tUi(k, lang), vars));
      expect(note, `${lang}`).toContain('10,20');
      expect(note, `${lang}`).toContain('10;20');
      if (lang === 'da') {
        expect(note).toMatch(/afstanden 10,20/i);
      } else if (lang === 'en') {
        expect(note).toMatch(/distance 10,20/i);
      }
    }
  });

  it('14d: comma dialog default button is separator for EN and ZH, decimal for decimal-comma languages', () => {
    expect(prefersDecimalCommaLanguage('en')).toBe(false);
    expect(prefersDecimalCommaLanguage('zh')).toBe(false);
    for (const lang of ['da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr'] as const) {
      expect(prefersDecimalCommaLanguage(lang), lang).toBe(true);
    }
  });
});
