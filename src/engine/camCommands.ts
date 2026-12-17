/**
 * CNC / CAM preview-group commands (`cam_nesting`): GEOMDOCTOR, CUTLIST, DOGBONE and KERFCOMP.
 *
 * Workflow contract (AGENTS.md §7):
 * - verb-first AND noun-first: every command works with or without a prior selection,
 * - GEOMDOCTOR previews its fixes (ghost + highlighted objects) and only edits after "Apply",
 * - CUTLIST asks for material/thickness and is placed on the canvas with a live ghost + OSNAP,
 * - open outlines are always explained with a 1-click Geometry Doctor remediation.
 */
import { Point2D, sampleArc, samplePolyline } from '@geom/index';
import { CadDocument, GEOMETRY_DOCTOR_BRANCH_NOTE, entityBBox, isEntityLocked, isEntityVisible, readAppLanguage, runGeometryDoctor, type GeometryDoctorOptions, type GeometryDoctorReport } from '@core/index';
import {
  applyDogBoneFillets,
  applyKerfToolpathPlan,
  kerfPlanChangesDoc,
  CAM_KERF_LAYER,
  expandPartsWithHoles,
  findLikelySheetBorders,
  getCamCutterPresets,
  getKerfPaths,
  isCamPartCandidate,
  isContourInsideAnother,
  planKerfToolpaths,
} from '@cam/index';
import {
  cutListToTableEntity,
  generateWoodworkingCutList,
  getDefaultCutListStock,
  type CutListReport,
} from '@niche/index';
import type { ActiveCommandState, CommandActionResult, CommandPreview } from './commandRunner';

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
function cutListReport(doc: CadDocument, scopeIds: readonly string[] | undefined, material: string, thickness: number): CutListReport {
  const key = `${scopeIds ? scopeIds.join('|') : '*'}::${material}::${thickness}`;
  const hit = cutListMemo.get(doc);
  if (hit && hit.key === key) return hit.report;
  const report = generateWoodworkingCutList(doc, scopeIds, { material, thickness });
  cutListMemo.set(doc, { key, report });
  return report;
}

const scopeOf = (state: ActiveCommandState): string[] | undefined =>
  state.entityIds && state.entityIds.length > 0 ? state.entityIds : undefined;

// ============================================================================
// GEOMDOCTOR — preview, then Apply / Cancel
// ============================================================================

