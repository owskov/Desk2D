import { describe, expect, it } from 'vitest';
import { suggestGuideCommands } from './aliasOps';
import { resolveCommandName, resolveGuideCommand, searchCommands } from './commands';
import { commandHistoryLine, commandOptionLabel, commandPrompt, danishHistoryLine, drawingCounts, overkillScope, overkillSummary } from './commandDisplay';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES } from './i18n';

describe('command display during guided drafting', () => {
  it('identifies corrected lengths as suggestions', () => {
    expect(commandHistoryLine("Try again · @16',0", 'da')).toBe("Prøv igen · @16',0");
  });

  it('shows the same DIMSTYLE canvas instruction in the prompt and command history', async () => {
    const prompt = 'DIMSTYLE: Select the dimensions to restyle on the canvas (click, or W/C window), then press Enter:';
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      const shown = commandHistoryLine(prompt, lang);
      expect(shown, lang).toBe(commandPrompt({ name: 'DIMSTYLE', prompt }, lang));
      expect(shown === prompt, lang).toBe(lang === 'en');
      if (lang === 'da') expect(shown).toContain('Vælg de målsætninger, der skal have ny stil');
    }
  });

  it('keeps the projection options consistent with the separate ISOPROJECT and ISOLINK prompts', () => {
    expect(commandOptionLabel('Iso Top', 'ISOLINK', 'da')).toBe('Iso top');
    expect(commandOptionLabel('Iso Top', 'ISOPROJECT', 'da')).toBe('Iso ovenfra');
    expect(commandHistoryLine('ISOPROJECT (1 object): Choose projection (Enter = Iso Top):', 'da'))
      .toBe('ISOPROJECT (1 objekt): Vælg projektion (Enter = Iso ovenfra):');
    expect(commandHistoryLine('PURE2D: Flatten this drawing once (Enter) or also flatten future DXF/DWG imports?', 'da'))
      .toContain('fremtidige DXF/DWG-importer');
  });

  it('localizes a download start without claiming a completed save or changing the file name', () => {
    expect(danishHistoryLine('Download started for “Ark Ø 1.f2d”.')).toBe('Overførsel startet for “Ark Ø 1.f2d”.');
    expect(danishHistoryLine('> Download started for “test”')).toBe('> Download started for “test”');
  });

  it('keeps ARRAY commands and coordinates intact in Danish prompts and history', () => {
    const prompt = 'ARRAY (1 selected) Click more objects or press Enter to continue:';
    expect(commandPrompt({ prompt }, 'da')).toBe('ARRAY (1 valgt) Vælg flere eller tryk Enter.');
    expect(commandPrompt({ prompt }, 'en')).toBe(prompt);
    // Other commands use the shared selection prompt (beta31-greb-list), not the ARRAY wording.
    expect(commandPrompt({ prompt: prompt.replace('ARRAY', 'MOVE') }, 'da')).toBe('MOVE (1 valgt) Klik på flere objekter, eller tryk Enter for at fortsætte:');
    expect(danishHistoryLine('ARRAY: Polar center set to (-12.50, 0.00).')).toContain('Centrum for polært mønster sat til (-12.50, 0.00)');
    expect(danishHistoryLine('ARRAY (Polar): Created 7 associative copies (8 total items over 360°). Edit live with ARRAYEDIT (AE).'))
      .toContain('7 tilknyttede kopier (8 elementer over 360°). Redigér med ARRAYEDIT (AE).');
    expect(danishHistoryLine('ARRAYEDIT: Updated the array (8 items).')).toBe('ARRAYEDIT: Mønstret er opdateret (8 elementer).');
    expect(danishHistoryLine('ARRAY: Cancelled (select at least 1 object).')).toBe('ARRAY: Annulleret (vælg mindst 1 objekt).');
    expect(danishHistoryLine('> ARRAY: Polar center set to (0.00, 0.00).')).toBe('> ARRAY: Polar center set to (0.00, 0.00).');
  });

  it('recognizes localized dimension prompts without expanding executable aliases', () => {
    for (const [lang, text] of [
      ['de', 'horizontales Maß'], ['de', 'horizontale Bemaßung'], ['de', 'Zeig mir eine waagerechte Bemaßung'],
      ['de', 'vertikales Mass'], ['es', 'cota horizontal'], ['fr', 'cote horizontale'], ['it', 'quota orizzontale'],
      ['nl', 'horizontale maat'], ['no', 'vannrett mål'], ['pl', 'wymiar poziomy'], ['pt', 'cota horizontal'],
      ['sv', 'vågrätt mått'], ['tr', 'yatay ölçü'], ['tr', 'DİKEY ÖLÇÜ'], ['tr', 'doğrusal ölçülendirme'],
      ['zh', '水平标注'], ['zh', '线性标注'], ['zh', '垂直尺寸标注'], ['zh', '尺寸标注'],
    ] as const) {
      expect(resolveGuideCommand(text, lang)).toBe('DIMLINEAR');
      expect(resolveCommandName(text)).not.toBe('DIMLINEAR');
    }
    expect(resolveGuideCommand('horizontale Linie', 'de')).not.toBe('DIMLINEAR');
  });

  it.each(['mål', 'Mål', 'DIM', 'dimension', 'lineært mål', 'vandret målsætning', 'vandret lineær målsætning',
    'hvordan sætter jeg et mål vandret?', 'lav en vandret målsætning', 'jeg vil sætte et vandret mål',
    'vis mig vandret mål', 'Peg på knappen til målsætning', 'Point to the dimension button', 'how do I dimension horizontally?',
    'show me horizontal dimension', 'measure a horizontal distance', 'horizontal measurement',
    'horizontal dimension', 'vertical dimension', 'horizontal', 'horisontal', 'målsæt', 'lodret målsætning', 'DLI', 'DIMLINEAR'])('finds the linear dimension demo for %s', input => {
    expect(resolveGuideCommand(input, 'da')).toBe('DIMLINEAR');
    expect(resolveGuideCommand(input, 'en')).toBe('DIMLINEAR');
  });

  it('matches informal descriptions and suggests the closest translated tool', () => {
    expect(resolveGuideCommand('en kopi af en linje ved siden af', 'da')).toBe('OFFSET');
    expect(resolveGuideCommand('how do I show how wide this part is?', 'en')).toBe('DIMLINEAR');
    expect(resolveGuideCommand('text width', 'en')).toBeNull();
    expect(suggestGuideCommands('spjel', 'da')[0]).toBe('MIRROR');
    expect(suggestGuideCommands('forskydnig', 'da')[0]).toBe('OFFSET');
    expect(suggestGuideCommands('paralel kopi', 'da')).toEqual(['OFFSET']);
    expect(suggestGuideCommands('paralell copy', 'en')).toEqual(['OFFSET']);
    expect(suggestGuideCommands('vandrt mål', 'da')).toEqual(['DIMLINEAR']);
    expect(suggestGuideCommands('ofset', 'en')[0]).toBe('OFFSET');
  });

  it('prefers a command name prefix over a partial alias without changing exact aliases', () => {
    expect(resolveCommandName('POLY')).toBe('POLYGON');
    expect(resolveCommandName('POLY', { POLY: 'LINE' })).toBe('LINE');
    expect(searchCommands('POLY')[0].name).toBe('POLYGON');
    expect(searchCommands('PL')[0].name).toBe('PLINE');
    expect(searchCommands('POLYLINE')[0].name).toBe('PLINE');
    expect(searchCommands('POLY', 8, { POLY: 'LINE' })[0].name).toBe('LINE');
    expect(danishHistoryLine('POLYGON: Enter a whole number of sides from 3 to 128.')).toContain('helt tal fra 3 til 128');
    expect(danishHistoryLine('PLINE: Click a point or enter coordinates, e.g. 10,20.')).toContain('Klik på et punkt');
    expect(danishHistoryLine('PLINE: Place at least 3 points to close the polyline.')).toContain('mindst 3 punkter');
    expect(danishHistoryLine('POLYGON: Click the center, enter coordinates or choose Edge [E].')).toContain('centrum');
  });

  it('keeps other dimension tools distinct and rejects empty searches', () => {
    expect(resolveGuideCommand('DIMALIGNED', 'da')).toBe('DIMALIGNED');
    expect(resolveGuideCommand('QDIM', 'en')).toBe('QDIM');
    expect(resolveGuideCommand('   ', 'da')).toBeNull();
    expect(resolveGuideCommand('Vis mig, hvordan jeg tegner en cirkel', 'da')).toBe('CIRCLE');
    expect(resolveGuideCommand('Show me how to draw a circle', 'en')).toBe('CIRCLE');
    expect(resolveGuideCommand('Measure a radius', 'en')).not.toBe('DIMLINEAR');
    expect(resolveGuideCommand('draw a horizontal line', 'en')).not.toBe('DIMLINEAR');
    expect(resolveGuideCommand('DELETE ALL', 'en')).toBeNull();
  });

  it.each([
    ['PLINE Specify start point:', 'PLINE Angiv startpunkt:'],
    ['LINE Specify first point:', 'LINE Angiv første punkt:'],
    ['TRIM Click a segment to trim at the nearest intersections or [Boundary] for one cut:', 'TRIM Klik på det stykke'],
    ['OFFSET (Dist=5) Select object to offset · Layer: Current:', 'OFFSET (5) Vælg objekt eller angiv afstand · Lag: Aktivt lag:'],
    ['TRIM Click object segment to trim at intersections (Esc/Enter to finish):', 'TRIM Klik på det stykke'],
    ['DIMLINEAR Specify dimension line location:', 'DIMLINEAR Angiv mållinjens placering:'],
    ['OFFSET (Dist=4.5) Click side to offset:', 'OFFSET (4.5) Klik på den ønskede side:'],
  ])('localizes %s only in Danish', (prompt, expected) => {
    expect(commandPrompt({ prompt }, 'da')).toContain(expected);
    expect(commandPrompt({ prompt }, 'en')).toBe(prompt);
    expect(commandPrompt({ prompt, promptDa: 'Original' }, 'da')).toBe('Original');
  });

  it('reports OVERKILL results in plain words with correct singular and plural', () => {
    expect(overkillSummary(1, 0, 3)).toBe('Removed 1 duplicate.');
    expect(overkillSummary(2, 1, 5)).toBe('Removed 2 duplicates and merged 1 overlapping line.');
    expect(overkillSummary(0, 3, 5)).toBe('Merged 3 overlapping lines.');
    expect(overkillSummary(0, 0, 1)).toBe('No duplicates or overlaps found (1 object checked).');
    expect(overkillSummary(0, 0, 2)).toBe('No duplicates or overlaps found (2 objects checked).');
    expect(overkillSummary(1, 0, 3, 'da')).toBe('Fjernede 1 dublet.');
    expect(overkillSummary(2, 2, 3, 'da')).toBe('Fjernede 2 dubletter og samlede 2 overlappende linjer.');
    expect(overkillSummary(0, 0, 1, 'da')).toBe('Ingen dubletter eller overlap fundet (1 objekt kontrolleret).');
    for (const [removed, merged, checked] of [[1, 0, 3], [2, 1, 4], [0, 1, 2], [0, 0, 1], [0, 0, 7]]) {
      const en = overkillSummary(removed, merged, checked);
      expect(en).not.toMatch(/\(s\)|collinear/);
      expect(commandHistoryLine(en, 'en')).toBe(en);
      if (removed || merged) expect(commandHistoryLine(en, 'da')).toBe(overkillSummary(removed, merged, 0, 'da'));
      else expect(commandHistoryLine(en, 'da')).toBe(overkillSummary(0, 0, checked, 'da'));
    }
    expect(overkillScope(null)).toBe('whole drawing');
    expect(overkillScope(1)).toBe('selection, 1 object');
    expect(danishHistoryLine(`OVERKILL (${overkillScope(3)}): ${overkillSummary(1, 0, 3)}`)).toBe('OVERKILL (markering, 3 objekter): Fjernede 1 dublet.');
    expect(danishHistoryLine(`OVERKILL (${overkillScope(null)}): ${overkillSummary(0, 0, 1)}`))
      .toBe('OVERKILL (hele tegningen): Ingen dubletter eller overlap fundet (1 objekt kontrolleret).');
  });

  it('shows save and download receipts in Danish without changing file names', () => {
    // beta.33 wording (saveNotice.test.ts) is kept for save and download lines.
    expect(danishHistoryLine('Save cancelled ("Beslag 1.f2d").')).toBe('Gemning afbrudt ("Beslag 1.f2d").');
    expect(danishHistoryLine('SAVEAS cancelled ("bracket.f2d").')).toBe('Gemning afbrudt ("bracket.f2d").');
    expect(danishHistoryLine('Download started for “bracket.f2d”.')).toBe('Overførsel startet for “bracket.f2d”.');
    expect(danishHistoryLine('SAVEAS: Download started for "bracket.f2d" (6147 bytes).')).toBe('Gem som · Overførsel startet for "bracket.f2d" (6147 byte).');
    expect(danishHistoryLine('SAVEAS: Saved "bracket.f2d" (6147 bytes).')).toBe('Gem som · Gemt "bracket.f2d" (6147 byte).');
    expect(danishHistoryLine('DIST: Distance = 150.00 mm | Angle = 0.00° | dX = 150.00 | dY = 0.00')).toBe('DIST: Afstand = 150.00 mm | Vinkel = 0.00° | dX = 150.00 | dY = 0.00');
    expect(commandHistoryLine('DIST: Distance = 150.00 mm | Angle = 0.00° | dX = 150.00 | dY = 0.00', 'en')).toContain('Distance = 150.00 mm');
    expect(danishHistoryLine('Invalid input "E" for OSNAP (use ON or OFF).')).toBe('Ugyldigt input "E" til OSNAP (brug ON eller OFF).');
    expect(commandHistoryLine('Save cancelled ("Removed 1 duplicate.f2d").', 'en')).toBe('Save cancelled ("Removed 1 duplicate.f2d").');
    expect(danishHistoryLine('Save cancelled ("Removed 1 duplicate.f2d").')).toBe('Gemning afbrudt ("Removed 1 duplicate.f2d").');
  });

  it('distinguishes messages from typed commands and preserves filenames', () => {
    expect(drawingCounts(0, 0)).toBe('0 entities, 0 layers');
    expect(drawingCounts(2, 1)).toBe('2 entities, 1 layer');
    expect(drawingCounts(1, 2)).toBe('1 entity, 2 layers');
    expect(danishHistoryLine(`Opened "test.dxf" (${drawingCounts(1, 1)}).`)).toBe('Åbnede "test.dxf" (1 objekt, 1 lag i filen).');
    expect(danishHistoryLine('Opened "test.dxf" (9 entities, 2 layers).')).toBe('Åbnede "test.dxf" (9 objekter, 2 lag i filen).');
    expect(danishHistoryLine('AI Assistant updated drawing (cad_add_entities).')).toBe('AI-assistenten opdaterede tegningen.');
    expect(danishHistoryLine('Unknown command "xyzL". Type HELP for all 155+ commands.')).toBe('Ukendt kommando "xyzL". Skriv HELP for at se alle kommandoer.');
    expect(danishHistoryLine('Nothing to redo.')).toBe('Intet at gentage.');
    expect(danishHistoryLine('Nothing to undo.')).toBe('Intet at fortryde.');
    expect(danishHistoryLine('POLYGON created (5 sides, R=12).')).toBe('POLYGON oprettet (5 sider, R=12).');
    expect(danishHistoryLine('POLYGON (Edge) created (6 sides, edge=20.00).')).toBe('POLYGON oprettet (6 sider, kantlængde 20.00).');
    expect(danishHistoryLine('CIRCLE created (R=20.00).')).toBe('CIRCLE oprettet (R=20.00).');
    expect(danishHistoryLine('RECTANG created (10 x 20).')).toBe('RECTANG oprettet (10 x 20).');
    expect(danishHistoryLine('OFFSET: Created offset copy at distance 4.5.')).toBe('OFFSET: Parallel kopi oprettet med afstanden 4.5.');
    expect(danishHistoryLine('> Zoomed to window.')).toBe('> Zoomed to window.');
    expect(danishHistoryLine('Zoomed to window.')).toBe('Zoomet til vindue.');
    expect(danishHistoryLine('NEW: Opened blank DWG drawing "Drawing1.dwg" (mm).')).toBe('Åbnede en tom DWG-tegning "Drawing1.dwg" (mm).');
    expect(danishHistoryLine('DIMLINEAR created (associative).')).toBe('DIMLINEAR oprettet (associativt).');
  });
});

