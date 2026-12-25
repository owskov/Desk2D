import { beforeAll, describe, expect, it } from 'vitest';
import { loadAppLanguage, trFmt, type AppLanguage } from '@core/i18n';
import * as cam from './camStudioText';

// The messages below used to be English/Danish template pairs inside trBi-style wrappers, so the other UI
// languages always showed English. They now go through catalog keys. The reference functions are the old inline
// texts, copied as they were: English and Danish must read exactly as before, and every other language must be
// translated.

const OTHER: AppLanguage[] = ['de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'];
type Bi = 'en' | 'da';
const pick = (lang: Bi, en: string, da: string) => (lang === 'da' ? da : en);

beforeAll(async () => {
  await Promise.all(OTHER.map((l) => loadAppLanguage(l)));
});

/** [name, new text for a language, old English/Danish text] over a grid of inputs. */
type Case = [string, (lang: AppLanguage) => string, (lang: Bi) => string];
const cases: Case[] = [];
const add = (name: string, next: (lang: AppLanguage) => string, old: (lang: Bi) => string) => cases.push([name, next, old]);
const counts = [1, 2, 3];
// oversaet-cam-s-rest: the CAM texts that wrote "(s)" have a singular key for 1, so English reads "1 outline" /
// "2 outlines" instead of "outline(s)", and three Danish texts word 1 in the singular.
const s = (n: number, one: string, many: string) => (n === 1 ? one : many);

// ---- CAM Studio ------------------------------------------------------------------------------------------------
const holeLabel = (n: number, lang: Bi) => pick(lang, n === 1 ? 'hole' : 'holes', n === 1 ? 'hul' : 'huller');
const formatToolpathCount = (paths: number, passes: number) =>
  `${paths} toolpath${paths === 1 ? '' : 's'}, ${passes} ${passes === 1 ? 'pass' : 'passes'}`;