/** Future-tense list of the fixes a preview will apply. */
function doctorPlan(r: GeometryDoctorReport): string {
  const parts: string[] = [];
  if (r.loopsClosed > 0) parts.push(`close ${plural(r.loopsClosed, 'nearly-closed outline')}`);
  if (r.outlinesJoined > 0) parts.push(`join loose lines into ${plural(r.outlinesJoined, 'closed outline')}`);
  if (r.zeroLengthRemoved > 0) parts.push(`delete ${plural(r.zeroLengthRemoved, 'zero-length object')}`);
  if (r.duplicatesRemoved > 0) parts.push(`delete ${plural(r.duplicatesRemoved, 'duplicate')}`);
  if (r.collinearMerged > 0) parts.push(`merge ${plural(r.collinearMerged, 'overlapping line')}`);
  if (r.verticesCleaned > 0) parts.push(`drop ${plural(r.verticesCleaned, 'repeated corner point')}`);
  if (r.microGapsHealed > 0) parts.push(`heal ${plural(r.microGapsHealed, 'micro-gap')}`);
  if (r.polylinesSimplified > 0) parts.push(`simplify ${plural(r.polylinesSimplified, 'noisy polyline')}`);
  const open = r.remainingOpenLoops.length;
  const branched = r.outlinesBranched ?? 0;
  return `${parts.length > 0 ? `${parts.join(', ')}.` : 'nothing to join.'}${open > 0 ? ` ${plural(open, 'open endpoint')} will remain.` : ''}${branched > 0 ? ` ${GEOMETRY_DOCTOR_BRANCH_NOTE(branched)}` : ''}`;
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
  const where = scopeIds ? plural(scopeIds.length, 'selected object') : 'the whole drawing';
  if (report.changedIds.length === 0 && report.removedIds.length === 0) {
    return { nextState: null, executed: true, logs: [`GEOMDOCTOR (${where}): ${report.summary.replace(/^Geometry Doctor: /, '')}`] };
  }
  return {
    nextState: {
      name: 'GEOMDOCTOR',
      step: 0,
      mode: 'CONFIRM',
      prompt: `GEOMDOCTOR (${where}) will fix: ${doctorPlan(report)} Red dashed lines are removed; the preview shows the repaired outlines. Apply? [Apply/Cancel] <Apply>:`,
      options: [
        { label: 'Apply fixes', keyword: 'APPLY' },
        { label: 'Cancel', keyword: 'CANCEL' },
      ],
      points: [],
      entityIds: scopeIds ?? [],
      ...(then ? { pendingText: `${then}|${thenScope ? thenScope.join(',') : '*'}` } : {}),
    },
    logs: [`GEOMDOCTOR preview (nothing changed yet): ${doctorPlan(report)}`],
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
  const logs = [`GEOMDOCTOR: ${report.summary.replace(/^Geometry Doctor: /, '')} (Ctrl+Z to undo)`];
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
  const toDoc = (mm: number) => Number((mm / UNIT_TO_MM[units]).toPrecision(4));
  if (units === 'in') {
    return [
      { label: 'Plywood 3/4"', keyword: 'Plywood 0.75' },
      { label: 'Plywood 1/2"', keyword: 'Plywood 0.5' },
      { label: 'MDF 5/8"', keyword: 'MDF 0.625' },
      { label: 'Acrylic 1/8"', keyword: 'Acrylic 0.125' },
    ];
  }
  return [
    { label: `Plywood ${toDoc(18)} ${units}`, keyword: `Plywood ${toDoc(18)}` },
    { label: `Plywood ${toDoc(12)} ${units}`, keyword: `Plywood ${toDoc(12)}` },
    { label: `MDF ${toDoc(16)} ${units}`, keyword: `MDF ${toDoc(16)}` },
    { label: `Acrylic ${toDoc(3)} ${units}`, keyword: `Acrylic ${toDoc(3)}` },
  ];
}

function openOutlineNote(n: number): string {
  return `${plural(n, 'open outline')} skipped — a panel must be a closed shape to be measured`;
}

function startCutList(doc: CadDocument, selectedIds: ReadonlySet<string>): CommandActionResult {
  const scopeIds = selectedIds.size > 0 ? [...selectedIds] : undefined;
  const stock = getDefaultCutListStock(doc.settings.units);
  const report = cutListReport(doc, scopeIds, stock.material, stock.thickness);
  const openIds = report.skippedOpenIds;
  const borders = findLikelySheetBorders(doc, scopeIds);
  const borderNote =
    borders.length > 0
      ? ` ⚠ ${plural(borders.length, 'outline')} enclose${borders.length === 1 ? 's' : ''} other panels, so those count as holes — if it is the sheet border, put it on layer DEFPOINTS.`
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
        logs: [`CUTLIST: ${openOutlineNote(openIds.length)} (highlighted).`],
      };
    }
    return {
      nextState: null,
      ...(borders.length > 0 ? { selection: new Set(borders) } : {}),
      outcome: {cmd:'CUTLIST', summary:'No panels found. Draw a closed polyline, rectangle or circle, then run CUTLIST again.', tone:'warn',zero:true},
      logs: [`CUTLIST: No panels found. Draw each panel as a closed polyline, rectangle or circle — cut-outs inside a panel are counted as its holes automatically.${borderNote}`],
    };
  }
  const u = doc.settings.units;
  const found = `${plural(report.rows.length, 'panel')}${report.holeCount > 0 ? ` (+${plural(report.holeCount, 'hole')} counted inside panels)` : ''}`;
  const openPart = openIds.length > 0 ? ` · ${openOutlineNote(openIds.length)}` : '';
  return {
    nextState: {
      name: 'CUTLIST',
      step: 0,
      mode: 'MATERIAL',
      prompt: `CUTLIST: ${found}${openPart}.${borderNote} Material and thickness (${u}) <${stock.material} ${stock.thickness}>, e.g. "Birch 9":`,
      options: [
        ...cutListStockOptions(u),
        ...(openIds.length > 0 ? [{ label: `Fix ${plural(openIds.length, 'open outline')} first`, keyword: 'FIX' }] : []),
      ],
      points: [],
      entityIds: scopeIds ?? [],
      pendingText: stock.material,
      numbers: [stock.thickness],
    },
    logs: [`CUTLIST: Found ${found}${openPart}.`],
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

function placeCutListState(state: ActiveCommandState, material: string, thickness: number, units: string): ActiveCommandState {
  return {
    ...state,
    step: 1,
    mode: 'PLACE',
    pendingText: material,
    numbers: [thickness],
    cutListLanguage: readAppLanguage(),
    prompt: `CUTLIST (${material} ${thickness} ${units}): Click where to place the table (top-left corner) [Cancel]:`,
    options: [{ label: 'Cancel', keyword: 'CANCEL' }],
  };
}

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
          `CUTLIST: Geometry Doctor cannot close the ${plural(openIds.length, 'open outline')} automatically (the ends are more than a hair apart). Use JOIN or redraw them as closed polylines (highlighted).`,
        ],
      };
    }
    return { ...doctor, logs: ['CUTLIST: Geometry Doctor preview for the open outlines — the cut list continues after Apply.', ...(doctor.logs ?? [])] };
  }
  if (state.mode === 'MATERIAL') {
    if (up === '') return { nextState: placeCutListState(state, material, thickness, doc.settings.units) };
    const parsed = parseStock(raw, doc.settings.units);
    if (!parsed) return { nextState: state, logs: ['CUTLIST: Type a material and thickness, e.g. "Plywood 18", or press Enter for the default.'] };
    const nextMaterial = parsed.material ?? material;
    const nextThk = Number((parsed.thickness ?? thickness).toPrecision(4));
    return { nextState: placeCutListState(state, nextMaterial, nextThk, doc.settings.units) };
  }
  if (state.mode === 'PLACE') {
    if (up === '') return { nextState: null, logs: ['CUTLIST: Cancelled (no table placed).'] };
    const xy = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(raw);
    if (xy) return handleCutListPoint(state, { x: Number(xy[1]), y: Number(xy[2]) }, doc);
    return { nextState: state, logs: ['CUTLIST: Click on the canvas (or type x,y) to place the table, or Cancel.'] };
  }
  return null;
}