describe('Array undo log', () => {
  const lines = [
    'UNDO: Polar Array (8 items)',
    'UNDO: Edit Array (6 items)',
    'UNDO: Rectangular Array (3×4)',
    'UNDO: Path Array (5 copies)',
    'UNDO: Path Array (1 copy)',
  ];

  it('shows the Danish undo text for Array and Edit Array', async () => {
    await loadAppLanguage('da');
    expect(commandHistoryLine('UNDO: Polar Array (8 items)', 'da')).toBe('Fortrudt: Polært mønster (8 elementer)');
    expect(commandHistoryLine('UNDO: Edit Array (6 items)', 'da')).toBe('Fortrudt: Redigér mønster (6 elementer)');
    expect(commandHistoryLine('UNDO: Rectangular Array (3×4)', 'da')).toBe('Fortrudt: Rektangulært mønster (3×4)');
    expect(commandHistoryLine('UNDO: Path Array (1 copy)', 'da')).toBe('Fortrudt: Stimønster (1 kopi)');
  });

  it('translates every Array undo label in all UI languages and keeps English and other lines unchanged', async () => {
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      await loadAppLanguage(lang);
      for (const line of lines) {
        const shown = commandHistoryLine(line, lang);
        // #284: the UNDO prefix is translated too; English keeps it.
        expect(shown.startsWith('UNDO: ')).toBe(lang === 'en');
        if (lang === 'en') expect(shown).toBe(line);
        else expect(shown).not.toBe(line);
        const numbers = line.match(/\d+/g) ?? [];
        for (const n of numbers) expect(shown).toContain(n);
        expect(shown).not.toMatch(/[{}]/);
      }
    }
    expect(commandHistoryLine('UNDO: Move', 'da')).toBe('Fortrudt: Flyt');
    expect(commandHistoryLine('UNDO: Custom macro', 'da')).toBe('Fortrudt: Custom macro');
    expect(commandHistoryLine('> UNDO: Polar Array (8 items)', 'da')).toBe('> UNDO: Polar Array (8 items)');
  });
});
