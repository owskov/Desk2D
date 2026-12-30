/**
 * CNC / CAM preview-group commands (`cam_nesting`): GEOMDOCTOR, CUTLIST, DOGBONE and KERFCOMP.
 *
 * Workflow contract (AGENTS.md §7):
 * - verb-first AND noun-first: every command works with or without a prior selection,
 * - GEOMDOCTOR previews its fixes (ghost + highlighted objects) and only edits after "Apply",
 * - CUTLIST asks for material/thickness and is placed on the canvas with a live ghost + OSNAP,
 * - open outlines are always explained with a 1-click Geometry Doctor remediation.
 */
import { decimalMarkForLang } from '@cam/nestSheetOverview';
import { prepareContourTransfer, type ContourReplacement } from './contourTransfer';
import { describeConstraint } from '@parametric/index';
import { cross, dist, dot, len, midpoint, perp, Point2D, sampleArc, samplePolyline, scale, sub } from '@geom/index';
import { CadDocument, entityBBox, isoLinkText, isEntityLocked, type PolylineEntity, parseCommandNumber, trUi, readAppLanguage, runGeometryDoctor, type GeometryDoctorOptions, type GeometryDoctorReport } from '@core/index';
import {
  analyzeCamContours,
  applyDogBoneFillets,
  applyKerfToolpathPlan,
  bitMmToDocUnits,
  kerfPlanChangesDoc,
  CAM_KERF_LAYER,
  expandPartsWithHoles,
  findLikelySheetBorders,
  getCamCutterPresets,
  getKerfPaths,
  getRememberedCamBit,
  resolveCamContourIds,
  isContourInsideAnother,
  parseCamBitDiameter,
  planKerfToolpaths,
  rememberCamBitDiameter,
  type CamContourIssue,
} from '@cam/index';
import {
  ensureNamedLayer,
  cutListCsvFileName,
  cutListToExcelCsv,
  excelCsvFormatFor,
  otherExcelCsvFormat,
  cutListToTableEntity,
  generateWoodworkingCutList,
  getDefaultCutListStock,
  type CutListReport,
} from '@niche/index';
import type { ActiveCommandState, CommandActionResult, CommandPreview } from './commandRunner';
import { historyCount, historyJoin, historyLine, historyLineCount, historyPart, historyWordText, type HistoryText } from '@core/historyMessage';

const UNIT_TO_MM: Record<CadDocument['settings']['units'], number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

/**
 * Geometry Doctor settings for CNC / laser cleanup: close gaps up to 0.05 mm and simplify within 0.02 mm,
 * converted to the drawing's units (an inch drawing must not close 1.27 mm gaps).
 */
export function getCamDoctorOptions(units: CadDocument['settings']['units']): GeometryDoctorOptions {
  const k = 1 / (UNIT_TO_MM[units] ?? 1);
  return { gapTolerance: 0.05 * k, autoFix: true, simplifyTolerance: 0.02 * k, fitArcs: true };
}

const doctorOptions = (doc: CadDocument, scopeIds: readonly string[] | undefined): GeometryDoctorOptions => ({
  ...getCamDoctorOptions(doc.settings.units),
  ...(scopeIds ? { entityIds: scopeIds } : {}),
});

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

// --- Small per-document memo so ghost previews never recompute heavy reports on every mouse move ---
const doctorMemo = new WeakMap<CadDocument, Map<string, GeometryDoctorReport>>();
function doctorReport(doc: CadDocument, scopeIds: readonly string[] | undefined): GeometryDoctorReport {
  const key = scopeIds ? scopeIds.join('|') : '*';
  let perDoc = doctorMemo.get(doc);
  if (!perDoc) {
    perDoc = new Map();
    doctorMemo.set(doc, perDoc);
  }
  let rep = perDoc.get(key);
  if (!rep) {
    rep = runGeometryDoctor(doc, doctorOptions(doc, scopeIds));
    perDoc.clear();
    perDoc.set(key, rep);
  }
  return rep;
}

const cutListMemo = new WeakMap<CadDocument, { key: string; report: CutListReport }>();
/** Without material / thickness the report picks the default itself: the panels' own thickness when they all have one. */
function cutListReport(doc: CadDocument, scopeIds: readonly string[] | undefined, material?: string, thickness?: number, choice?: ActiveCommandState['cutListChoice']): CutListReport {
  const key = `${scopeIds ? scopeIds.join('|') : '*'}::${material ?? '\u0000'}::${thickness ?? '\u0000'}::${choice}`;
  const hit = cutListMemo.get(doc);
  if (hit && hit.key === key) return hit.report;
  const report = generateWoodworkingCutList(doc, scopeIds, {
    commandStock: choice ?? 'suggestion',
    ...(material !== undefined ? { material } : {}),
    ...(thickness !== undefined ? { thickness } : {}),
  });
  cutListMemo.set(doc, { key, report });
  return report;
}

const scopeOf = (state: ActiveCommandState): string[] | undefined =>
  state.entityIds && state.entityIds.length > 0 ? state.entityIds : undefined;

// ============================================================================
// GEOMDOCTOR — preview, then Apply / Cancel
// ============================================================================

/** "Left N loops of loose lines unjoined …" (GEOMETRY_DOCTOR_BRANCH_NOTE) in the UI language. */
function doctorBranchNote(n: number): HistoryText {
  return historyCount(n,
    'Left 1 loop of loose lines unjoined because another line touches or crosses it (a shared edge between two parts, or a divider / score line) – draw each part as its own closed outline (RECTANG or PLINE), or delete the divider, then run Geometry Doctor again.',
    'Left {count} loops of loose lines unjoined because another line touches or crosses them (a shared edge between two parts, or a divider / score line) – draw each part as its own closed outline (RECTANG or PLINE), or delete the divider, then run Geometry Doctor again.');
}

/** " N hidden objects were skipped." (the OVERKILL sentence) when Geometry Doctor left hidden objects alone, else ''. */
function doctorHiddenNote(r: GeometryDoctorReport): HistoryText | '' {
  const hidden = r.hiddenSkipped ?? 0;
  return hidden > 0
    ? historyPart(' {note}', { note: historyCount(hidden, '1 hidden object was skipped.', '{count} hidden objects were skipped.') })
    : '';
}

/** Future-tense list of the fixes a preview will apply (English in the prompt, the UI language in the history). */
function doctorPlan(r: GeometryDoctorReport): HistoryText {
  const parts: HistoryText[] = [];
  if (r.loopsClosed > 0) parts.push(historyCount(r.loopsClosed, 'close 1 nearly-closed outline', 'close {count} nearly-closed outlines'));
  if (r.outlinesJoined > 0) parts.push(historyCount(r.outlinesJoined, 'join loose lines into 1 closed outline', 'join loose lines into {count} closed outlines'));
  if (r.zeroLengthRemoved > 0) parts.push(historyCount(r.zeroLengthRemoved, 'delete 1 zero-length object', 'delete {count} zero-length objects'));
  if (r.duplicatesRemoved > 0) parts.push(historyCount(r.duplicatesRemoved, 'delete 1 duplicate', 'delete {count} duplicates'));
  if (r.collinearMerged > 0) parts.push(historyCount(r.collinearMerged, 'merge 1 overlapping line', 'merge {count} overlapping lines'));
  if (r.verticesCleaned > 0) parts.push(historyCount(r.verticesCleaned, 'drop 1 repeated corner point', 'drop {count} repeated corner points'));
  if (r.microGapsHealed > 0) parts.push(historyCount(r.microGapsHealed, 'heal 1 micro-gap', 'heal {count} micro-gaps'));
  if (r.polylinesSimplified > 0) parts.push(historyCount(r.polylinesSimplified, 'simplify 1 noisy polyline', 'simplify {count} noisy polylines'));
  const open = r.remainingOpenLoops.length;
  const branched = r.outlinesBranched ?? 0;
  return historyPart('{fixes}{open}{branch}{hidden}', {
    fixes: parts.length > 0 ? historyPart('{list}.', { list: historyJoin(parts) }) : historyPart('nothing to join.'),
    open: open > 0 ? historyCount(open, ' 1 open endpoint will remain.', ' {count} open endpoints will remain.') : '',
    branch: branched > 0 ? historyPart(' {note}', { note: doctorBranchNote(branched) }) : '',
    hidden: doctorHiddenNote(r),
  });
}