function handleCutListPoint(state: ActiveCommandState, worldPt: Point2D, doc: CadDocument): CommandActionResult | null {
  if (state.mode !== 'PLACE') return null;
  const scopeIds = scopeOf(state);
  const stock = getDefaultCutListStock(doc.settings.units);
  const material = state.pendingText ?? stock.material;
  const thickness = state.numbers?.[0] ?? stock.thickness;
  const report = cutListReport(doc, scopeIds, material, thickness);
  if (report.rows.length === 0) return { nextState: null, logs: ['CUTLIST: The panels changed — nothing left to list.'] };
  const tbl = cutListToTableEntity(report, doc, worldPt, state.cutListLanguage);
  const { minX, minY, maxX, maxY } = entityBBox(tbl, doc);
  const openNote = report.skippedOpenIds.length > 0 ? ` ${openOutlineNote(report.skippedOpenIds.length)}: run GEOMDOCTOR, then CUTLIST again.` : '';
  return {
    nextState: null,
    docPatch: (d) => ({ ...d, entities: [...d.entities, tbl] }),
    pushUndo: true,
    selection: new Set([tbl.id]),
    ...(doc.activeSpace === 'model' ? {
      zoomAction: { window: [{ x: minX, y: minY }, { x: maxX, y: maxY }], onlyIfClipped: true },
    } : {}),
    logs: [
      `CUTLIST: Placed cut list (${plural(report.totalParts, 'panel')}${report.holeCount > 0 ? `, ${plural(report.holeCount, 'hole')}` : ''}, ${
        doc.settings.units === 'in' || doc.settings.units === 'ft' ? `${Number((report.totalAreaM2 * 10.7639).toFixed(2))} ft²` : `${report.totalAreaM2} m²`
      }, ${material} ${thickness} ${doc.settings.units}).${openNote}`,
    ],
  };
}

function cutListPreview(state: ActiveCommandState, cursor: Point2D, doc: CadDocument): CommandPreview | null {
  if (state.mode !== 'PLACE') return null;
  const stock = getDefaultCutListStock(doc.settings.units);
  const report = cutListReport(doc, scopeOf(state), state.pendingText ?? stock.material, state.numbers?.[0] ?? stock.thickness);
  if (report.rows.length === 0) return null;
  return { entities: [cutListToTableEntity(report, doc, cursor, state.cutListLanguage)], rubberBands: [] };
}

// ============================================================================
// DOGBONE — select closed outlines (verb-first), explained corner modes & bit sizes
// ============================================================================

type DogboneStyle = 'dogbone' | 'tbone';
type DogboneCorners = 'auto' | 'convex' | 'concave' | 'all';

