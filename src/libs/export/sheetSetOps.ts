import {
  type AppLanguage,
  trUi,
  CadDocument,
  createId,
  LayoutConfig,
  makeBaseProps,
  TableEntity,
} from '@core/index';
import { clearDemoTitleFields, defaultPublishLayouts, drawingBaseName, isPristineDefaultLayout, paperLayoutsForPublishing, resolveSheetTitle } from '@core/paperSheet';
import { exportMultiDocumentPdf, unitToMm, type PdfExportOptions } from './multiPagePdf';
import { deserializeProject } from './projectIO';

/**
 * GAP-09: Multi-File Sheet Set Manager (`.f2dst` project package).
 * Organizes layouts across multiple separate `.f2d`/`.dxf` drawings with shared project metadata,
 * automatic sheet numbering, Table-of-Contents generation, and combined multi-file Vector PDF publishing.
 */

export interface SheetSetEntry {
  id: string;
  sheetNumber: string;
  sheetTitle: string;
  fileName: string;
  layoutId: string;
  layoutName: string;
  revision: string;
  /** Embedded CadDocument snapshot so multi-file publish works 100% offline in browsers & desktop */
  doc: CadDocument;
}

export interface SheetSetProject {
  format: 'Desk2DSheetSet';
  version: 1;
  name: string;
  projectNumber: string;
  client: string;
  author: string;
  numberingPrefix: string;
  numberingStart: number;
  numberingPad: number;
  customFields: Record<string, string>;
  sheets: SheetSetEntry[];
  updatedAt: string;
}

export function createSheetSetProject(
  name = 'Untitled Sheet Set',
  initialDocs?: ReadonlyArray<{ fileName: string; doc: CadDocument }>,
): SheetSetProject {
  const project: SheetSetProject = {
    format: 'Desk2DSheetSet',
    version: 1,
    name,
    // Empty by default: the published PDF is named after the project/drawing, not a placeholder number.
    projectNumber: '',
    client: '',
    author: 'Desk2D',
    numberingPrefix: 'A-',
    numberingStart: 1,
    numberingPad: 3,
    customFields: {},
    sheets: [],
    updatedAt: new Date().toISOString(),
  };

  if (initialDocs) {
    for (const item of initialDocs) {
      addDocumentToSheetSet(project, item.fileName, item.doc);
    }
    autoNumberSheetSet(project);
  }
  return project;
}

export function addDocumentToSheetSet(
  project: SheetSetProject,
  fileName: string,
  doc: CadDocument,
): SheetSetProject {
  // Never invent sheets: a drawing whose sheets are all untouched auto-sheets ("Layout 1 (A3)" +
  // "Layout 2 (A4)", added to every new/imported drawing) contributes ONE sheet, not two.
  const layouts = defaultPublishLayouts(paperLayoutsForPublishing(doc));
  const drawingName = drawingBaseName(fileName || doc.name);
  for (const lay of layouts) {
    const seq = project.numberingStart + project.sheets.length;
    const sheetNumber = `${project.numberingPrefix}${String(seq).padStart(project.numberingPad, '0')}`;
    project.sheets.push({
      id: createId(),
      sheetNumber,
      sheetTitle: resolveSheetTitle(lay, drawingName),
      fileName,
      layoutId: lay.id,
      layoutName: doc.layouts.length ? lay.name : 'Model',
      revision: lay.revision || 'A',
      doc,
    });
  }
  project.updatedAt = new Date().toISOString();
  return project;
}

/**
 * Re-sync the entries of one drawing with its current document, without fighting the user:
 * entries follow the drawing unless the set has its own order. Typed titles stay, deleted sheets
 * disappear, and sheets removed from the set stay removed. Only new or newly edited automatic
 * sheets are added, after the drawing's last entry if the set has a custom order.
 */
