/**
 * Compare, BOM extraction & drawing-check helpers for the `compare_data_qa` feature group.
 *
 * Pure functions only (no DOM): BOM/parts-list building with grouping, quantities and attribute columns,
 * plain-language drawing checks (AUDIT / PREEXPORTAUDIT) that point at the affected objects, safe import of
 * compared objects, and picking the most likely revision to compare against.
 */
import type { Point2D } from '@geom/index';
import type { CadDocument, CadEntity, InsertEntity, ParametricConstraint, TableEntity } from './types';
import { createBlockTally, type NestedBlockCopy } from './blockTally';
import { auditAndRecoverDocument, countDrawingObjects, entitiesEquivalent, friendlyEntityTypeName, hideBlockPartsOnLayers } from './analysisOps';
import { attributeDefKeys, createId, entityBBox, getEntityMetrics } from './entityOps';
import { getInsertAttributeRows } from './blockOps';
import { getLayerMap, isEntityLocked, isEntityVisible } from './colors';
import { enforcePure2DDocument, selectZeroLengthEntities } from './v4ModifyOps';
import { checkCutPaths, type CutPathCheck } from '../laser/cutPathCheck';
import { resolveDimensionCollisions } from './v4BlockAndDataOps';
import { mmPerUnit } from './v4SymbolLibrary';
import { cloneEntitySetWithRemap } from './modifyOps';
import { hasCutWord } from './cutLayerNames';
import { trFmt, trUi, type AppLanguage } from './i18n';
import { fitSheetViewportsToPaper, inspectLayoutViewports } from './viewportSheetCheck';
import { findLeftBehindDimensions } from './unlinkedDimensionGuard';
import { findDocumentTableFormulaErrors } from './tableFormulaErrors';
import { applyHoleCountFixes, findHoleCountMismatches } from './holeCountSync';

/** Excel CSV separator for this computer: ';' where decimals are written with a comma (da, de, nl, fr…). */
export function localeCsvSeparator(): ',' | ';' {
  try {
    return (1.5).toLocaleString().includes(',') ? ';' : ',';
  } catch {
    return ',';
  }
}

/** Spreadsheet formula-injection guard that leaves plain numbers (also negative ones) as numbers. */
export function csvFormulaGuard(s: string): string {
  if (/^-?\d+([.,]\d+)?$/.test(s)) return s;
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

// ---------------------------------------------------------------------------------------------
// Shared formatting
// ---------------------------------------------------------------------------------------------

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/** Representative point for an object (insertion point, centre or first point). */
export function entityAnchorPoint(e: CadEntity, doc: CadDocument): Point2D | null {
  if ('position' in e && e.position && typeof e.position === 'object') return e.position as Point2D;
  if ('center' in e && e.center && typeof e.center === 'object') return e.center as Point2D;
  if ('p1' in e && e.p1 && typeof e.p1 === 'object') return e.p1 as Point2D;
  if (e.type === 'polyline' && e.vertices.length > 0) return e.vertices[0];
  const b = entityBBox(e, doc);
  if ([b.minX, b.minY].every(Number.isFinite)) return { x: b.minX, y: b.minY };
  return null;
}

/** Human description of an object, e.g. `Line on layer "Walls" at (1200, 300)` or `Block STOL on layer "0" at (…)`. */
export function describeEntity(e: CadEntity, doc: CadDocument, lang: AppLanguage = 'en'): string {
  const name = e.type === 'insert'
    ? trFmt('Block {name}', { name: e.blockName }, lang, 'audit')
    : trUi(friendlyEntityTypeName(e.type), lang, 'auditType');
  const p = entityAnchorPoint(e, doc);
  if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
    return trFmt('{what} on layer "{layer}" at ({x}, {y})', {
      what: name,
      layer: e.layer,
      x: round2(p.x),
      y: round2(p.y),
    }, lang, 'audit');
  }
  return trFmt('{what} on layer "{layer}"', { what: name, layer: e.layer }, lang, 'audit');
}

/** World-space window around a set of objects/points, padded so the result is easy to see. */
export function boundsOfEntities(
  doc: CadDocument,
  ids: Iterable<string>,
  extraPoints: readonly Point2D[] = [],
): [Point2D, Point2D] | null {
  const want = new Set(ids);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const add = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  };
  for (const e of doc.entities) {
    if (!want.has(e.id)) continue;
    const b = entityBBox(e, doc);
    add(b.minX, b.minY);
    add(b.maxX, b.maxY);
  }
  for (const p of extraPoints) add(p.x, p.y);
  if (!Number.isFinite(minX)) return null;
  // At least 10 mm of margin, in the drawing's own units (10 inches would zoom far out in an inch drawing).
  const pad = Math.max((maxX - minX + maxY - minY) * 0.15, 10 / mmPerUnit(doc.settings?.units));
  // Keep some context: never zoom in tighter than about a quarter of the whole drawing.
  let dMinX = Infinity, dMinY = Infinity, dMaxX = -Infinity, dMaxY = -Infinity;
  for (const e of doc.entities) {
    const b = entityBBox(e, doc);
    if (![b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite)) continue;
    dMinX = Math.min(dMinX, b.minX); dMinY = Math.min(dMinY, b.minY); dMaxX = Math.max(dMaxX, b.maxX); dMaxY = Math.max(dMaxY, b.maxY);
  }
  const minHalf = Number.isFinite(dMinX) ? Math.max(dMaxX - dMinX, dMaxY - dMinY) * 0.125 : 0;
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const hx = Math.max((maxX - minX) / 2 + pad, minHalf), hy = Math.max((maxY - minY) / 2 + pad, minHalf);
  return [{ x: cx - hx, y: cy - hy }, { x: cx + hx, y: cy + hy }];
}

// ---------------------------------------------------------------------------------------------
// AUDIT — plain-language issues, deletions are confirmed by the user
// ---------------------------------------------------------------------------------------------

export interface AuditIssue {
  entityId?: string;
  text: string;
}
export interface AuditReport {
  /** Safe automatic repairs (bad numbers, missing layer, duplicate ids, invalid radius). */
  repairs: AuditIssue[];
  /** Objects that AUDIT would delete (empty/zero-length geometry, block inserts without a definition). */
  deletions: AuditIssue[];
  /** Same kind of findings on locked layers: never deleted, the user is told to unlock the layer first. */
  locked?: AuditIssue[];
  checked: number;
}

function plainAuditText(raw: string, doc: CadDocument, lang: AppLanguage): AuditIssue {
  const m = /^(.*?): (.*)$/.exec(raw);
  const ent = m ? doc.entities.find((e) => e.id === m[1]) : undefined;
  const issue = (key: string) => trUi(key, lang, 'auditIssue');
  if (!m || !ent) {
    if (/^Missing default layer 0/i.test(raw)) return { text: lang === 'en' ? 'Layer "0" is missing and will be recreated.' : issue('Recreate missing layer 0.') };
    if (/^Duplicate id /i.test(raw)) return { text: lang === 'en' ? 'Two objects share the same internal id; one gets a new id.' : issue('Assign a new ID to the duplicate.') };
    return { text: trUi('Drawing errors', lang) };
  }
  // Keep the English report format for command and API consumers. Translate only the UI description.
  const describe = (suffix: string, key: string, detail = ''): AuditIssue => {
    if (lang === 'en') return { entityId: ent.id, text: describeEntity(ent, doc) + ' ' + suffix };
    const p = entityAnchorPoint(ent, doc);
    const at = p && Number.isFinite(p.x) && Number.isFinite(p.y) ? ` (${round2(p.x)}, ${round2(p.y)})` : '';
    return { entityId: ent.id, text: `${ent.id} · ${trUi('Layer', lang)} "${ent.layer}"${at} — ${issue(key)}${detail}` };
  };
  const reason = m[2];
  if (/empty or degenerate geometry/i.test(reason)) {
    if (ent.type === 'line') return describe('has zero length (start = end).', 'Zero length (start = end).');
    if (ent.type === 'hatch') return describe('has no usable boundary.', 'No usable boundary.');
    return describe('has too few points to be drawn.', 'Too few points.');
  }
  if (/^missing block /i.test(reason)) {
    return describe('points to a block definition that does not exist.', 'Missing block definition.', ' ' + reason.replace(/^missing block /i, ''));
  }
  const spelling = /^layer (.*) is spelled (.*)$/i.exec(reason);
  if (spelling) {
    const [, from, to] = spelling;
    return describe(`names layer "${from}" in another letter case — it is set to "${to}".`, 'Correct layer name.', ' → ' + to);
  }
  if (/^missing layer /i.test(reason)) return describe('uses a layer that does not exist — it is moved to layer "0".', 'Missing layer. Move to layer 0.');
  if (/^non-finite /i.test(reason)) {
    const field = reason.replace(/^non-finite /i, '');
    return describe(`has an invalid number (${field}) — it is set to 0.`, 'Invalid number. Set to 0.', ' ' + field);
  }
  if (/invalid radius/i.test(reason)) return describe('has a zero or negative radius — it is made positive.', 'Make the radius positive.');
  return { entityId: ent.id, text: trUi('Drawing errors', lang) };
}