const DOGBONE_CORNER_LABEL: Record<DogboneCorners, string> = {
  auto: 'auto: holes/pockets get every corner, part outlines only their inside corners',
  convex: 'pocket & hole corners',
  concave: 'inside corners of part outlines',
  all: 'every corner',
};

function isClosedPolyline(doc: CadDocument, id: string): boolean {
  const e = doc.entities.find((x) => x.id === id);
  return Boolean(e && e.type === 'polyline' && e.vertices.length >= 3 && e.closed && isEntityVisible(e, doc) && isCamPartCandidate(doc, e));
}

function dogbonePrompt(n: number, style: DogboneStyle, corners: DogboneCorners, u: string): string {
  return `DOGBONE (${plural(n, 'outline')}, ${style === 'tbone' ? 'T-bone' : 'dog-bone'}, ${DOGBONE_CORNER_LABEL[corners]}): Enter your router bit diameter (${u}) — a round relief this size is cut into each corner so square parts fit snugly:`;
}

function dogboneOptions(u: CadDocument['settings']['units'], style: DogboneStyle = 'dogbone'): ActiveCommandState['options'] {
  return [
    ...getCamCutterPresets(u)
      .filter((p) => p.kind === 'bit')
      .map((p) => ({ label: p.label, keyword: String(p.width) })),
    { label: 'Auto corners (recommended)', keyword: 'AUTO' },
    { label: 'Pocket/hole corners', keyword: 'POCKET' },
    { label: 'Outline inside corners', keyword: 'CONCAVE' },
    { label: 'Every corner (also outside — notches the part)', keyword: 'ALL' },
    style === 'tbone'
      ? { label: 'Dog-bone style (relief on the corner diagonal)', keyword: 'DOGBONE' }
      : { label: 'T-bone style (relief along one edge — hidden in a joint)', keyword: 'TBONE' },
  ];
}

function isLockedId(doc: CadDocument, id: string): boolean {
  const e = doc.entities.find((x) => x.id === id);
  return Boolean(e && isEntityLocked(e, doc));
}

function startDogbone(doc: CadDocument, selectedIds: ReadonlySet<string>): CommandActionResult {
  const closedIds = [...selectedIds].filter((id) => isClosedPolyline(doc, id));
  // Dog-bones EDIT the outline: a locked layer is protected (it can still be cut as it is)
  const lockedIds = closedIds.filter((id) => isLockedId(doc, id));
  const ids = closedIds.filter((id) => !lockedIds.includes(id));
  const lockedNote =
    lockedIds.length > 0 ? `${plural(lockedIds.length, 'outline')} on a locked layer ${lockedIds.length === 1 ? 'was' : 'were'} left unchanged — unlock the layer to add dog-bones to ${lockedIds.length === 1 ? 'it' : 'them'}.` : '';
  if (ids.length === 0 && lockedIds.length > 0) {
    return { nextState: null, selection: new Set(lockedIds), logs: [`DOGBONE: ${lockedNote}`] };
  }
  if (ids.length === 0) {
    const openIds = [...selectedIds].filter((id) => {
      const e = doc.entities.find((x) => x.id === id);
      return e && (e.type === 'line' || e.type === 'arc' || (e.type === 'polyline' && !e.closed));
    });
    const openSel = openIds.length;
    return {
      nextState: {
        name: 'DOGBONE',
        step: -1,
        mode: 'SELECT',
        prompt: 'DOGBONE Select the closed pockets, slots or part outlines to relieve (click, W/C window, Enter when done):',
        options: [
          { label: 'Done', keyword: 'DONE' },
          ...(openSel > 0 ? [{ label: 'Close the selected outlines first (Geometry Doctor)', keyword: 'GEOMDOCTOR' }] : []),
        ],
        points: [],
        entityIds: [],
        ...(openSel > 0 ? { pendingText: openIds.join(',') } : {}),
      },
      selection: new Set(),
      logs:
        selectedIds.size > 0
          ? [
              `DOGBONE: The selection has no closed outlines${openSel > 0 ? ` (${plural(openSel, 'open outline')} — click "Close the selected outlines first" to repair them)` : ''}. Select closed outlines.`,
            ]
          : ['DOGBONE: Select the closed outlines to add router-bit corner reliefs to.'],
    };
  }
  const u = doc.settings.units;
  return {
    nextState: {
      name: 'DOGBONE',
      step: 0,
      prompt: dogbonePrompt(ids.length, 'dogbone', 'auto', u),
      options: dogboneOptions(u),
      points: [],
      entityIds: ids,
      mode: 'dogbone:auto',
    },
    selection: new Set(ids),
    ...(lockedNote ? { logs: [`DOGBONE: ${lockedNote}`] } : {}),
  };
}