const units = 'mm';
const toolDiaDoc = 6;
for (const n of counts) {
  add(`moved ${n}`, (l) => cam.camMovedBordersText(n, l), (l) => pick(l,
    `Moved ${n} border ${s(n, 'outline', 'outlines')} to layer DEFPOINTS (never cut). The parts inside are now parts.`,
    `${n === 1 ? 'Pladerammen er flyttet' : `${n} pladerammer er flyttet`} til DEFPOINTS. De indre omrids skæres nu som emner.`));
  add(`interference ${n}`, (l) => cam.camInterferenceText(n, l), (l) => pick(l,
    `${n} outlines are closer than the cutter to a neighbour — the cutter would cut into them. Move the parts at least one cutter width apart (e.g. nest them with that spacing).`,
    `Fræseren rammer et naboemne ved ${n} omrids. Flyt emnerne mindst én fræserbredde fra hinanden.`));
  add(`stale ${n}`, (l) => cam.camStaleKerfText(n, l), (l) => pick(l,
    `${n} kerf toolpath${n === 1 ? ' is' : 's are'} out of date (the outline changed after step 3, e.g. dog-bones added). Apply step 3 again.`,
    `Omridset er ændret for ${n} ${n === 1 ? 'kompenseret bane' : 'kompenserede baner'}. Beregn banerne igen i trin 3.`));
  add(`missing ${n}`, (l) => cam.camMissingKerfText(n, l), (l) => pick(l,
    `${n} ${s(n, 'outline has', 'outlines have')} no kerf toolpath while the others do (the scope changed after step 3). Apply step 3 again.`,
    `Der mangler ${s(n, 'en kompenseret bane', 'kompenserede baner')} til ${n} omrids. Beregn banerne igen i trin 3.`));
  add(`drill cycle ${n}`, (l) => cam.camChooseDrillCycleText(n, l), (l) => pick(l,
    `The selection holds ${n} drill point${n === 1 ? ': choose a Drill cycle (G81 / G83) in step 4 to drill it' : 's: choose a Drill cycle (G81 / G83) in step 4 to drill them'}.`,
    `Der er valgt ${n} ${n === 1 ? 'borepunkt' : 'borepunkter'}. Vælg en borecyklus (G81 eller G83) i trin 4.`));
  add(`skipped ${n}`, (l) => cam.camSkippedNarrowText(n, l), (l) => pick(l,
    `${n} ${s(n, 'outline', 'outlines')} narrower than the cutter ${s(n, 'is', 'are')} NOT in the file.`,
    `${n} omrids er smallere end fræseren og er udeladt.`));
  add(`drilled ${n}`, (l) => cam.camDrilledText(n, 'G81', l), (l) => pick(l,
    `${n} round ${s(n, 'hole', 'holes')} the bit size (±0.5 %) ${s(n, 'is', 'are')} drilled (G81).`,
    n === 1 ? '1 hul med borets diameter (±0,5 %) bores med G81.' : `Runde huller med borets diameter (±0,5 %) bores med G81. Antal huller: ${n}.`));
  add(`scope drilled ${n}`, (l) => cam.camScopeDrilledText(n, 'G83', l), (l) => pick(l,
    `${n} round ${s(n, 'hole', 'holes')} the bit size (±0.5 %) ${s(n, 'is', 'are')} drilled (G83).`,
    `${n} ${holeLabel(n, l)} med borets diameter (±0,5 %) bores med G83.`));
  add(`no toolpaths ${n}`, (l) => cam.camNoToolpathsText(n, 3, units, l), (l) => pick(l,
    `No toolpaths made: ${n} ${s(n, 'outline is', 'outlines are')} narrower than the 3 ${units} cutter. Use a smaller cutter, or widen ${s(n, 'it', 'them')}.`,
    `${n} omrids er smallere end værktøjet på 3 ${units}. Brug et mindre værktøj, eller gør ${s(n, 'omridset', 'omridsene')} bredere.`));
  add(`exact fit ${n}`, (l) => cam.camExactFitNote(n, l), (l) => pick(l,
    ` ${n} ${s(n, 'outline', 'outlines')} with a slot, notch or hole exactly the cutter width ${s(n, 'is', 'are')} cut as an exact fit.`,
    ` ${n} omrids har en åbning med samme bredde som værktøjet og skæres med præcis pasning.`));
  for (const camDrill of ['none', 'G81']) {
    add(`too narrow ${n} ${camDrill}`, (l) => cam.camTooNarrowNote(n, camDrill !== 'none', l), (l) => pick(l,
      ` ${n} ${s(n, 'outline is', 'outlines are')} narrower than the cutter and ${s(n, 'gets', 'get')} no toolpath — ${s(n, 'it is', 'they are')} left out of the cut. Use a smaller cutter for ${s(n, 'it', 'them')}${
        camDrill === 'none' ? '' : ' (round holes the bit size, ±0.5 %, are drilled)'
      }.`,
      ` ${n} omrids er udeladt, fordi værktøjet er for bredt. Brug et mindre værktøj${camDrill === 'none' ? '' : '. Runde huller med borets diameter (±0,5 %) bores'}.`));
  }
  add(`rounded ${n}`, (l) => cam.camRoundedNote(n, l), (l) => pick(l,
    ` ${n} ${s(n, 'outline has', 'outlines have')} an inside corner, step or curve the cutter cannot follow exactly — it comes out at the cutter radius (DOGBONE for square inside corners).`,
    ` Værktøjets radius afrunder hjørner eller kurver i ${n} omrids. Brug Fræsehjørner til indvendige hjørner, hvor et firkantet stykke skal passe.`));
  // The two kerf messages below now word 1 in the singular (oversaet-cam-smaafejl), so they no longer read exactly
  // as the old inline text when a count is 1.
  add(`kerf removed ${n}`, (l) => cam.camKerfRemovedText(n, 3, units, l), (l) => pick(l,
    `Removed ${n} earlier kerf ${n === 1 ? 'path' : 'paths'} — no outline in scope fits the 3 ${units} cutter.`,
    `Fjernede ${n} tidligere ${n === 1 ? 'bane' : 'baner'}. Ingen omrids passer til værktøjet på 3 ${units}.`));
  for (const replaced of [0, n]) {
    add(`kerf ready ${n} ${replaced}`, (l) => cam.camKerfReadyText('CAM_KERF', n, n + 1, replaced, l), (l) => pick(l,
      `Kerf toolpaths ready on layer CAM_KERF: ${n} outer and ${n + 1} holes${
        replaced > 0 ? `, ${replaced} earlier ${replaced === 1 ? 'path' : 'paths'} replaced` : ''
      }. Step 4 now cuts these paths.`,
      `Trin 4 bruger banerne på laget CAM_KERF, ${n} ${n === 1 ? 'yderbane' : 'yderbaner'} og ${n + 1} hulbaner${
        replaced > 0 ? `. Erstatter ${replaced} tidligere ${replaced === 1 ? 'bane' : 'baner'}` : ''
      }.`));
  }
  add(`drill points ${n}`, (l) => cam.camSelectedDrillPointsText(n, 'G81', l), (l) => pick(l,
    n === 1 ? 'The selection holds 1 drill point — it is drilled with the G81 cycle. '
      : `The selection holds ${n} drill points — they are drilled with the G81 cycle. `,
    n === 1 ? 'Det markerede borepunkt (1) bores med G81. ' : `De markerede borepunkter (${n}) bores med G81. `));
  add(`added holes ${n}`, (l) => cam.camAddedHolesText(n, l), (l) => pick(l,
    `The ${n} ${holeLabel(n, l)} inside the selected parts ${n === 1 ? 'is' : 'are'} included. `,
    `Valgte emner omfatter også ${n} ${holeLabel(n, l)}. `));
  const borderInfo = Array.from({ length: n }, (_, i) => ({ size: `${100 * (i + 1)} × 50` }));
  add(`border warning ${n}`, (l) => cam.camBorderWarningText(borderInfo.map((b) => b.size), l), (l) => pick(l,
    `${borderInfo.length === 1 ? `The outline ${borderInfo[0].size} encloses` : `${borderInfo.length} outlines (${borderInfo.map((b) => b.size).join(', ')}) enclose`} your parts, so they are cut as holes (smaller, no holding tabs). If ${borderInfo.length === 1 ? 'it is a sheet border' : 'they are sheet borders'} — not a part with openings such as a face frame — move ${borderInfo.length === 1 ? 'it' : 'them'} out of the cut:`,
    `Emnerne ligger inden for ${borderInfo.length === 1 ? `omridset ${borderInfo[0].size}` : `omridsene (${borderInfo.map((b) => b.size).join(', ')})`} og skæres derfor som huller, med mindre mål og uden holdetappe. Flyt eventuelle pladerammer ud af skærejobbet.`));
  add(`move all ${n}`, (l) => cam.camMoveAllBordersText(n, l), (l) => pick(l,
    `Move all ${n} to DEFPOINTS (never cut)`, `Flyt alle ${n} til DEFPOINTS (skæres aldrig)`));
  add(`reference layer ${n}`, (l) => cam.camReferenceLayerText(n, '0', l), (l) => pick(l,
    `${n} closed outline${n === 1 ? '' : 's'} on layer 0`, `${n} ${n === 1 ? 'lukket' : 'lukkede'} omrids på laget 0`));
  add(`hidden kerf ${n}`, (l) => cam.camHiddenKerfText(n, 'CAM_KERF', l), (l) => pick(l,
    (n === 1 ? '1 kerf toolpath is on a hidden CAM_KERF layer and is ignored — show the layer to use it.'
      : `${n} kerf toolpaths are on a hidden CAM_KERF layer and are ignored — show the layer to use them.`),
    n === 1 ? '1 kompenseret bane er skjult på laget CAM_KERF. Vis laget for at bruge den.'
      : `${n} kompenserede baner er skjult på laget CAM_KERF. Vis laget for at bruge dem.`));
}
const onTheLineMsg = (l: Bi) => pick(l,
  `cut ON the line: parts come out ${toolDiaDoc} ${units} smaller and holes ${toolDiaDoc} ${units} bigger — apply step 3 for the Ø${toolDiaDoc} ${units} bit first for true-size parts`,
  `Skæring på linjen gør emnerne ${toolDiaDoc} ${units} mindre og hullerne ${toolDiaDoc} ${units} større. Beregn baner i trin 3 for fræser Ø${toolDiaDoc} ${units} for at bevare målene`);
