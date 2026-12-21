import { expect, it } from 'vitest';
import { createBlankDocument, describeBlockContents } from '@core/index';
import { danishHistoryLine } from '@core/commandDisplay';
import { copyWarning, interruptedSave, paletteNotice, saveDetail } from './saveNotice';

const plate = { fileName: 'Plate.dwg', notices: [paletteNotice], pendingBlock: false };
const project = { fileName: 'Notes.f2d', notices: [], pendingBlock: false };

it.each(['da', 'en'] as const)('reports only actual save limitations in %s', lang => {
  expect(copyWarning([project], lang)).toBe('');
  const color = copyWarning([plate], lang);
  expect(color).toMatch(/palette|farvepalet/);
  expect(color).not.toMatch(/blok|block|BSAVE|BEDIT/i);
  const pending = copyWarning([{ ...project, pendingBlock: true }], lang);
  expect(pending).toContain('BSAVE');
  expect(pending).not.toMatch(/palette|farvepalet|DWG/);
  const both = copyWarning([{ ...plate, pendingBlock: true }], lang);
  expect(both).toMatch(/palette|farvepalet/);
  expect(both).toContain('BSAVE');
  expect(copyWarning([project], lang, { snapshot: true })).toMatch(/tidligere|earlier/);
  expect(interruptedSave(lang, true)).toContain(lang === 'da' ? 'Eksport → Gem .f2d' : 'Output → Save .f2d');
  expect(interruptedSave(lang, true)).toContain('DWG');
  expect(interruptedSave(lang, false)).not.toMatch(/Output|Eksport|DWG/);
});

it('localizes block and drawing history without translating user names', () => {
  expect(danishHistoryLine('INSERT: Placed block "Copy" at (-12, 4.5).')).toBe('INSERT · Blokken "Copy" placeret ved (-12, 4.5).');
  expect(danishHistoryLine('DUPLICATETAB: Duplicated "A" to "A (Kopi).dwg".')).toBe('Kopi af "A" oprettet som "A (Kopi).dwg".');
  expect(danishHistoryLine('BCLOSE: Not currently in Block Editor.')).toContain('Ingen blok');
  expect(danishHistoryLine('Error opening "Plate.dwg": AC1024 (Type FEEDBACK or click ⚑ Feedback to report with diagnostics.)'))
    .toContain('Kunne ikke åbne "Plate.dwg": AC1024 (Skriv FEEDBACK');
});

it('identifies the affected file in a mixed archive without implying a verified write', () => {
  const text = copyWarning([plate, project], 'da', { zip: true, closing: true });
  expect(text).toContain('ZIP · Plate.dwg, Notes.f2d');
  expect(text).toContain('Plate.dwg bruger en farvepalet');
  expect(text).toContain('stadig åbne');
  expect(text).not.toMatch(/BSAVE|tabsfri|intet datatab/i);
});

it('explains omitted properties without inventing block edits or color conversion', () => {
  const note = 'Custom properties omitted';
  expect(saveDetail(note, 'da')).toContain('egenskaber');
  expect(saveDetail(note, 'en')).toBe(note);
  const text = copyWarning([{ ...plate, notices: [note] }], 'da');
  expect(text).toContain('kommandologgen');
  expect(text).not.toMatch(/blok|farvepalet/);
});

it('keeps filenames intact while translating drawing history', () => {
  expect(danishHistoryLine('Download started for “Save.f2d”.')).toBe('Overførsel startet for “Save.f2d”.');
  expect(danishHistoryLine('SAVEAS cancelled ("Plate.dwg").')).toBe('Gemning afbrudt ("Plate.dwg").');
  expect(danishHistoryLine('Decoding binary DWG "Plate.dwg"...')).toBe('Indlæser binær DWG "Plate.dwg"...');
  expect(danishHistoryLine('SAVEALL: Download started for test.zip')).toBe('Gem alle · Overførsel startet for test.zip');
});

it('localizes block counts without changing a file or block name', () => {
  const block = { name: '2 blocks', basePoint: { x: 0, y: 0 }, entities: createBlankDocument().entities };
  expect(describeBlockContents(block, 'da')).toBe('0 objekter');
  expect(describeBlockContents(block)).toBe('0 objects');
  expect(danishHistoryLine('BLOCK "2 blocks" defined (1 entities).')).toBe('BLOCK · Blokken "2 blocks" oprettet med 1 objekt.');
  expect(danishHistoryLine('Opened "1 blocks.dwg" (1 entities, 7 layers) [AC1015, 1 blocks].'))
    .toBe('Åbnede "1 blocks.dwg" (1 objekt, 7 lag i filen) [AC1015, 1 blok].');
  expect(danishHistoryLine('Opened "A.dwg" (2 entities, 7 layers) [AC1015, 2 blocks].')).toContain('[AC1015, 2 blokke]');
});
