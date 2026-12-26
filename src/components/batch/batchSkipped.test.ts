import { beforeAll, describe, expect, it } from 'vitest';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from '@core/i18n';
import { collectUnsaveableIncludedItems, createBatchItem, type BatchItem } from '../../libs/batch/batchModel';
import { BATCH_SAVE_TEXT, batchText, skippedBeforeSaveText } from './batchStudioText';
import { engraveBlockReasonText } from '../../libs/cam/engraveStudioText';

const OTHER = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
beforeAll(() => Promise.all(OTHER.map((l) => loadAppLanguage(l))));

function makeItem(name: string, patch: Partial<BatchItem<{ fits: boolean }>>): BatchItem<{ fits: boolean }> {
  return {
    ...createBatchItem<{ fits: boolean }>({ kind: 'file', file: Object.assign(new Blob(['']), { name }) }),
    status: 'ready',
    result: { fits: true },
    ...patch,
  };
}

describe('Batch skipped files before and after Save (B1)', () => {
  it('collects ticked items skipped by saveBlocker, error or !canSave and ignores unticked or pending items', () => {
    const items = [
      makeItem('ok.dxf', { status: 'ready', result: { fits: true }, include: true }),
      makeItem('wash_12.dxf', { status: 'warning', result: { fits: false }, include: true }),
      makeItem('broken.dxf', { status: 'error', result: undefined, error: 'Invalid DXF', include: true }),
      makeItem('empty_out.dxf', { status: 'ready', result: { fits: true }, include: true }),
      makeItem('unticked_small.dxf', { status: 'warning', result: { fits: false }, include: false }),
      makeItem('still_working.dxf', { status: 'processing', result: undefined, include: true }),
    ];

    const skipped = collectUnsaveableIncludedItems(items, {
      saveBlocker: (it) => (it.result && !it.result.fits ? 'text does not fit — move or shorten it' : null),
      canSave: (it) => it.fileName !== 'empty_out.dxf',
      noOutputReason: 'no output to save',
    });

    expect(skipped.map((s) => [s.fileName, s.reason])).toEqual([
      ['wash_12.dxf', 'text does not fit — move or shorten it'],
      ['broken.dxf', 'Invalid DXF'],
      ['empty_out.dxf', 'no output to save'],
    ]);
  });

  it('formats before-save skipped summary for 1, 2, and >3 files in all 13 languages', () => {
    const one = [{ fileName: 'WASH-12.dxf', reason: 'text does not fit — move or shorten it' }];
    const two = [
      ...one,
      { fileName: 'TINY-2.dxf', reason: 'no text' },
    ];
    const four = [
      ...two,
      { fileName: 'C.dxf', reason: 'no output to save' },
      { fileName: 'D.dxf', reason: 'Invalid DXF' },
    ];

    expect(skippedBeforeSaveText([{ fileName: 'plate.dwg', reason: 'Unreadable. Save again.' }], 'en'))
      .toContain('plate.dwg (Unreadable. Save again).');
    expect(skippedBeforeSaveText(one, 'en')).toBe(
      '1 ticked file will not be saved: WASH-12.dxf (text does not fit — move or shorten it).',
    );
    expect(skippedBeforeSaveText(one, 'da')).toContain('1 afkrydset fil kommer ikke med ved gem');
    expect(skippedBeforeSaveText(four, 'en')).toContain('(+1 more)');

    for (const lang of OTHER) {
      const s1 = skippedBeforeSaveText(one, lang);
      const s2 = skippedBeforeSaveText(two, lang);
      const s4 = skippedBeforeSaveText(four, lang);
      expect(s1, lang).not.toBe(skippedBeforeSaveText(one, 'en'));
      expect(s1, lang).toContain('WASH-12.dxf');
      expect(s2, lang).toContain('TINY-2.dxf');
      expect(s4, lang).toContain('1');
      expect(batchText(BATCH_SAVE_TEXT.noOutput, lang), lang).not.toBe(BATCH_SAVE_TEXT.noOutput);
      expect(batchText(BATCH_SAVE_TEXT.showFirstSkipped, lang), lang).not.toBe(BATCH_SAVE_TEXT.showFirstSkipped);
    }
  });

  it('translates Engrave block reasons in all 13 languages while keeping English exact', () => {
    expect(engraveBlockReasonText('does-not-fit', 'en')).toBe('text does not fit — move or shorten it');
    expect(engraveBlockReasonText('does-not-fit', 'da')).toContain('kan ikke være der');
    for (const lang of OTHER) {
      expect(engraveBlockReasonText('does-not-fit', lang), lang).not.toBe('text does not fit — move or shorten it');
      expect(engraveBlockReasonText('no-contour', lang), lang).not.toBe('no closed contour — place it manually');
      expect(engraveBlockReasonText('layer-conflict', lang, { layer: 'ENGRAVE' }), lang).toContain('ENGRAVE');
    }
  });
});