const isDeletionIssue = (raw: string) => /: (empty or degenerate geometry|missing block )/i.test(raw);

export interface AuditPlan extends AuditReport {
  /** The drawing after the safe repairs (ids of `deletions` refer to this document). */
  repairedDoc: CadDocument;
  /** Number of safe repairs applied in `repairedDoc`. */
  repairsApplied: number;
}

/**
 * Plan an AUDIT: safe repairs first, then the objects that would still have to be deleted, found in the
 * repaired drawing. The plan is what the user confirms — `applyAuditPlan` deletes exactly these objects.
 */
export function planAudit(doc: CadDocument, lang: AppLanguage = 'en'): AuditPlan {
  const dry = auditAndRecoverDocument(doc, false);
  // A clean drawing needs neither a repair copy nor a second inspection.
  if (!dry.errorsFound) return { checked: doc.entities.length, repairs: [], deletions: [], locked: [], repairedDoc: doc, repairsApplied: 0 };
  const repairs = dry.issues.filter((raw) => !isDeletionIssue(raw)).map((raw) => plainAuditText(raw, doc, lang));
  const fixed = auditAndRecoverDocument(doc, true, { keepDegenerate: true });
  const repairedDoc = fixed.errorsFixed > 0 ? fixed.doc : doc;
  const after = auditAndRecoverDocument(repairedDoc, false);
  const all = after.issues.filter(isDeletionIssue).map((raw) => plainAuditText(raw, repairedDoc, lang));
  const isLocked = (i: AuditIssue) => { const e = i.entityId ? repairedDoc.entities.find((x) => x.id === i.entityId) : undefined; return Boolean(e && isEntityLocked(e, repairedDoc)); };
  const deletions = all.filter((i) => !isLocked(i));
  const locked = all.filter(isLocked);
  return { repairs, deletions, locked, checked: doc.entities.length, repairedDoc, repairsApplied: Math.max(0, fixed.errorsFixed) };
}

/** Apply a confirmed plan: the safe repairs plus deletion of exactly the listed objects (`deleteIds` defaults to all of them). */
export function applyAuditPlan(plan: AuditPlan, deleteIds?: ReadonlySet<string>): { doc: CadDocument; repaired: number; deleted: number } {
  const ids = deleteIds ?? new Set(plan.deletions.map((d) => d.entityId).filter((v): v is string => Boolean(v)));
  const entities = plan.repairedDoc.entities.filter((e) => !ids.has(e.id));
  const deleted = plan.repairedDoc.entities.length - entities.length;
  return { doc: deleted > 0 ? { ...plan.repairedDoc, entities } : plan.repairedDoc, repaired: plan.repairsApplied, deleted };
}

/** Run AUDIT as a dry run and split the findings into safe repairs and deletions that need confirmation. */
export function auditDrawing(doc: CadDocument, lang: AppLanguage = 'en'): AuditReport {
  const { repairs, deletions, locked, checked } = planAudit(doc, lang);
  return { repairs, deletions, locked, checked };
}

// ---------------------------------------------------------------------------------------------
// PREEXPORTAUDIT — categorised, locatable and fixable findings
// ---------------------------------------------------------------------------------------------

export type PreflightCategoryKey = 'database' | 'zeroLength' | 'zDrift' | 'openEnds' | 'doublePaths' | 'dimOverlap' | 'holeCountMismatch' | 'unlinkedDims' | 'hidden' | 'stackedBlocks' | 'sheetViewports' | 'unexportedSketchDims' | 'tableErrors';
export type PreflightFix = CorePreflightFix | 'showSketchDims';
/**
 * The fixes `applyPreflightFix` applies. `showSketchDims` needs the parametric code, which core does not import: the
 * Pre-Export Check runs `convertSketchDimsToDimensions` (libs/parametric/sketchDimExport.ts) for it.
 */
export type CorePreflightFix = 'audit' | 'deleteZeroLength' | 'flattenZ' | 'spaceDims' | 'fixHoleCounts' | 'deleteStackedCopies' | 'fitSheetViewports';

export interface PreflightCategory {
  key: PreflightCategoryKey;
  informational?: boolean;
  title: string;
  explanation: string;
  count: number;
  entityIds: string[];
  points: Point2D[];
  fix?: PreflightFix;
  fixLabel?: string;
  /** Laser/CNC finding (open ends, double paths), checked by the same rules as Laser Studio. */
  laser?: true;
  /** One click on to a tool that cleans it up (it does not change the drawing by itself). */
  action?: 'laserStudio';
  actionLabel?: string;
}

export function isPreExportIssue(category: PreflightCategory): boolean {
  return category.count > 0 && !category.informational;
}

/**
 * What the PDF dialog asks to check. Loose line ends and double paths are normal in wiring and piping diagrams and
 * plans (K3, finde-ux-20261224-1626), so printing asks about them only in visible laser work. The Pre-Export Check
 * lists them as items when the drawing looks like cut work, and as one short note otherwise (`looksLikeCutWork`).
 */
export function isPlotPrecheckIssue(category: PreflightCategory, doc: CadDocument): boolean {
  return isPreExportIssue(category) && (!category.laser || openEndsMatter(doc));
}

/**
 * The laser findings (loose line ends, double paths) the PDF dialog does not ask about, because the drawing is not
 * plain cut work (laser-lagnavne-01, K4). The dialog shows one neutral line for them instead of the green tick.
 */
export function plotPrecheckQuietLaser(categories: readonly PreflightCategory[], doc: CadDocument): PreflightCategory[] {
  return categories.filter((c) => c.laser && isPreExportIssue(c) && !isPlotPrecheckIssue(c, doc));
}

/**
 * Does the drawing look like something to cut (K4/K5, kontrol-foer-eksport-laser-01)? Open ends and double paths are
 * then items to check; otherwise they are one short note. Simplest rule that tells a plate from a plan: a cut layer or
 * nested parts (as in the PDF dialog), or nearly every line end meets another one (at most 4 free ends, or 10 %).
 * A plan or a wiring diagram has many free ends; a part outline has (almost) none.
 */
export function looksLikeCutWork(doc: CadDocument, cut: CutPathCheck = checkCutPaths(doc)): boolean {
  if (openEndsMatter(doc)) return true;
  return cut.paths > 0 && cut.openEnds.length <= Math.max(4, cut.ends * 0.1);
}

function hasNonZeroZ(obj: unknown, depth = 0): boolean {
  if (!obj || typeof obj !== 'object' || depth > 6) return false;
  if (Array.isArray(obj)) return obj.some((v) => hasNonZeroZ(v, depth + 1));
  const rec = obj as Record<string, unknown>;
  if (typeof rec.z === 'number' && Math.abs(rec.z) > 1e-9) return true;
  for (const v of Object.values(rec)) if (v && typeof v === 'object' && hasNonZeroZ(v, depth + 1)) return true;
  return false;
}

/** Stored (not only imported) height on these objects or inside the blocks they insert. */
export function hasLiveZ(doc: CadDocument, ids: readonly string[]): boolean {
  const seen = new Set<string>();
  const inBlock = (name: string, depth: number): boolean => {
    if (seen.has(name) || depth > 16) return false;
    seen.add(name);
    return (doc.blocks[name]?.entities ?? []).some((c) => hasNonZeroZ(c) || (c.type === 'insert' && inBlock(c.blockName, depth + 1)));
  };
  const set = new Set(ids);
  return doc.entities.some((e) => set.has(e.id) && (hasNonZeroZ(e) || (e.type === 'insert' && inBlock(e.blockName, 0))));
}

/** Objects with height (Z) values: still stored in the drawing, or found and flattened by the DXF/DWG import. */
export function findZDriftEntityIds(doc: CadDocument): string[] {
  const has = (e: CadEntity) => (typeof e.importedZ === 'number' && Math.abs(e.importedZ) > 1e-9) || hasNonZeroZ(e);
  // A block whose own geometry had height counts for every insert of it (nested blocks included).
  const blockZ = new Map<string, boolean>();
  const blockHasZ = (name: string, depth = 0): boolean => {
    const known = blockZ.get(name);
    if (known !== undefined) return known;
    blockZ.set(name, false); // guards against self-referencing blocks
    const def = doc.blocks[name];
    const res = Boolean(def) && depth < 16 && def.entities.some((c) => has(c) || (c.type === 'insert' && blockHasZ(c.blockName, depth + 1)));
    blockZ.set(name, res);
    return res;
  };
  return doc.entities.filter((e) => has(e) || (e.type === 'insert' && blockHasZ(e.blockName))).map((e) => e.id);
}

/**
 * Laser/CNC work that is plain to see: a drawing with nested parts, or with objects on a cut layer (CUT, KONTUR,
 * LASER…). Many laser drawings are on layer 0 with no such sign, so only the PDF dialog uses this (K3).
 */
