import { trFmt, type AppLanguage } from '@core/i18n';
import type { CutDepthComparison } from '@cam/camDepthCheck';
import type { LeftOutDetail } from '@cam/camHoleJob';
import type { CamContourIssue } from '@cam/camOps';

// CNC / CAM Studio messages with a count, size or name. The English phrase with {v0} placeholders is the
// catalog key (src/locales/ui/*.json), so every UI language can translate it; English and Danish read exactly
// as before. A count of 1 has its own key wherever Danish (or English) words it differently in the singular.

type Vars = Record<string, string | number>;
const f = (key: string, vars: Vars, lang: AppLanguage) => trFmt(key, vars, lang);

export const camMovedBordersText = (n: number, lang: AppLanguage) => n === 1
  ? f('Moved 1 border outline to layer DEFPOINTS (never cut). The parts inside are now parts.', {}, lang)
  : f('Moved {v0} border outlines to layer DEFPOINTS (never cut). The parts inside are now parts.', { v0: n }, lang);

/** History line of "Move to DEFPOINTS" in CNC / CAM Studio. Logged in English; commandHistoryLine translates it. */
export const camBordersMovedLog = (n: number) =>
  `CNC / CAM: moved ${n} sheet border ${n === 1 ? 'outline' : 'outlines'} to layer DEFPOINTS — the parts inside are cut as parts again.`;

/** History line of step 3 (kerf toolpaths). Logged in English; commandHistoryLine translates it. */
export const camKerfCompLog = (outer: number, holes: number, width: number, units: string, layer: string) =>
  `KERFCOMP: ${outer} outer + ${holes} hole ${outer + holes === 1 ? 'toolpath' : 'toolpaths'} offset by ±${(width / 2).toFixed(3)} ${units} on layer ${layer}.`;

export const camInterferenceText = (n: number, lang: AppLanguage) =>
  f('{v0} outlines are closer than the cutter to a neighbour — the cutter would cut into them. Move the parts at least one cutter width apart (e.g. nest them with that spacing).', { v0: n }, lang);

export const camStaleKerfText = (n: number, lang: AppLanguage) => n === 1
  ? f('1 kerf toolpath is out of date (the outline changed after step 3, e.g. dog-bones added). Apply step 3 again.', {}, lang)
  : f('{v0} kerf toolpaths are out of date (the outline changed after step 3, e.g. dog-bones added). Apply step 3 again.', { v0: n }, lang);

export const camMissingKerfText = (n: number, lang: AppLanguage) => n === 1
  ? f('1 outline has no kerf toolpath while the others do (the scope changed after step 3). Apply step 3 again.', {}, lang)
  : f('{v0} outlines have no kerf toolpath while the others do (the scope changed after step 3). Apply step 3 again.', { v0: n }, lang);

/** Lower-case clause; it is shown after "Parts are" / "the bit would". */
export const camOnTheLineText = (dia: number, units: string, lang: AppLanguage) =>
  f('cut ON the line: parts come out {v0} {v1} smaller and holes {v0} {v1} bigger — apply step 3 for the Ø{v0} {v1} bit first for true-size parts', { v0: dia, v1: units }, lang);

export const camKerfWidthWrongText = (widths: string, dia: number, units: string, lang: AppLanguage) =>
  f('The kerf toolpaths were made for a {v0} {v1} cutter, but the step 4 bit is Ø{v2} {v1} — the parts would come out the wrong size.', { v0: widths, v1: units, v2: dia }, lang);

export const camDoubleCompText = (comp: string, lang: AppLanguage) =>
  f('Radius compensation {v0} would offset the kerf toolpaths a second time. Set Radius compensation to None (Advanced), or delete the kerf toolpaths.', { v0: comp }, lang);

export const camFileKerfWidthText = (widths: string, kerf: number, units: string, lang: AppLanguage) =>
  f('The kerf toolpaths were made for a {v0} {v1} kerf, but the step 3 cutter is {v2} {v1}.', { v0: widths, v1: units, v2: kerf }, lang);

export const camCompensationNoteText = (comp: string, lang: AppLanguage) =>
  f('The preview shows the programmed contour before {v0}. The CNC controller calculates the cutter-centre path using its tool table. Check the diameter there before cutting.', { v0: comp }, lang);

export const camChooseDrillCycleText = (n: number, lang: AppLanguage) => n === 1
  ? f('The selection holds 1 drill point: choose a Drill cycle (G81 / G83) in step 4 to drill it.', {}, lang)
  : f('The selection holds {v0} drill points: choose a Drill cycle (G81 / G83) in step 4 to drill them.', { v0: n }, lang);

/** "3 toolpaths, 2 passes". */
export const camToolpathCountText = (paths: number, passes: number, lang: AppLanguage) =>
  f(paths === 1
    ? (passes === 1 ? '{v0} toolpath, {v1} pass' : '{v0} toolpath, {v1} passes')
    : (passes === 1 ? '{v0} toolpaths, {v1} pass' : '{v0} toolpaths, {v1} passes'), { v0: paths, v1: passes }, lang);

export const camPartsOnTheLineText = (onTheLine: string, lang: AppLanguage) => f('⚠ Parts are {v0}.', { v0: onTheLine }, lang);

export const camSimulatedText = (
  paths: number, passes: number, cut: string, rapid: string, units: string, onTheLine: string | null, lang: AppLanguage,
) => f('Simulated {v0}: cut {v1} {v2}, rapid moves {v3} {v2}.{v4}', {
  v0: camToolpathCountText(paths, passes, lang), v1: cut, v2: units, v3: rapid,
  v4: onTheLine === null ? '' : ` ${camPartsOnTheLineText(onTheLine, lang)}`,
}, lang);

export const camGcodeBlockedText = (reason: string, lang: AppLanguage) => f('G-code export blocked: {v0}', { v0: reason }, lang);

export const camGcodeExportedText = (post: string, format: string, paths: number, passes: number, arcs: number, lang: AppLanguage) => {
  const vars = { v0: post, v1: format, v2: camToolpathCountText(paths, passes, lang), v3: arcs };
  if (arcs === 0) return f('Exported {v0} G-code ({v1}): {v2}.', vars, lang);
  return arcs === 1
    ? f('Exported {v0} G-code ({v1}): {v2}, 1 G2/G3 arc move.', vars, lang)
    : f('Exported {v0} G-code ({v1}): {v2}, {v3} G2/G3 arc moves.', vars, lang);
};

