import { expect, it } from 'vitest';
import { CAD_SWATCH_PALETTE, createBlankDocument, describeBlockContents } from '@core/index';
import daUi from '../../locales/ui/da.json';
import enUi from '../../locales/ui/en.json';
import deUi from '../../locales/ui/de.json';
import esUi from '../../locales/ui/es.json';
import frUi from '../../locales/ui/fr.json';
import itUi from '../../locales/ui/it.json';
import nlUi from '../../locales/ui/nl.json';
import noUi from '../../locales/ui/no.json';
import plUi from '../../locales/ui/pl.json';
import ptUi from '../../locales/ui/pt.json';
import svUi from '../../locales/ui/sv.json';
import trUi from '../../locales/ui/tr.json';
import zhUi from '../../locales/ui/zh.json';
import { commandHistoryLine, commandPrompt, danishHistoryLine } from '@core/commandDisplay';
import { copyWarning, interruptedSave, paletteNote, paletteNotice, saveDetail, standardPaletteNotice } from './saveNotice';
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
  expect(serializeDrawingDwg(exact)).toMatchObject({ notices: [], info: [] });
  const name = exact.layers[1].name;
  const one = { ...exact, layers: exact.layers.map((l, i) => (i === 1 ? { ...l, color: '#123457' } : l)) };
  // A standard layer whose color the user changed is the user's own: named on screen with its colors, though empty.
  const quiet = serializeDrawingDwg(one).notices[0];
  expect(quiet).toMatch(/^TrueColor mapped to indexed colors \(empty layer ".+" #123457 → ACI \d+\)$/);
  const empty = { fileName: 'Plate.dwg', notices: [quiet], pendingBlock: false };
  expect(copyWarning([empty], 'da')).toMatch(new RegExp('^Plate\\.dwg bruger en farvepalet\\. DWG har kun 256 faste farver, så tomme lag får den nærmeste farve: "'
    + name + '" \\(#123457 → ACI \\d+\\)\\. Gem også som \\.f2d'));
  expect(copyWarning([empty], 'en')).toMatch(new RegExp('^Plate\\.dwg uses a palette\\. DWG has only 256 fixed colors, so empty layers get the nearest color: "'
    + name + '" \\(#123457 → ACI \\d+\\)\\.'));
  expect(saveDetail(quiet, 'da')).toMatch(/^DWG-farvepalet · DWG har kun 256 faste farver, så tomme lag får den nærmeste farve: /);
  // A line on the layer makes the change visible: the layer is named with its color before and after.
  const line = { id: 'l1', type: 'line', layer: name, color: 'BYLAYER', p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } } as never;
  const drawn = serializeDrawingDwg({ ...one, entities: [line] }).notices[0];
  expect(drawn).toMatch(/^TrueColor mapped to indexed colors \(layer ".+" #123457 → ACI \d+\)$/);
  const single = { fileName: 'Plate.dwg', notices: [drawn], pendingBlock: false };
  expect(copyWarning([single], 'da')).toMatch(new RegExp('bruger en farvepalet\\. DWG har kun 256 faste farver, så den nærmeste farve bruges for laget "' + name + '" \\(#123457 → '));
  expect(copyWarning([single], 'en')).toContain('uses a palette. DWG has only 256 fixed colors, so the nearest color is used for layer "' + name + '" (#123457 → ');
  expect(copyWarning([single], 'da')).not.toContain('kommandologgen');
  const blue = (n: string) => ({ name: n, from: '#58a6ff', to: 4 });
  const many = paletteNote([blue('A'), blue('B "x"; 2 objects'), blue('C'), blue('D'), blue('G')], 1, [blue('E'), { name: 'F', from: '#123457', to: 160 }]);
  // On screen: three layers, then the rest are counted with a pointer to the command history.
  expect(copyWarning([{ ...single, notices: [many] }], 'da')).toContain('den nærmeste farve bruges for lagene "A" (#58a6ff → cyan (ACI 4)), '
    + '"B "x"; 2 objects" (#58a6ff → cyan (ACI 4)), "C" (#58a6ff → cyan (ACI 4)) og 2 andre (se kommandologgen) og 1 objekt. '
    + 'Tomme lag får også den nærmeste farve: "E" (#58a6ff → cyan (ACI 4)) og "F" (#123457 → ACI 160).');
  // In the command history: every layer with its colors, nothing abbreviated.
  expect(saveDetail(many, 'en')).toBe('DWG palette · DWG has only 256 fixed colors, so the nearest color is used for layers "A" (#58a6ff → cyan (ACI 4)), '
    + '"B "x"; 2 objects" (#58a6ff → cyan (ACI 4)), "C" (#58a6ff → cyan (ACI 4)), "D" (#58a6ff → cyan (ACI 4)), and "G" (#58a6ff → cyan (ACI 4)) and 1 object. '
    + 'Empty layers also get the nearest color: "E" (#58a6ff → cyan (ACI 4)) and "F" (#123457 → ACI 160).');
  expect(saveDetail(many, 'da')).not.toMatch(/andre|andet/);
  // The copy of the notice in the command history follows the full detail line: it never repeats or abbreviates the list.
  expect(copyWarning([{ ...single, notices: [many] }], 'da', { log: true })).toBe('Gem også som .f2d for at bevare Desk2D-data.');
  expect(copyWarning([{ ...single, notices: [many] }], 'en', { log: true })).toBe('Also save as .f2d to retain Desk2D data.');
  expect(copyWarning([single, { ...single, fileName: 'B.dwg' }], 'da', { log: true, zip: true })).toBe('ZIP · Plate.dwg, B.dwg. Gem også som .f2d for at bevare Desk2D-data.');
  expect(copyWarning([{ ...single, notices: [many], pendingBlock: true }], 'en', { log: true })).toBe('Pending block edits are excluded. Save the block (BSAVE), then save the drawing again. Also save as .f2d to retain Desk2D data.');
  // Four layers fit on screen without abbreviation.
  expect(copyWarning([{ ...single, notices: [paletteNote([blue('A'), blue('B'), blue('C'), blue('D')], 0)] }], 'da'))
    .toContain('lagene "A" (#58a6ff → cyan (ACI 4)), "B" (#58a6ff → cyan (ACI 4)), "C" (#58a6ff → cyan (ACI 4)) og "D" (#58a6ff → cyan (ACI 4)).');
  expect(copyWarning([{ ...single, notices: [paletteNote([], 2)] }], 'en')).toContain('the nearest color is used for 2 objects.');
  expect(saveDetail(paletteNote([{ name: 'A', from: '#123457', to: 160 }, blue('B')], 0), 'da'))
    .toBe('DWG-farvepalet · DWG har kun 256 faste farver, så den nærmeste farve bruges for lagene "A" (#123457 → ACI 160) og "B" (#58a6ff → cyan (ACI 4)).');
  expect(saveDetail(paletteNote([blue('A')], 3), 'en'))
    .toBe('DWG palette · DWG has only 256 fixed colors, so the nearest color is used for layer "A" (#58a6ff → cyan (ACI 4)) and 3 objects.');
  expect(saveDetail(paletteNotice + ' (garbled)', 'en')).toBe(paletteNotice + ' (garbled)');
  expect(saveDetail(standardPaletteNotice + ' (garbled)', 'en')).toBe(standardPaletteNotice + ' (garbled)');
  expect(copyWarning([single, { ...single, fileName: 'B.dwg' }], 'da')).toContain('DWG-filerne bruger en farvepalet. Lag og objekter kan skifte farve.');
});

it('only logs empty standard layers that keep their default color', () => {
  const blank = createBlankDocument('Plate');
  const standard = blank.layers.filter(l => l.name !== '0');
  // A blank drawing: nothing the user made changes color, so the save is not lossy and nothing pops up.
  const result = serializeDrawingDwg(blank);
  expect(result.notices).toEqual([]);
  expect(result.info).toHaveLength(1);
  const note = result.info[0];
  expect(note.startsWith(standardPaletteNotice + ' (')).toBe(true);
  expect(copyWarning([{ fileName: 'Plate.dwg', notices: result.notices, pendingBlock: false }], 'da')).toBe('');
  // The command history still names every changed standard layer with its colors, nothing abbreviated.
  const da = saveDetail(note, 'da');
  expect(da).toMatch(/^DWG-farvepalet · DWG har kun 256 faste farver, så tomme standardlag får den nærmeste farve: /);
  expect(da).not.toMatch(/andre|andet/);
  for (const l of standard) expect(da).toContain('"' + l.name + '" (' + l.color + ' → ');
  expect(da).toContain('"DIMENSIONS" (#38bdf8 → cyan (ACI 4))');
  expect(saveDetail(note, 'en')).toMatch(/^DWG palette · DWG has only 256 fixed colors, so empty standard layers get the nearest color: "DIMENSIONS" \(#38bdf8 → cyan \(ACI 4\)\), /);
  // Drawing on a standard layer makes it the user's: named on screen. The other standard layers stay log-only.
  const line = { id: 'l1', type: 'line', layer: 'DIMENSIONS', color: 'BYLAYER', p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } } as never;
  const drawn = serializeDrawingDwg({ ...blank, entities: [line] });
  expect(drawn.notices).toEqual([paletteNote([{ name: 'DIMENSIONS', from: '#38bdf8', to: 4 }], 0)]);
  expect(drawn.info[0]).not.toContain('"DIMENSIONS"');
  expect(copyWarning([{ fileName: 'Plate.dwg', notices: drawn.notices, pendingBlock: false }], 'da'))
    .toContain('så den nærmeste farve bruges for laget "DIMENSIONS" (#38bdf8 → cyan (ACI 4)).');
  // A layer the user made, empty or not, is the user's own even if it is named like a standard layer elsewhere.
  const own = { ...blank, layers: [...blank.layers, { ...blank.layers[1], name: 'Skilte', color: '#38bdf8' }] };
  const mine = serializeDrawingDwg(own);
  expect(mine.notices).toEqual([paletteNote([], 0, [{ name: 'Skilte', from: '#38bdf8', to: 4 }])]);
  expect(copyWarning([{ fileName: 'Plate.dwg', notices: mine.notices, pendingBlock: false }], 'en'))
    .toContain('DWG has only 256 fixed colors, so empty layers get the nearest color: "Skilte" (#38bdf8 → cyan (ACI 4)).');
  // An object with its own color is the user's choice too.
  const red = { id: 'l2', type: 'line', layer: '0', color: '#123457', p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } } as never;
  expect(serializeDrawingDwg({ ...blank, entities: [red] }).notices).toEqual([paletteNote([], 1)]);
});

const otherUi: Record<string, Record<string, string>> = { de: deUi, es: esUi, fr: frUi, it: itUi, nl: nlUi, no: noUi, pl: plUi, pt: ptUi, sv: svUi, tr: trUi, zh: zhUi };
it.each(Object.keys(otherUi))('has the DWG palette keys in %s', lang => {
  const en = Object.keys(enUi).filter(k => k.startsWith('dwgPalette.'));
  expect(en).toHaveLength(20);
  for (const key of en) expect(otherUi[lang][key]?.trim(), key).toBeTruthy();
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
  // DXF lists the block count first and may name skipped objects.
  expect(danishHistoryLine('Opened "1 blocks.dxf" (4 entities, 7 layers) [1 blocks].')).toBe('Åbnede "1 blocks.dxf" (4 objekter, 7 lag i filen) [1 blok].');
  expect(danishHistoryLine('Opened "B.dxf" (4 entities, 7 layers) [3 blocks, 2 paper space, 1 skipped unsupported (MESH)].'))
    .toBe('Åbnede "B.dxf" (4 objekter, 7 lag i filen) [3 blokke, 2 i papirrum, 1 ikke-understøttet objekt sprunget over (MESH)].');
});

it('shows whole Danish labels for the export group and the color picker', () => {
  expect((daUi as Record<string, string>)['Package & Exchange']).toBe('Pak og udveksling');
  const names = CAD_SWATCH_PALETTE.map(sw => sw.nameDa);
  expect(new Set(names).size).toBe(names.length);
  expect(names).toEqual(expect.arrayContaining(['Hvid/standard', 'Rød', 'Gul', 'Grøn', 'Blå', 'Grå', 'Lysegrå']));
});