export function openEndsMatter(doc: CadDocument): boolean {
  const cutLayers = new Set(doc.layers.filter((l) => hasCutWord(l.name)).map((l) => l.name.toLowerCase()));
  return doc.entities.some((e) => e.nestCopy?.role === 'part' || (cutLayers.size > 0 && cutLayers.has(e.layer.toLowerCase())));
}

/**
 * The dimensional constraints that only show on screen: no dimension of the drawing shows them, so PDF, DXF and DWG
 * leave them out. A sketch dimension (SKETCHDIM) links its constraint to a real dimension by `dimensionId`.
 */
export function unexportedSketchDimensions(doc: CadDocument): ParametricConstraint[] {
  const list = doc.constraints ?? [];
  if (!list.some((c) => c.category === 'dimensional')) return [];
  const dims = new Set(doc.entities.filter((e) => e.type === 'dimension').map((e) => e.id));
  return list.filter((c) => c.category === 'dimensional' && !(c.dimensionId && dims.has(c.dimensionId)));
}

/**
 * PREEXPORTAUDIT: check the drawing before sending/exporting it. Read-only; every finding names its objects.
 * `lang` only changes the wording of titles, explanations and fix buttons (English by default); the findings,
 * counts, objects and fixes are the same in every language.
 */
export function runPreExportCheck(doc: CadDocument, lang: AppLanguage = 'en'): PreflightCategory[] {
  const audit = auditDrawing(doc, lang);
  const zeros = selectZeroLengthEntities(doc);
  // Zero-length lines have their own category below; do not count them twice as "drawing errors".
  const zeroSet = new Set(zeros);
  // Broken objects on locked layers are reported too (never deleted by the fix — the user is told to unlock).
  const dbLocked = (audit.locked ?? []).filter((i) => !i.entityId || !zeroSet.has(i.entityId));
  const dbIssues = [...audit.repairs, ...audit.deletions, ...dbLocked].filter((i) => !i.entityId || !zeroSet.has(i.entityId));
  const dbIds = dbIssues.map((i) => i.entityId).filter((v): v is string => Boolean(v));
  const zIds = findZDriftEntityIds(doc);
  const liveZ = zIds.length > 0 && hasLiveZ(doc, zIds);
  // Open ends and double paths by Laser Studio's own rules (one shared check, kontrol-foer-eksport-laser-01).
  const cut = checkCutPaths(doc);
  const cutWork = looksLikeCutWork(doc, cut);
  const cutNote = cutWork ? '' : trUi('This drawing does not look like laser/CNC work, so this is only a note.', lang) + ' ';
  const dimRes = resolveDimensionCollisions(doc, undefined, (d) => !isEntityLocked(d, doc));
  const dimIds = [
    ...dimRes.doc.entities.filter((e, i) => e !== doc.entities[i]).map((e) => e.id),
    ...dimRes.unresolvedIds,
  ];
  const lockedDimCount = dimRes.unresolvedIds.length - dimRes.unresolvedCount;
  const unlinkedDims = findLeftBehindDimensions(doc);
  const excludedLayers = new Set(doc.layers.filter(l => !l.printable || !l.visible || l.frozen).map(l => l.name));
  const affectedLayers = new Set<string>();
  const hiddenIds: string[] = [];
  let hiddenObjects = 0;
  for (const e of doc.entities) {
    const excludedByLayer = excludedLayers.has(e.layer);
    if (excludedByLayer) affectedLayers.add(e.layer);
    if (e.visible === false) hiddenObjects++;
    if (excludedByLayer || e.visible === false) hiddenIds.push(e.id);
  }
  const reasons = [];
  if (hiddenObjects) reasons.push(trFmt('Hidden objects: {count}. Use Show All in Model to restore them without changing layers.', { count: hiddenObjects }, lang));
  if (affectedLayers.size) reasons.push(trFmt('Layers that are off, frozen or set not to print: {layers}.', { layers: [...affectedLayers].map(n => `"${n}"`).join(', ') }, lang));
  const stacked = countDrawingObjects(doc).duplicates;
  const stackedExtra = stacked.flatMap((d) => d.extraIds);
  // Fix buttons never delete objects on locked layers (same rule as Delete); say how many are left alone.
  const lockedIds = new Set(doc.entities.filter((e) => isEntityLocked(e, doc)).map((e) => e.id));
  const lockedNote = (ids: readonly string[]) => {
    const n = ids.filter((id) => lockedIds.has(id)).length;
    return n > 0 ? ' ' + trFmt('{count} of them are on locked layers and are not deleted — unlock the layer first.', { count: n }, lang) : '';
  };
  const cats: PreflightCategory[] = [
    {
      key: 'database',
      title: trUi('Drawing errors', lang),
      explanation: dbIssues.length > 0
        ? dbIssues.slice(0, 3).map((i) => i.text).join(' ')
          + (dbLocked.length > 0 ? ' ' + trFmt('{count} of them are on locked layers and are not deleted — unlock the layer first.', { count: dbLocked.length }, lang) : '')
        : trUi('No broken objects, missing layers or invalid numbers.', lang),
      count: dbIssues.length,
      entityIds: dbIds,
      points: [],
      fix: 'audit',
      fixLabel: trUi('Repair (AUDIT)…', lang),
    },
    {
      key: 'zeroLength',
      title: trUi('Zero-length objects', lang),
      explanation: trUi('Lines, arcs or polylines with no length. They are invisible but can confuse CNC/laser and other programs.', lang) + lockedNote(zeros),
      count: zeros.length,
      entityIds: zeros,
      points: [],
      fix: 'deleteZeroLength',
      fixLabel: trUi('Delete them', lang),
    },
    {
      key: 'zDrift',
      title: trUi('Height (Z) values', lang),
      explanation: zIds.length > 0 && !liveZ
        ? trUi('The imported file had objects that were not flat (Z ≠ 0). Desk2D flattened them on import — check that they still sit where you expect.', lang)
        : trUi('Objects with a height (Z) value. Other programs may show them out of place.', lang),
      count: zIds.length,
      entityIds: zIds,
      points: [],
      fix: 'flattenZ',
      // Already flat after import: the button only clears the note, so say that.
      fixLabel: liveZ ? trUi('Flatten to Z = 0', lang) : trUi('Mark as checked', lang),
    },
    {
      key: 'openEnds',
      laser: true,
      informational: !cutWork,
      title: trUi('Loose line ends', lang),
      explanation: cut.openEnds.length + cut.smallGaps.length === 0
        ? trUi('Every line end meets another one, so all outlines are closed for cutting.', lang)
        : cutNote + [
          cut.openEnds.length > 0 ? trFmt('Open ends: {count}. They meet no other line within 0.5 mm, so Laser Studio cannot close them and these outlines are not cut as closed parts.', { count: cut.openEnds.length }, lang) : '',
          cut.smallGaps.length > 0 ? trFmt('Small gaps (0.001–0.5 mm): {count}. Laser Studio closes them for you.', { count: cut.smallGaps.length }, lang) : '',
          trUi('In plans and diagrams open ends are normal. Select & zoom shows where they are.', lang),
        ].filter(Boolean).join(' '),
      count: cut.openEnds.length + cut.smallGaps.length,
      entityIds: cut.openIds,
      points: [...cut.openEnds, ...cut.smallGaps],
      action: 'laserStudio',
      actionLabel: trUi('Clean up in Laser Studio…', lang),
    },
    {
      key: 'doublePaths',
      laser: true,
      informational: !cutWork,
      title: trUi('Double paths', lang),
      explanation: cut.doublePoints.length === 0
        ? trUi('No paths lie on top of each other.', lang)
        : cutNote + trFmt('Places where two paths lie on top of each other (closer than 0.05 mm): {count}. A laser cuts there twice and burns the edge. Laser Studio removes the extra paths; Select & zoom selects them.', { count: cut.doublePoints.length }, lang),
      count: cut.doublePoints.length,
      entityIds: cut.doubleIds,
      points: cut.doublePoints,
      action: 'laserStudio',
      actionLabel: trUi('Clean up in Laser Studio…', lang),
    },
    {
      key: 'dimOverlap',
      title: trUi('Overlapping dimension texts', lang),
      explanation: trUi('Dimension texts that lie on top of each other and are hard to read.', lang)
        + (lockedDimCount > 0 ? ' ' + trFmt('{count} on locked layers cannot be moved. Unlock the layer first.', { count: lockedDimCount }, lang) : '')
        + (dimRes.unresolvedCount > 0 ? ' ' + trFmt('Automatic spacing cannot move {count} clear. Select and zoom to move the remaining labels with their grips.', { count: dimRes.unresolvedCount }, lang) : ''),
      count: dimIds.length,
      entityIds: dimIds,
      points: [],
      ...(dimRes.adjustedCount > 0 ? { fix: 'spaceDims', fixLabel: trUi('Space them out', lang) } as const : {}),
    },
    (() => {
      const holeMismatches = findHoleCountMismatches(doc);
      const holeIds = Array.from(new Set(holeMismatches.flatMap((m) => m.dimensionIds)));
      const anyFixable = holeMismatches.some((m) => m.fixable);
      const details = holeMismatches.slice(0, 3).map((m) =>
        m.declared === 0
          ? trFmt('Ø{dia}: counted holes are gone', { dia: round2(m.diameter) }, lang)
          : trFmt('Ø{dia}: says {declared}x, found {actual}', { dia: round2(m.diameter), declared: m.declared, actual: m.actual }, lang),
      );
      return {
        key: 'holeCountMismatch' as const,
        title: trUi('Hole counts', lang),
        explanation: holeMismatches.length > 0
          ? trFmt('{list}. Check or update the dimension text before export — this warning can be skipped.', { list: details.join('; ') }, lang)
          : trUi('All explicit hole counts match the holes in the drawing.', lang),
        count: holeMismatches.length,
        entityIds: holeIds,
        points: [],
        ...(anyFixable ? { fix: 'fixHoleCounts' as const, fixLabel: trUi('Update hole counts', lang) } : {}),
      };
    })(),
    {
      key: 'unlinkedDims',
      title: trUi('Dimensions left behind', lang),
      explanation: unlinkedDims.entityIds.length > 0
        ? trUi('These dimensions are not linked and their measurement points no longer touch geometry after an edit. Check or link them before exporting.', lang)
        : trUi('No unlinked dimensions were left behind after geometry edits.', lang),
      count: unlinkedDims.entityIds.length,
      entityIds: unlinkedDims.entityIds,
      points: unlinkedDims.points,
    },
    {
      key: 'stackedBlocks',
      title: trUi('Stacked block copies', lang),
      explanation: stacked.length > 0
        ? trFmt('{list} — copies on top of each other inflate counts and parts lists.', {
          list: stacked.map((d) => trFmt('{count} × {block} at ({x}, {y})', { count: d.extraIds.length + 1, block: d.blockName, x: round2(d.position.x), y: round2(d.position.y) }, lang)).join('; '),
        }, lang) + lockedNote(stackedExtra)
        : trUi('No blocks lie exactly on top of each other.', lang),
      count: stackedExtra.length,
      entityIds: stackedExtra,
      points: [],
      fix: 'deleteStackedCopies',
      fixLabel: trUi('Delete the extra copies', lang),
    },
    {
      key: 'hidden',
      // Layer-only exclusions are intentional print settings. Explicit hides need review.
      informational: hiddenObjects === 0,
      title: trUi('Hidden or non-printing objects', lang),
      explanation: hiddenIds.length
        ? `${trUi('These objects are omitted from PDF/print.', lang)} ${reasons.join(' ')}`
        : trUi('No objects are excluded by visibility or layer settings.', lang),
      count: hiddenIds.length,
      entityIds: hiddenIds,
      points: [],
    },
    (() => {
      // Dimensional constraints (DCHORIZ, DCVERT, DCDISTANCE, DCRADIUS, DCANGLE, Auto-Dim) only show as badges on
      // screen. Without a linked dimension (as SKETCHDIM makes) PDF, DXF and DWG leave them out (skitsemaal-eksport-01).
      const lost = unexportedSketchDimensions(doc);
      const ids = [...new Set(lost.flatMap((c) => c.entityIds))].filter((id) => doc.entities.some((e) => e.id === id));
      return {
        key: 'unexportedSketchDims' as const,
        title: trUi('Sketch dimensions not in export', lang),
        explanation: lost.length === 0
          ? trUi('Every sketch dimension is a drawing dimension, so PDF, DXF and DWG show it.', lang)
          : lost.length === 1
            ? trUi('1 sketch dimension only shows on screen and is left out of PDF, DXF and DWG.', lang)
            : trFmt('{count} sketch dimensions only show on screen and are left out of PDF, DXF and DWG.', { count: lost.length }, lang),
        count: lost.length,
        entityIds: ids,
        points: [],
        ...(lost.length > 0 ? { fix: 'showSketchDims' as const, fixLabel: trUi('Show sketch dimensions as dimensions', lang) } : {}),
      };
    })(),
    (() => {
      const badSheets: string[] = [];
      let badCount = 0;
      for (const l of doc.layouts ?? []) {
        const res = inspectLayoutViewports(doc, l);
        if (res.hasIssue) {
          badSheets.push(l.name);
          badCount += res.badCount;
        }
      }
      return {
        key: 'sheetViewports' as const,
        title: trUi('Sheet viewports need fitting', lang),
        explanation: badCount
          ? trFmt('{sheets}: a viewport is too small, empty or outside the paper, so the PDF may look blank.', { sheets: badSheets.join(', ') }, lang)
          : trUi('All sheet viewports fit on their paper.', lang),
        count: badCount,
        entityIds: [],
        points: [],
        fix: badCount ? ('fitSheetViewports' as const) : undefined,
        fixLabel: trUi('Fit view to sheet', lang),
      };
    })(),
    (() => {
      const hits = findDocumentTableFormulaErrors(doc);
      const codes = [...new Set(hits.map((h) => h.code))].join(', ');
      const refs = hits.slice(0, 4).map((h) => h.ref).join(', ');
      return {
        key: 'tableErrors' as const,
        title: trUi('Table formula errors', lang),
        explanation: hits.length > 0
          ? trFmt('{count} table formula cell(s) show an error ({codes}) at {refs}. Select the table to see why and fix it.', {
              count: hits.length,
              codes,
              refs,
            }, lang)
          : trUi('No table cells show formula errors.', lang),
        count: hits.length,
        entityIds: [...new Set(hits.map((h) => h.entityId))],
        points: hits.map((h) => h.center),
      };
    })(),
  ];
  return cats;
}