export const camSkippedNarrowText = (n: number, lang: AppLanguage) => n === 1
  ? f('1 outline narrower than the cutter is NOT in the file.', {}, lang)
  : f('{v0} outlines narrower than the cutter are NOT in the file.', { v0: n }, lang);

/** G-code export message. */
export const camDrilledText = (n: number, cycle: string, lang: AppLanguage) => n === 1
  ? f('1 round hole the bit size (±0.5 %) is drilled ({v1}).', { v1: cycle }, lang)
  : f('{v0} round holes the bit size (±0.5 %) are drilled ({v1}).', { v0: n, v1: cycle }, lang);

/** Same English as camDrilledText, but the cut-scope summary words the plural differently in Danish (context key). */
export const camScopeDrilledText = (n: number, cycle: string, lang: AppLanguage) => n === 1
  ? f('1 round hole the bit size (±0.5 %) is drilled ({v1}).', { v1: cycle }, lang)
  : trFmt('{v0} round holes the bit size (±0.5 %) are drilled ({v1}).', { v0: n, v1: cycle }, lang, 'camScope');

export const camExportBlockedText = (reason: string, lang: AppLanguage) => f('Export blocked: {v0}', { v0: reason }, lang);

export const camCutFileExportedText = (paths: number, kind: string, kerf: boolean, units: string, skipped: number, lang: AppLanguage) => {
  const vars = {
    v0: paths, v1: kind, v2: units,
    v3: skipped === 0 ? ''
      : skipped === 1 ? f('; 1 outline narrower than the cutter is NOT in the file', {}, lang)
        : f('; {v0} outlines narrower than the cutter are NOT in the file', { v0: skipped }, lang),
  };
  if (paths === 1) {
    return kerf
      ? f('Exported 1 cut path as {v1} (kerf-compensated toolpaths) in {v2}{v3}. Load it in your laser / plasma software.', vars, lang)
      : f('Exported 1 cut path as {v1} (on the line — apply step 3 first for a true-size cut) in {v2}{v3}. Load it in your laser / plasma software.', vars, lang);
  }
  return kerf
    ? f('Exported {v0} cut paths as {v1} (kerf-compensated toolpaths) in {v2}{v3}. Load it in your laser / plasma software.', vars, lang)
    : f('Exported {v0} cut paths as {v1} (on the line — apply step 3 first for a true-size cut) in {v2}{v3}. Load it in your laser / plasma software.', vars, lang);
};

export const camNoToolpathsText = (n: number, width: number, units: string, lang: AppLanguage) => n === 1
  ? f('No toolpaths made: 1 outline is narrower than the {v1} {v2} cutter. Use a smaller cutter, or widen it.', { v1: width, v2: units }, lang)
  : f('No toolpaths made: {v0} outlines are narrower than the {v1} {v2} cutter. Use a smaller cutter, or widen them.', { v0: n, v1: width, v2: units }, lang);

/** The three kerf notes start with a space: they follow another sentence. */
export const camExactFitNote = (n: number, lang: AppLanguage) =>
  ` ${n === 1
    ? f('1 outline with a slot, notch or hole exactly the cutter width is cut as an exact fit.', {}, lang)
    : f('{v0} outlines with a slot, notch or hole exactly the cutter width are cut as an exact fit.', { v0: n }, lang)}`;

export const camTooNarrowNote = (n: number, drills: boolean, lang: AppLanguage) => {
  if (n === 1) {
    return ` ${drills
      ? f('1 outline is narrower than the cutter and gets no toolpath — it is left out of the cut. Use a smaller cutter for it (round holes the bit size, ±0.5 %, are drilled).', {}, lang)
      : f('1 outline is narrower than the cutter and gets no toolpath — it is left out of the cut. Use a smaller cutter for it.', {}, lang)}`;
  }
  return ` ${drills
    ? f('{v0} outlines are narrower than the cutter and get no toolpath — they are left out of the cut. Use a smaller cutter for them (round holes the bit size, ±0.5 %, are drilled).', { v0: n }, lang)
    : f('{v0} outlines are narrower than the cutter and get no toolpath — they are left out of the cut. Use a smaller cutter for them.', { v0: n }, lang)}`;
};

export const camRoundedNote = (n: number, lang: AppLanguage) =>
  ` ${n === 1
    ? f('1 outline has an inside corner, step or curve the cutter cannot follow exactly — it comes out at the cutter radius (DOGBONE for square inside corners).', {}, lang)
    : f('{v0} outlines have an inside corner, step or curve the cutter cannot follow exactly — it comes out at the cutter radius (DOGBONE for square inside corners).', { v0: n }, lang)}`;

export const camKerfRemovedText = (n: number, width: number, units: string, lang: AppLanguage) => n === 1
  ? f('Removed 1 earlier kerf path — no outline in scope fits the {v1} {v2} cutter.', { v1: width, v2: units }, lang)
  : f('Removed {v0} earlier kerf paths — no outline in scope fits the {v1} {v2} cutter.', { v0: n, v1: width, v2: units }, lang);

/** One count of the kerf summary: the singular key for 1, the plural key for every other count (0 too). */
const kerfCount = (n: number, one: string, many: string, lang: AppLanguage) =>
  n === 1 ? trFmt(one, {}, lang, 'camKerf') : trFmt(many, { v0: n }, lang, 'camKerf');

export const camKerfReadyText = (layer: string, outer: number, holes: number, replaced: number, lang: AppLanguage) => {
  const vars = {
    v0: layer,
    v1: kerfCount(outer, '1 outer', '{v0} outer', lang),
    v2: kerfCount(holes, '1 hole', '{v0} holes', lang),
    v3: replaced > 0 ? kerfCount(replaced, '1 earlier path replaced', '{v0} earlier paths replaced', lang) : '',
  };
  return replaced > 0
    ? f('Kerf toolpaths ready on layer {v0}: {v1} and {v2}, {v3}. Step 4 now cuts these paths.', vars, lang)
    : f('Kerf toolpaths ready on layer {v0}: {v1} and {v2}. Step 4 now cuts these paths.', vars, lang);
};

/** Ends with a space: more text follows on the same line. */
export const camSelectedDrillPointsText = (n: number, cycle: string, lang: AppLanguage) => `${n === 1
  ? f('The selection holds 1 drill point — it is drilled with the {v1} cycle.', { v1: cycle }, lang)
  : f('The selection holds {v0} drill points — they are drilled with the {v1} cycle.', { v0: n, v1: cycle }, lang)} `;

