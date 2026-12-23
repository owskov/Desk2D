import { beforeAll, describe, expect, it } from 'vitest';
import { commandHistoryLine, purgeFoundText } from '@core/commandDisplay';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, type AppLanguage } from '@core/i18n';
import * as cam from './camStudioText';

// The last CAM Studio texts with a "(s)" plural ("Moved 1 border outline(s)", "1 G2/G3 arc move(s)",
// "Exported 1 cut path(s)", "1 outline(s) narrower than the cutter", "1 round hole(s) … are drilled"), the two
// CAM Studio history lines (sheet borders moved, KERFCOMP) and the PURGE panel's opening line, which was English in
// every language. 1 has its own catalog key and every other count the plural key, in all 13 UI languages.
const LANGS = SUPPORTED_APP_LANGUAGES as readonly AppLanguage[];
beforeAll(async () => {
  await Promise.all(LANGS.map((l) => loadAppLanguage(l)));
});

const PLURAL_MARKER = /\((?:s|e|en|n|r|er|ke|i|es|x|ów|y|a)\)|\w\/(?:i|e|s|en|er|lagen|Blöcke)\b/u;
const purgeFoundLog = (layers: number, blocks: number) => `PURGE: ${purgeFoundText(layers, blocks)}`;

/** [name, text for 1, text for 2]. */
const pairs = (lang: AppLanguage): [string, string, string][] => [
  ['moved borders', cam.camMovedBordersText(1, lang), cam.camMovedBordersText(2, lang)],
  ['missing kerf', cam.camMissingKerfText(1, lang), cam.camMissingKerfText(2, lang)],
  ['gcode arcs', cam.camGcodeExportedText('GRBL', 'G21 mm', 3, 1, 1, lang), cam.camGcodeExportedText('GRBL', 'G21 mm', 3, 1, 2, lang)],
  ['skipped narrow', cam.camSkippedNarrowText(1, lang), cam.camSkippedNarrowText(2, lang)],
  ['drilled', cam.camDrilledText(1, 'G81', lang), cam.camDrilledText(2, 'G81', lang)],
  ['scope drilled', cam.camScopeDrilledText(1, 'G83', lang), cam.camScopeDrilledText(2, 'G83', lang)],
  ['cut file kerf', cam.camCutFileExportedText(1, 'DXF', true, 'mm', 0, lang), cam.camCutFileExportedText(2, 'DXF', true, 'mm', 0, lang)],
  ['cut file line', cam.camCutFileExportedText(1, 'SVG', false, 'mm', 0, lang), cam.camCutFileExportedText(2, 'SVG', false, 'mm', 0, lang)],
  ['cut file skipped', cam.camCutFileExportedText(3, 'DXF', true, 'mm', 1, lang), cam.camCutFileExportedText(3, 'DXF', true, 'mm', 2, lang)],
  ['no toolpaths', cam.camNoToolpathsText(1, 3, 'mm', lang), cam.camNoToolpathsText(2, 3, 'mm', lang)],
  ['exact fit', cam.camExactFitNote(1, lang), cam.camExactFitNote(2, lang)],
  ['too narrow', cam.camTooNarrowNote(1, false, lang), cam.camTooNarrowNote(2, false, lang)],
  ['too narrow drills', cam.camTooNarrowNote(1, true, lang), cam.camTooNarrowNote(2, true, lang)],
  ['rounded', cam.camRoundedNote(1, lang), cam.camRoundedNote(2, lang)],
  ['borders log', commandHistoryLine(cam.camBordersMovedLog(1), lang), commandHistoryLine(cam.camBordersMovedLog(2), lang)],
  ['kerfcomp log', commandHistoryLine(cam.camKerfCompLog(1, 0, 3, 'mm', 'CAM_KERF'), lang),
    commandHistoryLine(cam.camKerfCompLog(1, 1, 3, 'mm', 'CAM_KERF'), lang)],
  ['purge found', commandHistoryLine(purgeFoundLog(1, 1), lang), commandHistoryLine(purgeFoundLog(2, 2), lang)],
  ['purge found layer', commandHistoryLine(purgeFoundLog(1, 2), lang), commandHistoryLine(purgeFoundLog(2, 2), lang)],
  ['purge found block', commandHistoryLine(purgeFoundLog(2, 1), lang), commandHistoryLine(purgeFoundLog(2, 2), lang)],
];

// Danish "omrids" is the same in the singular and the plural, so these read like 2 with the number changed.
const DA_SAME = new Set(['missing kerf', 'skipped narrow', 'cut file skipped', 'exact fit', 'too narrow', 'too narrow drills', 'rounded']);