// Command feedback and the dialog inspect the same immutable document revision.
// One result per language, so the dialog in the UI language and the English command feedback never mix.
const preflightCache = new WeakMap<CadDocument, Map<AppLanguage, readonly PreflightCategory[]>>();

export function getPreExportCheck(doc: CadDocument, lang: AppLanguage = 'en'): readonly PreflightCategory[] {
  let byLang = preflightCache.get(doc);
  if (!byLang) preflightCache.set(doc, byLang = new Map());
  const cached = byLang.get(lang);
  if (cached) return cached;
  const categories = runPreExportCheck(doc, lang);
  byLang.set(lang, categories);
  return categories;
}

/** Apply one PREEXPORTAUDIT fix. Returns the new document and a plain-language log line. */
export function applyPreflightFix(doc: CadDocument, fix: CorePreflightFix, plan?: AuditPlan): { doc: CadDocument; log: string; changed: number } {
  switch (fix) {
    case 'audit': {
      const res = applyAuditPlan(plan ?? planAudit(doc));
      return { doc: res.doc, changed: res.repaired + res.deleted, log: `Repaired ${res.repaired} drawing error(s) and deleted ${res.deleted} broken object(s).` };
    }
    case 'deleteZeroLength': {
      const ids = new Set(selectZeroLengthEntities(doc).filter((id) => { const e = doc.entities.find((x) => x.id === id); return !e || !isEntityLocked(e, doc); }));
      return { doc: { ...doc, entities: doc.entities.filter((e) => !ids.has(e.id)) }, changed: ids.size, log: `Deleted ${ids.size} zero-length object(s).` };
    }
    case 'flattenZ': {
      const ids = new Set(findZDriftEntityIds(doc));
      const flat = enforcePure2DDocument(doc).doc;
      const strip = (e: CadEntity): CadEntity => {
        if (e.importedZ === undefined) return e;
        const { importedZ: _drop, ...rest } = e;
        return rest as CadEntity;
      };
      const entities = flat.entities.map(strip);
      // Block geometry too: stored Z is flattened and the imported-height note cleared.
      const blocks = Object.fromEntries(Object.entries(flat.blocks).map(([k, b]) => {
        if (!b.entities.some((c) => c.importedZ !== undefined || hasNonZeroZ(c))) return [k, b];
        const flatChildren = enforcePure2DDocument({ ...doc, entities: b.entities }).doc.entities.map(strip);
        return [k, { ...b, entities: flatChildren }];
      }));
      const anyLiveZ = hasLiveZ(doc, [...ids]);
      return {
        doc: { ...flat, settings: doc.settings, entities, blocks },
        changed: ids.size,
        log: anyLiveZ ? `Flattened ${ids.size} object(s) to Z = 0.` : `Marked ${ids.size} object(s) with imported height as checked.`,
      };
    }
    case 'spaceDims': {
      // Dimensions on locked layers stay where they are; only unlocked ones are moved around them.
      const res = resolveDimensionCollisions(doc, undefined, (d) => !isEntityLocked(d, doc));
      return { doc: res.doc, changed: res.adjustedCount, log: `Moved ${res.adjustedCount} overlapping dimension text(s) apart.` };
    }
    case 'fixHoleCounts': {
      const res = applyHoleCountFixes(doc);
      return { doc: res.doc, changed: res.changed, log: `Updated ${res.changed} hole count callout(s) to match the drawing.` };
    }
    case 'deleteStackedCopies': {
      const extra = new Set(countDrawingObjects(doc).duplicates.flatMap((d) => d.extraIds).filter((id) => { const e = doc.entities.find((x) => x.id === id); return !e || !isEntityLocked(e, doc); }));
      return { doc: { ...doc, entities: doc.entities.filter((e) => !extra.has(e.id)) }, changed: extra.size, log: `Deleted ${extra.size} stacked block copy/copies.` };
    }
    case 'fitSheetViewports': {
      let changed = 0;
      const layouts = (doc.layouts ?? []).map((l) => {
        const check = inspectLayoutViewports(doc, l);
        if (!check.hasIssue) return l;
        const fixed = fitSheetViewportsToPaper(doc, l);
        if (fixed !== l) changed += check.badCount;
        return fixed;
      });
      return {
        doc: changed > 0 ? { ...doc, layouts } : doc,
        changed,
        log: `Fitted ${changed} sheet viewport(s) to the paper.`,
      };
    }
  }
}