/** "3 outlines" in the cut-scope "Selection (…)" choice. */
export const camScopeOutlinesText = (n: number, lang: AppLanguage) => n === 1
  ? trFmt('1 outline', {}, lang, 'camScope')
  : trFmt('{v0} outlines', { v0: n }, lang, 'camScope');

/** "3 part outlines + 2 holes" in the cut-scope summary of step 2. The holes are left out when there are none. */
export const camScopeCountText = (parts: number, holes: number, lang: AppLanguage) => {
  const outlines = parts === 1
    ? trFmt('1 part outline', {}, lang, 'camScope')
    : trFmt('{v0} part outlines', { v0: parts }, lang, 'camScope');
  if (holes === 0) return outlines;
  return `${outlines} + ${holes === 1
    ? trFmt('1 hole', {}, lang, 'camScope')
    : trFmt('{v0} holes', { v0: holes }, lang, 'camScope')}`;
};

/** Ends with a space: more text follows on the same line. */
export const camAddedHolesText = (n: number, lang: AppLanguage) => `${n === 1
  ? f('The 1 hole inside the selected parts is included.', {}, lang)
  : f('The {v0} holes inside the selected parts are included.', { v0: n }, lang)} `;

/**
 * Outlines that enclose the parts. With two or more, the Danish sentence names only the sizes, not the count,
 * so Danish keeps its inline wording there (the catalog key needs every placeholder in every language).
 */
export const camBorderWarningText = (sizes: readonly string[], lang: AppLanguage) => {
  if (sizes.length === 1) {
    return f('The outline {v0} encloses your parts, so they are cut as holes (smaller, no holding tabs). If it is a sheet border — not a part with openings such as a face frame — move it out of the cut:', { v0: sizes[0] }, lang);
  }
  const list = sizes.join(', ');
  if (lang === 'da') return `Emnerne ligger inden for omridsene (${list}) og skæres derfor som huller, med mindre mål og uden holdetappe. Flyt eventuelle pladerammer ud af skærejobbet.`;
  return f('{v0} outlines ({v1}) enclose your parts, so they are cut as holes (smaller, no holding tabs). If they are sheet borders — not a part with openings such as a face frame — move them out of the cut:', { v0: sizes.length, v1: list }, lang);
};

export const camMoveBorderText = (size: string, at: string, lang: AppLanguage) =>
  f('Move {v0} {v1} to DEFPOINTS (never cut)', { v0: size, v1: at }, lang);

export const camMoveAllBordersText = (n: number, lang: AppLanguage) =>
  f('Move all {v0} to DEFPOINTS (never cut)', { v0: n }, lang);

export const camReferenceLayerText = (n: number, layer: string, lang: AppLanguage) => n === 1
  ? f('{v0} closed outline on layer {v1}', { v0: n, v1: layer }, lang)
  : f('{v0} closed outlines on layer {v1}', { v0: n, v1: layer }, lang);

/**
 * Outlines too narrow for the cutter: `holes` holes or slots and `parts` parts with a narrow notch. With only one kind
 * the count picks the singular or plural sentence; with both, each count is a singular/plural part (context
 * `camTooSmall::`) of a plural sentence. When `roundHolesOnly` is true (every left-out outline is a round hole), the
 * sentence describes holes smaller than the bit/cutter directly instead of "hole or slot".
 */
export const camTooSmallText = (
  holes: number,
  parts: number,
  routerOnly: boolean,
  dia: number,
  units: string,
  lang: AppLanguage,
  roundHolesOnly = false,
) => {
  const vars = { v0: holes, v1: parts, v2: dia, v3: units };
  if (holes > 0 && parts > 0) {
    const both = {
      ...vars,
      v0: holes === 1 ? trFmt('1 hole or slot', {}, lang, 'camTooSmall') : trFmt('{v0} holes or slots', { v0: holes }, lang, 'camTooSmall'),
      v1: parts === 1
        ? trFmt('1 part with a narrow notch', {}, lang, 'camTooSmall')
        : trFmt('{v0} parts with a narrow notch', { v0: parts }, lang, 'camTooSmall'),
    };
    return routerOnly
      ? f('{v0} and {v1} are narrower than the Ø{v2} {v3} router bit and are left out of the G-code (a laser / plasma file still includes them) — use a smaller bit, or widen them in the drawing.', both, lang)
      : f('{v0} and {v1} are narrower than the cutter and are NOT cut — use a smaller bit, or widen them in the drawing.', both, lang);
  }
  if (routerOnly) {
    if (parts > 0) {
      return parts === 1
        ? f('1 part with a narrow notch is narrower than the Ø{v2} {v3} router bit and is left out of the G-code (a laser / plasma file still includes it) — use a smaller bit, or widen it in the drawing.', vars, lang)
        : f('{v1} parts with a narrow notch are narrower than the Ø{v2} {v3} router bit and are left out of the G-code (a laser / plasma file still includes them) — use a smaller bit, or widen them in the drawing.', vars, lang);
    }
    if (roundHolesOnly) {
      return holes === 1
        ? f('1 hole is smaller than the Ø{v2} {v3} router bit and is left out of the G-code (a laser / plasma file still includes it) — use a smaller bit, or widen it in the drawing.', vars, lang)
        : f('{v0} holes are smaller than the Ø{v2} {v3} router bit and are left out of the G-code (a laser / plasma file still includes them) — use a smaller bit, or widen them in the drawing.', vars, lang);
    }
    return holes === 1
      ? f('1 hole or slot is narrower than the Ø{v2} {v3} router bit and is left out of the G-code (a laser / plasma file still includes it) — use a smaller bit, or widen it in the drawing.', vars, lang)
      : f('{v0} holes or slots are narrower than the Ø{v2} {v3} router bit and are left out of the G-code (a laser / plasma file still includes them) — use a smaller bit, or widen them in the drawing.', vars, lang);
  }
  if (parts > 0) {
    return parts === 1
      ? f('1 part with a narrow notch is narrower than the cutter and is NOT cut — use a smaller bit, or widen it in the drawing.', vars, lang)
      : f('{v1} parts with a narrow notch are narrower than the cutter and are NOT cut — use a smaller bit, or widen them in the drawing.', vars, lang);
  }
  if (roundHolesOnly) {
    return holes === 1
      ? f('1 hole is smaller than the cutter and is NOT cut — use a smaller bit, or widen it in the drawing.', vars, lang)
      : f('{v0} holes are smaller than the cutter and are NOT cut — use a smaller bit, or widen them in the drawing.', vars, lang);
  }
  return holes === 1
    ? f('1 hole or slot is narrower than the cutter and is NOT cut — use a smaller bit, or widen it in the drawing.', vars, lang)
    : f('{v0} holes or slots are narrower than the cutter and are NOT cut — use a smaller bit, or widen them in the drawing.', vars, lang);
};