export function refreshSheetSetDocument(
  project: SheetSetProject,
  fileName: string,
  doc: CadDocument,
  previousDoc?: CadDocument,
): SheetSetProject {
  const drawingName = drawingBaseName(fileName || doc.name);
  const layouts = paperLayoutsForPublishing(doc);
  const layoutById = new Map(layouts.map((l) => [l.id, l]));
  const wanted = defaultPublishLayouts(layouts);
  const wantedNow = new Set(wanted.map((l) => l.id));
  let lastIdx = -1;
  const updated: SheetSetEntry[] = [];
  // With `previousDoc`, the live entries are exactly those that hold that document object (survives a
  // rename and never captures a separate copy that happens to share the id); otherwise name + id.
  const isLive = (s: SheetSetEntry) => (previousDoc ? s.doc === previousDoc || s.doc === doc : s.fileName === fileName && s.doc.id === doc.id);
  for (const s of project.sheets) {
    if (!isLive(s)) {
      updated.push(s);
      continue;
    }
    const lay = layoutById.get(s.layoutId);
    if (!lay) continue; // sheet deleted from the drawing
    if (isPristineDefaultLayout(lay) && !wantedNow.has(lay.id)) continue; // untouched auto-sheet, now that real sheets exist
    const prevLay = s.doc.layouts.find((l) => l.id === s.layoutId) ?? lay;
    // Compare against the title the entry would have had automatically (under its old file name).
    const autoTitle = resolveSheetTitle(prevLay, drawingBaseName(s.fileName || s.doc.name));
    const keepUserTitle = s.sheetTitle !== autoTitle;
    // Revision follows the sheet unless it was changed in the set itself.
    const keepUserRevision = s.revision !== (prevLay.revision || 'A');
    updated.push({
      ...s,
      fileName,
      sheetTitle: keepUserTitle ? s.sheetTitle : resolveSheetTitle(lay, drawingName),
      revision: keepUserRevision ? s.revision : lay.revision || 'A',
      layoutName: doc.layouts.length ? lay.name : 'Model',
      doc,
    });
    lastIdx = updated.length - 1;
  }
  const had = new Set(project.sheets.filter(isLive).map((s) => s.layoutId));
  const previousLayouts = previousDoc ? paperLayoutsForPublishing(previousDoc) : [];
  const wasWanted = new Set(defaultPublishLayouts(previousLayouts).map((l) => l.id));
  const wasPresent = new Set(previousLayouts.map((l) => l.id));
  const fresh = wanted.filter(
    (l) => !had.has(l.id) && (!previousDoc || !wasPresent.has(l.id) || !wasWanted.has(l.id)),
  );
  if (fresh.length > 0 && (lastIdx >= 0 || project.sheets.some(isLive) || !previousDoc)) {
    const added: SheetSetEntry[] = fresh.map((lay) => ({
      id: createId(),
      sheetNumber: '',
      sheetTitle: resolveSheetTitle(lay, drawingName),
      fileName,
      layoutId: lay.id,
      layoutName: doc.layouts.length ? lay.name : 'Model',
      revision: lay.revision || 'A',
      doc,
    }));
    const at = lastIdx >= 0 ? lastIdx + 1 : updated.length;
    updated.splice(at, 0, ...added);
  }
  // Only reorder this drawing's slots. A manual order, another drawing (even a copy with
  // the same id), or a sheet removed from the set must not be reset by a layout edit.
  if (previousDoc && previousDoc.layouts !== doc.layouts) {
    const oldRank = new Map(previousLayouts.map((layout, i) => [layout.id, i]));
    const live = project.sheets.filter(isLive);
    const followsDrawing = live.every((s, i) => i === 0 ||
      oldRank.get(live[i - 1].layoutId)! < oldRank.get(s.layoutId)!);
    if (followsDrawing) {
      const rank = new Map(layouts.map((layout, i) => [layout.id, i]));
      const ordered = updated.filter(isLive).sort((a, b) => rank.get(a.layoutId)! - rank.get(b.layoutId)!);
      let next = 0;
      updated.forEach((s, i) => {
        if (isLive(s)) updated[i] = ordered[next++];
      });
    }
  }
  project.sheets = updated;
  autoNumberSheetSet(project);
  return project;
}

/**
 * Content fingerprint of a drawing: everything that can change the published sheets (layouts,
 * geometry, layers, blocks, pen tables, styles, settings …), normalised through the project reader.
 * Timestamps, the display name, view state (pan/zoom, active space/layer, UCS, tiled views — these
 * change just by opening or looking at the drawing) and drafting aids / tool defaults are ignored.
 */