// ---------------------------------------------------------------------------------------------
// BOM / parts list (DATAEXTRACTION)
// ---------------------------------------------------------------------------------------------

export type BomGroupBy = 'blockAndAttributes' | 'block' | 'none';

export interface BomOptions {
  /** Only these objects (noun-first selection). */
  ids?: ReadonlySet<string>;
  /** Include objects on layers that are off/frozen (default false — same rule as COUNT). */
  includeHidden?: boolean;
  /** Only block inserts (default true when the scope contains blocks). */
  blocksOnly?: boolean;
  /** Limit to these block names. */
  blockNames?: ReadonlySet<string>;
  groupBy?: BomGroupBy;
  /**
   * Also count the blocks inside other blocks (default true): a block that holds others keeps its own row, and every
   * copy inside it is counted once in its own row (column "Inside other blocks"). False lists only the blocks placed
   * directly in the drawing.
   */
  nested?: boolean;
  /** UI language for localized standard column headers (defaults to 'en'). */
  lang?: AppLanguage;
}

export interface BomColumn {
  key: string;
  label: string;
  kind: 'standard' | 'attribute';
}

export interface BomRow {
  values: Record<string, string | number>;
  entityIds: string[];
}

export interface BomResult {
  source?: Omit<NonNullable<TableEntity['bomBinding']>, 'columns'>;
  columns: BomColumn[];
  /** Columns ticked by default (item, name, qty, attributes, length/area when relevant). */
  defaultColumnKeys: string[];
  rows: BomRow[];
  /** Objects in scope before filtering. */
  scopeCount: number;
  skipped: { hidden: number; empty: number; notBlock: number; otherBlock: number };
  /** All block names found in scope (for the block filter). */
  blockNames: string[];
  hasBlocks: boolean;
  /** Extra copies stacked exactly on top of another listed block (they are counted in Qty). */
  stackedCopyIds: string[];
  /** Block copies inside other blocks that are counted in Qty. */
  nestedQty: number;
}

const ATTR_PREFIX = 'attr:';

/** Same rule as the Pre-Export "zero-length objects" check (also a polyline whose points all coincide). */
function isEmptyGeometry(e: CadEntity): boolean {
  if ((e.type === 'circle' || e.type === 'arc') && !(e.radius > 0)) return true;
  return selectZeroLengthEntities({ entities: [e] } as unknown as CadDocument).length > 0;
}

/** Build a real parts list: grouped rows with quantities and one column per block attribute. */
export function buildBom(doc: CadDocument, opts: BomOptions = {}): BomResult {
  const scope = doc.entities.filter(e => (!opts.ids || opts.ids.has(e.id)) &&
    !(opts.groupBy === 'block' && e.type === 'table' && e.bomBinding));
  const skipped = { hidden: 0, empty: 0, notBlock: 0, otherBlock: 0 };
  const blockNameSet = new Set<string>();
  for (const e of scope) if (e.type === 'insert') blockNameSet.add(e.blockName);
  const hasBlocks = blockNameSet.size > 0;
  const blocksOnly = opts.blocksOnly ?? hasBlocks;
  const groupBy = opts.groupBy ?? 'blockAndAttributes';
  const withNested = opts.nested ?? true;

  const kept: CadEntity[] = [];
  // Visible block copies in scope, whatever the filters: the blocks inside them are listed by their own name.
  const hosts: InsertEntity[] = [];
  for (const e of scope) {
    if (!opts.includeHidden && !isEntityVisible(e, doc)) { skipped.hidden++; continue; }
    if (e.type === 'insert') hosts.push(e);
    if (isEmptyGeometry(e)) { skipped.empty++; continue; }
    if (blocksOnly && e.type !== 'insert') { skipped.notBlock++; continue; }
    if (opts.blockNames && e.type === 'insert' && !opts.blockNames.has(e.blockName)) { skipped.otherBlock++; continue; }
    kept.push(e);
  }

  // Blocks inside other blocks (count-blokke-i-blokke-01): the same shared count as COUNT. Copies of one block on one
  // layer share a single lookup; with one row per object each copy in the drawing gets its own rows.
  interface NestedEntry { copy: NestedBlockCopy; hosts: InsertEntity[] }
  const nestedEntries: NestedEntry[] = [];
  if (withNested && hosts.length > 0) {
    const tally = createBlockTally(doc, { includeHidden: opts.includeHidden });
    const byKind = new Map<string, InsertEntity[]>();
    let soloIdx = 0;
    for (const h of hosts) {
      const shared = groupBy === 'none' ? null : tally.groupKey(h);
      const key = shared ?? `${h.id}\u0001${soloIdx++}`;
      const list = byKind.get(key);
      if (list) list.push(h); else byKind.set(key, [h]);
    }
    for (const list of byKind.values()) {
      for (const copy of tally.contentsOf(list[0])) {
        blockNameSet.add(copy.insert.blockName);
        if (opts.blockNames && !opts.blockNames.has(copy.insert.blockName)) continue;
        nestedEntries.push({ copy, hosts: list });
      }
    }
  }

  // One column per attribute key; its heading is the field name (a repeated tag has its own key, the same name).
  const attrTags: string[] = [];
  const tagNames = new Map<string, string>();
  const addTag = (t: string, name: string) => { if (!tagNames.has(t)) { tagNames.set(t, name); attrTags.push(t); } };
  const attrRows = new Map<InsertEntity, ReturnType<typeof getInsertAttributeRows>>();
  const rowsOf = (e: InsertEntity) => {
    let r = attrRows.get(e);
    if (!r) { r = getInsertAttributeRows(e, doc); attrRows.set(e, r); }
    return r;
  };
  const tagsOf = (e: InsertEntity) => {
    for (const { key, def } of attributeDefKeys(doc.blocks[e.blockName]?.attDefs)) addTag(key, def.tag);
    for (const row of rowsOf(e)) addTag(row.tag, row.name);
  };
  for (const e of kept) if (e.type === 'insert') tagsOf(e);
  const tagged = new Set<InsertEntity>();
  for (const { copy } of nestedEntries) if (!tagged.has(copy.insert)) { tagged.add(copy.insert); tagsOf(copy.insert); }

  // Classify fields once per block name in the filtered scope, before partitioning into variants.
  // A complete, distinct set identifies individual copies. Missing values and repeated values
  // stay in the variant key. Count nested occurrences, not just their shared definition.
  const individual = new Map<string, Set<string>>();
  if (groupBy === 'block') {
    const stats = new Map<string, { count: number; values: Map<string, Set<string>> }>();
    const observe = (e: InsertEntity, count: number) => {
      let stat = stats.get(e.blockName);
      if (!stat) stats.set(e.blockName, stat = { count: 0, values: new Map() });
      stat.count += count;
      for (const { tag, value } of rowsOf(e)) {
        if (value === '') continue;
        let values = stat.values.get(tag);
        if (!values) stat.values.set(tag, values = new Set());
        values.add(value);
      }
    };
    for (const e of kept) if (e.type === 'insert') observe(e, 1);
    for (const { copy, hosts } of nestedEntries) observe(copy.insert, copy.count * hosts.length);
    for (const [name, { count, values }] of stats) {
      individual.set(name, new Set([...values].filter(([, set]) => set.size === count).map(([tag]) => tag)));
    }
  }

  interface Group { name: string; attrs: Record<string, string>; attrValues: Map<string, string[]>; layers: Set<string>; length: number; area: number; text: string; ids: string[]; hostIds: Set<string>; qty: number; nested: number; isBlock: boolean }
  const groups = new Map<string, Group>();
  const copyIndex = new Map<InsertEntity, number>();
  const groupFor = (e: CadEntity, layer: string, rowKey?: string): Group => {
    const isBlock = e.type === 'insert';
    const name = isBlock ? e.blockName : friendlyEntityTypeName(e.type);
    // Effective values: the values the drawing shows. A tag left at the block's default counts as that default (same
    // item → same row); a deliberately blank value stays blank (blank ≠ "use the default").
    const attrs: Record<string, string> = Object.create(null);
    if (isBlock) {
      for (const row of rowsOf(e)) if (row.value !== '') attrs[row.tag] = row.value;
    }
    const text = 'text' in e && typeof e.text === 'string' ? e.text : '';
    let key: string;
    if (groupBy === 'none') key = rowKey ?? e.id;
    else if (isBlock) {
      const marks = individual.get(name);
      const variant = Object.keys(attrs).filter(k => !marks?.has(k)).sort().map(k => [k, attrs[k]]);
      key = 'B|' + JSON.stringify([name, variant]);
    }
    else key = `O|${e.type}|${e.layer}|${text}`;
    let g = groups.get(key);
    if (!g) {
      g = { name, attrs, attrValues: new Map(), layers: new Set(), length: 0, area: 0, text, ids: [], hostIds: new Set(), qty: 0, nested: 0, isBlock };
      groups.set(key, g);
    }
    // Keep corresponding marks from different columns in the same order.
    if (isBlock && groupBy === 'block') for (const k of individual.get(name) ?? []) {
      let list = g.attrValues.get(k);
      if (!list) g.attrValues.set(k, list = []);
      list.push(attrs[k]);
    }
    g.layers.add(layer);
    return g;
  };
  for (const e of kept) {
    const g = groupFor(e, e.layer);
    const m = getEntityMetrics(e, doc);
    g.length += m.length ?? m.perimeter ?? 0;
    g.area += m.area ?? 0;
    g.ids.push(e.id);
    g.qty++;
  }
  for (const { copy, hosts: list } of nestedEntries) {
    let index = copyIndex.get(copy.insert);
    if (index === undefined) { index = copyIndex.size; copyIndex.set(copy.insert, index); }
    const g = groupFor(copy.insert, copy.layer, `N|${list[0].id}|${index}|${copy.layer}`);
    g.qty += copy.count * list.length;
    g.nested += copy.count * list.length;
    for (const h of list) g.hostIds.add(h.id);
  }

  for (const g of groups.values()) {
    for (const [key, values] of g.attrValues) g.attrs[key] = values.join(' / ');
  }
  const sorted = [...groups.values()].sort((a, b) =>
    a.isBlock !== b.isBlock ? (a.isBlock ? -1 : 1) : a.name.localeCompare(b.name) || JSON.stringify(a.attrs).localeCompare(JSON.stringify(b.attrs)),
  );
  const unit = doc.settings.units ?? 'mm';
  const lang: AppLanguage = opts.lang ?? 'en';
  const anyNonBlock = sorted.some((g) => !g.isBlock);
  const anyText = sorted.some((g) => g.text);
  const anyNested = sorted.some((g) => g.nested > 0);
  const columns: BomColumn[] = [
    { key: 'item', label: trUi('Item', lang, 'bom'), kind: 'standard' },
    { key: 'name', label: trUi(hasBlocks && !anyNonBlock ? 'Block' : 'Block / object', lang, 'bom'), kind: 'standard' },
    { key: 'qty', label: trUi('Qty', lang, 'bom'), kind: 'standard' },
    ...(withNested && hasBlocks ? [{ key: 'nested', label: trUi('Inside other blocks', lang), kind: 'standard' as const }] : []),
    ...attrTags.map((t) => ({ key: ATTR_PREFIX + t, label: tagNames.get(t) ?? t, kind: 'attribute' as const })),
    { key: 'layer', label: trUi('Layer', lang, 'bom'), kind: 'standard' },
    { key: 'length', label: trFmt('Total length ({unit})', { unit }, lang, 'bom'), kind: 'standard' },
    { key: 'area', label: trFmt('Total area ({unit}²)', { unit }, lang, 'bom'), kind: 'standard' },
    { key: 'text', label: trUi('Text', lang, 'bom'), kind: 'standard' },
  ];
  const rows: BomRow[] = sorted.map((g, i) => {
    const values: Record<string, string | number> = {
      item: i + 1,
      name: g.name,
      qty: g.qty,
      ...(withNested && hasBlocks ? { nested: g.isBlock ? g.nested : '' } : {}),
      layer: [...g.layers].join(', '),
      length: g.length > 0 ? round2(g.length) : '',
      area: g.area > 0 ? round2(g.area) : '',
      text: g.text,
    };
    for (const t of attrTags) values[ATTR_PREFIX + t] = g.attrs[t] ?? '';
    // A click selects the copies in the drawing and the blocks that hold the others.
    const entityIds = g.hostIds.size > 0 ? [...new Set([...g.ids, ...g.hostIds])] : g.ids;
    return { values, entityIds };
  });
  const defaultColumnKeys = [
    'item', 'name', 'qty',
    ...(anyNested ? ['nested'] : []),
    ...attrTags.map((t) => ATTR_PREFIX + t),
    ...(anyNonBlock ? ['length', 'area'] : []),
    ...(anyText ? ['text'] : []),
  ];
  const keptIds = new Set(kept.map((e) => e.id));
  const stackedCopyIds = countDrawingObjects(doc, { ids: keptIds }).duplicates.flatMap((d) => d.extraIds);
  const source = groupBy === 'block' ? {
    ids: opts.ids && [...opts.ids], blockNames: opts.blockNames && [...opts.blockNames],
    includeHidden: !!opts.includeHidden, blocksOnly, nested: withNested,
  } : undefined;
  return { source, columns, defaultColumnKeys, rows, scopeCount: scope.length, skipped, blockNames: [...blockNameSet].sort(), hasBlocks, stackedCopyIds, nestedQty: nestedEntries.reduce((n, x) => n + x.copy.count * x.hosts.length, 0) };
}