export const camHiddenKerfText = (n: number, layer: string, lang: AppLanguage) => n === 1
  ? f('1 kerf toolpath is on a hidden {v1} layer and is ignored — show the layer to use it.', { v1: layer }, lang)
  : f('{v0} kerf toolpaths are on a hidden {v1} layer and are ignored — show the layer to use them.', { v0: n, v1: layer }, lang);

export const camKerfLayerHintText = (layer: string, lang: AppLanguage) =>
  f('Toolpaths go on {v0}. Reapplying replaces the toolpaths and keeps your outlines.', { v0: layer }, lang);

export const camReapplyForBitText = (dia: number, units: string, lang: AppLanguage) =>
  f('Re-apply step 3 for the Ø{v0} {v1} bit', { v0: dia, v1: units }, lang);

/** One click in step 3: make the out-of-date toolpaths again for the cutter chosen now. */
export const camReapplyForKerfText = (kerf: number, units: string, lang: AppLanguage) =>
  f('Make the toolpaths again for {v0} {v1}', { v0: kerf, v1: units }, lang);

export const camNoKerfOnTheLineText = (onTheLine: string, lang: AppLanguage) =>
  f('No kerf toolpaths: the bit would {v0}.', { v0: onTheLine }, lang);

export const camMakeKerfForBitText = (dia: number, units: string, lang: AppLanguage) =>
  f('Make Ø{v0} {v1} kerf toolpaths', { v0: dia, v1: units }, lang);

/** gns-cam-laser-01: a part outline or hole drawn twice on top of itself is cut twice (router G-code and laser file). */
export const camDuplicateOutlinesText = (n: number, lang: AppLanguage) => n === 1
  ? f('1 outline is drawn twice on top of itself, so it would be cut twice. Run step 1 (Geometry Doctor) to remove the duplicate.', {}, lang)
  : f('{v0} outlines are drawn twice on top of themselves, so they would be cut twice. Run step 1 (Geometry Doctor) to remove the duplicates.', { v0: n }, lang);

/** gns-cam-laser-01: the whole job has one cut depth, so a blind hole or an engraving is cut through. */
export const camSameDepthText = (depth: number, units: string, lang: AppLanguage) =>
  f('Holes and open paths are cut to the same depth as the parts: {v0} {v1}. A hole or engraving that must stop part way (e.g. a hinge cup) would be cut through. Put it on its own layer and turn that layer off for this file. Then turn it on, select only it, and export it as a separate file with its own depth.', { v0: depth, v1: units }, lang);

// cam-plader-nulpunkt-01: after 2D Nesting, one file per sheet with X0 Y0 at the sheet's lower-left corner.
const sheetItem = (n: number, count: string | number, lang: AppLanguage) => trFmt('sheet {n}: {count}', { n, count }, lang, 'nestFiles');

/** Where X0 Y0 lies and how many files come. `sheets` are 1-based sheet numbers; `rest` = outlines on no sheet. */
export const camOriginNoteText = (sheets: readonly number[], rest: number, unknown: readonly number[], lang: AppLanguage) => {
  // Without a sheet the whole job is one file in the drawing's coordinates
  const files = sheets.length === 0 ? 1 : sheets.length + (rest > 0 ? 1 : 0);
  const out: string[] = [];
  if (sheets.length === 0) out.push(f("X0 Y0 is the drawing's origin: the file uses the drawing's coordinates.", {}, lang));
  else if (sheets.length === 1) out.push(f('X0 Y0 is the lower-left corner of the sheet (sheet {v0}).', { v0: sheets[0] }, lang));
  else out.push(f('X0 Y0 is the lower-left corner of each sheet.', {}, lang));
  if (sheets.length > 1) out.push(f('{v0} sheets: {v1} files (ZIP).', { v0: sheets.length, v1: files }, lang));
  else out.push(files === 1 ? f('1 file.', {}, lang) : f('{v0} files (ZIP).', { v0: files }, lang));
  if (sheets.length > 0 && rest > 0) {
    out.push(rest === 1
      ? f("1 outline is not on a sheet: it goes in its own file in the drawing's coordinates.", {}, lang)
      : f("{v0} outlines are not on a sheet: they go in their own file in the drawing's coordinates.", { v0: rest }, lang));
  }
  for (const n of unknown) {
    out.push(f("Sheet {v0}: the sheet corner is not known (nested with an older version), so its file uses the drawing's coordinates. Nest again to zero it.", { v0: n }, lang));
  }
  return out.join(' ');
};

/** "Sheet 2" (the simulation choice), or "Not on a sheet" for outlines on no sheet. */
export const camSheetName = (n: number | null, lang: AppLanguage) => (n === null ? f('Not on a sheet', {}, lang) : f('Sheet {v0}', { v0: n }, lang));

export const camSimSheetLabel = (lang: AppLanguage) => f('Sheet to simulate', {}, lang);

export const camSavedAsText = (file: string, lang: AppLanguage) => f('Saved as “{v0}”.', { v0: file }, lang);

/** "Toolpaths per file: sheet 1: 10 toolpaths, 1 pass, ≈ 2 min; sheet 2: …" (`n` null = the file of outlines on no sheet). */
export const camPerFileText = (kind: 'gcode' | 'cut', items: readonly { n: number | null; text: string | number }[], lang: AppLanguage) => {
  const list = items.map((i) => (i.n === null ? f('not on a sheet: {v0}', { v0: i.text }, lang) : sheetItem(i.n, i.text, lang))).join('; ');
  return kind === 'gcode' ? f('Toolpaths per file: {v0}.', { v0: list }, lang) : f('Cut paths per file: {v0}.', { v0: list }, lang);
};