add('on the line', (l) => cam.camOnTheLineText(toolDiaDoc, units, l), onTheLineMsg);
add('kerf width wrong', (l) => cam.camKerfWidthWrongText('3', toolDiaDoc, units, l), (l) => pick(l,
  `The kerf toolpaths were made for a 3 ${units} cutter, but the step 4 bit is Ø${toolDiaDoc} ${units} — the parts would come out the wrong size.`,
  `Banerne er beregnet til Ø3 ${units}. Fræseren i trin 4 er Ø${toolDiaDoc} ${units}, så emnerne ville få forkerte mål.`));
add('double comp', (l) => cam.camDoubleCompText('G41', l), (l) => pick(l,
  'Radius compensation G41 would offset the kerf toolpaths a second time. Set Radius compensation to None (Advanced), or delete the kerf toolpaths.',
  'Radiuskompensation med G41 ville forskyde banerne igen. Slå radiuskompensation fra under Avanceret, eller slet de kompenserede baner.'));
add('file kerf width', (l) => cam.camFileKerfWidthText('2', 3, units, l), (l) => pick(l,
  `The kerf toolpaths were made for a 2 ${units} kerf, but the step 3 cutter is 3 ${units}.`,
  `Banerne er beregnet til en snitbredde på 2 ${units}. Snitbredden i trin 3 er 3 ${units}.`));