/** The Geometry Doctor summary without its "Geometry Doctor: " prefix (formatGeometryDoctorSummary) in the UI language. */
export function doctorSummary(r: GeometryDoctorReport): HistoryText {
  const parts: HistoryText[] = [];
  if (r.zeroLengthRemoved > 0) parts.push(historyCount(r.zeroLengthRemoved, 'removed 1 zero-length object', 'removed {count} zero-length objects'));
  if (r.duplicatesRemoved > 0) parts.push(historyCount(r.duplicatesRemoved, 'removed 1 duplicate', 'removed {count} duplicates'));
  if (r.collinearMerged > 0) parts.push(historyCount(r.collinearMerged, 'merged 1 overlapping line', 'merged {count} overlapping lines'));
  if (r.verticesCleaned > 0) parts.push(historyCount(r.verticesCleaned, 'removed 1 repeated corner point', 'removed {count} repeated corner points'));
  if (r.microGapsHealed > 0) parts.push(historyCount(r.microGapsHealed, 'healed 1 micro-gap', 'healed {count} micro-gaps'));
  if (r.loopsClosed > 0) parts.push(historyCount(r.loopsClosed, 'closed 1 nearly-closed outline', 'closed {count} nearly-closed outlines'));
  if (r.outlinesJoined > 0) parts.push(historyCount(r.outlinesJoined, 'joined loose lines into 1 closed outline', 'joined loose lines into {count} closed outlines'));
  if (r.polylinesSimplified > 0) parts.push(historyCount(r.polylinesSimplified, 'simplified 1 noisy polyline', 'simplified {count} noisy polylines'));
  const open = r.remainingOpenLoops.length;
  const branched = r.outlinesBranched ?? 0;
  return historyPart('{fixes}. {open}{branch}{hidden}', {
    fixes: parts.length > 0 ? historyJoin(parts) : historyPart('nothing to fix'),
    open: open === 0 ? historyPart('No open endpoints remain.')
      : historyCount(open, '1 open endpoint remain (join or close them before cutting).', '{count} open endpoints remain (join or close them before cutting).'),
    branch: branched > 0 ? historyPart(' {note}', { note: doctorBranchNote(branched) }) : '',
    hidden: doctorHiddenNote(r),
  });
}

function doctorLogs(report: GeometryDoctorReport, summary: string): string[] {
  return report.outlinesPartlyLinked ? [summary, isoLinkText('partialOutline')] : [summary];
}

/**
 * `then`: continue with CUTLIST after Apply (CUTLIST → Fix → Apply → cut list again, no dead end).
 * `thenScope`: the cut list's own scope (undefined = whole drawing), carried through the repair.
 */
function startGeometryDoctor(
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
  then?: 'CUTLIST' | 'DOGBONE',
  thenScope?: readonly string[],
): CommandActionResult {
  const scopeIds = selectedIds.size > 0 ? [...selectedIds] : undefined;
  const report = doctorReport(doc, scopeIds);
  const where = scopeIds ? historyCount(scopeIds.length, '1 selected object', '{count} selected objects') : historyPart('the whole drawing');
  if (report.changedIds.length === 0 && report.removedIds.length === 0) {
    return { nextState: null, executed: true, logs: doctorLogs(report, historyLine('GEOMDOCTOR ({where}): {summary}', { where, summary: doctorSummary(report) })) };
  }
  return {
    nextState: {
      name: 'GEOMDOCTOR',
      step: 0,
      mode: 'CONFIRM',
      prompt: `GEOMDOCTOR (${where}) will fix: ${historyWordText(doctorPlan(report))} Red dashed lines are removed; the preview shows the repaired outlines. Apply? [Apply fixes/Cancel] <Apply fixes>:`,
      options: [
        { label: 'Apply fixes', keyword: 'APPLY' },
        { label: 'Cancel', keyword: 'CANCEL' },
      ],
      points: [],
      entityIds: scopeIds ?? [],
      ...(then ? { pendingText: `${then}|${thenScope ? thenScope.join(',') : '*'}` } : {}),
    },
    logs: doctorLogs(report, historyLine('GEOMDOCTOR preview (nothing changed yet): {plan}', { plan: doctorPlan(report) })),
  };
}

function handleGeometryDoctorInput(state: ActiveCommandState, up: string, doc: CadDocument): CommandActionResult {
  const scopeIds = scopeOf(state);
  if (up === 'CANCEL' || up === 'C' || up === 'N' || up === 'NO') {
    return { nextState: null, logs: ['GEOMDOCTOR: Cancelled — drawing unchanged.'] };
  }
  if (up !== '' && up !== 'APPLY' && up !== 'A' && up !== 'Y' && up !== 'YES') {
    return { nextState: state, logs: ['GEOMDOCTOR: Type Apply (or press Enter) to fix, or Cancel.'] };
  }
  const report = doctorReport(doc, scopeIds);
  const logs = doctorLogs(report, historyLine('GEOMDOCTOR: {summary} (Ctrl+Z to undo)', { summary: doctorSummary(report) }));
  const removed = new Set(report.removedIds);
  const before = new Set(doc.entities.map((e) => e.id));
  // Outlines the doctor joined replace the loose pieces they were made from — they stay in the user's scope
  const carryScope = (ids: readonly string[]) => {
    const out = new Set(ids.filter((id) => id && !removed.has(id)));
    for (const id of report.changedIds) if (!before.has(id)) out.add(id);
    return out;
  };
  const then = state.pendingText?.startsWith('CUTLIST|') ? 'CUTLIST' : state.pendingText?.startsWith('DOGBONE|') ? 'DOGBONE' : null;
  if (then) {
    // Continue straight back into the command that asked for the repair, on the repaired drawing, with its own scope
    const rawScope = state.pendingText!.slice(then.length + 1);
    const nextScope = rawScope === '*' ? new Set<string>() : carryScope(rawScope.split(','));
    const next = then === 'CUTLIST' ? startCutList(report.doc, nextScope) : startDogbone(report.doc, nextScope);
    return {
      ...next,
      // Commit exactly the repaired drawing the cut list was started on (re-running the repair would mint new ids)
      docPatch: (d) => (d === doc ? report.doc : runGeometryDoctor(d, doctorOptions(d, scopeIds)).doc),
      pushUndo: true,
      selection: next.selection ?? new Set(),
      logs: [...logs, ...(next.logs ?? [])],
    };
  }
  return {
    nextState: null,
    // Commit exactly the previewed repair, so the restored selection matches the committed ids
    docPatch: (d) => (d === doc ? report.doc : runGeometryDoctor(d, doctorOptions(d, scopeIds)).doc),
    pushUndo: true,
    // Restore the user's own scope selection (empty for the whole drawing) so the preview highlight never leaks
    // into the next command's noun-first scope — joined outlines replace the loose pieces they were made from.
    selection: scopeIds ? carryScope(scopeIds) : new Set<string>(),
    logs,
  };
}

function geometryDoctorPreview(state: ActiveCommandState, doc: CadDocument): CommandPreview {
  const report = doctorReport(doc, scopeOf(state));
  const changed = new Set(report.changedIds);
  const entities = report.doc.entities.filter((e) => changed.has(e.id));
  // Removed objects are drawn as red dashed outlines so the user sees what will disappear
  const rubberBands: CommandPreview['rubberBands'] = [];
  const removed = new Set(report.removedIds);
  const red = (pts: readonly Point2D[], closed: boolean) => {
    for (let i = 0; i + 1 < pts.length; i++) rubberBands.push({ p1: pts[i], p2: pts[i + 1], color: '#ef4444', dashed: true });
    if (closed && pts.length > 2) rubberBands.push({ p1: pts[pts.length - 1], p2: pts[0], color: '#ef4444', dashed: true });
  };
  for (const e of doc.entities) {
    if (!removed.has(e.id) || rubberBands.length > 4000) continue;
    if (e.type === 'line') red([e.p1, e.p2], false);
    else if (e.type === 'polyline' && e.vertices.length >= 2) red(samplePolyline(e.vertices, e.closed), false);
    else if (e.type === 'arc') red(sampleArc(e, 24), false);
    else if (e.type === 'circle') red(sampleArc({ center: e.center, radius: e.radius, startAngle: 0, endAngle: Math.PI * 2, clockwise: false }, 32), false);
  }
  return { entities, rubberBands };
}