/** A sheet's cut reaches past the sheet edge (parts moved after nesting, a long lead-in). */
export const camOffSheetText = (
  n: number, w: number, h: number, units: string, x0: number, x1: number, y0: number, y1: number, lang: AppLanguage,
) => f('⚠ Sheet {v0}: the cut reaches outside the {v1} × {v2} {v3} sheet (X {v4} to {v5}, Y {v6} to {v7}). Check the part positions and the lead-in before cutting.', {
  v0: n, v1: w, v2: h, v3: units, v4: x0, v5: x1, v6: y0, v7: y1,
}, lang);

// cam-tommer-afstand-01: packed parts closer than the router bit needs (pre-check), and the blocked export named.
const n4 = (v: number) => Number(v.toPrecision(4));

/** Shown as soon as the Studio opens on a nest: the gap, the bit and the gap that is needed. */
export const camNestGapText = (gap: number, bit: number, need: number, units: string, tabs: boolean, lang: AppLanguage) => {
  const vars = { v0: n4(gap), v1: n4(bit), v2: n4(need), v3: units };
  return tabs
    ? f('The parts lie {v0} {v3} apart, and the bit is Ø{v1} {v3}. With holding tabs, nest them at least {v2} {v3} apart, or choose a narrower bit.', vars, lang)
    : f('The parts lie {v0} {v3} apart, and the bit is Ø{v1} {v3}, so it would cut into the part next to it. Nest them at least {v2} {v3} apart, or choose a narrower bit.', vars, lang);
};

export const camNestAgainButtonText = (gap: number, units: string, lang: AppLanguage) =>
  f('Nest again {v0} {v1} apart…', { v0: n4(gap), v1: units }, lang);

export const camUseBitButtonText = (bit: number, units: string, lang: AppLanguage) =>
  f('Use the Ø{v0} {v1} bit', { v0: n4(bit), v1: units }, lang);

/** Why the G-code export stopped when a cut would remove the holding tabs of the part next to it (K2). */
export const camTabClashText = (sheet: number | null, gap: number, bit: number, need: number, units: string, lang: AppLanguage) => {
  if (gap <= 1e-9) {
    return sheet === null
      ? f('Two outlines lie on top of each other, so one cuts away the holding tabs of the other. Remove the duplicate in step 1, or set holding tabs to 0.', {}, lang)
      : f('On sheet {v0}, two outlines lie on top of each other, so one cuts away the holding tabs of the other. Remove the duplicate in step 1, or set holding tabs to 0.', { v0: sheet }, lang);
  }
  const vars = { v0: n4(gap), v1: n4(bit), v2: n4(need), v3: units };
  return sheet === null
    ? f('The cut next to a part would cut away its holding tabs: the parts are {v0} {v3} apart, and with holding tabs the Ø{v1} {v3} bit needs at least {v2} {v3} between them.', vars, lang)
    : f('On sheet {v4}, the cut next to a part would cut away its holding tabs: the parts are {v0} {v3} apart, and with holding tabs the Ø{v1} {v3} bit needs at least {v2} {v3} between them.', { ...vars, v4: sheet }, lang);
};

export const camShowTwoPartsText = (lang: AppLanguage) => f('Show the 2 parts on the canvas', {}, lang);

/** After the G-code export: open ends and double paths by the shared cut-path check. A warning; nothing is blocked. */
export const camCutPathWarningText = (openEnds: number, doubles: number, lang: AppLanguage) => {
  const out: string[] = [];
  if (openEnds > 0) out.push(openEnds === 1
    ? f('⚠ 1 open end in the cut: that path does not close, so it is cut as an open line without tabs.', {}, lang)
    : f('⚠ {v0} open ends in the cut: those paths do not close, so they are cut as open lines without tabs.', { v0: openEnds }, lang));
  if (doubles > 0) out.push(doubles === 1
    ? f('⚠ 1 double path in the cut: the bit cuts there twice.', {}, lang)
    : f('⚠ {v0} double paths in the cut: the bit cuts there twice.', { v0: doubles }, lang));
  return out.join(' ');
};

/** Nesting Studio opened by "Nest again" from CNC / CAM Studio. */
export const camNestAgainNoteText = (gap: number, units: string, parts: number, lang: AppLanguage) =>
  f('Nesting again for the router: {v0} {v1} between the parts. Apply to Drawing replaces the earlier nest ({v2} parts) and its kerf toolpaths.', { v0: n4(gap), v1: units, v2: parts }, lang);

// cnc-kun-huller-01: holes selected without their part, the outlines a bit leaves out, and their separate file.

/** Holes selected without their part: the part outline only tells inside from outside. */
export const camReferenceOutlinesText = (n: number, lang: AppLanguage) => n === 1
  ? f('The part outline around these holes only tells inside from outside: it is not cut.', {}, lang)
  : f('The {v0} part outlines around these holes only tell inside from outside: they are not cut.', { v0: n }, lang);

/** The tick box that adds those part outlines to the cut. */
export const camAlsoCutOutlinesText = (n: number, lang: AppLanguage) => n === 1
  ? f('Also cut the part outline', {}, lang)
  : f('Also cut the {v0} part outlines', { v0: n }, lang);

/** "Left out: 8 × Ø4 mm, 1 other shape." — the sizes of the outlines the bit does not fit (drawing units). */
export const camLeftOutSizesText = (sizes: readonly { dia: number | null; count: number }[], units: string, lang: AppLanguage) =>
  f('Left out: {v0}.', {
    v0: sizes
      .map((s) => (s.dia === null
        ? (s.count === 1 ? f('1 other shape', {}, lang) : f('{v0} other shapes', { v0: s.count }, lang))
        : `${s.count} × Ø${n4(s.dia)} ${units}`))
      .join(', '),
  }, lang);

/** The button that sets up the separate file of the left-out outlines (`holes`: all of them are holes). */
export const camHoleFileButtonText = (n: number, holes: boolean, bit: number, units: string, lang: AppLanguage) => {
  const vars = { v0: n, v1: n4(bit), v2: units };
  if (holes) {
    return n === 1
      ? f('Make a separate file for the hole with the Ø{v1} {v2} bit', vars, lang)
      : f('Make a separate file for the {v0} holes with the Ø{v1} {v2} bit', vars, lang);
  }
  return n === 1
    ? f('Make a separate file for the outline with the Ø{v1} {v2} bit', vars, lang)
    : f('Make a separate file for the {v0} outlines with the Ø{v1} {v2} bit', vars, lang);
};