function handleDogboneInput(state: ActiveCommandState, raw: string, up: string, doc: CadDocument): CommandActionResult | null {
  if (state.mode?.startsWith('SELECT') && up === 'GEOMDOCTOR' && state.pendingText) {
    // 1-click remediation: repair the loose outlines the user had selected (preview + Apply as usual)
    const ids = state.pendingText.split(',').filter((id) => doc.entities.some((e) => e.id === id));
    return startGeometryDoctor(doc, new Set(ids), 'DOGBONE', ids);
  }
  if (state.mode?.startsWith('SELECT')) return null; // generic verb-noun selection handles clicks, W/C, ALL and Enter
  const [curStyle, curCorner] = (state.mode ?? 'dogbone:auto').split(':') as [DogboneStyle, DogboneCorners];
  const u = doc.settings.units;
  const ids = state.entityIds ?? [];
  const withMode = (style: DogboneStyle, corners: DogboneCorners): CommandActionResult => ({
    nextState: { ...state, mode: `${style}:${corners}`, prompt: dogbonePrompt(ids.length, style, corners, u), options: dogboneOptions(u, style) },
  });
  if (up === 'TBONE' || up === 'DOGBONE') return withMode(up === 'TBONE' ? 'tbone' : 'dogbone', curCorner);
  if (up === 'AUTO') return withMode(curStyle, 'auto');
  if (up === 'POCKET' || up === 'CONVEX') return withMode(curStyle, 'convex');
  if (up === 'CONCAVE') return withMode(curStyle, 'concave');
  if (up === 'ALL') return withMode(curStyle, 'all');
  const dia = Number(raw.trim().replace(',', '.'));
  if (!Number.isFinite(dia) || !(dia > 0)) return { nextState: state, logs: [`DOGBONE: Enter a positive router bit diameter (${u}).`] };
  const idSet = new Set(ids);
  const holeIds = new Set(curCorner === 'auto' ? ids.filter((id) => {
    const e = doc.entities.find((x) => x.id === id);
    return e ? isContourInsideAnother(doc, e) : false;
  }) : []);
  const applyToDoc = (d: CadDocument) => {
    let totalCorners = 0;
    const entities = d.entities.map((e) => {
      if (e.type === 'polyline' && idSet.has(e.id) && !isEntityLocked(e, d)) {
        const corners = curCorner === 'auto' ? (holeIds.has(e.id) ? 'convex' : 'concave') : curCorner;
        const r = applyDogBoneFillets(e, dia, curStyle, corners);
        totalCorners += r.cornersModified;
        return r.entity;
      }
      return e;
    });
    return { doc: { ...d, entities }, totalCorners };
  };
  const check = applyToDoc(doc);
  const kerf = getKerfPaths(doc);
  const staleKerf = check.totalCorners > 0 ? ids.filter((id) => kerf.has(id)).length : 0;
  return {
    nextState: null,
    docPatch: check.totalCorners > 0 ? (d) => applyToDoc(d).doc : undefined,
    pushUndo: check.totalCorners > 0,
    selection: new Set(ids),
    logs: [
      check.totalCorners > 0
        ? `DOGBONE: Added ${plural(check.totalCorners, `${curStyle === 'tbone' ? 'T-bone' : 'dog-bone'} relief`)} for a Ø${dia} ${u} bit${curCorner === 'auto' ? ` (${plural(holeIds.size, 'hole/pocket')}, ${plural(ids.length - holeIds.size, 'part outline')})` : ''}. Next: KERFCOMP, then G-code.${
            staleKerf > 0 ? ` ${plural(staleKerf, 'kerf toolpath')} of these outlines ${staleKerf === 1 ? 'is' : 'are'} now out of date — run Kerf Offset again.` : ''
          }`
        : curCorner === 'auto' || curCorner === 'concave'
          ? `DOGBONE: Nothing to relieve — these outlines have no inside corners a Ø${dia} ${u} bit cannot reach. Dog-bones are for pockets, slots, notches and holes; a plain part outline needs none.`
          : `DOGBONE: No corners were relieved for a Ø${dia} ${u} bit (${DOGBONE_CORNER_LABEL[curCorner]}) — the edges may be too short for the bit.`,
    ],
  };
}