// ============================================================================
// CUTLIST — material & thickness, then canvas placement with ghost
// ============================================================================

function cutListStockOptions(units: CadDocument['settings']['units']): Array<{ label: string; keyword: string }> {
  const lang = readAppLanguage();
  const plywood = trUi('Plywood', lang, 'cutListTable');
  const acrylic = trUi('Acrylic', lang, 'cutListTable');
  const toDoc = (mm: number) => Number((mm / UNIT_TO_MM[units]).toPrecision(4));
  if (units === 'in') {
    return [
      { label: `${plywood} 3/4"`, keyword: `${plywood} 0.75` },
      { label: `${plywood} 1/2"`, keyword: `${plywood} 0.5` },
      { label: 'MDF 5/8"', keyword: 'MDF 0.625' },
      { label: `${acrylic} 1/8"`, keyword: `${acrylic} 0.125` },
    ];
  }
  const option = (name: string, mm: number) => ({
    label: `${name} ${toDoc(mm)} ${units}`, keyword: `${name} ${toDoc(mm)}`,
  });
  return [option(plywood, 18), option(plywood, 12), option('MDF', 16), option(acrylic, 3)];
}

function openOutlineNote(n: number): HistoryText {
  return historyCount(n, '1 open outline skipped — a panel must be a closed shape to be measured',
    '{count} open outlines skipped — a panel must be a closed shape to be measured');
}

function startCutList(doc: CadDocument, selectedIds: ReadonlySet<string>): CommandActionResult {
  const scopeIds = selectedIds.size > 0 ? [...selectedIds] : undefined;
  // The default is the panels' own thickness when they all have one (a 6 mm box stays 6 mm, material left open);
  // the 18 mm plywood suggestion only stands for panels without a thickness of their own.
  const report = cutListReport(doc, scopeIds);
  const stock = {
    material: report.material === 'Plywood' ? trUi('Plywood', readAppLanguage(), 'cutListTable') : report.material,
    thickness: report.thickness,
  };
  const openIds = report.skippedOpenIds;
  const borders = findLikelySheetBorders(doc, scopeIds);
  const borderNote =
    borders.length > 0
      ? historyCount(borders.length,
        ' ⚠ 1 outline encloses other panels, so those count as holes — if it is the sheet border, put it on layer DEFPOINTS.',
        ' ⚠ {count} outlines enclose other panels, so those count as holes — if it is the sheet border, put it on layer DEFPOINTS.')
      : '';
  if (report.rows.length === 0) {
    if (openIds.length > 0) {
      return {
        nextState: {
          name: 'CUTLIST',
          step: 0,
          mode: 'FIXOPEN',
          prompt: `CUTLIST: No closed panels found — ${openOutlineNote(openIds.length)}. Close them with Geometry Doctor? [Fix with Geometry Doctor/Cancel] <Fix>:`,
          options: [
            { label: `Fix ${plural(openIds.length, 'open outline')} (Geometry Doctor)`, keyword: 'FIX' },
            { label: 'Cancel', keyword: 'CANCEL' },
          ],
          points: [],
          entityIds: scopeIds ?? [],
        },
        selection: new Set(openIds),
        logs: [historyLine('CUTLIST: {note} (highlighted).', { note: openOutlineNote(openIds.length) })],
      };
    }
    return {
      nextState: null,
      ...(borders.length > 0 ? { selection: new Set(borders) } : {}),
      outcome: {cmd:'CUTLIST', summary:'No panels found. Draw a closed polyline, rectangle or circle, then run CUTLIST again.', tone:'warn',zero:true},
      logs: [historyLine('CUTLIST: No panels found. Draw each panel as a closed polyline, rectangle or circle — cut-outs inside a panel are counted as its holes automatically.{note}', { note: borderNote })],
    };
  }
  const u = doc.settings.units;
  const found = historyPart('{panels}{holes}', {
    panels: historyCount(report.panelCount, '1 panel', '{count} panels'),
    holes: !report.holeCount ? '' : report.panelCount === 1
      ? historyCount(report.holeCount, ', 1 hole', ', {count} holes')
      : historyCount(report.holeCount, ' (+1 hole counted inside panels)', ' (+{count} holes counted inside panels)'),
  });
  const openPart = openIds.length > 0 ? historyPart(' · {note}', { note: openOutlineNote(openIds.length) }) : '';
  const exampleThickness = u === 'in' ? '0.5' : u === 'ft' ? '0.05' : u === 'cm' ? '0.9' : u === 'm' ? '0.009' : '9';
  return {
    nextState: {
      name: 'CUTLIST',
      step: 0,
      mode: 'MATERIAL',
      prompt: `CUTLIST: ${historyWordText(found)}${openPart}.${borderNote} Material and thickness (${u}) <${report.openNestedStock ? '—' : [stock.material, stock.thickness].filter((x) => x !== '').join(' ')}>, e.g. "Birch ${exampleThickness}":`,
      options: [
        ...cutListStockOptions(u),
        ...(openIds.length > 0 ? [{ label: `Fix ${plural(openIds.length, 'open outline')} first`, keyword: 'FIX' }] : []),
      ],
      points: [],
      entityIds: scopeIds ?? [],
      pendingText: stock.material,
      numbers: [stock.thickness],
    },
    logs: [
      historyLine('CUTLIST: Found {found}{open}.', { found, open: openPart }),
      ...(report.ownThicknessCount === 0 ? [] : report.thicknessesMm.length >= 2 && report.ownThicknessCount >= report.panelCount
        ? [historyLine('CUTLIST: The panels have their own thicknesses ({thicknesses} {units}), and they are kept. A material you type goes to the panels of the thickness you type, e.g. "Birch {thickness}".', {
          thicknesses: report.thicknessesMm.map((mm) => Number((mm / UNIT_TO_MM[u]).toPrecision(4))).join(' / '), units: u, thickness: stock.thickness,
        })]
        : report.ownThicknessCount >= report.panelCount
        ? [historyLine('CUTLIST: Every panel has its own thickness ({thickness} {units}), and it is kept. The material stays open unless you type one.', { thickness: stock.thickness, units: u })]
        : [historyLine('CUTLIST: {count} panels keep their own thickness. The material and thickness you choose apply to the other {rest}.', { count: report.ownThicknessCount, rest: report.panelCount - report.ownThicknessCount })]),
    ],
  };
}