/** After that button: what is selected and chosen, and that the file of the other bit leaves them out. */
export const camHoleFileReadyText = (n: number, bit: number, otherBit: number, units: string, kerfLayer: string | null, lang: AppLanguage) => {
  const vars = { v0: n, v1: n4(bit), v2: units, v3: n4(otherBit) };
  const ready = n === 1
    ? f('Separate file: only the left-out outline is selected, and the Ø{v1} {v2} bit is chosen. Export G-code to save it. The Ø{v3} {v2} file leaves it out, so everything is cut once.', vars, lang)
    : f('Separate file: only the {v0} left-out outlines are selected, and the Ø{v1} {v2} bit is chosen. Export G-code to save it. The Ø{v3} {v2} file leaves them out, so everything is cut once.', vars, lang);
  return kerfLayer === null ? ready : `${ready} ${f('Kerf toolpaths for this bit are made on layer {v0}.', { v0: kerfLayer }, lang)}`;
};

/** Export-time safety net: clear 13-language reason when a sheet-zeroed export is blocked before download. */
export const camSheetSafetyBlockedText = (
  issues: readonly {
    sheet: number;
    reason: 'unsafe-origin' | 'outside-sheet';
    size?: { w: number; h: number };
    extent?: { minX: number; minY: number; maxX: number; maxY: number };
  }[],
  units: string,
  lang: AppLanguage,
): string => {
  const fmt = (v: number) => Number(v.toFixed(3));
  return issues
    .map((issue) => {
      if (issue.reason === 'unsafe-origin') {
        return issue.sheet > 0
          ? f('Export blocked: Sheet {v0} has an uncertain origin (parts were moved, copied, or scaled without a sheet frame). The file was not saved.', { v0: issue.sheet }, lang)
          : f('Export blocked: the sheet origin is uncertain. The file was not saved.', {}, lang);
      }
      const w = fmt(issue.size?.w ?? 0);
      const h = fmt(issue.size?.h ?? 0);
      const x0 = fmt(issue.extent?.minX ?? 0);
      const x1 = fmt(issue.extent?.maxX ?? 0);
      const y0 = fmt(issue.extent?.minY ?? 0);
      const y1 = fmt(issue.extent?.maxY ?? 0);
      return issue.sheet > 0
        ? f('Export blocked: Sheet {v0} reaches outside the {v1} × {v2} {v3} sheet (X {v4} to {v5}, Y {v6} to {v7}). The file was not saved.', {
            v0: issue.sheet, v1: w, v2: h, v3: units, v4: x0, v5: x1, v6: y0, v7: y1,
          }, lang)
        : f('Export blocked: the cut reaches outside the sheets ({v0} × {v1} {v2}, X {v3} to {v4}, Y {v5} to {v6}). The file was not saved.', {
            v0: w, v1: h, v2: units, v3: x0, v4: x1, v5: y0, v6: y1,
          }, lang);
    })
    .join(' ');
};

/** The single recovery action offered when sheet-zeroed export is blocked. */
export const camUseDrawingCoordsButtonText = (lang: AppLanguage) =>
  f("Use the drawing's own coordinates", {}, lang);

/** Confirmation note when the user chose to export in the drawing's own coordinates after a sheet-origin block. */
export const camUsedDrawingCoordsText = (lang: AppLanguage) =>
  f("Exported using the drawing's own coordinates.", {}, lang);

/** Explanation when selected/drawing blocks prevent direct CNC cutting. */
export const camSkippedBlocksText = (n: number, lang: AppLanguage) => n === 1
  ? f('1 block cannot be cut directly — explode it (EXPLODE) or select loose outlines.', {}, lang)
  : f('{v0} blocks cannot be cut directly — explode them (EXPLODE) or select loose outlines.', { v0: n }, lang);

/** Per-layer count of marking / engraving objects left out of a CNC cut. */
export const camSkippedMarkingLayerText = (n: number, layer: string, lang: AppLanguage) => n === 1
  ? f('1 marking object on layer {v1} is left out', { v1: layer }, lang)
  : f('{v0} marking objects on layer {v1} are left out', { v0: n, v1: layer }, lang);

/** Combined explanation for marking / engraving layers left out unless selected alone. */
export const camSkippedMarkingNoteText = (layers: readonly { layer: string; count: number }[], lang: AppLanguage) =>
  f('{v0} (select only marking to cut it).', {
    v0: layers.map((r) => camSkippedMarkingLayerText(r.count, r.layer, lang)).join(', '),
  }, lang);
/** cnc-tekst-udeladt: selected TEXT / MTEXT on a marking layer is never cut — say so, and how it becomes lines. */
export const camSkippedMarkingTextText = (n: number, lang: AppLanguage) => n === 1
  ? f('1 text on a marking layer is not cut: CNC / CAM cuts lines only. Turn it into lines with TXTEXP, or write it as engraving text (ENGRAVETEXT).', {}, lang)
  : f('{v0} texts on marking layers are not cut: CNC / CAM cuts lines only. Turn them into lines with TXTEXP, or write them as engraving text (ENGRAVETEXT).', { v0: n }, lang);
// cnc-standardvaerktoej-01 (A1): visible bit, depth, sheet-thickness comparison and pre-export confirmation.

const camPassLabel = (passes: number, lang: AppLanguage) =>
  passes === 1 ? f('1 pass', {}, lang) : f('{v0} passes', { v0: passes }, lang);

export function camDepthSummaryText(
  info: {
    toolNumber: number;
    dia: number;
    cutDepth: number;
    passes: number;
    sheetThickness: number | null;
    units: 'mm' | 'in';
    cmp: CutDepthComparison;
  },
  lang: AppLanguage,
): string {
  const vars = {
    v0: info.toolNumber,
    v1: n4(info.dia),
    v2: n4(info.cutDepth),
    v3: info.units,
    v4: camPassLabel(info.passes, lang),
    v5: info.sheetThickness !== null ? n4(info.sheetThickness) : 0,
    v6: n4(info.cmp.diff),
  };
  if (info.cmp.status === 'shallower') {
    return f('T{v0} Ø{v1} {v3} · cuts {v2} {v3} deep ({v4}) — {v6} {v3} less than the {v5} {v3} sheet (does not cut through).', vars, lang);
  }
  if (info.cmp.status === 'deeper') {
    return info.cmp.excessive
      ? f('T{v0} Ø{v1} {v3} · cuts {v2} {v3} deep ({v4}) — {v6} {v3} deeper than the {v5} {v3} sheet (cuts deeply into the spoilboard).', vars, lang)
      : f('T{v0} Ø{v1} {v3} · cuts {v2} {v3} deep ({v4}) — {v6} {v3} deeper than the {v5} {v3} sheet (cuts through).', vars, lang);
  }
  if (info.cmp.status === 'equal') {
    return f('T{v0} Ø{v1} {v3} · cuts {v2} {v3} deep ({v4}) — matches the {v5} {v3} sheet thickness (add a small margin to cut cleanly through).', vars, lang);
  }
  return f('T{v0} Ø{v1} {v3} · cuts {v2} {v3} deep ({v4}) — enter sheet thickness to check whether it cuts through.', vars, lang);
}