add('compensation note', (l) => cam.camCompensationNoteText('G41', l), (l) => pick(l,
  'The preview shows the programmed contour before G41. The CNC controller calculates the cutter-centre path using its tool table. Check the diameter there before cutting.',
  'Forhåndsvisningen viser det programmerede omrids før G41. CNC-styringen beregner fræserens centerbane ud fra sin værktøjstabel. Kontrollér diameteren dér før skæring.'));
for (const paths of counts) for (const passes of [1, 2]) for (const onTheLine of [false, true]) {
  add(`simulated ${paths} ${passes} ${onTheLine}`,
    (l) => cam.camSimulatedText(paths, passes, '120', '45', units, onTheLine ? cam.camOnTheLineText(toolDiaDoc, units, l) : null, l),
    (l) => pick(l,
      `Simulated ${formatToolpathCount(paths, passes)}: cut 120 ${units}, rapid moves 45 ${units}.${onTheLine ? ` ⚠ Parts are ${onTheLineMsg(l)}.` : ''}`,
      `Simuleret ${paths} ${paths === 1 ? 'bane' : 'baner'} i ${passes} gennemløb. Snit 120 ${units}, hurtige bevægelser 45 ${units}.${onTheLine ? ` ⚠ ${onTheLineMsg(l)}.` : ''}`));
  for (const arcCount of [0, 1, 2]) {
    add(`gcode ${paths} ${passes} ${arcCount}`, (l) => cam.camGcodeExportedText('GRBL', 'G21 mm', paths, passes, arcCount, l), (l) => pick(l,
      `Exported GRBL G-code (G21 mm): ${formatToolpathCount(paths, passes)}`,
      `GRBL G-kode eksporteret (G21 mm) med ${paths} ${paths === 1 ? 'bane' : 'baner'} i ${passes} gennemløb`,
    ) + (arcCount > 0 ? pick(l, `, ${arcCount} G2/G3 arc ${s(arcCount, 'move', 'moves')}.`, ` og ${arcCount} ${arcCount === 1 ? 'G2/G3-bue' : 'G2/G3-buer'}.`) : '.'));
  }
}
add('parts on the line', (l) => cam.camPartsOnTheLineText(cam.camOnTheLineText(toolDiaDoc, units, l), l),
  (l) => pick(l, `⚠ Parts are ${onTheLineMsg(l)}.`, `⚠ ${onTheLineMsg(l)}.`));
