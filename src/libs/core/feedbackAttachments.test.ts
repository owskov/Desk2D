import { describe, expect, it } from 'vitest';
import type { CapturedSourceFile } from './diagnostics';
import {
  describeFeedbackDrawingAttachments,
  describeFeedbackFailedOpen,
  enforceCapturedSourceBudget,
  feedbackDiagnosticsSourceFile,
  feedbackCurrentDrawingFileName,
  feedbackFileExtension,
  mightBeCapturedSourceFile,
  sameCapturedBytes,
} from './feedbackAttachments';
import { formatUi, UI_TRANSLATIONS } from './i18n';
import { createBlankDocument } from './types';
import { buildFeedbackZipBundle } from '@export/index';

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
    expect(v.currentFileName).toBe('drawing-Drawing1.f2d');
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
    expect(v.currentFileName).toBe('drawing-plate_12_x_40.f2d');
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
    // The English diagnostics reason is not shown in the UI; a localized generic line is (council R2).
    expect(v.originalHint).toBe('Cannot be attached here.');
  });

  it('falls back to a generic word when the original has no extension', () => {
    const v = describeFeedbackDrawingAttachments({ docName: '', entityCount: 0, sourceFile: dwg({ name: 'plan' }) });
    expect(v.currentFileName).toBe('drawing-drawing.f2d');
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

describe('duplicate guard: name+size pre-filter, bytes decide (council R1)', () => {
  it('pre-filters by name (case-insensitive) and size, only when bytes were kept', () => {
    expect(mightBeCapturedSourceFile({ name: 'PLATE 12 X 40.DWG', size: 94_208 }, dwg())).toBe(true);
    expect(mightBeCapturedSourceFile({ name: 'other.dwg', size: 94_208 }, dwg())).toBe(false);
    expect(mightBeCapturedSourceFile({ name: 'plate 12 x 40.dwg', size: 1 }, dwg())).toBe(false);
    expect(mightBeCapturedSourceFile({ name: 'plate 12 x 40.dwg', size: 94_208 }, dwg({ bytes: null }))).toBe(false);
    expect(mightBeCapturedSourceFile({ name: 'plate 12 x 40.dwg', size: 94_208 }, null)).toBe(false);
  });

  it('treats a same-name, same-size file with DIFFERENT bytes as a different file', () => {
    const captured = dwg({ size: 3, bytes: new Uint8Array([1, 2, 3]) });
    expect(mightBeCapturedSourceFile({ name: captured.name, size: 3 }, captured)).toBe(true);
    expect(sameCapturedBytes(new Uint8Array([1, 2, 4]), captured)).toBe(false);
    expect(sameCapturedBytes(new Uint8Array([1, 2]), captured)).toBe(false);
  });

  it('confirms an identical file byte-for-byte', () => {
    expect(sameCapturedBytes(new Uint8Array([1, 2, 3]), dwg())).toBe(true);
    expect(sameCapturedBytes(new Uint8Array([1, 2, 3]), dwg({ bytes: null }))).toBe(false);
  });
});

describe('original file states (council R1)', () => {
  it('labels a split part as split FROM the original, not "2 versions of the same drawing"', () => {
    const v = describeFeedbackDrawingAttachments({ docName: 'part-1', entityCount: 4, sourceFile: dwg({ relation: 'split-from' }) });
    expect(v.mode).toBe('split-from');
    expect(v.heading).not.toMatch(/2 versions/);
    expect(v.heading).toMatch(/split from the file you opened/);
    expect(v.originalLabel).toBe('The original file this part was split from (unchanged DWG)');
    expect(v.currentLabel).toBe('This part as it looks in Desk2D now');
  });

  it('gives an opened .f2d a distinct original label', () => {
    const v = describeFeedbackDrawingAttachments({ docName: 'Plan', entityCount: 2, sourceFile: dwg({ name: 'Plan.f2d' }) });
    expect(v.originalLabel).toBe('The saved file you opened (as it was before your edits)');
    expect(v.originalLabel).not.toBe(v.currentLabel);
  });

  it('explains a too-large original in the UI language and points to manual attach', () => {
    const big = dwg({ size: 13 * 1024 * 1024, bytes: null, unavailableReason: 'too-large', truncatedReason: 'English reason' });
    const en = describeFeedbackDrawingAttachments({ docName: 'x', entityCount: 1, sourceFile: big });
    expect(en.originalAvailable).toBe(false);
    expect(en.originalHint).toMatch(/Too large to keep automatically \(13\.00 MB\).*Attach another file/);
    expect(en.extraHint).toMatch(/original file you opened/);
    expect(en.extraHint).not.toMatch(/For other files only/);
    const da = describeFeedbackDrawingAttachments({ docName: 'x', entityCount: 1, sourceFile: big, lang: 'da' });
    expect(da.originalHint).toMatch(/For stor til at blive gemt automatisk/);
    expect(da.extraHint).toMatch(/den originale fil, du åbnede/);
  });

  it('never points to manual attach above the upload limit, and never shows English reasons in DA (council R2)', () => {
    const huge = dwg({ size: 20 * 1024 * 1024, bytes: null, unavailableReason: 'too-large' });
    const v = describeFeedbackDrawingAttachments({ docName: 'x', entityCount: 1, sourceFile: huge });
    expect(v.originalHint).toBe('Too large to send with a report (20.00 MB; max 14.00 MB).');
    expect(v.extraHint).toMatch(/any other file/);
    const unknown = dwg({ bytes: null, truncatedReason: 'Some English reason' });
    expect(describeFeedbackDrawingAttachments({ docName: 'x', entityCount: 1, sourceFile: unknown, lang: 'da' }).originalHint).toBe(
      'Kan ikke vedhæftes her.',
    );
  });

  it('uses a neutral extra-file hint when there is no original', () => {
    const v = describeFeedbackDrawingAttachments({ docName: 'x', entityCount: 1, sourceFile: null });
    expect(v.extraHint).toMatch(/original DWG\/DXF file/);
    expect(v.extraHint).not.toMatch(/For other files only/);
  });

  it('keeps "other files only" when the original can be attached', () => {
    const v = describeFeedbackDrawingAttachments({ docName: 'x', entityCount: 1, sourceFile: dwg() });
    expect(v.extraHint).toMatch(/For other files only — the drawing you have open can be attached/);
  });

  it('describes the file that failed to open as its own option', () => {
    expect(describeFeedbackFailedOpen(null)).toBeNull();
    const v = describeFeedbackFailedOpen(dwg({ name: 'broken.dwg' }), 'da');
    expect(v).toEqual({
      fileName: 'broken.dwg',
      label: 'Filen, der ikke kunne åbnes',
      hint: 'Anbefales — så kan vi genskabe importfejlen.',
      available: true,
    });
  });
});

describe('enforceCapturedSourceBudget (council R1: memory grows with tabs)', () => {
  const tab = (bytes: Uint8Array | null, capturedAt: string) => ({
    openedSourceFile: dwg({ bytes, size: bytes?.length ?? 0, capturedAt }),
  });

  it('returns the same array when under budget', () => {
    const tabs = [tab(new Uint8Array(10), 'a'), tab(new Uint8Array(10), 'b')];
    expect(enforceCapturedSourceBudget(tabs, 1, 100)).toBe(tabs);
  });

  it('releases the oldest captures first and never the kept tab', () => {
    const tabs = [tab(new Uint8Array(40), '2026-01-01'), tab(new Uint8Array(40), '2026-01-02'), tab(new Uint8Array(40), '2026-01-03')];
    const out = enforceCapturedSourceBudget(tabs, 0, 90);
    expect(out[0].openedSourceFile?.bytes).not.toBeNull(); // kept (active) even though oldest
    expect(out[1].openedSourceFile?.bytes).toBeNull();
    expect(out[1].openedSourceFile?.unavailableReason).toBe('memory-budget');
    expect(out[2].openedSourceFile?.bytes).not.toBeNull();
  });

  it('counts a buffer shared by split parts once and releases it from every tab', () => {
    const shared = new Uint8Array(50);
    const tabs = [tab(shared, '2026-01-01'), tab(shared, '2026-01-01'), tab(new Uint8Array(50), '2026-01-02')];
    expect(enforceCapturedSourceBudget(tabs, 2, 100)).toBe(tabs);
    const out = enforceCapturedSourceBudget(tabs, 2, 60);
    expect(out[0].openedSourceFile?.bytes).toBeNull();
    expect(out[1].openedSourceFile?.bytes).toBeNull();
    expect(out[2].openedSourceFile?.bytes).toBe(tabs[2].openedSourceFile?.bytes);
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

  it('diagnostics describe the failed-open file globally, but the active tab\'s original from inside a tool', () => {
    const tab = dwg({ name: 'tab.dwg' });
    const failed = dwg({ name: 'broken.dxf', mimeType: 'application/dxf' });
    expect(feedbackDiagnosticsSourceFile({ fromTool: false, sourceFile: tab, failedOpenFile: failed })).toBe(failed);
    expect(feedbackDiagnosticsSourceFile({ fromTool: false, sourceFile: tab, failedOpenFile: null })).toBe(tab);
    expect(feedbackDiagnosticsSourceFile({ fromTool: true, sourceFile: tab, failedOpenFile: failed })).toBe(tab);
    expect(feedbackDiagnosticsSourceFile({ fromTool: true, sourceFile: null, failedOpenFile: failed })).toBeNull();
    expect(feedbackDiagnosticsSourceFile({ fromTool: false, sourceFile: undefined, failedOpenFile: undefined })).toBeNull();
  });

  it('formatUi fills placeholders and keeps unknown ones', () => {
    expect(formatUi('max {max} files, {other}', { max: 4 })).toBe('max 4 files, {other}');
    expect(formatUi('{constructor} {toString}', {})).toBe('{constructor} {toString}');
  });
});

// bank-f-039: "Review error report…" on the sample tab "Studio_FloorPlan.dwg" offered "(Studio_FloorPlan.f2d)", a
// name that is neither the tab's file nor what the report really attaches (a fresh Desk2D .f2d copy).
describe('current drawing option names the file that is really attached (bank-f-039)', () => {
  const meta = {
    kind: 'bug' as const,
    category: 'dwg-dxf-import' as const,
    title: 't',
    description: 'd',
    source: 'in-app' as const,
    includeDiagnostics: false,
    attachedFiles: [],
    createdAt: '2026-12-23T00:00:00.000Z',
  };
  const attachedName = (docName: string) =>
    buildFeedbackZipBundle({ meta, diagnostics: null, currentDoc: { ...createBlankDocument('x', 'mm'), name: docName } }).includedFiles
      .map((f) => f.name)
      .find((n) => n.endsWith('.f2d'));

  it.each(['Studio_FloorPlan', 'plate 12 x 40', 'Plan.dwg', ''])('shows the bundle file name for %j', (docName) => {
    const v = describeFeedbackDrawingAttachments({ docName, entityCount: 3, sourceFile: null });
    expect(v.currentFileName).toBe(feedbackCurrentDrawingFileName(docName));
  });

  it('matches the name buildFeedbackZipBundle writes into the report', () => {
    expect(feedbackCurrentDrawingFileName('Studio_FloorPlan')).toBe('drawing-Studio_FloorPlan.f2d');
    expect(attachedName('Studio_FloorPlan')).toBe('drawing-Studio_FloorPlan.f2d');
    expect(attachedName('plate 12 x 40')).toBe(feedbackCurrentDrawingFileName('plate 12 x 40'));
  });

  it('says it is a Desk2D .f2d copy, not the tab\'s own file (sample tab Studio_FloorPlan.dwg)', () => {
    const v = describeFeedbackDrawingAttachments({
      docName: 'Studio_FloorPlan',
      entityCount: 40,
      sourceFile: null,
      tabFileName: 'Studio_FloorPlan.dwg',
    });
    expect(v.currentFileName).toBe('drawing-Studio_FloorPlan.f2d');
    expect(v.currentFileName).not.toBe('Studio_FloorPlan.f2d');
    expect(v.currentNote).toBe('A new Desk2D file (.f2d) made from what you see — not your “Studio_FloorPlan.dwg” file.');
    const da = describeFeedbackDrawingAttachments({
      docName: 'Studio_FloorPlan',
      entityCount: 40,
      sourceFile: null,
      tabFileName: 'Studio_FloorPlan.dwg',
      lang: 'da',
    });
    expect(da.currentNote).toBe('En ny Desk2D-fil (.f2d) lavet ud fra det, du ser — ikke din fil “Studio_FloorPlan.dwg”.');
  });

  it('adds no note without a tab file name, and the two-versions view keeps its original-file row instead', () => {
    expect(describeFeedbackDrawingAttachments({ docName: 'x', entityCount: 1, sourceFile: null }).currentNote).toBeNull();
    const two = describeFeedbackDrawingAttachments({ docName: 'plate 12 x 40', entityCount: 1, sourceFile: dwg(), tabFileName: 'plate 12 x 40.dwg' });
    expect(two.currentNote).toBeNull();
    expect(two.currentFileName).toBe('drawing-plate_12_x_40.f2d');
  });
});