export const camSetThroughDepthButtonText = (depth: number, units: 'mm' | 'in', lang: AppLanguage) =>
  f('Set depth to {v0} {v1} (cut through)', { v0: n4(depth), v1: units }, lang);

export const camConfirmToolDepthLabel = (
  toolNumber: number,
  dia: number,
  cutDepth: number,
  passes: number,
  units: 'mm' | 'in',
  lang: AppLanguage,
) =>
  f('Confirm bit and depth before saving: T{v0} Ø{v1} {v3}, cut depth {v2} {v3} ({v4})', {
    v0: toolNumber,
    v1: n4(dia),
    v2: n4(cutDepth),
    v3: units,
    v4: camPassLabel(passes, lang),
  }, lang);

export const camConfirmToolDepthRequiredText = (
  toolNumber: number,
  dia: number,
  cutDepth: number,
  units: 'mm' | 'in',
  lang: AppLanguage,
) =>
  f('Check and confirm the bit (T{v0} Ø{v1} {v3}) and cut depth ({v2} {v3}) in step 4 before saving the G-code file.', {
    v0: toolNumber,
    v1: n4(dia),
    v2: n4(cutDepth),
    v3: units,
  }, lang);

// cnc-standardvaerktoej-01 (A3): fixed cut direction (climb vs conventional milling).
export const camCutDirectionText = (mode: 'climb' | 'conventional', lang: AppLanguage) =>
  mode === 'conventional'
    ? f('Cut direction: conventional milling (outer outlines CCW, holes CW).', {}, lang)
    : f('Cut direction: climb milling (outer outlines CW, holes CCW).', {}, lang);

// fokus-cnc-01 (K1, K2, K3): custom bit, safe Re-apply step 3, real skipped-shape reasons, deliberate partial export, Z0 + spindle dwell.

export const camUseKerfBitText = (dia: number, units: string, lang: AppLanguage) =>
  f('Use Ø{v0} {v1} in step 4 (keep step 3 paths)', { v0: n4(dia), v1: units }, lang);

export const camUseKerfBitAppliedText = (dia: number, units: string, lang: AppLanguage) =>
  f('Step 4 bit set to Ø{v0} {v1} to match the step 3 kerf toolpaths (drawing unchanged).', { v0: n4(dia), v1: units }, lang);

export const camReapplyConfirmText = (
  count: number,
  oldW: string,
  newW: number,
  units: string,
  layer: string,
  lang: AppLanguage,
) => count === 1
  ? f('This replaces 1 existing Ø{v1} {v3} toolpath on layer {v4} with Ø{v2} {v3}. Your original outlines and selection stay unchanged, and one Ctrl+Z undoes this.', {
      v1: oldW, v2: n4(newW), v3: units, v4: layer,
    }, lang)
  : f('This replaces {v0} existing Ø{v1} {v3} toolpaths on layer {v4} with Ø{v2} {v3}. Your original outlines and selection stay unchanged, and one Ctrl+Z undoes this.', {
      v0: count, v1: oldW, v2: n4(newW), v3: units, v4: layer,
    }, lang);

export const camReapplyConfirmBtnText = (dia: number, units: string, lang: AppLanguage) =>
  f('Replace paths with Ø{v0} {v1}', { v0: n4(dia), v1: units }, lang);

export const camKerfReplacedText = (
  layer: string,
  oldW: string,
  newW: number,
  units: string,
  outer: number,
  holes: number,
  lang: AppLanguage,
) => f('Replaced Ø{v1} {v3} toolpaths on layer {v0} with Ø{v2} {v3} ({v4} and {v5}). Selection kept — press Ctrl+Z to undo.', {
  v0: layer,
  v1: oldW,
  v2: n4(newW),
  v3: units,
  v4: kerfCount(outer, '1 outer', '{v0} outer', lang),
  v5: kerfCount(holes, '1 hole', '{v0} holes', lang),
}, lang);

export const camSwitchFittingBitText = (dia: number, units: string, lang: AppLanguage) =>
  f('Switch to Ø{v0} {v1} bit (cuts all outlines)', { v0: n4(dia), v1: units }, lang);

export const camSwitchedFittingBitText = (dia: number, units: string, kerfUpdated: boolean, lang: AppLanguage) =>
  kerfUpdated
    ? f('Switched to Ø{v0} {v1} bit and updated step 3 toolpaths so all outlines can be cut (one Ctrl+Z undoes).', { v0: n4(dia), v1: units }, lang)
    : f('Switched to Ø{v0} {v1} bit so all outlines can be cut.', { v0: n4(dia), v1: units }, lang);

