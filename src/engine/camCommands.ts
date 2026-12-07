/**
 * CNC / CAM preview-group commands (`cam_nesting`): GEOMDOCTOR, CUTLIST, DOGBONE and KERFCOMP.
 *
 * Workflow contract (AGENTS.md §7):
 * - verb-first AND noun-first: every command works with or without a prior selection,
 * - GEOMDOCTOR previews its fixes (ghost + highlighted objects) and only edits after "Apply",
 * - CUTLIST asks for material/thickness and is placed on the canvas with a live ghost + OSNAP,
 * - open outlines are always explained with a 1-click Geometry Doctor remediation.
 */
import { Point2D } from '@geom/index';
import { CadDocument, isEntityVisible, runGeometryDoctor, type GeometryDoctorOptions, type GeometryDoctorReport } from '@core/index';
import { applyDogBoneFillets, applyKerfCompensation, getCamCutterPresets, isContourInsideAnother } from '@cam/index';
import {
  cutListToTableEntity,
  generateWoodworkingCutList,
  getDefaultCutListStock,
  type CutListReport,
} from '@niche/index';
import type { ActiveCommandState, CommandActionResult, CommandPreview } from './commandRunner';

/** Geometry Doctor settings used for CNC / laser cleanup (document units). */
export const CAM_DOCTOR_OPTIONS: Readonly<GeometryDoctorOptions> = {
  gapTolerance: 0.05,
  autoFix: true,
  simplifyTolerance: 0.02,
  fitArcs: true,
};

const UNIT_TO_MM: Record<CadDocument['settings']['units'], number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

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
    rep = runGeometryDoctor(doc, { ...CAM_DOCTOR_OPTIONS, ...(scopeIds ? { entityIds: scopeIds } : {}) });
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
  if (r.zeroLengthRemoved > 0) parts.push(`delete ${plural(r.zeroLengthRemoved, 'zero-length object')}`);
  if (r.duplicatesRemoved > 0) parts.push(`delete ${plural(r.duplicatesRemoved, 'duplicate')}`);
  if (r.collinearMerged > 0) parts.push(`merge ${plural(r.collinearMerged, 'overlapping line')}`);
  if (r.verticesCleaned > 0) parts.push(`drop ${plural(r.verticesCleaned, 'repeated corner point')}`);
  if (r.microGapsHealed > 0) parts.push(`heal ${plural(r.microGapsHealed, 'micro-gap')}`);
  if (r.polylinesSimplified > 0) parts.push(`simplify ${plural(r.polylinesSimplified, 'noisy polyline')}`);
  const open = r.remainingOpenLoops.length;
  return `${parts.join(', ')}.${open > 0 ? ` ${plural(open, 'open endpoint')} will remain.` : ''}`;
}

function startGeometryDoctor(doc: CadDocument, selectedIds: ReadonlySet<string>): CommandActionResult {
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
      prompt: `GEOMDOCTOR (${where}) will fix: ${doctorPlan(report)} Highlighted = affected, dashed = result. Apply? [Apply/Cancel] <Apply>:`,
      options: [
        { label: 'Apply fixes', keyword: 'APPLY' },
        { label: 'Cancel', keyword: 'CANCEL' },
      ],
      points: [],
      entityIds: scopeIds ?? [],
    },
    selection: new Set([...report.changedIds.filter((id) => doc.entities.some((e) => e.id === id)), ...report.removedIds]),
    logs: [`GEOMDOCTOR preview (nothing changed yet): ${doctorPlan(report)}`],
  };
}

function handleGeometryDoctorInput(state: ActiveCommandState, up: string, doc: CadDocument): CommandActionResult {
  const scopeIds = scopeOf(state);
  if (up === 'CANCEL' || up === 'C' || up === 'N' || up === 'NO') {
    return { nextState: null, selection: new Set(scopeIds ?? []), logs: ['GEOMDOCTOR: Cancelled — drawing unchanged.'] };
  }
  if (up !== '' && up !== 'APPLY' && up !== 'A' && up !== 'Y' && up !== 'YES') {
    return { nextState: state, logs: ['GEOMDOCTOR: Type Apply (or press Enter) to fix, or Cancel.'] };
  }
  const report = doctorReport(doc, scopeIds);
  return {
    nextState: null,
    docPatch: (d) => runGeometryDoctor(d, { ...CAM_DOCTOR_OPTIONS, ...(scopeIds ? { entityIds: scopeIds } : {}) }).doc,
    pushUndo: true,
    // Restore the user's own scope selection (empty for the whole drawing) so the preview highlight never leaks
    // into the next command's noun-first scope.
    selection: new Set((scopeIds ?? []).filter((id) => !report.removedIds.includes(id))),
    logs: [`GEOMDOCTOR: ${report.summary.replace(/^Geometry Doctor: /, '')} (Ctrl+Z to undo)`],
  };
}

