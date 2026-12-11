import { describe, expect, it } from 'vitest';
import type { CapturedSourceFile } from './diagnostics';
import {
  describeFeedbackDrawingAttachments,
  feedbackFileExtension,
  isSameAsOpenedSourceFile,
} from './feedbackAttachments';
import { formatUi, UI_TRANSLATIONS } from './i18n';

const dwg = (over: Partial<CapturedSourceFile> = {}): CapturedSourceFile => ({
  name: 'plate 12 x 40.dwg',
  size: 94_208,
  mimeType: 'application/acad',
  capturedAt: '2026-12-11T07:39:00.000Z',
  bytes: new Uint8Array([1, 2, 3]),
  ...over,
});

describe('describeFeedbackDrawingAttachments (feedback dialog "Your drawing" block)', () => {
  it('shows ONE clearly worded option when no original file was opened', () => {
    const v = describeFeedbackDrawingAttachments({ docName: 'Drawing1', entityCount: 12, sourceFile: null });
    expect(v.mode).toBe('single');
    expect(v.heading).toBe('Your drawing');
    expect(v.intro).toBeNull();
    expect(v.currentFileName).toBe('Drawing1.f2d');
    expect(v.currentLabel).toBe('Attach your drawing as it looks in Desk2D now');
    expect(v.currentDetail).toBe('12 entities');
    expect(v.originalLabel).toBeNull();
    expect(v.originalAvailable).toBe(false);
  });

  it('groups the current drawing and the original file as 2 versions of the same drawing', () => {
    const v = describeFeedbackDrawingAttachments({ docName: 'plate 12 x 40', entityCount: 699, sourceFile: dwg() });
    expect(v.mode).toBe('two-versions');
    expect(v.heading).toMatch(/2 versions of the same drawing/);
    expect(v.intro).toMatch(/same drawing/i);
    expect(v.currentLabel).toBe('As it looks in Desk2D now (with your edits)');
    expect(v.currentFileName).toBe('plate 12 x 40.f2d');
    expect(v.originalFileName).toBe('plate 12 x 40.dwg');
    expect(v.originalExt).toBe('DWG');
    expect(v.originalLabel).toBe('The original file you opened (unchanged DWG)');
    expect(v.originalHint).toMatch(/Recommended for import or split problems/);
    expect(v.originalAvailable).toBe(true);
    // The two labels must never read as the same thing again.
    expect(v.currentLabel).not.toBe(v.originalLabel);
  });

  it('uses Danish wording when the UI language is Danish', () => {
    const v = describeFeedbackDrawingAttachments({ docName: 'x', entityCount: 1, sourceFile: dwg(), lang: 'da' });
    expect(v.heading).toBe('Din tegning — 2 versioner af samme tegning');
    expect(v.currentLabel).toBe('Som den ser ud i Desk2D nu (med dine ændringer)');
    expect(v.originalLabel).toBe('Den originale fil, du åbnede (uændret DWG)');
    expect(v.currentDetail).toBe('1 objekt');
    expect(v.originalHint).toMatch(/import- eller split-problemer/);
  });

  it('explains why the original cannot be attached when its bytes were not kept', () => {
    const v = describeFeedbackDrawingAttachments({
      docName: 'big',
      entityCount: 5,
      sourceFile: dwg({ bytes: null, truncatedReason: 'File too large to keep in memory (60 MB)' }),
    });
    expect(v.mode).toBe('two-versions');
    expect(v.originalAvailable).toBe(false);
    expect(v.originalHint).toBe('File too large to keep in memory (60 MB)');
  });

  it('falls back to a generic word when the original has no extension', () => {
    const v = describeFeedbackDrawingAttachments({ docName: '', entityCount: 0, sourceFile: dwg({ name: 'plan' }) });
    expect(v.currentFileName).toBe('Drawing1.f2d');
    expect(v.originalExt).toBeNull();
    expect(v.originalLabel).toBe('The original file you opened (unchanged file)');
  });
});

describe('feedbackFileExtension', () => {
  it('returns the upper-case extension or null', () => {
    expect(feedbackFileExtension('a.b.DxF')).toBe('DXF');
    expect(feedbackFileExtension('noext')).toBeNull();
  });
});

describe('isSameAsOpenedSourceFile (guard against attaching the open drawing twice)', () => {
  it('matches the opened file by name (case-insensitive) and size', () => {
    expect(isSameAsOpenedSourceFile({ name: 'PLATE 12 X 40.DWG', size: 94_208 }, dwg())).toBe(true);
  });

  it('does not match a different file, a different size, or when the original bytes are unavailable', () => {
    expect(isSameAsOpenedSourceFile({ name: 'other.dwg', size: 94_208 }, dwg())).toBe(false);
    expect(isSameAsOpenedSourceFile({ name: 'plate 12 x 40.dwg', size: 1 }, dwg())).toBe(false);
    expect(isSameAsOpenedSourceFile({ name: 'plate 12 x 40.dwg', size: 94_208 }, dwg({ bytes: null }))).toBe(false);
    expect(isSameAsOpenedSourceFile({ name: 'plate 12 x 40.dwg', size: 94_208 }, null)).toBe(false);
  });
});

describe('feedback i18n keys', () => {
  it('every feedback.* key exists in both EN and DA', () => {
    const en = Object.keys(UI_TRANSLATIONS.en).filter((k) => k.startsWith('feedback.'));
    const da = Object.keys(UI_TRANSLATIONS.da).filter((k) => k.startsWith('feedback.'));
    expect(en.length).toBeGreaterThan(10);
    expect(new Set(da)).toEqual(new Set(en));
    for (const k of en) expect(UI_TRANSLATIONS.da[k]?.trim().length).toBeGreaterThan(0);
  });

  it('the extra-file button reads as "another file", not the open drawing', () => {
    expect(UI_TRANSLATIONS.en['feedback.extra.attachOther']).toMatch(/another file/i);
    expect(UI_TRANSLATIONS.da['feedback.extra.attachOther']).toMatch(/anden fil/i);
  });

  it('uses singular/plural for commands and localizes paste notices (user-test R1)', () => {
    expect(formatUi(UI_TRANSLATIONS.en['feedback.diag.command'], { count: 1 })).toBe('1 command');
    expect(formatUi(UI_TRANSLATIONS.en['feedback.diag.commands'], { count: 3 })).toBe('3 commands');
    expect(formatUi(UI_TRANSLATIONS.da['feedback.diag.command'], { count: 1 })).toBe('1 kommando');
    expect(formatUi(UI_TRANSLATIONS.da['feedback.diag.commands'], { count: 3 })).toBe('3 kommandoer');
    expect(formatUi(UI_TRANSLATIONS.da['feedback.extra.pastedOne'], { name: 'a.png' })).toBe('Indsatte a.png');
    expect(UI_TRANSLATIONS.da['feedback.diag.detail']).not.toMatch(/kommandoer/);
  });

  it('formatUi fills placeholders and keeps unknown ones', () => {
    expect(formatUi('max {max} files, {other}', { max: 4 })).toBe('max 4 files, {other}');
  });
});