/** Detailed human-readable list of skipped shapes with real sizes and true reasons (dog-bone bit mismatch, small hole, narrow cutout). */
export function camLeftOutDetailsText(
  details: readonly LeftOutDetail[],
  bitDia: number,
  units: string,
  lang: AppLanguage,
): string {
  const items: string[] = [];
  const round = new Map<string, { dia: number; count: number }>();
  for (const d of details) {
    if (d.reason === 'round_hole_smaller' && d.dia !== null) {
      const k = String(n4(d.dia));
      const cur = round.get(k) ?? { dia: n4(d.dia), count: 0 };
      cur.count++;
      round.set(k, cur);
    } else if (d.reason === 'dogbone_bit_too_large' && d.dogboneBitDia !== null) {
      const vars = { v0: n4(d.width), v1: n4(d.height), v2: units, v3: n4(d.dogboneBitDia), v4: n4(bitDia) };
      items.push(
        d.isHole
          ? f('Cutout {v0} × {v1} {v2}: dog-bone corners were made for a Ø{v3} {v2} bit, but Ø{v4} {v2} is selected.', vars, lang)
          : f('Part {v0} × {v1} {v2}: dog-bone corners were made for a Ø{v3} {v2} bit, but Ø{v4} {v2} is selected.', vars, lang),
      );
    } else {
      const vars = { v0: n4(d.width), v1: n4(d.height), v2: units, v3: n4(bitDia) };
      items.push(
        d.isHole
          ? f('Cutout {v0} × {v1} {v2} has a narrow section the Ø{v3} {v2} bit cannot fit.', vars, lang)
          : f('Part {v0} × {v1} {v2} has a narrow notch the Ø{v3} {v2} bit cannot fit.', vars, lang),
      );
    }
  }
  const roundParts = [...round.values()]
    .sort((a, b) => a.dia - b.dia)
    .map((r) => f('{v0} × Ø{v1} {v2} hole (smaller than Ø{v3} {v2})', { v0: r.count, v1: r.dia, v2: units, v3: n4(bitDia) }, lang));
  return [...items, ...roundParts].join(' ');
}

export const camConfirmLeftOutLabel = (count: number, lang: AppLanguage) => count === 1
  ? f('Export partial G-code anyway without the 1 left-out outline (deliberate choice)', {}, lang)
  : f('Export partial G-code anyway without the {v0} left-out outlines (deliberate choice)', { v0: count }, lang);

export const camLeftOutExportBlockedText = (count: number, details: string, lang: AppLanguage) => count === 1
  ? f('G-code export paused: 1 outline would be left out ({v1}). Switch bit or fix it above, or tick "Export partial G-code anyway" to continue on purpose.', { v1: details }, lang)
  : f('G-code export paused: {v0} outlines would be left out ({v1}). Switch bit or fix them above, or tick "Export partial G-code anyway" to continue on purpose.', { v0: count, v1: details }, lang);

export const camGcodePartialExportedText = (
  post: string,
  format: string,
  paths: number,
  passes: number,
  skipped: number,
  lang: AppLanguage,
) => skipped === 1
  ? f('⚠ Exported partial {v0} G-code ({v1}): {v2} — 1 outline was NOT included.', {
      v0: post, v1: format, v2: camToolpathCountText(paths, passes, lang),
    }, lang)
  : f('⚠ Exported partial {v0} G-code ({v1}): {v2} — {v3} outlines were NOT included.', {
      v0: post, v1: format, v2: camToolpathCountText(paths, passes, lang), v3: skipped,
    }, lang);

export const camZ0NoteText = (dia: number, units: 'mm' | 'in', spindleRpm: number, lang: AppLanguage) =>
  spindleRpm > 0
    ? f('Z0 is the top surface of the material (Z+ above, Z− cuts down) · File for Ø{v0} {v1} bit · Spindle waits 3 s after M3 to reach speed.', { v0: n4(dia), v1: units }, lang)
    : f('Z0 is the top surface of the material (Z+ above, Z− cuts down) · File for Ø{v0} {v1} bit.', { v0: n4(dia), v1: units }, lang);

export const camThroughDepthHintText = (margin: string, lang: AppLanguage) =>
  f('To cut through, set the cut depth to the material thickness + about {v0}.', { v0: margin }, lang);

export const camSimMoveLabel = (lang: AppLanguage) => trFmt('move', {}, lang, 'camSim');

function fmtCamIssueCoords(issues: readonly CamContourIssue[]): string {
  const uniq: Array<{ x: number; y: number }> = [];
  for (const iss of issues) {
    for (const p of iss.points) {
      if (!uniq.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 1e-3)) uniq.push(p);
    }
  }
  const fmt = (v: number) => String(Number(v.toFixed(2)));
  const shown = uniq.slice(0, 3).map((p) => `(${fmt(p.x)}, ${fmt(p.y)})`);
  if (uniq.length > 3) shown.push(`+${uniq.length - 3}`);
  return shown.join(', ');
}

/** Warning for unclosed, branched, duplicate, or self-intersecting loose contours (with coordinates and held-back holes). */
export const camContourIssuesText = (issues: readonly CamContourIssue[], lang: AppLanguage): string => {
  if (issues.length === 0) return '';
  const open = issues.filter((i) => i.kind === 'open');
  const branched = issues.filter((i) => i.kind === 'branched');
  const dup = issues.filter((i) => i.kind === 'duplicate');
  const selfX = issues.filter((i) => i.kind === 'self-intersecting');
  const parts: string[] = [];
  if (open.length > 0) {
    const at = fmtCamIssueCoords(open);
    parts.push(open.length === 1
      ? f('1 unclosed contour at {v0}', { v0: at }, lang)
      : f('{v0} unclosed contours at {v1}', { v0: open.length, v1: at }, lang));
  }
  if (branched.length > 0) {
    const at = fmtCamIssueCoords(branched);
    parts.push(branched.length === 1
      ? f('1 branched contour at {v0} (not guessed)', { v0: at }, lang)
      : f('{v0} branched contours at {v1} (not guessed)', { v0: branched.length, v1: at }, lang));
  }
  if (dup.length > 0) {
    const at = fmtCamIssueCoords(dup);
    parts.push(dup.length === 1
      ? f('1 contour with duplicate lines at {v0} (not guessed)', { v0: at }, lang)
      : f('{v0} contours with duplicate lines at {v1} (not guessed)', { v0: dup.length, v1: at }, lang));
  }
  if (selfX.length > 0) {
    const at = fmtCamIssueCoords(selfX);
    parts.push(selfX.length === 1
      ? f('1 self-intersecting contour at {v0}', { v0: at }, lang)
      : f('{v0} self-intersecting contours at {v1}', { v0: selfX.length, v1: at }, lang));
  }
  const blocked = new Set(issues.flatMap((i) => i.blockedContourIds)).size;
  const main = f('Not cut: {v0}. Close or clean them in step 1 (Geometry Doctor).', { v0: parts.join(', ') }, lang);
  if (blocked === 0) return main;
  const held = blocked === 1
    ? f('Held back 1 enclosed contour so it is not cut as an outer outline.', {}, lang)
    : f('Held back {v0} enclosed contours so they are not cut as outer outlines.', { v0: blocked }, lang);
  return `${main} ${held}`;
};