add('gcode blocked', (l) => cam.camGcodeBlockedText('reason', l), (l) => pick(l, 'G-code export blocked: reason', 'Eksport af G-kode stoppet. reason'));
add('export blocked', (l) => cam.camExportBlockedText('reason', l), (l) => pick(l, 'Export blocked: reason', 'Eksport stoppet. reason'));
for (const size of counts) for (const kerfCount of [0, 1]) for (const skip of [0, 1, 2]) {
  add(`cut file ${size} ${kerfCount} ${skip}`, (l) => cam.camCutFileExportedText(size, 'DXF', kerfCount > 0, units, skip, l), (l) => pick(l,
    `Exported ${size} cut ${s(size, 'path', 'paths')} as DXF${kerfCount > 0 ? ' (kerf-compensated toolpaths)' : ' (on the line — apply step 3 first for a true-size cut)'} in ${units}${
      skip > 0 ? `; ${skip} ${s(skip, 'outline', 'outlines')} narrower than the cutter ${s(skip, 'is', 'are')} NOT in the file` : ''
    }. Load it in your laser / plasma software.`,
    `Eksporterede ${size} ${size === 1 ? 'skærebane' : 'skærebaner'} som DXF i ${units} ${kerfCount > 0 ? 'med snitkompensation' : 'langs omridset. Brug trin 3 for at bevare emnernes mål'}.${
      skip > 0 ? ` ${skip} omrids er smallere end værktøjet og er udeladt.` : ''
    } Åbn filen i styringen til laser eller plasma.`));
}
add('move border', (l) => cam.camMoveBorderText('300 × 200', 'at 0,0', l), (l) => pick(l,
  'Move 300 × 200 at 0,0 to DEFPOINTS (never cut)', 'Flyt 300 × 200 at 0,0 til DEFPOINTS (skæres aldrig)'));
for (const holes of [0, 1, 2]) for (const parts of [0, 1, 2]) for (const routerOnly of [false, true]) {
  if (holes + parts === 0) continue;
  const skip = holes + parts;
  const one = skip === 1;
  const holesText = holes === 1 ? '1 hole or slot' : `${holes} holes or slots`;
  const partsText = parts === 1 ? '1 part with a narrow notch' : `${parts} parts with a narrow notch`;
  const pron = one ? 'it' : 'them';
  const daHoles = holes === 1 ? '1 hul/slids' : `${holes} huller/slidser`;
  const daParts = parts === 1 ? '1 emne med en smal udskæring' : `${parts} emner med en smal udskæring`;
  const daPron = one ? 'det' : 'dem';
  add(`too small ${holes} ${parts} ${routerOnly}`, (l) => cam.camTooSmallText(holes, parts, routerOnly, toolDiaDoc, units, l), (l) => pick(l,
    `${holes > 0 && parts > 0 ? `${holesText} and ${partsText}` : holes > 0 ? holesText : partsText} ${one ? 'is' : 'are'} narrower than ${routerOnly
      ? `the Ø${toolDiaDoc} ${units} router bit and ${one ? 'is' : 'are'} left out of the G-code (a laser / plasma file still includes ${pron})`
      : `the cutter and ${one ? 'is' : 'are'} NOT cut`} — use a smaller bit, or widen ${pron} in the drawing.`,
    `${holes > 0 && parts > 0 ? `${daHoles} og ${daParts}` : holes > 0 ? daHoles : daParts} er smallere end ${routerOnly
      ? `fræseren Ø${toolDiaDoc} ${units} og udelades fra G-koden (en laser- eller plasmafil medtager ${daPron} stadig).`
      : 'værktøjet og skæres IKKE.'} Brug et mindre værktøj, eller gør ${daPron} bredere på tegningen.`));
}
add('kerf layer hint', (l) => cam.camKerfLayerHintText('CAM_KERF', l), (l) => pick(l,
  'Toolpaths go on CAM_KERF. Reapplying replaces the toolpaths and keeps your outlines.',
  'Banerne lægges på CAM_KERF. Genberegning erstatter banerne og bevarer omridsene.'));
add('reapply', (l) => cam.camReapplyForBitText(toolDiaDoc, units, l), (l) => pick(l,
  `Re-apply step 3 for the Ø${toolDiaDoc} ${units} bit`, `Beregn trin 3 igen for fræser Ø${toolDiaDoc} ${units}`));
add('no kerf on the line', (l) => cam.camNoKerfOnTheLineText(cam.camOnTheLineText(toolDiaDoc, units, l), l),
  (l) => pick(l, `No kerf toolpaths: the bit would ${onTheLineMsg(l)}.`, `Ingen kompenserede baner. ${onTheLineMsg(l)}.`));