function parseStock(raw: string, units: CadDocument['settings']['units']): { material?: string; thickness?: number } | null {
  const m = /^(.*?)[\s,;]*((?:\d+\s+)?\d+\/\d+|\d+(?:[.,]\d+)?)\s*(mm|cm|m|in|"|ft)?\s*$/i.exec(raw.trim());
  if (!m) {
    const name = raw.trim();
    return name ? { material: name } : null;
  }
  const num = m[2].trim();
  const frac = /^(?:(\d+)\s+)?(\d+)\/(\d+)$/.exec(num);
  let thickness = frac ? Number(frac[1] ?? 0) + Number(frac[2]) / Number(frac[3]) : Number(num.replace(',', '.'));
  const unit = (m[3] ?? '').toLowerCase();
  if (unit) {
    const fromMm = unit === '"' || unit === 'in' ? 25.4 : UNIT_TO_MM[unit as keyof typeof UNIT_TO_MM] ?? 1;
    thickness = (thickness * fromMm) / UNIT_TO_MM[units];
  }
  if (!Number.isFinite(thickness) || !(thickness > 0)) return null;
  const material = m[1].trim();
  return { ...(material ? { material } : {}), thickness };
}

// Keep the PC's Excel default and also offer semicolon-delimited files with local decimal points.
function semicolonOption(language = readAppLanguage()) {
  return decimalMarkForLang(language) === '.' ? [{ label: `${trUi('Save CSV', language)} (; 1.5)`, keyword: 'CSVSEMI' }] : [];
}

function placeCutListState(state: ActiveCommandState, material: string, thickness: number, doc: CadDocument, choice?: ActiveCommandState['cutListChoice']): CommandActionResult {
  const units = doc.settings.units;
  const report = cutListReport(doc, scopeOf(state), material, thickness, choice);
  const offerCsv = choice === 'stock' || !report.needsStockInput;
  const label = report.openNestedStock ? '—' : [material, thickness, units].filter((x) => x !== '').join(' ');
  const nextState: ActiveCommandState = {
    ...state,
    step: 1,
    mode: 'PLACE',
    pendingText: material,
    numbers: [thickness],
    cutListLanguage: readAppLanguage(),
    cutListChoice: choice,
    prompt: `CUTLIST (${label}): Click where to place the table (top-left corner) [${offerCsv ? 'Save CSV/' : ''}Cancel]:`,
    options: [...(offerCsv ? [{ label: 'Save CSV', keyword: 'CSV' }, ...semicolonOption()] : []), { label: 'Cancel', keyword: 'CANCEL' }],
  };
  return offerCsv ? { nextState } : { nextState, logs: [stockInputHint] };
}

const stockInputHint = 'CUTLIST: If a panel needs a stock choice, select or enter both material and thickness to save CSV directly. Check each row before cutting.';

function handleCutListInput(state: ActiveCommandState, raw: string, up: string, doc: CadDocument): CommandActionResult | null {
  const scopeIds = scopeOf(state);
  const stock = getDefaultCutListStock(doc.settings.units);
  const material = state.pendingText ?? stock.material;
  const thickness = state.numbers?.[0] ?? stock.thickness;
  if (up === 'CANCEL') return { nextState: null, logs: ['CUTLIST: Cancelled.'] };
  if (state.mode === 'FIXOPEN' || (state.mode === 'MATERIAL' && up === 'FIX')) {
    if (state.mode === 'FIXOPEN' && up !== '' && up !== 'FIX' && up !== 'Y' && up !== 'YES') {
      return { nextState: null, logs: ['CUTLIST: Cancelled.'] };
    }
    const openIds = cutListReport(doc, scopeIds, material, thickness).skippedOpenIds;
    const doctor = startGeometryDoctor(doc, new Set(openIds), 'CUTLIST', scopeIds);
    if (!doctor.nextState) {
      // Nothing the doctor can repair automatically — explain instead of looping back to the same prompt
      return {
        nextState: null,
        selection: new Set(openIds),
        logs: [
          historyLineCount(openIds.length,
            'CUTLIST: Geometry Doctor cannot close the 1 open outline automatically (the ends are more than a hair apart). Use JOIN or redraw it as a closed polyline (highlighted).',
            'CUTLIST: Geometry Doctor cannot close the {count} open outlines automatically (the ends are more than a hair apart). Use JOIN or redraw them as closed polylines (highlighted).'),
        ],
      };
    }
    return { ...doctor, logs: ['CUTLIST: Geometry Doctor preview for the open outlines — the cut list continues after Apply.', ...(doctor.logs ?? [])] };
  }
  if (state.mode === 'MATERIAL') {
    if (up === '') return placeCutListState(state, material, thickness, doc);
    const parsed = parseStock(raw, doc.settings.units);
    if (!parsed) return { nextState: state, logs: ['CUTLIST: Type a material and thickness, e.g. "Plywood 18", or press Enter for the default.'] };
    const nextMaterial = parsed.material ?? material;
    const nextThk = Number((parsed.thickness ?? thickness).toPrecision(4));
    // A code such as S235 alone isn't confirmation of material S and a thickness of 235.
    const confirmed = !!parsed.material && parsed.thickness !== undefined && /^[\s,;]/.test(raw.trim().slice(parsed.material.length));
    const choice = confirmed ? 'stock' : parsed.material && parsed.thickness === undefined ? 'material' : undefined;
    return placeCutListState(state, nextMaterial, nextThk, doc, choice);
  }
  if (state.mode === 'PLACE') {
    if (up === '') return { nextState: null, logs: ['CUTLIST: Cancelled (no table placed).'] };
    if (up === 'CSV' || up === 'SAVE CSV' || up === 'S' || up === 'CSVSEMI' || up === 'CSVOTHER') {
      // The same rows as the table, as a file Excel opens right (BOM, CRLF): ';' and decimal commas when the app's
      // language or the PC's language writes a decimal comma, else ',' and points. The history names the format, and
      // the other format is one click away.
      const report = cutListReport(doc, scopeIds, material, thickness, state.cutListChoice);
      if (report.rows.length === 0) return { nextState: null, logs: ['CUTLIST: The panels changed — nothing left to list.'] };
      if (state.cutListChoice !== 'stock' && report.needsStockInput) {
        const retry = startCutList(doc, new Set(scopeIds));
        return { ...retry, logs: [...(retry.logs ?? []), stockInputHint] };
      }
      const lang = state.cutListLanguage ?? readAppLanguage();
      const local = up === 'CSVSEMI';
      const auto = excelCsvFormatFor(lang);
      const format = up === 'CSVOTHER' ? otherExcelCsvFormat(state.cutListCsvFormat ?? auto) : auto;
      const name = cutListCsvFileName(doc, lang);
      return {
        nextState: {
          ...state,
          cutListCsvFormat: format,
          options: [
            { label: 'Save CSV', keyword: 'CSV' },
            ...semicolonOption(lang),
            { label: format === 'semicolon' ? 'Save CSV with , and .' : 'Save CSV with ; and ,', keyword: 'CSVOTHER' },
            { label: 'Cancel', keyword: 'CANCEL' },
          ],
        },
        downloadFile: { name, mime: 'text/csv;charset=utf-8', text: cutListToExcelCsv(report, doc, lang, local ? 'semicolon-local' : format) },
        logs: [
          local ? historyLine('CUTLIST: Saved the cut list as {file}. Click where to place the table, or press Esc.', { file: name })
          : format === 'semicolon'
            ? historyLine('CUTLIST: Saved the cut list as {file} with semicolons and decimal commas (Excel in Danish, German and other languages with a decimal comma). Click where to place the table, or press Esc.', { file: name })
            : historyLine('CUTLIST: Saved the cut list as {file} with commas and decimal points (Excel in English). Click where to place the table, or press Esc.', { file: name }),
          ...otherThicknessNote(report, doc),
        ],
      };
    }
    const xy = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(raw);
    if (xy) return handleCutListPoint(state, { x: Number(xy[1]), y: Number(xy[2]) }, doc);
    return { nextState: state, logs: ['CUTLIST: Click on the canvas (or type x,y) to place the table, or Cancel.'] };
  }
  return null;
}

// Store decimal parts separately so history can be rendered again after a language change.
function cutListNumber(n: number) {
  const [integer, fraction] = String(n).split('.');
  return fraction ? historyPart('{integer}.{fraction}', { integer, fraction }) : integer;
}

function handleCutListPoint(state: ActiveCommandState, worldPt: Point2D, doc: CadDocument): CommandActionResult | null {
  if (state.mode !== 'PLACE') return null;
  const scopeIds = scopeOf(state);
  const stock = getDefaultCutListStock(doc.settings.units);
  const material = state.pendingText ?? stock.material;
  const thickness = state.numbers?.[0] ?? stock.thickness;
  const report = cutListReport(doc, scopeIds, material, thickness, state.cutListChoice);
  if (report.rows.length === 0) return { nextState: null, logs: ['CUTLIST: The panels changed — nothing left to list.'] };
  const tbl = { ...cutListToTableEntity(report, doc, worldPt, state.cutListLanguage), cutList: { language: state.cutListLanguage ?? readAppLanguage() } };
  const { minX, minY, maxX, maxY } = entityBBox(tbl, doc);
  const openNote = report.skippedOpenIds.length > 0
    ? historyPart(' {note}: run GEOMDOCTOR, then CUTLIST again.', { note: openOutlineNote(report.skippedOpenIds.length) }) : '';
  return {
    nextState: null,
    docPatch: (d) => ({ ...d, layers: ensureNamedLayer(d.layers, tbl.layer, '#94a3b8'), entities: [...d.entities, tbl] }),
    pushUndo: true,
    selection: new Set([tbl.id]),
    ...(doc.activeSpace === 'model' ? {
      zoomAction: { window: [{ x: minX, y: minY }, { x: maxX, y: maxY }], onlyIfClipped: true },
    } : {}),
    logs: [
      historyLine('CUTLIST: Placed cut list ({panels}{holes}, {area}, {material} {thickness} {units}).{note}', {
        panels: historyCount(report.totalParts, '1 panel', '{count} panels'),
        holes: report.holeCount > 0 ? historyCount(report.holeCount, ', 1 hole', ', {count} holes') : '',
        area: doc.settings.units === 'in' || doc.settings.units === 'ft'
          ? historyPart('{value} ft²', { value: cutListNumber(Number((report.totalAreaM2 * 10.7639).toFixed(2))) })
          : historyPart('{value} m²', { value: cutListNumber(report.totalAreaM2) }),
        material: report.openNestedStock ? '—' : material,
        thickness: report.openNestedStock ? '' : cutListNumber(thickness),
        units: report.openNestedStock ? '' : doc.settings.units,
        note: openNote,
      }),
      ...otherThicknessNote(report, doc),
    ],
  };
}

/** Says which panels did not get the typed material because their own thickness is another one. */
function otherThicknessNote(report: CutListReport, doc: CadDocument): string[] {
  if (report.otherThicknessCount === 0) return [];
  return [historyLineCount(report.otherThicknessCount,
    'CUTLIST: {material} goes to the panels of {thickness} {units}. 1 panel of another thickness keeps the material open.',
    'CUTLIST: {material} goes to the panels of {thickness} {units}. {count} panels of another thickness keep the material open.',
    { material: report.material, thickness: report.thickness, units: doc.settings.units })];
}

function cutListPreview(state: ActiveCommandState, cursor: Point2D, doc: CadDocument): CommandPreview | null {
  if (state.mode !== 'PLACE') return null;
  const stock = getDefaultCutListStock(doc.settings.units);
  const report = cutListReport(doc, scopeOf(state), state.pendingText ?? stock.material, state.numbers?.[0] ?? stock.thickness, state.cutListChoice);
  if (report.rows.length === 0) return null;
  return { entities: [cutListToTableEntity(report, doc, cursor, state.cutListLanguage)], rubberBands: [] };
}

// ============================================================================
// DOGBONE — select closed outlines (verb-first), explained corner modes & bit sizes
// ============================================================================

type DogboneStyle = 'dogbone' | 'tbone';
type DogboneCorners = 'auto' | 'convex' | 'concave' | 'all';

const DOGBONE_CORNER_LABEL: Record<DogboneCorners, HistoryText> = {
  auto: historyPart('auto: holes/pockets get every corner, part outlines only their inside corners'),
  convex: historyPart('pocket & hole corners'),
  concave: historyPart('inside corners of part outlines'),
  all: historyPart('every corner'),
};

function rememberedBitDoc(u: CadDocument['settings']['units']): number | null {
  const mem = getRememberedCamBit();
  if (!mem || mem.docUnits !== u) return null;
  return bitMmToDocUnits(mem.diameterMm, u);
}

function dogbonePrompt(n: number, style: DogboneStyle, corners: DogboneCorners, u: string, defaultDia: number | null = null): string {
  const def = defaultDia !== null ? ` <${defaultDia}>` : '';
  return `DOGBONE (${plural(n, 'outline')}, ${style === 'tbone' ? 'T-bone' : 'dog-bone'}, ${DOGBONE_CORNER_LABEL[corners]}): Enter your router bit diameter (${u})${def} — a round relief this size is cut into each corner so square parts fit snugly:`;
}

function dogboneOptions(u: CadDocument['settings']['units'], style: DogboneStyle = 'dogbone', defaultDia: number | null = null): ActiveCommandState['options'] {
  const bitPresets = getCamCutterPresets(u)
    .filter((p) => p.kind === 'bit')
    .map((p) => ({ label: p.label, keyword: String(p.width) }));
  const hasMem = defaultDia !== null && bitPresets.some((p) => Math.abs(Number(p.keyword) - defaultDia) <= Math.max(defaultDia * 0.005, 1e-4));
  const memChip = defaultDia !== null && !hasMem ? [{ label: `Router bit Ø${defaultDia} ${u}`, keyword: String(defaultDia) }] : [];
  return [
    ...memChip,
    ...bitPresets,
    { label: 'Auto corners (recommended)', keyword: 'AUTO' },
    { label: 'Pocket/hole corners', keyword: 'POCKET' },
    { label: 'Outline inside corners', keyword: 'CONCAVE' },
    { label: 'Every corner (also outside — notches the part)', keyword: 'ALL' },
    style === 'tbone'
      ? { label: 'Dog-bone style (relief on the corner diagonal)', keyword: 'DOGBONE' }
      : { label: 'T-bone style (relief along one edge — hidden in a joint)', keyword: 'TBONE' },
  ];
}

function fmtIssuePointList(issues: readonly CamContourIssue[]): string {
  const uniq: Point2D[] = [];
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

function camContourIssuesParts(issues: readonly CamContourIssue[]): { summary: HistoryText; held: HistoryText | '' } | null {
  if (issues.length === 0) return null;
  const byKind = {
    open: issues.filter((i) => i.kind === 'open'),
    branched: issues.filter((i) => i.kind === 'branched'),
    duplicate: issues.filter((i) => i.kind === 'duplicate'),
    'self-intersecting': issues.filter((i) => i.kind === 'self-intersecting'),
  };
  const parts: HistoryText[] = [];
  if (byKind.open.length > 0) {
    parts.push(historyCount(byKind.open.length,
      '1 unclosed contour at {at}',
      '{count} unclosed contours at {at}',
      { at: fmtIssuePointList(byKind.open) }));
  }
  if (byKind.branched.length > 0) {
    parts.push(historyCount(byKind.branched.length,
      '1 branched contour at {at} (not guessed)',
      '{count} branched contours at {at} (not guessed)',
      { at: fmtIssuePointList(byKind.branched) }));
  }
  if (byKind.duplicate.length > 0) {
    parts.push(historyCount(byKind.duplicate.length,
      '1 contour with duplicate lines at {at} (not guessed)',
      '{count} contours with duplicate lines at {at} (not guessed)',
      { at: fmtIssuePointList(byKind.duplicate) }));
  }
  if (byKind['self-intersecting'].length > 0) {
    parts.push(historyCount(byKind['self-intersecting'].length,
      '1 self-intersecting contour at {at}',
      '{count} self-intersecting contours at {at}',
      { at: fmtIssuePointList(byKind['self-intersecting']) }));
  }
  const blockedCount = new Set(issues.flatMap((i) => i.blockedContourIds)).size;
  const held: HistoryText | '' = blockedCount > 0
    ? historyCount(blockedCount,
      '; held back 1 enclosed contour so it is not cut as an outer outline',
      '; held back {count} enclosed contours so they are not cut as outer outlines')
    : '';
  return { summary: historyJoin(parts), held };
}

// Exchange files keep the arc, but can lose camDogbone. At a dog-bone the
// extended walls meet at the arc midpoint (beyond the two tangents for
// acute corners). A T-bone is a semicircle along one of the walls.
function hasCornerRelief(outline: PolylineEntity): boolean {
  if (outline.camDogbone) return true;
  const vs = outline.vertices;
  if (vs.length < 5) return false;
  const at = (i: number) => vs[(i + vs.length) % vs.length];
  const aligned = (a: Point2D, b: Point2D) => Math.abs(cross(a, b)) <= 1e-6 * len(a) * len(b);
  return vs.some((a, i) => {
    const bulge = a.bulge ?? 0;
    const b = at(i + 1);
    if (!bulge || at(i - 1).bulge || b.bulge) return false;
    const chord = sub(b, a);
    const incoming = sub(a, at(i - 1));
    const outgoing = sub(at(i + 2), b);
    if (Math.abs(Math.abs(bulge) - 1) < 1e-6 &&
        (aligned(incoming, chord) || aligned(outgoing, chord)) && !aligned(incoming, outgoing)) return true;

    const corner = sub(midpoint(a, b), scale(perp(chord), bulge / 2));
    const wallsMeet = (offset: number) => {
      const left = at(i - offset);
      const right = at(i + 1 + offset);
      const toward = sub(corner, left);
      const away = sub(right, corner);
      const wall1 = sub(left, at(i - offset - 1));
      const wall2 = sub(at(i + 2 + offset), right);
      return aligned(wall1, toward) && aligned(wall2, away) &&
        dot(wall1, toward) > 0 && dot(wall2, away) > 0 &&
        Math.abs(dist(left, corner) - dist(right, corner)) < 1e-6 * len(chord);
    };
    return wallsMeet(0) || (vs.length >= 6 && !at(i - 2).bulge && !at(i + 2).bulge && wallsMeet(1));
  });
}

function startDogbone(doc: CadDocument, selectedIds: ReadonlySet<string>): CommandActionResult {
  const analysis = analyzeCamContours(doc);
  const closedIds = resolveCamContourIds(doc, [...selectedIds]).filter(id => analysis.contourById.get(id)?.entity.type === 'polyline');
  const relevantIssues = analysis.issues.filter(
    (iss) =>
      iss.entityIds.some((eid) => selectedIds.has(eid)) ||
      iss.blockedContourIds.some((cid) => selectedIds.has(cid)),
  );
  const issueInfo = camContourIssuesParts(relevantIssues);
  const byId = new Map(doc.entities.map(e => [e.id, e]));
  const members = (id: string) => analysis.contourById.get(id)!.sourceEntityIds;
  const lockedIds = closedIds.filter(id => members(id).some(sid => isEntityLocked(byId.get(sid)!, doc)));
  const locked = new Set(lockedIds);
  const ids = closedIds.filter(id => {
    const outline = analysis.contourById.get(id)!.entity;
    return !locked.has(id) && outline.type === 'polyline' && !hasCornerRelief(outline);
  });
  const alreadyRelieved = ids.length + locked.size < closedIds.length
    ? historyLine('DOGBONE: Skipped outlines that already have reliefs. Use Ctrl+Z to undo the previous reliefs before changing the bit or style.')
    : '';
  const lockedNote = lockedIds.length > 0
    ? historyLineCount(lockedIds.length,
      'DOGBONE: 1 outline on a locked layer was left unchanged — unlock the layer to add dog-bones to it.',
      'DOGBONE: {count} outlines on a locked layer were left unchanged — unlock the layer to add dog-bones to them.')
    : '';
  const issueNote = issueInfo
    ? historyLine('DOGBONE: Skipped {issues}{held}. Close or clean them with GEOMDOCTOR first.', {
      issues: issueInfo.summary,
      held: issueInfo.held,
    })
    : '';
  const startLogs = [lockedNote, alreadyRelieved, issueNote].filter(Boolean);
  if (ids.length === 0 && closedIds.length > 0) {
    return { nextState: null, selection: new Set(closedIds.flatMap(members)), logs: startLogs };
  }
  if (ids.length === 0) {
    const openIds = [...new Set(relevantIssues.flatMap(issue => issue.entityIds).filter(id => selectedIds.has(id)))];
    const openSel = relevantIssues.filter(issue => issue.entityIds.some(id => selectedIds.has(id))).length;
    return {
      nextState: {
        name: 'DOGBONE',
        step: -1,
        mode: 'SELECT',
        prompt: 'DOGBONE Select the closed pockets, slots or part outlines to relieve (click, W/C window, Enter when done):',
        options: [
          { label: 'Done', keyword: 'DONE' },
          ...(openSel > 0 ? [{ label: 'Close the selected outlines first', keyword: 'GEOMDOCTOR' }] : []),
        ],
        points: [],
        entityIds: [],
        ...(openSel > 0 ? { pendingText: openIds.join(',') } : {}),
      },
      selection: new Set(),
      logs:
        selectedIds.size > 0
          ? [
              ...(issueNote ? [issueNote] : []),
              historyLine('DOGBONE: The selection has no closed outlines{open}. Select closed outlines.', {
                open: openSel > 0 ? historyCount(openSel,
                  ' (1 open outline — click "Close the selected outlines first" to repair it)',
                  ' ({count} open outlines — click "Close the selected outlines first" to repair them)') : '',
              }),
            ]
          : ['DOGBONE: Select the closed outlines to add router-bit corner reliefs to.'],
    };
  }
  const u = doc.settings.units;
  const defDia = rememberedBitDoc(u);
  return {
    nextState: {
      name: 'DOGBONE',
      step: 0,
      prompt: dogbonePrompt(ids.length, 'dogbone', 'auto', u, defDia),
      options: dogboneOptions(u, 'dogbone', defDia),
      points: [],
      entityIds: ids,
      mode: 'dogbone:auto',
    },
    selection: new Set(ids.flatMap(members)),
    ...(startLogs.length > 0 ? { logs: startLogs } : {}),
  };
}

function handleDogboneInput(state: ActiveCommandState, raw: string, up: string, doc: CadDocument, confirmed = false): CommandActionResult | null {
  if (state.mode?.startsWith('SELECT') && up === 'GEOMDOCTOR' && state.pendingText) {
    // 1-click remediation: repair the loose outlines the user had selected (preview + Apply as usual)
    const ids = state.pendingText.split(',').filter((id) => doc.entities.some((e) => e.id === id));
    return startGeometryDoctor(doc, new Set(ids), 'DOGBONE', ids);
  }
  if (state.mode?.startsWith('SELECT')) return null; // generic verb-noun selection handles clicks, W/C, ALL and Enter
  if (state.step === 1 || state.step === 2) {
    if (up === 'CANCEL' || !up) return { nextState: null, logs: [historyLine('{cmd}: Cancelled.', { cmd: 'DOGBONE' })] };
    const fallback = state.step === 1;
    if (up !== (fallback ? 'DOGBONE' : 'CONTINUE')) return { nextState: state };
    const mode = fallback ? state.mode?.replace('tbone:', 'dogbone:') : state.mode;
    const value = state.pendingText!;
    return handleDogboneInput({ ...state, step: 0, mode, pendingText: undefined }, value, value.toUpperCase(), doc, !fallback);
  }
  const [curStyle, curCorner] = (state.mode ?? 'dogbone:auto').split(':') as [DogboneStyle, DogboneCorners];
  const u = doc.settings.units;
  const defDia = rememberedBitDoc(u);
  const ids = state.entityIds ?? [];
  const withMode = (style: DogboneStyle, corners: DogboneCorners): CommandActionResult => ({
    nextState: { ...state, mode: `${style}:${corners}`, prompt: dogbonePrompt(ids.length, style, corners, u, defDia), options: dogboneOptions(u, style, defDia) },
  });
  if (up === 'TBONE' || up === 'DOGBONE') return withMode(up === 'TBONE' ? 'tbone' : 'dogbone', curCorner);
  if (up === 'AUTO') return withMode(curStyle, 'auto');
  if (up === 'POCKET' || up === 'CONVEX') return withMode(curStyle, 'convex');
  if (up === 'CONCAVE') return withMode(curStyle, 'concave');
  if (up === 'ALL') return withMode(curStyle, 'all');
  const trimmed = raw.trim();
  const parsed = trimmed === '' && defDia !== null
    ? { diaDoc: defDia, diaMm: defDia * (UNIT_TO_MM[u] ?? 1), explicitUnit: null }
    : parseCamBitDiameter(trimmed, u);
  const dia = parsed?.diaDoc ?? NaN;
  if (!Number.isFinite(dia) || !(dia > 0)) return { nextState: state, logs: [historyLine('DOGBONE: Enter a positive router bit diameter ({units}).', { units: u })] };
  const analysis = analyzeCamContours(doc);
  const holeIds = new Set(ids.filter(id => (analysis.contourById.get(id)?.depth ?? 0) % 2 === 1));
  const byId = new Map(doc.entities.map(e => [e.id, e]));
  const plans: ContourReplacement[] = [];
  let curvedCorner = false;
  const ask = (step: number, prompt: string, label: string, keyword: string): CommandActionResult => ({
    nextState: { ...state, step, prompt, pendingText: trimmed || String(dia),
      options: [{ label: 'Cancel', keyword: 'CANCEL' }, { label, keyword }] },
    logs: [prompt],
  });
  const selection = new Set<string>();
  let totalCorners = 0;
  for (const id of ids) {
    const contour = analysis.contourById.get(id);
    if (!contour || contour.entity.camDogbone || contour.sourceEntityIds.some(sid => isEntityLocked(byId.get(sid)!, doc))) continue;
    const source = contour.entity;
    if (source.type !== 'polyline') continue;
    const corners = curCorner === 'auto' ? (holeIds.has(id) ? 'convex' : 'concave') : curCorner;
    const result = applyDogBoneFillets(source, dia, curStyle, corners);
    if (result.blocked === 'acute') {
      return ask(1, historyLine('DOGBONE: T-bone cannot reach a corner below 90°. Use dog-bone with the same bit?'),
        'Dog-bone style (relief on the corner diagonal)', 'DOGBONE');
    }
    curvedCorner ||= result.blocked === 'curve';
    if (!result.cornersModified || !result.walls) {
      for (const sid of contour.sourceEntityIds) selection.add(sid);
      continue;
    }
    totalCorners += result.cornersModified;
    plans.push({
      outline: result.entity, sourceVertices: source.vertices, wallStarts: result.walls,
      spans: contour.spans ?? [{ id, first: 0, count: source.vertices.length, forward: true }],
    });
  }
  const { patch, joinedIds, lost, differentStyles } = prepareContourTransfer(doc, plans, byId);
  if (lost.length && !confirmed) {
    const rules = lost.map(c => describeConstraint(c, doc, readAppLanguage())).join(' · ');
    return ask(2, historyLine('DOGBONE: These constraints will be removed: {rules}. Continue?', { rules }), 'Continue', 'CONTINUE');
  }
  rememberCamBitDiameter(dia, u, parsed?.explicitUnit ?? undefined);
  for (const { spans } of plans) for (const { id } of spans) selection.add(joinedIds.get(id) ?? id);
  const kerf = getKerfPaths(doc);
  const staleKerf = plans.filter(p => kerf.has(p.outline.id) && !kerf.get(p.outline.id)?.embedded).length;
  return {
    nextState: null,
    joinedIds,
    docPatch: totalCorners > 0 ? patch : undefined,
    pushUndo: totalCorners > 0,
    selection,
    logs: [
      totalCorners > 0
        ? historyLine('DOGBONE: Added {reliefs} for a Ø{dia} {units} bit{split}. Next: KERFCOMP, then G-code.{stale}', {
          reliefs: curStyle === 'tbone'
            ? historyCount(totalCorners, '1 T-bone relief', '{count} T-bone reliefs')
            : historyCount(totalCorners, '1 dog-bone relief', '{count} dog-bone reliefs'),
          dia,
          units: u,
          split: curCorner === 'auto' ? historyPart(' ({holes}, {outlines})', {
            holes: historyCount(holeIds.size, '1 hole/pocket', '{count} hole/pockets'),
            outlines: historyCount(ids.length - holeIds.size, '1 part outline', '{count} part outlines'),
          }) : '',
          stale: staleKerf > 0 ? historyCount(staleKerf,
            ' 1 kerf toolpath of these outlines is now out of date — run Kerf Offset again.',
            ' {count} kerf toolpaths of these outlines are now out of date — run Kerf Offset again.') : '',
        })
        : curvedCorner ? historyLine('DOGBONE: Corners next to arcs were left unchanged. Reliefs need two straight edges.')
        : curCorner === 'auto' || curCorner === 'concave'
          ? historyLine('DOGBONE: Nothing to relieve — these outlines have no inside corners a Ø{dia} {units} bit cannot reach. Dog-bones are for pockets, slots, notches and holes; a plain part outline needs none.', { dia, units: u })
          : historyLine('DOGBONE: No corners were relieved for a Ø{dia} {units} bit ({corners}) — the edges may be too short for the bit.', { dia, units: u, corners: DOGBONE_CORNER_LABEL[curCorner] }),
      ...(curvedCorner && totalCorners ? [historyLine('DOGBONE: Corners next to arcs were left unchanged. Reliefs need two straight edges.')] : []),
      ...(differentStyles ? [historyLine('DOGBONE: The edges have different styles. The outline uses the layer, color and line style of the first edge.')] : []),
      ...(joinedIds.size > 1 ? [historyLine('DOGBONE: Joined {count} loose pieces into closed outlines.', { count: joinedIds.size })] : []),
    ],
  };
}

/** A selected kerf toolpath stands for the outline it was generated from (re-running right after KERFCOMP just works). */
function resolveKerfSelection(doc: CadDocument, ids: ReadonlySet<string>): Set<string> {
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const out = new Set<string>();
  for (const id of ids) {
    const k = byId.get(id)?.camKerf;
    if (k?.sourceIds && k.sourceIds.length > 0) {
      let any = false;
      for (const sid of k.sourceIds) {
        if (byId.has(sid)) {
          out.add(sid);
          any = true;
        }
      }
      if (!any) out.add(id);
    } else if (k?.sourceId && byId.has(k.sourceId)) {
      out.add(k.sourceId);
    } else {
      out.add(id);
    }
  }
  return out;
}

// ============================================================================
// KERFCOMP — shared presets, kerf explained
// ============================================================================

function kerfCompPrompt(scopeTxt: string, u: string, defaultDia: number | null): string {
  return defaultDia !== null
    ? `KERFCOMP (${scopeTxt}): Enter the kerf (${u}) <${defaultDia}> — the width the laser/plasma burns away; for a router it is the bit diameter (e.g. 6 = a 6 mm bit). Toolpaths go on layer ${CAM_KERF_LAYER} (outer outlines +½ kerf, holes −½ kerf); your outlines stay unchanged:`
    : `KERFCOMP (${scopeTxt}): Enter the kerf (${u}) — the width the laser/plasma burns away; for a router it is the bit diameter (e.g. 6 = a 6 mm bit). Toolpaths go on layer ${CAM_KERF_LAYER} (outer outlines +½ kerf, holes −½ kerf); your outlines stay unchanged:`;
}

function startKerfComp(doc: CadDocument, rawSelectedIds: ReadonlySet<string>): CommandActionResult {
  const selectedIds = resolveKerfSelection(doc, rawSelectedIds);
  // A selected part always brings its holes along — offsetting a part without its cut-outs is never wanted
  const ids = selectedIds.size > 0 ? expandPartsWithHoles(doc, [...selectedIds]) : [];
  const u = doc.settings.units;
  const defDia = rememberedBitDoc(u);
  const presets = getCamCutterPresets(u).map((p) => ({ label: p.label, keyword: String(p.width) }));
  const hasMem = defDia !== null && presets.some((p) => Math.abs(Number(p.keyword) - defDia) <= Math.max(defDia * 0.005, 1e-4));
  const memChip = defDia !== null && !hasMem ? [{ label: `Router bit Ø${defDia} ${u}`, keyword: String(defDia) }] : [];
  const scopeTxt = selectedIds.size > 0
    ? `${plural(selectedIds.size, 'selected object')}${ids.length > selectedIds.size ? ` + ${plural(ids.length - selectedIds.size, 'hole')}` : ''}`
    : 'every part in the drawing';
  return {
    nextState: {
      name: 'KERFCOMP',
      step: 0,
      prompt: kerfCompPrompt(scopeTxt, u, defDia),
      options: [...memChip, ...presets],
      points: [],
      entityIds: ids,
    },
  };
}

function handleKerfCompInput(state: ActiveCommandState, raw: string, doc: CadDocument): CommandActionResult {
  const u = doc.settings.units;
  const defDia = rememberedBitDoc(u);
  const trimmed = raw.trim();
  const parsed = trimmed === '' && defDia !== null
    ? { diaDoc: defDia, diaMm: defDia * (UNIT_TO_MM[u] ?? 1), explicitUnit: null }
    : parseCamBitDiameter(trimmed, u);
  const val = parsed?.diaDoc ?? NaN;
  if (!Number.isFinite(val) || !(val > 0)) return { nextState: state, logs: ['KERFCOMP: Enter a positive kerf width (or pick a preset).'] };
  const scopeIds = scopeOf(state);
  // Compute ONCE and commit those exact created entities so `selection` matches committed IDs 100%!
  const plan = planKerfToolpaths(doc, scopeIds, val);
  const res = plan.result;
  const issueInfo = camContourIssuesParts(plan.issues);
  const alreadyKerfLog = plan.alreadyKerfIds.length > 0
    ? [historyLineCount(plan.alreadyKerfIds.length,
      'KERFCOMP: 1 outline already includes the kerf (Box Maker) and is not offset again: CNC / CAM Studio cuts it as drawn. For another cutter width, make the box again with that kerf.',
      'KERFCOMP: {count} outlines already include the kerf (Box Maker) and are not offset again: CNC / CAM Studio cuts them as drawn. For another cutter width, make the box again with that kerf.')]
    : [];
  if (!kerfPlanChangesDoc(plan) && plan.sourceIds.length === 0 && plan.alreadyKerfIds.length > 0 && !issueInfo) {
    return { nextState: null, executed: true, logs: alreadyKerfLog };
  }
  if (!kerfPlanChangesDoc(plan)) {
    return {
      nextState: null,
      logs: [
        ...alreadyKerfLog,
        plan.sourceIds.length === 0
          ? issueInfo
            ? historyLine('KERFCOMP: No kerf toolpaths made — {issues}{held}. Fix them with GEOMDOCTOR first.', {
              issues: issueInfo.summary,
              held: issueInfo.held,
            })
            : 'KERFCOMP: No closed part outlines found. Close open outlines with GEOMDOCTOR first.'
          : historyLineCount(res.collapsedIds.length,
            'KERFCOMP: Nothing offset — 1 outline narrower than a {width} {units} cutter (a hole, slot or notch the cutter does not fit). Use a smaller cutter or widen it.',
            'KERFCOMP: Nothing offset — {count} outlines narrower than a {width} {units} cutter (a hole, slot or notch the cutter does not fit). Use a smaller cutter or widen them.',
            { width: val, units: doc.settings.units }),
        ...(plan.sourceIds.length > 0 && issueInfo
          ? [historyLine('KERFCOMP: Skipped {issues}{held}. Fix them with GEOMDOCTOR first.', {
            issues: issueInfo.summary,
            held: issueInfo.held,
          })]
          : []),
      ],
    };
  }
  // Remember router-sized diameters (>= 0.5 mm) only when KERFCOMP actually produced/updated toolpaths; never overwrite with thin laser kerf.
  if (parsed && parsed.diaMm >= 0.5) {
    rememberCamBitDiameter(val, u, parsed.explicitUnit ?? undefined);
  }
  return {
    nextState: null,
    docPatch: (d) => applyKerfToolpathPlan(d, plan),
    pushUndo: true,
    selection: new Set(res.createdIds),
    logs: [
      res.createdEntities.length === 0
        ? historyLine('KERFCOMP: Nothing offset — {narrow} narrower than a {width} {units} cutter; removed {earlier} so they cannot be cut by mistake. Use a smaller cutter (or drill holes that are exactly the bit size).', {
          narrow: historyCount(res.collapsedIds.length, '1 outline', '{count} outlines'),
          width: val,
          units: doc.settings.units,
          earlier: historyCount(plan.replacedKerfIds.length, '1 earlier kerf path', '{count} earlier kerf paths'),
        })
        : historyLine('KERFCOMP ({width} {units}): {outer} +{half} and {inner} −{half} on layer {layer}{replaced}{exact}{collapsed}{rounded}. CNC / CAM Studio cuts these paths instead of the outlines.', {
          width: val,
          units: doc.settings.units,
          half: val / 2,
          layer: CAM_KERF_LAYER,
          outer: historyCount(res.outerCompensated, '1 outer outline', '{count} outer outlines'),
          inner: historyCount(res.innerCompensated, '1 hole', '{count} holes'),
          replaced: plan.replacedKerfIds.length > 0
            ? historyCount(plan.replacedKerfIds.length, ' (replaced 1 earlier kerf path)', ' (replaced {count} earlier kerf paths)') : '',
          exact: plan.exactFitIds.length > 0 ? historyCount(plan.exactFitIds.length,
            '; 1 outline with a slot, notch or hole exactly the cutter width cut as an exact fit (0.01 % clearance)',
            '; {count} outlines with a slot, notch or hole exactly the cutter width cut as an exact fit (0.01 % clearance)') : '',
          collapsed: res.collapsedIds.length > 0 ? historyCount(res.collapsedIds.length,
            '; 1 outline narrower than the cutter got no toolpath (use a smaller cutter for it)',
            '; {count} outlines narrower than the cutter got no toolpath (use a smaller cutter for them)') : '',
          rounded: res.roundedIds.length > 0 ? historyCount(res.roundedIds.length,
            '; 1 outline with an inside corner, step or curve the cutter cannot follow exactly: it comes out at the cutter radius (DOGBONE for square inside corners)',
            '; {count} outlines with an inside corner, step or curve the cutter cannot follow exactly: they come out at the cutter radius (DOGBONE for square inside corners)') : '',
        }),
      ...(issueInfo
        ? [historyLine('KERFCOMP: Skipped {issues}{held}. Fix them with GEOMDOCTOR first.', {
          issues: issueInfo.summary,
          held: issueInfo.held,
        })]
        : []),
      ...alreadyKerfLog,
    ],
  };
}

// ============================================================================
// Dispatch
// ============================================================================

export function tryStartCamCommand(cmd: string, doc: CadDocument, selectedIds: ReadonlySet<string>): CommandActionResult | null {
  switch (cmd) {
    case 'GEOMDOCTOR':
      return startGeometryDoctor(doc, selectedIds);
    case 'CUTLIST':
      return startCutList(doc, resolveKerfSelection(doc, selectedIds));
    case 'DOGBONE':
      return startDogbone(doc, resolveKerfSelection(doc, selectedIds));
    case 'KERFCOMP':
      return startKerfComp(doc, selectedIds);
    default:
      return null;
  }
}

export function tryHandleCamCommandInput(state: ActiveCommandState, rawInput: string, doc: CadDocument): CommandActionResult | null {
  const up = rawInput.trim().toUpperCase();
  switch (state.name) {
    case 'GEOMDOCTOR':
      return handleGeometryDoctorInput(state, up, doc);
    case 'CUTLIST':
      return handleCutListInput(state, rawInput, up, doc);
    case 'DOGBONE':
      return handleDogboneInput(state, rawInput, up, doc);
    case 'KERFCOMP':
      return handleKerfCompInput(state, rawInput, doc);
    default:
      return null;
  }
}

export function tryHandleCamCommandPoint(state: ActiveCommandState, worldPt: Point2D, doc: CadDocument): CommandActionResult | null {
  if (state.name === 'CUTLIST') return handleCutListPoint(state, worldPt, doc);
  return null;
}

export function tryComputeCamPreview(state: ActiveCommandState, cursor: Point2D, doc: CadDocument): CommandPreview | null {
  if (state.name === 'GEOMDOCTOR' && state.mode === 'CONFIRM') return geometryDoctorPreview(state, doc);
  if (state.name === 'CUTLIST') return cutListPreview(state, cursor, doc);
  return null;
}

/** Previews that do not depend on the cursor position (shown even while the mouse is off the canvas). */
export function tryComputeCursorFreeCamPreview(state: ActiveCommandState, doc: CadDocument): CommandPreview | null {
  if (state.name === 'GEOMDOCTOR' && state.mode === 'CONFIRM') return geometryDoctorPreview(state, doc);
  return null;
}