function geometryDoctorPreview(state: ActiveCommandState, doc: CadDocument): CommandPreview {
  const report = doctorReport(doc, scopeOf(state));
  const changed = new Set(report.changedIds);
  const entities = report.doc.entities.filter((e) => changed.has(e.id));
  // Removed lines are drawn as red strike-through bands so the user sees what will disappear
  const rubberBands: CommandPreview['rubberBands'] = [];
  const removed = new Set(report.removedIds);
  for (const e of doc.entities) {
    if (!removed.has(e.id)) continue;
    if (e.type === 'line') rubberBands.push({ p1: e.p1, p2: e.p2, color: '#ef4444', dashed: true });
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
      logs: ['CUTLIST: No panels found. Draw each panel as a closed polyline, rectangle or circle — cut-outs inside a panel are counted as its holes automatically.'],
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
      prompt: `CUTLIST: ${found}${openPart}. Material and thickness (${u}) <${stock.material} ${stock.thickness}>, e.g. "Birch 9":`,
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
  const m = /^(.*?)[\s,;]*(\d+(?:[.,]\d+)?)\s*(mm|cm|m|in|"|ft)?\s*$/i.exec(raw.trim());
  if (!m) {
    const name = raw.trim();
    return name ? { material: name } : null;
  }
  let thickness = Number(m[2].replace(',', '.'));
  const unit = (m[3] ?? '').toLowerCase();
  if (unit) {
    const fromMm = unit === '"' || unit === 'in' ? 25.4 : UNIT_TO_MM[unit as keyof typeof UNIT_TO_MM] ?? 1;
    thickness = (thickness * fromMm) / UNIT_TO_MM[units];
  }
  if (!(thickness > 0)) return null;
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
    const doctor = startGeometryDoctor(doc, new Set(openIds));
    return { ...doctor, logs: ['CUTLIST: Opening Geometry Doctor for the open outlines — run CUTLIST again after applying.', ...(doctor.logs ?? [])] };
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
  const tbl = cutListToTableEntity(report, doc, worldPt);
  const openNote = report.skippedOpenIds.length > 0 ? ` ${openOutlineNote(report.skippedOpenIds.length)}: run GEOMDOCTOR, then CUTLIST again.` : '';
  return {
    nextState: null,
    docPatch: (d) => ({ ...d, entities: [...d.entities, tbl] }),
    pushUndo: true,
    selection: new Set([tbl.id]),
    logs: [
      `CUTLIST: Placed cut list (${plural(report.totalParts, 'panel')}${report.holeCount > 0 ? `, ${plural(report.holeCount, 'hole')}` : ''}, ${report.totalAreaM2} m², ${material} ${report.thicknessMm} mm).${openNote}`,
    ],
  };
}

function cutListPreview(state: ActiveCommandState, cursor: Point2D, doc: CadDocument): CommandPreview | null {
  if (state.mode !== 'PLACE') return null;
  const stock = getDefaultCutListStock(doc.settings.units);
  const report = cutListReport(doc, scopeOf(state), state.pendingText ?? stock.material, state.numbers?.[0] ?? stock.thickness);
  if (report.rows.length === 0) return null;
  return { entities: [cutListToTableEntity(report, doc, cursor)], rubberBands: [] };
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
  return Boolean(e && e.type === 'polyline' && e.vertices.length >= 3 && e.closed && isEntityVisible(e, doc));
}

function dogbonePrompt(n: number, style: DogboneStyle, corners: DogboneCorners, u: string): string {
  return `DOGBONE (${plural(n, 'outline')}, ${style === 'tbone' ? 'T-bone' : 'dog-bone'}, ${DOGBONE_CORNER_LABEL[corners]}): Enter your router bit diameter (${u}) — a round relief this size is cut into each corner so square parts fit snugly:`;
}

function dogboneOptions(u: CadDocument['settings']['units']): ActiveCommandState['options'] {
  return [
    ...getCamCutterPresets(u)
      .filter((p) => p.kind === 'bit')
      .map((p) => ({ label: p.label, keyword: String(p.width) })),
    { label: 'Auto corners (recommended)', keyword: 'AUTO' },
    { label: 'Pocket/hole corners', keyword: 'POCKET' },
    { label: 'Outline inside corners', keyword: 'CONCAVE' },
    { label: 'Every corner', keyword: 'ALL' },
    { label: 'T-bone style', keyword: 'TBONE' },
  ];
}

function startDogbone(doc: CadDocument, selectedIds: ReadonlySet<string>): CommandActionResult {
  const ids = [...selectedIds].filter((id) => isClosedPolyline(doc, id));
  if (ids.length === 0) {
    const openSel = [...selectedIds].filter((id) => {
      const e = doc.entities.find((x) => x.id === id);
      return e && e.type === 'polyline' && !e.closed;
    }).length;
    return {
      nextState: {
        name: 'DOGBONE',
        step: -1,
        mode: 'SELECT',
        prompt: 'DOGBONE Select the closed pockets, slots or part outlines to relieve (click, W/C window, Enter when done):',
        options: [{ label: 'Done', keyword: 'DONE' }],
        points: [],
        entityIds: [],
      },
      selection: new Set(),
      logs:
        selectedIds.size > 0
          ? [
              `DOGBONE: The selection has no closed polylines${openSel > 0 ? ` (${plural(openSel, 'open outline')} — close it with GEOMDOCTOR first)` : ''}. Select closed outlines.`,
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
  };
}

function handleDogboneInput(state: ActiveCommandState, raw: string, up: string, doc: CadDocument): CommandActionResult | null {
  if (state.mode?.startsWith('SELECT')) return null; // generic verb-noun selection handles clicks, W/C, ALL and Enter
  const [curStyle, curCorner] = (state.mode ?? 'dogbone:auto').split(':') as [DogboneStyle, DogboneCorners];
  const u = doc.settings.units;
  const ids = state.entityIds ?? [];
  const withMode = (style: DogboneStyle, corners: DogboneCorners): CommandActionResult => ({
    nextState: { ...state, mode: `${style}:${corners}`, prompt: dogbonePrompt(ids.length, style, corners, u) },
  });
  if (up === 'TBONE' || up === 'DOGBONE') return withMode(up === 'TBONE' ? 'tbone' : 'dogbone', curCorner);
  if (up === 'AUTO') return withMode(curStyle, 'auto');
  if (up === 'POCKET' || up === 'CONVEX') return withMode(curStyle, 'convex');
  if (up === 'CONCAVE') return withMode(curStyle, 'concave');
  if (up === 'ALL') return withMode(curStyle, 'all');
  const dia = Number(raw.trim().replace(',', '.'));
  if (!(dia > 0)) return { nextState: state, logs: [`DOGBONE: Enter a positive router bit diameter (${u}).`] };
  const idSet = new Set(ids);
  const holeIds = new Set(curCorner === 'auto' ? ids.filter((id) => {
    const e = doc.entities.find((x) => x.id === id);
    return e ? isContourInsideAnother(doc, e) : false;
  }) : []);
  const applyToDoc = (d: CadDocument) => {
    let totalCorners = 0;
    const entities = d.entities.map((e) => {
      if (e.type === 'polyline' && idSet.has(e.id)) {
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
  return {
    nextState: null,
    docPatch: check.totalCorners > 0 ? (d) => applyToDoc(d).doc : undefined,
    pushUndo: check.totalCorners > 0,
    selection: new Set(ids),
    logs: [
      check.totalCorners > 0
        ? `DOGBONE: Added ${plural(check.totalCorners, `${curStyle === 'tbone' ? 'T-bone' : 'dog-bone'} relief`)} for a Ø${dia} ${u} bit${curCorner === 'auto' ? ` (${plural(holeIds.size, 'hole/pocket')}, ${plural(ids.length - holeIds.size, 'part outline')})` : ''}. Next: KERFCOMP, then G-code.`
        : `DOGBONE: No corners needed a relief for a Ø${dia} ${u} bit (${DOGBONE_CORNER_LABEL[curCorner]}). Try "Every corner" or check that the outlines are closed.`,
    ],
  };
}

// ============================================================================
// KERFCOMP — shared presets, kerf explained
// ============================================================================

function startKerfComp(doc: CadDocument, selectedIds: ReadonlySet<string>): CommandActionResult {
  const ids = selectedIds.size > 0 ? [...selectedIds] : doc.entities.map((e) => e.id);
  const u = doc.settings.units;
  return {
    nextState: {
      name: 'KERFCOMP',
      step: 0,
      prompt: `KERFCOMP (${selectedIds.size > 0 ? plural(selectedIds.size, 'selected object') : 'whole drawing'}): Enter the kerf (${u}) — the width the laser/plasma burns away, or the router bit diameter. Outer outlines move out and holes move in by half of it:`,
      options: getCamCutterPresets(u).map((p) => ({ label: p.label, keyword: String(p.width) })),
      points: [],
      entityIds: ids,
    },
  };
}

function handleKerfCompInput(state: ActiveCommandState, raw: string, doc: CadDocument): CommandActionResult {
  const val = Number(raw.trim().replace(',', '.'));
  if (!(val > 0)) return { nextState: state, logs: ['KERFCOMP: Enter a positive kerf width (or pick a preset).'] };
  const ids = state.entityIds ?? [];
  // Compute ONCE and commit those exact created entities so `selection` matches committed IDs 100%!
  const res = applyKerfCompensation(doc, ids, { kerfWidth: val, keepOriginal: true });
  const createdEnts = res.createdEntities;
  return {
    nextState: null,
    docPatch: createdEnts.length > 0 ? (d) => ({ ...d, entities: [...d.entities, ...createdEnts] }) : undefined,
    pushUndo: createdEnts.length > 0,
    ...(createdEnts.length > 0 ? { selection: new Set(res.createdIds) } : {}),
    logs: [
      `KERFCOMP (${val} ${doc.settings.units}): Compensated ${res.outerCompensated} outer profile(s) & ${res.innerCompensated} inner cutout(s)${
        res.collapsedIds.length > 0 ? ` (${res.collapsedIds.length} collapsed cutout(s) skipped)` : ''
      }${createdEnts.length > 0 ? '. The new toolpaths are selected — open CNC / CAM to export G-code.' : '.'}`,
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
      return startCutList(doc, selectedIds);
    case 'DOGBONE':
      return startDogbone(doc, selectedIds);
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