add('make kerf', (l) => cam.camMakeKerfForBitText(toolDiaDoc, units, l), (l) => pick(l,
  `Make Ø${toolDiaDoc} ${units} kerf toolpaths`, `Beregn baner for Ø${toolDiaDoc} ${units}`));

// ---- Package export, parametric panels, sheets, tolerance and sheet set messages (same trFmt keys as the dialogs)
const k = (key: string, vars: Record<string, string | number>) => (l: AppLanguage) => trFmt(key, vars, l);
add('dwg kept', k('Desk2D reopens {v0} saved viewports from the {v1} file. Other CAD programs show the sheets from this file without these viewports.', { v0: 2, v1: '.dwt' }), (l) => pick(l,
  'Desk2D reopens 2 saved viewports from the .dwt file. Other CAD programs show the sheets from this file without these viewports.',
  'Desk2D genåbner 2 gemte visningsvinduer fra .dwt-filen. Andre CAD-programmer viser arkene fra denne fil uden disse visningsvinduer.'));
add('dwg limits', k('Viewport export limits: {v0} omitted, {v1} saved without layer settings.', { v0: 1, v1: 3 }), (l) => pick(l,
  'Viewport export limits: 1 omitted, 3 saved without layer settings.', 'Grænser for eksport af visningsvinduer: 1 udeladt, 3 gemt uden lagindstillinger.'));