function drawingContentKey(doc: CadDocument): string {
  const {
    modifiedAt: _m,
    createdAt: _c,
    name: _n,
    camera: _cam,
    activeSpace: _sp,
    currentLayer: _cl,
    activeTraceId: _tr,
    tiledVports: _tv,
    ucs: _ucs,
    settings,
    ...content
  } = deserializeProject(JSON.stringify(doc), doc.name);
  // Of the settings, only those that change printed output count (not OSNAP/grid/ORTHO or tool defaults).
  const printed = [settings.units, settings.precision, settings.ltscale, settings.pdmode, settings.pdsize, settings.showLineweights, settings.annotativeScale];
  return JSON.stringify([content, printed]);
}

/**
 * True when the set holds the open drawing (file name + id) only as a saved copy, i.e. it is not kept
 * in sync — the user can choose to use the open drawing instead.
 */
export function isOpenDrawingDetached(project: SheetSetProject, fileName: string, doc: CadDocument): boolean {
  return project.sheets.some((s) => s.fileName === fileName && s.doc.id === doc.id) && !project.sheets.some((s) => s.doc === doc);
}

/**
 * How the open drawing relates to a loaded set: 'absent' (not in the set), 'same' (its content equals
 * the copy saved in the set, so it is safe to keep in sync), or 'differs' (an older or newer version —
 * which one cannot be told reliably, so the set keeps its saved copy until the user chooses).
 */
export function openDrawingMatch(project: SheetSetProject, fileName: string, doc: CadDocument): 'same' | 'differs' | 'absent' {
  const mine = project.sheets.find((s) => s.fileName === fileName && s.doc.id === doc.id);
  if (!mine) return 'absent';
  return drawingContentKey(mine.doc) === drawingContentKey(doc) ? 'same' : 'differs';
}

/**
 * After loading a saved set: if it contains the open drawing (same file name + drawing id), its
 * entries are re-attached to the live document so later edits keep reaching the set. A set that does
 * not contain the open drawing is returned unchanged (the drawing is not added behind the user's back).
 * The saved snapshot is the baseline, so sheets the user removed from the set stay removed and only
 * sheets added to the drawing since the save are appended. A differing drawing is only attached when
 * the user explicitly chose it (`useOpenDrawing`).
 */
export function attachOpenDrawing(project: SheetSetProject, fileName: string, doc: CadDocument, useOpenDrawing = false): SheetSetProject {
  const match = openDrawingMatch(project, fileName, doc);
  if (match === 'absent' || (match === 'differs' && !useOpenDrawing)) return project;
  const matches = (s: SheetSetEntry) => s.fileName === fileName && s.doc.id === doc.id;
  const first = project.sheets.find(matches)!;
  const snapshot = first.doc;
  const shared = { ...project, sheets: project.sheets.map((s) => (matches(s) ? { ...s, doc: snapshot } : s)) };
  return refreshSheetSetDocument(shared, fileName, doc, snapshot);
}

/**
 * True when starting a new set would throw away anything: other drawings, project info, numbering,
 * edited titles/numbers/revisions or a changed order, compared to a fresh set seeded from `doc`.
 */
export function isSheetSetModified(project: SheetSetProject, fileName: string, doc: CadDocument, freshName: string): boolean {
  const fresh = createSheetSetProject(freshName, [{ fileName, doc }]);
  const meta = (p: SheetSetProject) =>
    JSON.stringify([p.name, p.projectNumber, p.client, p.author, p.numberingPrefix, p.numberingStart, p.numberingPad, p.customFields]);
  const rows = (p: SheetSetProject) =>
    JSON.stringify(p.sheets.map((s) => [s.doc === doc, s.fileName, s.layoutId, s.sheetNumber, s.sheetTitle, s.revision]));
  return meta(project) !== meta(fresh) || rows(project) !== rows(fresh);
}

export function autoNumberSheetSet(
  project: SheetSetProject,
  prefix = project.numberingPrefix,
  start = project.numberingStart,
  pad = project.numberingPad,
): SheetSetProject {
  project.numberingPrefix = prefix;
  project.numberingStart = Math.max(1, Math.floor(start));
  project.numberingPad = Math.max(1, Math.min(6, Math.floor(pad)));
  project.sheets.forEach((s, idx) => {
    s.sheetNumber = `${project.numberingPrefix}${String(project.numberingStart + idx).padStart(project.numberingPad, '0')}`;
  });
  project.updatedAt = new Date().toISOString();
  return project;
}