describe('CAM Studio and PURGE panel texts: singular and plural', () => {
  it('words 1 and more correctly in English', () => {
    expect(cam.camMovedBordersText(1, 'en')).toBe('Moved 1 border outline to layer DEFPOINTS (never cut). The parts inside are now parts.');
    expect(cam.camMovedBordersText(2, 'en')).toBe('Moved 2 border outlines to layer DEFPOINTS (never cut). The parts inside are now parts.');
    expect(cam.camMissingKerfText(1, 'en')).toBe('1 outline has no kerf toolpath while the others do (the scope changed after step 3). Apply step 3 again.');
    expect(cam.camMissingKerfText(2, 'en')).toBe('2 outlines have no kerf toolpath while the others do (the scope changed after step 3). Apply step 3 again.');
    expect(cam.camGcodeExportedText('GRBL', 'G21 mm', 1, 1, 1, 'en')).toBe('Exported GRBL G-code (G21 mm): 1 toolpath, 1 pass, 1 G2/G3 arc move.');
    expect(cam.camGcodeExportedText('GRBL', 'G21 mm', 2, 2, 5, 'en')).toBe('Exported GRBL G-code (G21 mm): 2 toolpaths, 2 passes, 5 G2/G3 arc moves.');
    expect(cam.camSkippedNarrowText(1, 'en')).toBe('1 outline narrower than the cutter is NOT in the file.');
    expect(cam.camSkippedNarrowText(4, 'en')).toBe('4 outlines narrower than the cutter are NOT in the file.');
    expect(cam.camDrilledText(1, 'G81', 'en')).toBe('1 round hole the bit size (±0.5 %) is drilled (G81).');
    expect(cam.camDrilledText(2, 'G81', 'en')).toBe('2 round holes the bit size (±0.5 %) are drilled (G81).');
    expect(cam.camScopeDrilledText(1, 'G83', 'en')).toBe('1 round hole the bit size (±0.5 %) is drilled (G83).');
    expect(cam.camScopeDrilledText(3, 'G83', 'en')).toBe('3 round holes the bit size (±0.5 %) are drilled (G83).');
    expect(cam.camCutFileExportedText(1, 'DXF', true, 'mm', 1, 'en')).toBe(
      'Exported 1 cut path as DXF (kerf-compensated toolpaths) in mm; 1 outline narrower than the cutter is NOT in the file. Load it in your laser / plasma software.');
    expect(cam.camCutFileExportedText(2, 'SVG', false, 'in', 3, 'en')).toBe(
      'Exported 2 cut paths as SVG (on the line — apply step 3 first for a true-size cut) in in; 3 outlines narrower than the cutter are NOT in the file. Load it in your laser / plasma software.');
    expect(cam.camNoToolpathsText(1, 3, 'mm', 'en')).toBe('No toolpaths made: 1 outline is narrower than the 3 mm cutter. Use a smaller cutter, or widen it.');
    expect(cam.camNoToolpathsText(2, 3, 'mm', 'en')).toBe('No toolpaths made: 2 outlines are narrower than the 3 mm cutter. Use a smaller cutter, or widen them.');
    expect(cam.camExactFitNote(1, 'en')).toBe(' 1 outline with a slot, notch or hole exactly the cutter width is cut as an exact fit.');
    expect(cam.camExactFitNote(2, 'en')).toBe(' 2 outlines with a slot, notch or hole exactly the cutter width are cut as an exact fit.');
    expect(cam.camTooNarrowNote(1, false, 'en')).toBe(' 1 outline is narrower than the cutter and gets no toolpath — it is left out of the cut. Use a smaller cutter for it.');
    expect(cam.camTooNarrowNote(1, true, 'en')).toBe(
      ' 1 outline is narrower than the cutter and gets no toolpath — it is left out of the cut. Use a smaller cutter for it (round holes the bit size, ±0.5 %, are drilled).');
    expect(cam.camTooNarrowNote(2, false, 'en')).toBe(' 2 outlines are narrower than the cutter and get no toolpath — they are left out of the cut. Use a smaller cutter for them.');
    expect(cam.camRoundedNote(1, 'en')).toBe(
      ' 1 outline has an inside corner, step or curve the cutter cannot follow exactly — it comes out at the cutter radius (DOGBONE for square inside corners).');
    expect(cam.camRoundedNote(2, 'en')).toBe(
      ' 2 outlines have an inside corner, step or curve the cutter cannot follow exactly — it comes out at the cutter radius (DOGBONE for square inside corners).');
    expect(cam.camBordersMovedLog(1)).toBe('CNC / CAM: moved 1 sheet border outline to layer DEFPOINTS — the parts inside are cut as parts again.');
    expect(cam.camBordersMovedLog(2)).toBe('CNC / CAM: moved 2 sheet border outlines to layer DEFPOINTS — the parts inside are cut as parts again.');
    expect(cam.camKerfCompLog(1, 0, 3, 'mm', 'CAM_KERF')).toBe('KERFCOMP: 1 outer + 0 hole toolpath offset by ±1.500 mm on layer CAM_KERF.');
    expect(cam.camKerfCompLog(2, 3, 0.2, 'in', 'CAM_KERF')).toBe('KERFCOMP: 2 outer + 3 hole toolpaths offset by ±0.100 in on layer CAM_KERF.');
    expect(purgeFoundText(1, 1)).toBe('Found 1 unused layer and 1 unused block — review in panel.');
    expect(purgeFoundText(1, 0)).toBe('Found 1 unused layer and 0 unused blocks — review in panel.');
    expect(purgeFoundText(7, 1)).toBe('Found 7 unused layers and 1 unused block — review in panel.');
    expect(purgeFoundText(6, 2)).toBe('Found 6 unused layers and 2 unused blocks — review in panel.');
    // English history shows the logged line unchanged.
    expect(commandHistoryLine(purgeFoundLog(6, 2), 'en')).toBe('PURGE: Found 6 unused layers and 2 unused blocks — review in panel.');
  });

  it('words 1 and more correctly in Danish, German and Polish', () => {
    expect(cam.camMissingKerfText(1, 'da')).toBe('Der mangler en kompenseret bane til 1 omrids. Beregn banerne igen i trin 3.');
    expect(cam.camMissingKerfText(2, 'de')).toBe('2 Konturen haben keinen Schnittspalt-Werkzeugweg, die anderen schon (der Bereich wurde nach Schritt 3 geändert). Wenden Sie Schritt 3 erneut an.');
    expect(cam.camSkippedNarrowText(1, 'de')).toBe('1 Kontur, schmaler als das Werkzeug, ist NICHT in der Datei.');
    expect(cam.camSkippedNarrowText(1, 'pl')).toBe('1 kontur węższy niż narzędzie NIE trafił do pliku.');
    expect(cam.camDrilledText(1, 'G81', 'da')).toBe('1 hul med borets diameter (±0,5 %) bores med G81.');
    expect(cam.camDrilledText(2, 'G81', 'de')).toBe('2 runde Bohrungen im Fräserdurchmesser (±0,5 %) werden gebohrt (G81).');
    expect(cam.camNoToolpathsText(1, 3, 'mm', 'da')).toBe('1 omrids er smallere end værktøjet på 3 mm. Brug et mindre værktøj, eller gør omridset bredere.');
    expect(cam.camTooNarrowNote(1, false, 'de')).toBe(
      ' 1 Kontur ist schmaler als das Werkzeug und erhält keinen Werkzeugweg — sie wird nicht geschnitten. Verwenden Sie dafür ein kleineres Werkzeug.');
    expect(cam.camCutFileExportedText(1, 'DXF', true, 'mm', 0, 'da')).toBe(
      'Eksporterede 1 skærebane som DXF i mm med snitkompensation. Åbn filen i styringen til laser eller plasma.');
    expect(commandHistoryLine(cam.camBordersMovedLog(1), 'da')).toBe('CNC / CAM: 1 pladeramme er flyttet til laget DEFPOINTS. Emnerne indeni skæres igen som emner.');
    expect(commandHistoryLine(cam.camBordersMovedLog(2), 'de')).toBe('CNC / CAM: 2 Plattenrahmen wurden auf den Layer DEFPOINTS verschoben — die Teile darin werden wieder als Teile geschnitten.');
    expect(commandHistoryLine(cam.camKerfCompLog(2, 1, 3, 'mm', 'CAM_KERF'), 'da')).toBe('KERFCOMP: Baner forskudt ±1.500 mm på laget CAM_KERF (ydre: 2, huller: 1).');
    expect(commandHistoryLine(purgeFoundLog(1, 1), 'da')).toBe('PURGE: Fandt 1 ubrugt lag og 1 ubrugt blok. Gennemgå dem i panelet.');
    expect(commandHistoryLine(purgeFoundLog(7, 1), 'da')).toBe('PURGE: Fandt 7 ubrugte lag og 1 ubrugt blok. Gennemgå dem i panelet.');
    expect(commandHistoryLine(purgeFoundLog(1, 2), 'de')).toBe('PURGE: 1 ungenutzter Layer und 2 ungenutzte Blöcke gefunden — im Panel prüfen.');
    expect(commandHistoryLine(purgeFoundLog(1, 1), 'pl')).toBe('PURGE: Znaleziono 1 nieużywaną warstwę i 1 nieużywany blok — sprawdź w panelu.');
  });

  it('has no plural markers, no placeholders and no English in any language, and 1 reads differently from 2', () => {
    const en = pairs('en');
    for (const lang of LANGS) {
      pairs(lang).forEach(([name, one, two], i) => {
        for (const text of [one, two]) {
          expect(text, `${lang} ${name}`).not.toMatch(PLURAL_MARKER);
          expect(text, `${lang} ${name}`).not.toMatch(/\{v\d\}/);
          if (lang !== 'en') expect(text, `${lang} ${name}`).not.toBe(text === one ? en[i][1] : en[i][2]);
        }
        // "Pladerammen er flyttet", "Der Rahmen wurde verschoben": the singular names the one frame without a number.
        if (name !== 'moved borders') expect(one, `${lang} ${name}`).toMatch(/(^|\D)1(\D|$)/);
        // Chinese and Turkish do not inflect a noun after a number.
        if (lang !== 'zh' && lang !== 'tr' && !(lang === 'da' && DA_SAME.has(name))) {
          expect(one, `${lang} ${name}`).not.toBe(two.replace(/(^|\D)2(?=\D|$)/g, '$11'));
        }
      });
    }
  });
});