add('dwg simplified', k('Written as basic geometry: {v0}.', { v0: 'SPLINE × 2' }), (l) => pick(l, 'Written as basic geometry: SPLINE × 2.', 'Skrevet som grundgeometri: SPLINE × 2.'));
add('dwg skipped', k('Omitted objects: {v0}.', { v0: 'IMAGE × 1' }), (l) => pick(l, 'Omitted objects: IMAGE × 1.', 'Udeladte objekter: IMAGE × 1.'));
add('dwg block meta', k('Desk2D block settings omitted: {v0}.', { v0: 'A, B' }), (l) => pick(l, 'Desk2D block settings omitted: A, B.', 'Desk2D-blokindstillinger udeladt: A, B.'));
for (const n of counts) {
  add(`dwg hidden ${n}`, k('DWG omits {v0} hidden object(s) (hidden-only block definitions removed).', { v0: n }), (l) => pick(l,
    `DWG omits ${n} hidden object(s) (hidden-only block definitions removed).`,
    `DWG udelader ${n} skjult(e) objekt(er) (blokdefinitioner kun brugt af dem er fjernet).`));
  add(`omitted hidden ${n}`, k('Omitted {v0} hidden object(s) (hidden-only block definitions removed).', { v0: n }), (l) => pick(l,
    `Omitted ${n} hidden object(s) (hidden-only block definitions removed).`,
    `Udelod ${n} skjult(e) objekt(er) (blokdefinitioner kun brugt af dem er fjernet).`));
  add(`model space hidden ${n}`, k(n === 1
    ? '{v0} hidden object in Model Space. You will choose whether to show all objects or export visible objects only before writing the DWG.'
    : '{v0} hidden objects in Model Space. You will choose whether to show all objects or export visible objects only before writing the DWG.', { v0: n }), (l) => pick(l,
    `${n} hidden object${n === 1 ? '' : 's'} in Model Space. You will choose whether to show all objects or export visible objects only before writing the DWG.`,
    `${n} skjult${n === 1 ? ' objekt' : 'e objekter'} i Modelrum. Du vælger, om alle objekter skal vises, eller om kun synlige objekter skal eksporteres, før DWG-filen skrives.`));
  add(`locked layer ${n}`, k('{v0} selected object(s) are on a locked layer.', { v0: n }), (l) => pick(l,
    `${n} selected object(s) are on a locked layer.`, `${n} valgt(e) objekt(er) ligger på et låst lag.`));
  add(`hidden layer ${n}`, k('{v0} selected object(s) are on a hidden layer.', { v0: n }), (l) => pick(l,
    `${n} selected object(s) are on a hidden layer.`, `${n} valgt(e) objekt(er) ligger på et skjult lag.`));
  const objectCount = (l: Bi) => `${n} ${n === 1 ? pick(l, 'object', 'objekt') : pick(l, 'objects', 'objekter')}`;
  add(`select ${n}`, (l) => trFmt('Select {v0} first.', { v0: objectCount(l as Bi) }, l), (l) => pick(l, `Select ${objectCount(l)} first.`, `Vælg ${objectCount(l)} først.`));
  add(`apply ${n}`, (l) => trFmt('Apply to {v0}', { v0: objectCount(l as Bi) }, l), (l) => pick(l, `Apply to ${objectCount(l)}`, `Anvend på ${objectCount(l)}`));
  add(`pick ${n}`, (l) => trFmt('Pick {v0} on Canvas →', { v0: objectCount(l as Bi) }, l), (l) => pick(l, `Pick ${objectCount(l)} on Canvas →`, `Vælg ${objectCount(l)} på tegningen →`));
  add(`edit row ${n}`, k('Edit row {v0}', { v0: n }), (l) => pick(l, `Edit row ${n}`, `Rediger række ${n}`));
  add(`symbol row ${n}`, k('Characteristic symbol · row {v0}', { v0: n }), (l) => pick(l, `Characteristic symbol · row ${n}`, `Geometrisk symbol · række ${n}`));
  add(`datum ${n}`, k('Datum {v0} modifier', { v0: n }), (l) => pick(l, `Datum ${n} modifier`, `Reference ${n} betingelse`));
  add(`viewport scale ${n}`, k('Viewport {v0} scale', { v0: n }), (l) => pick(l, `Viewport ${n} scale`, `Målestok for visningsvindue ${n}`));
  add(`viewport layers ${n}`, k('Viewport {v0} layers', { v0: n }), (l) => pick(l, `Viewport ${n} layers`, `Lag i visningsvindue ${n}`));
  add(`publish ${n}`, k(n === 1 ? 'Publish {v0} sheet to PDF' : 'Publish {v0} sheets to PDF', { v0: n }), (l) => pick(l,
    `Publish ${n} sheet${n === 1 ? '' : 's'} to PDF`, `Publicér ${n} ark til PDF`));
  const windowCount = `${n === 1 ? '1 visningsvindue' : `${n} visningsvinduer`}`;
  // The count of 1 is a fixed trBi text in SheetsDialog; only counts above 1 use the {v0} keys.
  if (n > 1) {
    add(`arranged ${n}`, k('Arranged {v0} viewport(s) — the sheet is shown when you close this window.', { v0: n }), (l) => pick(l,
      `Arranged ${n} viewport(s) — the sheet is shown when you close this window.`, `Arrangerede ${windowCount} — arket vises, når du lukker vinduet.`));
    add(`off paper ${n}`, k('{v0} viewport(s) now reach outside the paper and would be cut off when plotted.', { v0: n }), (l) => pick(l,
      `${n} viewport(s) now reach outside the paper and would be cut off when plotted.`, `${windowCount} går nu ud over papiret og bliver skåret af ved plot.`));
    add(`off paper locked ${n}`, k('{v0} locked viewport(s) reach outside the paper — untick Lock under Sheets & viewports to arrange them.', { v0: n }), (l) => pick(l,
      `${n} locked viewport(s) reach outside the paper — untick Lock under Sheets & viewports to arrange them.`,
      `${windowCount} med lås går ud over papiret — fjern fluebenet Lås under Ark og visningsvinduer for at arrangere dem.`));
  }
  for (const layers of [false, true]) {
    add(`saved pdf ${n} ${layers}`, k(layers ? 'Saved "{v0}" — {v1} page(s) with PDF layers ({v2} KB).' : 'Saved "{v0}" — {v1} page(s) ({v2} KB).', { v0: 'A.pdf', v1: n, v2: 12 }), (l) => pick(l,
      `Saved "A.pdf" — ${n} page(s)${layers ? ' with PDF layers' : ''} (12 KB).`, `Gemt "A.pdf" — ${n} side(r)${layers ? ' med PDF-lag' : ''} (12 KB).`));
    add(`sheet set pdf ${n} ${layers}`, k(layers
      ? 'Saved "{v0}.pdf" — {v1} page(s) with PDF layers — to your Downloads folder.'
      : 'Saved "{v0}.pdf" — {v1} page(s) — to your Downloads folder.', { v0: 'Set', v1: n }), (l) => pick(l,
      `Saved "Set.pdf" — ${n} page(s)${layers ? ' with PDF layers' : ''} — to your Downloads folder.`,
      `Gemt "Set.pdf" — ${n} side(r)${layers ? ' med PDF-lag' : ''} — i Overførsler.`));
  }
}
const name = 'L1';
add('range', k('{v0}–{v1} objects', { v0: 2, v1: 4 }), (l) => pick(l, '2–4 objects', '2–4 objekter'));
add('block editor', k('Close the Block Editor ("{v0}") first.', { v0: 'Door' }), (l) => pick(l, 'Close the Block Editor ("Door") first.', 'Luk blok-editoren ("Door") først.'));
add('constraints failed', k('Could not satisfy the constraints with {v0} = {v1}; drawing left unchanged.', { v0: name, v1: '2*w' }), (l) => pick(l,
  `Could not satisfy the constraints with ${name} = 2*w; drawing left unchanged.`, `Bindingerne kan ikke opfyldes med ${name} = 2*w; tegningen er uændret.`));