export function reorderSheetSetEntry(
  project: SheetSetProject,
  fromIndex: number,
  toIndex: number,
): SheetSetProject {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= project.sheets.length ||
    toIndex >= project.sheets.length ||
    fromIndex === toIndex
  ) {
    return project;
  }
  const [moved] = project.sheets.splice(fromIndex, 1);
  project.sheets.splice(toIndex, 0, moved);
  project.updatedAt = new Date().toISOString();
  return project;
}

export function removeSheetSetEntry(project: SheetSetProject, entryId: string): SheetSetProject {
  project.sheets = project.sheets.filter((s) => s.id !== entryId);
  project.updatedAt = new Date().toISOString();
  return project;
}

function expandSheetFields(raw: string, project: SheetSetProject, sheet: SheetSetEntry, idx: number): string {
  const map: Record<string, string> = {
    SheetNumber: sheet.sheetNumber,
    SheetTitle: sheet.sheetTitle,
    SheetIndex: String(idx + 1),
    TotalSheets: String(project.sheets.length),
    ProjectName: project.name,
    ProjectNumber: project.projectNumber,
    Client: project.client,
    Author: project.author,
    Revision: sheet.revision,
    ...project.customFields,
  };
  return raw.replace(/%([A-Za-z0-9_]+)%/g, (full, key) =>
    Object.prototype.hasOwnProperty.call(map, key) ? map[key] : full,
  );
}

/**
 * Generate a CAD `TABLE` entity containing the Sheet Set Table of Contents (Index Sheet).
 */
export function generateSheetSetTocTable(
  targetDoc: CadDocument,
  project: SheetSetProject,
  position: { x: number; y: number } = { x: 0, y: 0 },
  print?: { scale: number; textHeightMm: number; lang?: AppLanguage },
): TableEntity {
  const th = print
    ? (print.textHeightMm * print.scale) / unitToMm(targetDoc)
    : Math.max(2.5, targetDoc.settings.textHeight || 3);
  const lang = print?.lang;
  const localized = lang && lang !== 'en';
  const cells: string[][] = [
    localized
      ? [trUi('Drawing no.', lang), trUi('Title', lang), trUi('File', lang), trUi('Sheet', lang), trUi('Revision', lang)]
      : ['SHEET NO.', 'SHEET TITLE', 'DRAWING FILE', 'LAYOUT', 'REV'],
    ...project.sheets.map((s) => [s.sheetNumber, s.sheetTitle, s.fileName, s.layoutName, s.revision]),
  ];
  const base = makeBaseProps(targetDoc);
  return {
    ...base,
    id: createId(),
    type: 'table',
    position,
    rows: cells.length,
    cols: 5,
    colWidths: [th * 12, th * 24, th * 20, th * 12, th * 7],
    rowHeights: Array.from({ length: cells.length }, () => th * 2.5),
    cells,
    textHeight: th,
    title: `${project.name} — ${localized ? trUi('SHEETSET Index Table', lang) : 'SHEET INDEX'}${project.projectNumber ? ` (${project.projectNumber})` : ''}`,
  };
}

/**
 * Publish all sheets across all drawings in the Sheet Set into a single combined multi-page Vector PDF.
 */
export function publishSheetSetToPdf(
  project: SheetSetProject,
  options?: PdfExportOptions,
): Uint8Array {
  if (project.sheets.length === 0) {
    throw new Error('SHEETSET: add at least one sheet before publishing.');
  }
  const resolved = project.sheets.map((entry, idx) => {
    const baseLayouts = paperLayoutsForPublishing(entry.doc);
    const foundLayout = baseLayouts.find((l) => l.id === entry.layoutId);
    if (!foundLayout) {
      throw new Error(
        `SHEETSET: layout "${entry.layoutName || entry.layoutId}" (id=${entry.layoutId}) was not found in "${entry.fileName}".`,
      );
    }
    const patchedLayout: LayoutConfig = {
      ...foundLayout,
      title: expandSheetFields(entry.sheetTitle || resolveSheetTitle(foundLayout, entry.fileName), project, entry, idx),
      drawingNumber: entry.sheetNumber,
      // Each drawing's own "Drawn by" stays; the set's Author / studio only fills in a sheet that has none.
      author: clearDemoTitleFields(foundLayout).author?.trim() ? foundLayout.author : project.author,
      revision: entry.revision || foundLayout.revision,
    };
    return { doc: entry.doc, layout: patchedLayout };
  });

  return exportMultiDocumentPdf(resolved, {
    includeLayers: options?.includeLayers,
    pdfA: options?.pdfA,
    lang: options?.lang,
    title: options?.title ?? (project.projectNumber ? `${project.projectNumber} - ${project.name}` : project.name),
  });
}

