import { expect, it } from 'vitest';
import { createBlankDocument, describeBlockContents } from '@core/index';
import { commandHistoryLine, commandPrompt, danishHistoryLine } from '@core/commandDisplay';
import { copyWarning, interruptedSave, paletteNote, paletteNotice, saveDetail } from './saveNotice';
import { serializeDrawingDwg } from './drawingDwg';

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

it('names the layers and objects whose colors change in the DWG palette', () => {
  const blank = createBlankDocument('Plate');
  const exact = { ...blank, layers: blank.layers.map(l => ({ ...l, color: '#ffffff' })) };
  expect(serializeDrawingDwg(exact).notices).toEqual([]);
  const one = { ...exact, layers: exact.layers.map((l, i) => (i === 1 ? { ...l, color: '#123457' } : l)) };
  const note = serializeDrawingDwg(one).notices[0];
  expect(note).toBe(paletteNote([one.layers[1].name], 0));
  const single = { fileName: 'Plate.dwg', notices: [note], pendingBlock: false };
  expect(copyWarning([single], 'da')).toContain('bruger en farvepalet. Farven tilpasses for laget "' + one.layers[1].name + '".');
  expect(copyWarning([single], 'en')).toContain('uses a palette. Colors are adjusted for layer "' + one.layers[1].name + '".');
  expect(copyWarning([single], 'da')).not.toContain('kommandologgen');
  const many = paletteNote(['A', 'B "x"; 2 objects', 'C', 'D'], 1);
  expect(copyWarning([{ ...single, notices: [many] }], 'da'))
    .toContain('Farven tilpasses for lagene "A", "B "x"; 2 objects", "C" og 1 andet samt 1 objekt.');
  expect(copyWarning([{ ...single, notices: [paletteNote([], 2)] }], 'en')).toContain('Colors are adjusted for 2 objects.');
  expect(saveDetail(paletteNote(['A', 'B'], 0), 'da')).toBe('DWG-farvepalet · Farven tilpasses for lagene "A" og "B".');
  expect(saveDetail(paletteNote(['A'], 3), 'en')).toBe('DWG palette · Colors are adjusted for layer "A", plus 3 objects.');
  expect(copyWarning([single, { ...single, fileName: 'B.dwg' }], 'da')).toContain('DWG-filerne bruger en farvepalet. Lag og objekter kan skifte farve.');
});

it('localizes block and drawing history without translating user names', () => {
  expect(danishHistoryLine('INSERT: Placed block "Copy" at (-12, 4.5).')).toBe('INSERT · Blokken "Copy" placeret ved (-12, 4.5).');
  expect(danishHistoryLine('DUPLICATETAB: Duplicated "A" to "A (Kopi).dwg".')).toBe('Kopi af "A" oprettet som "A (Kopi).dwg".');
  expect(danishHistoryLine('BCLOSE: Not currently in Block Editor.')).toContain('Ingen blok');
  expect(danishHistoryLine('Error opening "Plate.dwg": AC1024 (Type FEEDBACK or click ⚑ Feedback to report with diagnostics.)'))
    .toContain('Kunne ikke åbne "Plate.dwg": AC1024 (Skriv FEEDBACK');
});

it('keeps placement parameters, block names and file diagnostics intact in the Danish log', () => {
  const prompt = 'PLACEBLOCK "Done" (2 placed · scale -1×1, rot 90°) — Click to place · R rotate 90° · F flip · Esc/Enter done:';
  expect(commandPrompt({ prompt }, 'da')).toContain('"Done" (2 placeret · skala -1×1, vinkel 90°)');
  expect(commandPrompt({ prompt }, 'en')).toBe(prompt);
  const placed = 'PLACEBLOCK: Placed "Done" H1 at (-1.20, 40.00), rot 90°, scale -1×1.';
  expect(commandHistoryLine(placed, 'en')).toBe(placed);
  expect(danishHistoryLine(placed)).toBe('PLACEBLOCK · "Done" H1 placeret ved (-1.20, 40.00) med vinkel 90° og skala -1×1.');
  expect(danishHistoryLine('PLACEBLOCK: Click on the canvas to place "Copy" (R rotate 90° · F flip · Esc/Enter done).')).toContain('placere "Copy"');
  expect(danishHistoryLine('PLACEBLOCK: Done (1 placed).')).toContain('Afsluttet (1 placeret)');
  expect(danishHistoryLine('COPY: Placed 1 copied object(s).')).toContain('1 kopieret objekt placeret');
  expect(danishHistoryLine('COPY: Placed 2 copied object(s).')).toContain('2 kopierede objekter placeret');
  expect(danishHistoryLine('ETRANSMIT: Opened Package & Export (eTransmit ZIP).')).toContain('Pak og eksportér åbnet');
  for (const line of ['DWGOUTMODERN: Opened Package & Export (DWG + DXF exchange).', 'TEMPLATE: Opened Package & Export (drawing template).',
    'SAVEGIT: Opened Package & Export (stable .f2d for version control).']) {
    expect(danishHistoryLine(line)).toMatch(/^[A-Z]+ · Pak og eksportér åbnet \(/);
    expect(danishHistoryLine(line)).not.toMatch(/Opened|exchange|template|version control/);
  }
  expect(danishHistoryLine('Exported ASCII DXF "Plate.dxf" (4 entities, 7 layers).')).toBe('DXF eksporteret: "Plate.dxf" (4 objekter, 7 lag).');
  expect(danishHistoryLine('Exported ASCII DXF "A.dxf" (1 entities, 1 layers).')).toBe('DXF eksporteret: "A.dxf" (1 objekt, 1 lag).');
  expect(danishHistoryLine('Properties Inspector opened.')).toBe('Egenskaber åbnet.');
  expect(danishHistoryLine('Layer Properties Manager opened.')).toBe('Lagstyring åbnet.');
  expect(danishHistoryLine('Exported Vector SVG "Plate.svg".')).toBe('SVG eksporteret: "Plate.svg".');
  expect(danishHistoryLine('Exported viewport snapshot "Plate.png".')).toBe('Billede af visningen eksporteret: "Plate.png".');
  expect(danishHistoryLine('Exported "Exported (1).zip".')).toBe('Eksporteret: "Exported (1).zip".');
  expect(danishHistoryLine('DUPLICATETAB: The copy excludes the unsaved edit of block "Copy". Save the block (BSAVE), then duplicate again.'))
    .toBe('Kopien er uden den ugemte ændring af blokken "Copy". Gem blokken (BSAVE), og kopiér igen.');
  const error = 'Error opening "Copy.dwg": Failed to decode DWG: unrecognized DWG signature ("NOT_A_").';
  expect(commandHistoryLine(error, 'en')).toBe(error);
  expect(danishHistoryLine(error)).toBe('Kunne ikke åbne "Copy.dwg": Ukendt DWG-signatur ("NOT_A_"). Kontrollér filtypen.');
  expect(danishHistoryLine('> COPY: Placed 1 copied object(s).')).toBe('> COPY: Placed 1 copied object(s).');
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