add('delete variable?', k('Delete variable "{v0}"?', { v0: name }), (l) => pick(l, `Delete variable "${name}"?`, `Slet variablen "${name}"?`));
add('variable in use', k('"{v0}" is used by {v1} constraint(s) and {v2} other variable(s). Delete it anyway?', { v0: name, v1: 2, v2: 1 }), (l) => pick(l,
  `"${name}" is used by 2 constraint(s) and 1 other variable(s). Delete it anyway?`, `"${name}" bruges af 2 binding(er) og 1 anden/andre variabel(er). Slet alligevel?`));
add('delete variable', k('Delete variable {v0}', { v0: name }), (l) => pick(l, `Delete variable ${name}`, `Slet variablen ${name}`));
add('loaded differs', k('Loaded {v0}. The open drawing differs from the copy saved in the set, so the set keeps its saved copy.', { v0: 'a.f2d' }), (l) => pick(l,
  'Loaded a.f2d. The open drawing differs from the copy saved in the set, so the set keeps its saved copy.',
  'Indlæste a.f2d. Den åbne tegning er forskellig fra kopien i sættet, så sættet beholder sin gemte kopi.'));
add('loaded set', k('Loaded sheet set {v0}.', { v0: 'S' }), (l) => pick(l, 'Loaded sheet set S.', 'Indlæste tegningssættet S.'));
add('move up', k('Move {v0} up', { v0: 'A-101' }), (l) => pick(l, 'Move A-101 up', 'Flyt A-101 op'));
add('move down', k('Move {v0} down', { v0: 'A-101' }), (l) => pick(l, 'Move A-101 down', 'Flyt A-101 ned'));
add('remove', k('Remove {v0}', { v0: 'A-101' }), (l) => pick(l, 'Remove A-101', 'Fjern A-101'));
add('saved f2dst', k('Saved "{v0}.f2dst" to your Downloads folder.', { v0: 'Set' }), (l) => pick(l, 'Saved "Set.f2dst" to your Downloads folder.', 'Gemt "Set.f2dst" i mappen Overførsler.'));

describe('trBi wrapper texts moved to the UI catalogs', () => {
  it('reads exactly as before in English and Danish', () => {
    const diffs: string[] = [];
    for (const [label, next, old] of cases) {
      for (const lang of ['en', 'da'] as const) {
        if (next(lang) !== old(lang)) diffs.push(`${label} [${lang}]\n  now: ${next(lang)}\n  was: ${old(lang)}`);
      }
    }
    expect(diffs).toEqual([]);
  });

  it('is translated in every other UI language', () => {
    const untranslated: string[] = [];
    for (const [label, next] of cases) {
      const en = next('en');
      for (const lang of OTHER) {
        const text = next(lang);
        if (text === en || /\{v\d+\}/.test(text)) untranslated.push(`${label} [${lang}]: ${text}`);
      }
    }
    expect(untranslated).toEqual([]);
  });
});