export function serializeSheetSet(project: SheetSetProject): string {
  return JSON.stringify(project, null, 2) + '\n';
}

const FORBIDDEN_SHEET_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function parseSheetSet(jsonText: string): SheetSetProject {
  const parsed = JSON.parse(jsonText) as Record<string, unknown>;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid Desk2D Sheet Set (.f2dst) file.');
  }
  if (parsed.format !== 'Desk2DSheetSet') {
    throw new Error('Invalid Desk2D Sheet Set (.f2dst) format identifier.');
  }
  if (parsed.version !== 1) {
    throw new Error(`Unsupported Desk2D Sheet Set (.f2dst) version: ${String(parsed.version)}.`);
  }
  if (!Array.isArray(parsed.sheets) || parsed.sheets.length > 500) {
    throw new Error('Invalid Desk2D Sheet Set (.f2dst) sheets list.');
  }
  const numStartRaw = Number(parsed.numberingStart ?? 1);
  const numPadRaw = Number(parsed.numberingPad ?? 3);
  if (!Number.isInteger(numStartRaw) || numStartRaw < 1 || numStartRaw > 999999) {
    throw new Error('Invalid numberingStart in .f2dst file.');
  }
  if (!Number.isInteger(numPadRaw) || numPadRaw < 1 || numPadRaw > 6) {
    throw new Error('Invalid numberingPad in .f2dst file.');
  }

  const customFields: Record<string, string> = {};
  if (parsed.customFields !== undefined) {
    if (!parsed.customFields || typeof parsed.customFields !== 'object' || Array.isArray(parsed.customFields)) {
      throw new Error('Invalid customFields in .f2dst file.');
    }
    for (const [k, v] of Object.entries(parsed.customFields as Record<string, unknown>)) {
      if (FORBIDDEN_SHEET_KEYS.has(k) || typeof v !== 'string') {
        throw new Error(`Invalid customFields entry "${k}" in .f2dst file.`);
      }
      customFields[k] = v;
    }
  }

  const validatedSheets: SheetSetEntry[] = parsed.sheets.map((rawItem, idx) => {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      throw new Error(`Invalid sheet entry #${idx + 1} in .f2dst file.`);
    }
    const item = rawItem as Record<string, unknown>;
    if (
      typeof item.id !== 'string' ||
      !item.id.trim() ||
      typeof item.sheetNumber !== 'string' ||
      typeof item.sheetTitle !== 'string' ||
      typeof item.fileName !== 'string' ||
      !item.fileName.trim() ||
      typeof item.layoutId !== 'string' ||
      !item.layoutId.trim() ||
      typeof item.layoutName !== 'string' ||
      typeof item.revision !== 'string' ||
      !item.doc ||
      typeof item.doc !== 'object' ||
      Array.isArray(item.doc)
    ) {
      throw new Error(`Malformed sheet entry #${idx + 1} in .f2dst file.`);
    }
    const validatedDoc = deserializeProject(JSON.stringify(item.doc), item.fileName);
    return {
      id: item.id,
      sheetNumber: item.sheetNumber,
      sheetTitle: item.sheetTitle,
      fileName: item.fileName,
      layoutId: item.layoutId,
      layoutName: item.layoutName,
      revision: item.revision,
      doc: validatedDoc,
    };
  });

  return {
    format: 'Desk2DSheetSet',
    version: 1,
    name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name : 'Sheet Set',
    projectNumber: typeof parsed.projectNumber === 'string' ? parsed.projectNumber : '',
    client: typeof parsed.client === 'string' ? parsed.client : '',
    author: typeof parsed.author === 'string' ? parsed.author : 'Desk2D',
    numberingPrefix: typeof parsed.numberingPrefix === 'string' ? parsed.numberingPrefix : 'A-',
    numberingStart: numStartRaw,
    numberingPad: numPadRaw,
    customFields,
    sheets: validatedSheets,
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
  };
}