function bomCell(v: string | number | undefined): string {
  return v === undefined ? '' : String(v);
}

/** Excel-friendly CSV: UTF-8 BOM, chosen columns in order, formula-injection guard. Use `;` for Danish/European Excel. */
export function bomToCsv(bom: BomResult, columnKeys: readonly string[], separator: ',' | ';' = ','): string {
  const cols = columnKeys.map((k) => bom.columns.find((c) => c.key === k)).filter((c): c is BomColumn => Boolean(c));
  const esc = (raw: string) => {
    const s = bom.source && /^\s+[=+\-@]/.test(raw) ? "'" + raw : csvFormulaGuard(raw);
    return s.includes(separator) || /["\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [cols.map((c) => esc(c.label)).join(separator)];
  for (const r of bom.rows) {
    lines.push(cols.map((c) => {
      const v = r.values[c.key];
      const s = bomCell(v);
      return esc(separator === ';' && typeof v === 'number' ? s.replace('.', ',') : s);
    }).join(separator));
  }
  return '﻿' + lines.join('\r\n');
}

/** Largest static parts list placed as one drawing table; the dialog says so before placing (the CSV always has every row). */
export const BOM_TABLE_MAX_ROWS = 500;

/** Insertable drawing table for the chosen columns (no internal ids, colours or coordinates). */
export function bomToTable(bom: BomResult, columnKeys: readonly string[], doc: CadDocument, position: Point2D, maxRows = BOM_TABLE_MAX_ROWS): TableEntity {
  const cols = columnKeys.map((k) => bom.columns.find((c) => c.key === k)).filter((c): c is BomColumn => Boolean(c));
  if (bom.source) {
    const binding = { ...bom.source, columns: cols.map(c => c.key) };
    return { ...makeReportTable(doc, position, groupedCells(bom, binding.columns), Infinity), bomBinding: binding };
  }
  const cells = [cols.map((c) => c.label), ...bom.rows.slice(0, maxRows).map((r) => cols.map((c) => bomCell(r.values[c.key])))];
  return makeReportTable(doc, position, cells);
}

function groupedCells(bom: BomResult, keys: string[], previous?: string[]): string[][] {
  const labels = new Map(bom.columns.map(c => [c.key, c.label]));
  const header = keys.map((k, i) => labels.get(k) ?? previous?.[i] ?? k);
  return [header, ...bom.rows.map(row => keys.map(k => bomCell(row.values[k]).replace(/\r\n?|\n/g, ' ↵ ')))];
}

export function boundPartsList(doc: CadDocument, binding: NonNullable<TableEntity['bomBinding']>): BomResult {
  const { ids, blockNames, includeHidden, blocksOnly, nested } = binding;
  return buildBom(doc, {
    includeHidden, blocksOnly, nested, groupBy: 'block', ids: ids && new Set(ids), blockNames: blockNames && new Set(blockNames),
  });
}

/** Rebuild in the source edit's undo step. Never count a report as one of its own objects. */
export function refreshGroupedPartsLists(doc: CadDocument): CadDocument {
  if (!doc.entities.some(e => e.type === 'table' && e.bomBinding)) return doc;
  let changed = false;
  const entities = doc.entities.map(e => {
    if (e.type !== 'table' || !e.bomBinding) return e;
    const { columns } = e.bomBinding;
    const bom = boundPartsList(doc, e.bomBinding);
    const cells = groupedCells(bom, columns, e.cells[0]);
    if (cells.length === e.rows && columns.length === e.cols &&
        cells.every((row, i) => row.every((v, j) => e.cells[i]?.[j] === v))) return e;
    changed = true;
    return { ...e, cells, rows: cells.length, cols: columns.length,
      colWidths: reportWidths(cells, e.textHeight, Infinity), rowHeights: Array(cells.length).fill(e.textHeight * 2) };
  });
  return changed ? { ...doc, entities } : doc;
}

function reportWidths(cells: string[][], h: number, limit: number): number[] {
  return (cells[0] ?? []).map((_, c) => {
    const longest = cells.reduce((n, row) => Math.max(n, (row[c] ?? '').length), 1);
    return h * Math.min(limit, Math.max(4, longest * 0.93 + 1.5));
  });
}

/** Table entity sized to its content (column widths follow the longest cell). */
export function makeReportTable(doc: CadDocument, position: Point2D, cells: string[][], widthLimit = 40): TableEntity {
  const h = doc.settings.textHeight || 1;
  const cols = cells[0]?.length ?? 0;
  const colWidths = reportWidths(cells, h, widthLimit);
  return {
    id: createId(),
    type: 'table',
    layer: doc.currentLayer,
    color: 'BYLAYER',
    linetype: 'BYLAYER',
    lineweight: -1,
    ltscale: 1,
    position: { ...position },
    rows: cells.length,
    cols,
    colWidths,
    rowHeights: Array(cells.length).fill(h * 2),
    cells,
    textHeight: h,
  };
}

// ---------------------------------------------------------------------------------------------
// DWG Compare helpers
// ---------------------------------------------------------------------------------------------

function commonPrefixLength(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  return i;
}

/**
 * Pick the drawing most likely to be another revision of `doc`: the longest shared name prefix wins
 * (e.g. `Plan_rev_A` ↔ `Plan_rev_B`), then the most shared layer names; bundled sample drawings come last.
 */
export function pickDefaultCompareTarget(doc: CadDocument, others: readonly CadDocument[], sampleNames: readonly string[] = []): string {
  return others[pickDefaultCompareIndex(doc, others, sampleNames)]?.id ?? '';
}

/** Same as pickDefaultCompareTarget, but the position in `others` (open copies of one drawing share an id). */
export function pickDefaultCompareIndex(doc: CadDocument, others: readonly CadDocument[], sampleNames: readonly string[] = []): number {
  if (others.length === 0) return -1;
  const samples = new Set(sampleNames.map((n) => n.toLowerCase()));
  const myLayers = new Set(doc.layers.map((l) => l.name.toLowerCase()));
  const name = doc.name.toLowerCase();
  let best = 0;
  let bestScore = -Infinity;
  others.forEach((o, idx) => {
    const isSample = samples.has(o.name.toLowerCase());
    const prefix = commonPrefixLength(name, o.name.toLowerCase());
    const sharedLayers = o.layers.filter((l) => myLayers.has(l.name.toLowerCase())).length;
    const score = (isSample ? -1e6 : 0) + prefix * 1000 + sharedLayers * 10 + idx * 0.001;
    if (score > bestScore) { bestScore = score; best = idx; }
  });
  return best;
}

export interface SafeImportResult {
  doc: CadDocument;
  imported: number;
  skippedDuplicates: number;
  skippedEmpty: number;
  offDestinationLayers: string[];
  /** Blocks that exist with different geometry in this drawing were copied under a new name. */
  renamedBlocks?: { from: string; to: string }[];
}

/** JSON with object keys sorted, so two equal definitions saved with another key order still match. */
function stableStringify(v: unknown): string {
  return JSON.stringify(v, (_k, val) => (val && typeof val === 'object' && !Array.isArray(val)
    ? Object.fromEntries(Object.keys(val).sort().map((k) => [k, (val as Record<string, unknown>)[k]]))
    : val));
}

const COPY_DUPLICATE_TOLERANCE = 1e-6;
// A power-of-two width at least as large as the tolerance keeps cell boundaries exact at CAD scales.
const COPY_DUPLICATE_CELL_SIZE = 2 ** Math.ceil(Math.log2(COPY_DUPLICATE_TOLERANCE));

/** Match inserts in the same or neighbouring cells before running the exact duplicate check. */
function createCopyDuplicateIndex(entities: readonly CadEntity[] = []) {
  const ordinary = new Map<CadEntity['type'], CadEntity[]>();
  const inserts = new Map<string, CadEntity[]>();
  const cellKey = (x: number, y: number) => `${x}/${y}`;
  function add(entity: CadEntity) {
    if (entity.type === 'insert') {
      const key = cellKey(Math.floor(entity.position.x / COPY_DUPLICATE_CELL_SIZE), Math.floor(entity.position.y / COPY_DUPLICATE_CELL_SIZE));
      const cell = inserts.get(key);
      if (cell) cell.push(entity);
      else inserts.set(key, [entity]);
      return;
    }
    const group = ordinary.get(entity.type);
    if (group) group.push(entity);
    else ordinary.set(entity.type, [entity]);
  }
  for (const entity of entities) add(entity);

  function someNear(entity: CadEntity, matches: (other: CadEntity) => boolean | undefined): boolean {
    if (entity.type !== 'insert') return ordinary.get(entity.type)?.some(matches) ?? false;
    const x = Math.floor(entity.position.x / COPY_DUPLICATE_CELL_SIZE);
    const y = Math.floor(entity.position.y / COPY_DUPLICATE_CELL_SIZE);
    const rows = new Set([y - 1, y, y + 1]);
    for (const column of new Set([x - 1, x, x + 1])) {
      for (const row of rows) {
        if (inserts.get(cellKey(column, row))?.some(matches)) return true;
      }
    }
    return false;
  }
  return { add, someNear };
}

/**
 * Import added objects from a compared revision, skipping obvious junk: zero-length geometry and exact copies
 * of objects that already exist in the target (or earlier in the same import).
 */
export function importCompareEntitiesSafe(
  target: CadDocument,
  sourceDoc: CadDocument,
  entities: readonly CadEntity[],
  ignoredLayers: readonly string[] = [],
): SafeImportResult {
  let skippedDuplicates = 0;
  let skippedEmpty = 0;
  const accepted: CadEntity[] = [];
  // The source as the copies will look HERE: a copy lands on this drawing's layer of the same name and takes
  // its colour (BYLAYER), also inside blocks. Used for the exact-copy check and for "same block" below, so a
  // revision that only recoloured a layer never stacks duplicates or invents a NAME_REV2 block.
  const targetLayerMap = getLayerMap(target);
  const sourceOnlyLayers = [...getLayerMap(sourceDoc)].filter(([name]) => !targetLayerMap.has(name));
  const landedLayerMap = new Map([...targetLayerMap, ...sourceOnlyLayers]);
  const landedLayers = [...target.layers, ...sourceOnlyLayers.map(([, layer]) => layer)];
  // Only mask parts that would reappear in the destination. An already hidden layer can keep its
  // original block definition, so its inserts still count together and remain editable in the usual way.
  const ignored = new Set(ignoredLayers.map((name) => name.toLowerCase()));
  const maskLayers = new Set([...ignored].filter((name) => {
    const layer = landedLayerMap.get(name);
    return layer?.visible && !layer.frozen;
  }));
  const maskAttributes = (entity: CadEntity): CadEntity => {
    if (entity.type !== 'insert' || entity.visible === false || maskLayers.size === 0) return entity;
    const def = Object.hasOwn(sourceDoc.blocks, entity.blockName) ? sourceDoc.blocks[entity.blockName] : undefined;
    let overrides = entity.attributeOverrides;
    for (const attr of def?.attDefs ?? []) {
      const current = overrides && Object.hasOwn(overrides, attr.tag) ? overrides[attr.tag] : undefined;
      const layer = current?.layer ?? attr.layer ?? entity.layer;
      // Layer 0 inherits the insert's layer. A hidden containing insert already masks its attributes.
      if (layer === '0' || !maskLayers.has(layer.toLowerCase()) || (current?.invisible ?? attr.invisible)) continue;
      if (overrides === entity.attributeOverrides) overrides = { ...overrides };
      Object.defineProperty(overrides!, attr.tag, {
        value: { ...current, invisible: true }, enumerable: true, configurable: true, writable: true,
      });
    }
    return overrides === entity.attributeOverrides ? entity : { ...entity, attributeOverrides: overrides };
  };
  const hiddenParts = hideBlockPartsOnLayers(sourceDoc, maskLayers);
  const source = maskLayers.size === 0 ? hiddenParts : {
    ...hiddenParts,
    blocks: Object.fromEntries(Object.entries(hiddenParts.blocks).map(([name, def]) => {
      const masked = def.entities.map(maskAttributes);
      return [name, masked.some((entity, i) => entity !== def.entities[i]) ? { ...def, entities: masked } : def];
    })),
  };
  const landed: CadDocument = { ...source, layers: landedLayers };
  const unmaskedOnLanding: CadDocument = { ...sourceDoc, layers: landedLayers };
  const comparisonSource = hideBlockPartsOnLayers(unmaskedOnLanding, ignored);
  const comparisonTarget = hideBlockPartsOnLayers(target, ignored);

  // Same name in both drawings: reuse it when identical, otherwise copy it under a new name so existing
  // inserts in this drawing keep their own geometry.
  const rename = new Map<string, string>();
  /** Source block `srcName` has exactly the content of this drawing's block `tgtName` (names may differ). */
  const sameDef = (srcName: string, tgtName: string): boolean => {
    const a = source.blocks[srcName], b = target.blocks[tgtName];
    if (!a || !b || a.entities.length !== b.entities.length) return false;
    // Everything else that makes the block look/behave (wipeout, dynamic parameters, units…) must match too.
    const { entities: _ea, attDefs: _aa, name: _na, ...restA } = a;
    const { entities: _eb, attDefs: _ab, name: _nb, ...restB } = b;
    if (stableStringify(restA) !== stableStringify(restB)) return false;
    if (Math.abs(a.basePoint.x - b.basePoint.x) > 1e-9 || Math.abs(a.basePoint.y - b.basePoint.y) > 1e-9) return false;
    // Attribute definitions (tags, defaults, prompts, placement) are part of the block: a changed default item number is a different block.
    const attributes = (block: typeof a) => (block.attDefs ?? []).map((attr) => ({ ...attr, layer: attr.layer?.toLowerCase() }));
    if (stableStringify(attributes(a)) !== stableStringify(attributes(b))) return false;
    // A nested block that is copied under another name is compared by that name here: the same-name block
    // then differs (it points at the old child), while an earlier NAME_REVn copy pointing at it matches.
    return a.entities.every((ea, i) => (ea.type === 'insert' && rename.has(ea.blockName)
      ? entitiesEquivalent({ ...ea, blockName: rename.get(ea.blockName)! }, target, b.entities[i], target)
      : entitiesEquivalent(ea, landed, b.entities[i], target)));
  };
  const sameBlock = (name: string): boolean => sameDef(name, name);
  /** An earlier copy of this block, kept here as NAME_REVn with exactly the same content. */
  const earlierCopy = (name: string): string | undefined => {
    const prefix = `${name}_REV`;
    const isRev = (n: string) => n.startsWith(prefix) && n.length > prefix.length && [...n.slice(prefix.length)].every((ch) => ch >= '0' && ch <= '9');
    return Object.keys(target.blocks).find((n) => isRev(n) && sameDef(name, n));
  };

  const candidates: CadEntity[] = [];
  const originalInserts = new Map<CadEntity, CadEntity>();
  for (const e of entities) {
    if (isEmptyGeometry(e)) { skippedEmpty++; continue; }
    const masked = maskAttributes(e);
    if (ignored.size > 0 && e.type === 'insert') originalInserts.set(masked, e);
    candidates.push(masked);
  }

  // Every block the candidates need, including blocks nested inside blocks — in post-order
  // (a block's nested blocks always come before the block itself). Names are settled BEFORE the exact-copy
  // check, so a block copied earlier as NAME_REVn (also with a changed nested block) is recognised.
  const postOrder = (roots: readonly CadEntity[]): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    const visit = (name: string) => {
      if (seen.has(name) || !source.blocks[name]) return;
      seen.add(name);
      for (const child of source.blocks[name].entities) if (child.type === 'insert') visit(child.blockName);
      out.push(name);
    };
    for (const e of roots) if (e.type === 'insert') visit(e.blockName);
    return out;
  };
  const needed = postOrder(candidates);

  // Reserve every name already taken on either side before inventing new ones (NAME_REV2 may itself be a source block).
  const usedNames = new Set([...Object.keys(target.blocks), ...needed]);
  // Children before parents, so a renamed nested block also renames the blocks that contain it.
  for (const name of needed) {
    if (!target.blocks[name]) continue;
    if (sameBlock(name)) continue;
    // Copied before (e.g. a second Compare against the same revision): reuse that NAME_REVn definition.
    const prev = earlierCopy(name);
    if (prev) { rename.set(name, prev); continue; }
    let n = 2;
    while (usedNames.has(`${name}_REV${n}`)) n++;
    rename.set(name, `${name}_REV${n}`);
    usedNames.add(`${name}_REV${n}`);
  }
  const renamed = <T extends CadEntity>(e: T): T => (e.type === 'insert' && rename.has(e.blockName) ? { ...e, blockName: rename.get(e.blockName)! } : e);

  const targetIndex = createCopyDuplicateIndex(target.entities);
  const acceptedIndex = createCopyDuplicateIndex();
  for (const e of candidates) {
    // An insert whose block is copied under another name is compared as it will be here (an earlier copy of
    // it uses that NAME_REVn); everything else as it will look on this drawing's layers.
    const here = e.type === 'insert' && rename.has(e.blockName);
    const original = originalInserts.get(e);
    // The visibility mask must not turn a stacked copy of an existing insert into a new parts-list item.
    const dup = targetIndex.someNear(e, (t) =>
      entitiesEquivalent(e, landed, t, target, COPY_DUPLICATE_TOLERANCE)
      || (here && entitiesEquivalent(renamed(e), target, t, target, COPY_DUPLICATE_TOLERANCE))
      || (original && (entitiesEquivalent(original, unmaskedOnLanding, t, target, COPY_DUPLICATE_TOLERANCE)
        || entitiesEquivalent(original, comparisonSource, t, comparisonTarget, COPY_DUPLICATE_TOLERANCE, ignored))))
      || acceptedIndex.someNear(e, (t) => entitiesEquivalent(e, source, t, source, COPY_DUPLICATE_TOLERANCE)
        || (original && entitiesEquivalent(original, comparisonSource, originalInserts.get(t) ?? t, comparisonSource, COPY_DUPLICATE_TOLERANCE, ignored)));
    if (dup) { skippedDuplicates++; continue; }
    accepted.push(e);
    acceptedIndex.add(e);
  }
  // Only the blocks that the accepted objects really need are created / reported.
  const neededNow = new Set(postOrder(accepted));
  const usedLayers = new Set<string>();
  const noteLayer = (name?: string) => {
    if (name) usedLayers.add(name.toLowerCase());
  };
  const noteEntityLayers = (entity: CadEntity) => {
    noteLayer(entity.layer);
    if (entity.type === 'insert') {
      for (const override of Object.values(entity.attributeOverrides ?? {})) noteLayer(override.layer);
    }
  };
  for (const entity of accepted) noteEntityLayers(entity);
  for (const name of neededNow) {
    const def = source.blocks[name];
    for (const attr of def.attDefs ?? []) noteLayer(attr.layer);
    for (const child of def.entities) noteEntityLayers(child);
  }
  const canonicalLayer = (name: string) => landedLayerMap.get(name.toLowerCase())?.name ?? name;
  const copyEntity = (entity: CadEntity): CadEntity => {
    const renamedEntity = renamed(entity);
    const layer = canonicalLayer(renamedEntity.layer);
    if (renamedEntity.type !== 'insert' || !renamedEntity.attributeOverrides) return { ...renamedEntity, layer };
    const attributeOverrides = Object.fromEntries(Object.entries(renamedEntity.attributeOverrides).map(([tag, value]) =>
      [tag, value.layer ? { ...value, layer: canonicalLayer(value.layer) } : value]));
    return { ...renamedEntity, layer, attributeOverrides };
  };
  const newBlocks: Record<string, CadDocument['blocks'][string]> = {};
  for (const name of needed) {
    if (!neededNow.has(name)) continue;
    if (target.blocks[name] && !rename.has(name)) continue;
    if (rename.has(name) && target.blocks[rename.get(name)!]) continue; // reused earlier copy
    const def = structuredClone(source.blocks[name]);
    const finalName = rename.get(name) ?? name;
    newBlocks[finalName] = {
      ...def,
      name: finalName,
      entities: def.entities.map(copyEntity),
      ...(def.attDefs ? { attDefs: def.attDefs.map((attr) => attr.layer ? { ...attr, layer: canonicalLayer(attr.layer) } : attr) } : {}),
    };
  }

  const newLayers = sourceOnlyLayers.filter(([name]) => usedLayers.has(name)).map(([, layer]) => ({ ...layer }));
  const offDestinationLayers = [...new Set(accepted.flatMap((entity) => {
    const layer = landedLayerMap.get(entity.layer.toLowerCase());
    return layer && (!layer.visible || layer.frozen) ? [layer.name] : [];
  }))];
  return {
    doc: {
      ...target,
      layers: newLayers.length ? [...target.layers, ...newLayers] : target.layers,
      blocks: Object.keys(newBlocks).length ? { ...target.blocks, ...newBlocks } : target.blocks,
      // Fresh ids, and dimensions/hatches re-linked to the copied objects only (never to an old object with the same id here).
      entities: [...target.entities, ...cloneEntitySetWithRemap(accepted, (e) => copyEntity(structuredClone(e)))],
    },
    imported: accepted.length,
    skippedDuplicates,
    skippedEmpty,
    offDestinationLayers,
    renamedBlocks: [...rename.entries()].filter(([from]) => neededNow.has(from)).map(([from, to]) => ({ from, to })),
  };
}