/** A selected kerf toolpath stands for the outline it was generated from (re-running right after KERFCOMP just works). */
function resolveKerfSelection(doc: CadDocument, ids: ReadonlySet<string>): Set<string> {
  const byId = new Map(doc.entities.map((e) => [e.id, e]));
  const out = new Set<string>();
  for (const id of ids) {
    const src = byId.get(id)?.camKerf?.sourceId;
    out.add(src && byId.has(src) ? src : id);
  }
  return out;
}

// ============================================================================
// KERFCOMP — shared presets, kerf explained
// ============================================================================

function startKerfComp(doc: CadDocument, rawSelectedIds: ReadonlySet<string>): CommandActionResult {
  const selectedIds = resolveKerfSelection(doc, rawSelectedIds);
  // A selected part always brings its holes along — offsetting a part without its cut-outs is never wanted
  const ids = selectedIds.size > 0 ? expandPartsWithHoles(doc, [...selectedIds]) : [];
  const u = doc.settings.units;
  return {
    nextState: {
      name: 'KERFCOMP',
      step: 0,
      prompt: `KERFCOMP (${selectedIds.size > 0 ? `${plural(selectedIds.size, 'selected object')}${ids.length > selectedIds.size ? ` + ${plural(ids.length - selectedIds.size, 'hole')}` : ''}` : 'every part in the drawing'}): Enter the kerf (${u}) — the width the laser/plasma burns away; for a router it is the bit diameter (e.g. 6 = a 6 mm bit). Toolpaths go on layer ${CAM_KERF_LAYER} (outer outlines +½ kerf, holes −½ kerf); your outlines stay unchanged:`,
      options: getCamCutterPresets(u).map((p) => ({ label: p.label, keyword: String(p.width) })),
      points: [],
      entityIds: ids,
    },
  };
}

function handleKerfCompInput(state: ActiveCommandState, raw: string, doc: CadDocument): CommandActionResult {
  const val = Number(raw.trim().replace(',', '.'));
  if (!Number.isFinite(val) || !(val > 0)) return { nextState: state, logs: ['KERFCOMP: Enter a positive kerf width (or pick a preset).'] };
  const scopeIds = scopeOf(state);
  // Compute ONCE and commit those exact created entities so `selection` matches committed IDs 100%!
  const plan = planKerfToolpaths(doc, scopeIds, val);
  const res = plan.result;
  if (!kerfPlanChangesDoc(plan)) {
    return {
      nextState: null,
      logs: [
        plan.sourceIds.length === 0
          ? 'KERFCOMP: No closed part outlines found. Close open outlines with GEOMDOCTOR first.'
          : `KERFCOMP: Nothing offset — ${plural(res.collapsedIds.length, 'outline')} narrower than a ${val} ${doc.settings.units} cutter (a hole, slot or notch the cutter does not fit). Use a smaller cutter or widen them.`,
      ],
    };
  }
  return {
    nextState: null,
    docPatch: (d) => applyKerfToolpathPlan(d, plan),
    pushUndo: true,
    selection: new Set(res.createdIds),
    logs: [
      res.createdEntities.length === 0
        ? `KERFCOMP: Nothing offset — ${plural(res.collapsedIds.length, 'outline')} narrower than a ${val} ${doc.settings.units} cutter; removed ${plural(plan.replacedKerfIds.length, 'earlier kerf path')} so they cannot be cut by mistake. Use a smaller cutter (or drill holes that are exactly the bit size).`
        : `KERFCOMP (${val} ${doc.settings.units}): ${plural(res.outerCompensated, 'outer outline')} +${val / 2} and ${plural(res.innerCompensated, 'hole')} −${val / 2} on layer ${CAM_KERF_LAYER}${
        plan.replacedKerfIds.length > 0 ? ` (replaced ${plural(plan.replacedKerfIds.length, 'earlier kerf path')})` : ''
      }${plan.exactFitIds.length > 0 ? `; ${plural(plan.exactFitIds.length, 'outline')} with a slot, notch or hole exactly the cutter width cut as an exact fit (0.01 % clearance)` : ''}${res.collapsedIds.length > 0 ? `; ${plural(res.collapsedIds.length, 'outline')} narrower than the cutter got no toolpath (use a smaller cutter for them)` : ''}${res.roundedIds.length > 0 ? `; ${plural(res.roundedIds.length, 'outline')} with an inside corner, step or curve the cutter cannot follow exactly: it comes out at the cutter radius (DOGBONE for square inside corners)` : ''}. CNC / CAM Studio cuts these paths instead of the outlines.`,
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
