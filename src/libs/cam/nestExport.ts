// After 2D Nesting the packed copies lie next to their originals. A cutting file of the whole drawing then holds every
// part twice, and a laser cuts every part twice. These helpers let an export see that and write the sheets only.

import { entityBBox, isEntityVisible, NON_PART_LAYER_RE, translateEntity, type CadDocument, type CadEntity } from '@core/index';
import { trFmt, trUi, type AppLanguage } from '@core/i18n';
import { historyLine, historyPart } from '@core/historyMessage';
import { analyzeCamContours, camContourSignature, camGeometrySignature, getKerfPaths } from './camOps';
import { isMarkLayerName, nestLayerQuestion } from '../laser/layerRoles';
import { NO_LEFT_OUT, addLeftOut, nestLayerName, type NestLeftOut } from './nestLeftOut';
import { nestSheetKey, nestSheetNumbers, splitCutByNestSheet } from './nestSheetCut';
import { nestLeftOutList, nestNotInFileText, nestSheetsSummary } from './nestSheetFiles';

export interface NestExportInfo {
  /** Packed parts (placements) in the drawing. */
  packedParts: number;
  /** Nested originals that are still in the drawing (one part can be several objects). */
  originals: number;
  /** True when a file of the whole drawing would hold both the originals and their packed copies. */
  doubled: boolean;
  /** NEST sheet frames and labels in the drawing (a laser would cut them as well). */
  sheetMarks: number;
  /** Ask before a whole-drawing export: originals are doubled, or sheet frames/labels would be cut. */
  ask: boolean;
  /** The NEST runs involved. An answer is remembered for exactly this key. */
  key: string;
  /** Packed parts per sheet, ordered by NEST run and `nestCopy.sheet` (empty for nests made before sheets were tagged). */
  sheetParts: { sheet: number; parts: number }[];
  /** What the runs left off their sheets: parts that did not fit, text and open lines on the parts. */
  left: NestLeftOut;
  /** What a file of the whole drawing holds besides parts, frames and labels that is not for cutting. */
  notForCutting?: NestNotForCutting;
  /**
   * Layers in `left` that 2D Nesting offers to keep as marking (it asks about them), so the notice after a cutting
   * file only points there when the button exists. Dimensions and centre lines are left out by name and are not here.
   */
  keepableLayers?: string[];
  /**
   * Layers in `left` that `notForCutting` already counts as helper layers (DEFPOINTS, Plot off, centre lines, notes …).
   * The notice after a cutting file counts those with the numbers of the question, not again per layer on the parts.
   */
  helperLayers?: string[];
}

/**
 * Objects of the drawing itself (not of a NEST run) that are not for cutting, by the shared layer rule of 2D Nesting,
 * CNC and Laser Studio (svg-skaerefil-lag-01): dimensions and leaders, and what lies on DEFPOINTS, on a layer with
 * Plot off or on a helper layer (centre lines, construction, notes …). Marking layers (engrave, bend) are not counted.
 */
export interface NestNotForCutting {
  dimensions: number;
  helperLines: number;
  helperTexts: number;
}

const NOTHING_NOT_FOR_CUTTING: NestNotForCutting = { dimensions: 0, helperLines: 0, helperTexts: 0 };
const DIMENSION_TYPES: ReadonlySet<CadEntity['type']> = new Set(['dimension', 'leader', 'tolerance']);

/** The helper-layer rule of `NestNotForCutting`: DEFPOINTS, Plot off, or a non-part layer that is not marking. */
function helperLayerRule(doc: { layers?: CadDocument['layers'] }): (raw: string) => boolean {
  const plotOff = new Set((doc.layers ?? []).filter((l) => l.printable === false).map((l) => l.name));
  const helperByLayer = new Map<string, boolean>();
  return (raw: string) => {
    let helper = helperByLayer.get(raw);
    if (helper === undefined) {
      const name = nestLayerName(raw);
      helper = plotOff.has(raw) || name.toUpperCase() === 'DEFPOINTS' || (NON_PART_LAYER_RE.test(name) && !isMarkLayerName(name));
      helperByLayer.set(raw, helper);
    }
    return helper;
  };
}

/** Which `NestNotForCutting` count an object adds to, or null when it may be cut (packed parts and kerf paths never count). */
export type NotForCuttingKind = keyof NestNotForCutting;

/**
 * The shared rule of `NestNotForCutting` as one question per object, for every file that is only for cutting: 2D
 * Nesting's Whole drawing question and the SVG for a cutter or plotter (svg-skaerefil-maal-01). Layer 0 and other
 * part layers are never guessed at; only dimensions, leaders, tolerances and the helper-layer rule count.
 */
export function notForCuttingRule(doc: { layers?: CadDocument['layers'] }): (e: CadEntity) => NotForCuttingKind | null {
  const isHelperLayer = helperLayerRule(doc);
  return (e) => {
    if (e.nestCopy || e.camKerf) return null;
    if (DIMENSION_TYPES.has(e.type)) return 'dimensions';
    if (!isHelperLayer(e.layer)) return null;
    return e.type === 'text' || e.type === 'mtext' ? 'helperTexts' : 'helperLines';
  };
}

function countNotForCutting(doc: Pick<CadDocument, 'entities'> & { layers?: CadDocument['layers'] }): NestNotForCutting {
  const kindOf = notForCuttingRule(doc);
  const out = { ...NOTHING_NOT_FOR_CUTTING };
  for (const e of doc.entities) {
    if (doc.layers && !isEntityVisible(e, doc as CadDocument)) continue;
    const kind = kindOf(e);
    if (kind) out[kind]++;
  }
  return out;
}

export const NO_NEST_EXPORT: NestExportInfo = {
  packedParts: 0, originals: 0, doubled: false, sheetMarks: 0, ask: false, key: '', sheetParts: [], left: NO_LEFT_OUT,
  notForCutting: NOTHING_NOT_FOR_CUTTING,
};

/** Reads the drawing only: it is never changed. Undo, Save and reopening .f2d give the same answer for the same drawing. */
export function inspectNestExport(doc: Pick<CadDocument, 'entities'> & { layers?: CadDocument['layers'] }): NestExportInfo {
  let hasPart = false;
  for (const e of doc.entities) {
    if (e.nestCopy?.role === 'part') {
      hasPart = true;
      break;
    }
  }
  if (!hasPart) return NO_NEST_EXPORT;
  const ids = new Set(doc.entities.map((e) => e.id));
  const places = new Set<string>();
  const originals = new Set<string>();
  const runs = new Set<string>();
  let sheetMarks = 0;
  // Places per sheet ("run:sheet"), ordered via the shared `nestSheetNumbers` helper; every part of a run must carry its sheet.
  const perSheet = new Map<string, Set<string>>();
  let untagged = false;
  const leftByRun = new Map<string, NestLeftOut>();
  const cutLayers = new Set<string>();
  for (const e of doc.entities) {
    if (e.camKerf) continue;
    const tag = e.nestCopy;
    const runKey = typeof tag?.run === 'string' && tag.run ? tag.run : '';
    if (tag?.role === 'part' && !tag.mark) cutLayers.add(nestLayerName(e.layer));
    if (tag?.role === 'sheet') {
      sheetMarks++;
      if (tag.left && !leftByRun.has(runKey)) leftByRun.set(runKey, tag.left);
    }
    if (tag?.role !== 'part') continue;
    const place = `${runKey}:${tag.place ?? e.id}`;
    places.add(place);
    if (runKey) runs.add(runKey);
    if (runKey && typeof tag.sheet === 'number') {
      const key = nestSheetKey(tag);
      const set = perSheet.get(key) ?? new Set<string>();
      set.add(place);
      perSheet.set(key, set);
    } else untagged = true;
    const live = (tag.sourceIds ?? []).filter((id) => ids.has(id));
    if (live.length === 0) continue;
    originals.add(live.join(','));
  }
  const doubled = originals.size > 0;
  const sheetNumbers = untagged ? null : nestSheetNumbers(doc);
  const sheetParts = sheetNumbers
    ? [...sheetNumbers.entries()]
        .sort((a, b) => a[1] - b[1])
        .map(([key, sheet]) => ({ sheet, parts: perSheet.get(key)?.size ?? 0 }))
    : [];
  const left = [...leftByRun.values()].reduce(addLeftOut, NO_LEFT_OUT);
  const isHelperLayer = helperLayerRule(doc);
  return {
    packedParts: places.size,
    originals: originals.size,
    doubled,
    sheetMarks,
    ask: doubled || sheetMarks > 0,
    key: [...runs].sort().join('|'),
    sheetParts,
    left,
    notForCutting: countNotForCutting(doc),
    keepableLayers: (left.byLayer ?? [])
      .map((l) => l.layer)
      .filter((layer) => !cutLayers.has(layer) && nestLayerQuestion(layer) === 'always'),
    helperLayers: (left.byLayer ?? []).map((l) => l.layer).filter((layer) => isHelperLayer(layer)),
  };
}

const isPackedPart = (e: CadEntity) => !e.camKerf && e.nestCopy?.role === 'part';

/** True when the drawing holds parts packed by NEST (their originals may be gone). */
export function hasNestedParts(doc: Pick<CadDocument, 'entities'>): boolean {
  return doc.entities.some(isPackedPart);
}

const UNIT_TO_MM_EXPORT: Record<string, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

function entityListBBox(entities: readonly CadEntity[], doc: CadDocument) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const e of entities) {
    const b = entityBBox(e, doc);
    if (!Number.isFinite(b.minX) || !Number.isFinite(b.maxX)) continue;
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

/**
 * The cutting file: only the packed parts, zeroed so Sheet 1 starts at (0, 0) just like the Nesting Studio sheet
 * export, with multiple sheets kept cleanly separated and never overlapping. The originals, the dashed sheet frames,
 * the sheet labels and other drawing content are left out. For PDF, keep model coordinates so the same window,
 * selection and paper viewports apply to both preview and output. The drawing itself is not changed.
 */
export function nestSheetsOnlyDoc(
  doc: CadDocument,
  suffix = '_sheets',
  options?: { stripLayouts?: boolean; forPlot?: boolean; includeKerf?: boolean },
): CadDocument {
  const stripLayouts = options?.stripLayouts ?? false;
  const includeKerf = !options?.forPlot && (options?.includeKerf ?? true);
  const packed = doc.entities.filter(isPackedPart);
  if (packed.length === 0 || options?.forPlot) {
    return {
      ...doc,
      name: `${doc.name}${suffix}`,
      entities: packed,
      ...(stripLayouts ? { blocks: {}, layouts: [] } : { layouts: doc.layouts.map((l) => (l.paperEntities?.length ? { ...l, paperEntities: [] } : l)) }),
    };
  }

  const kerfInfoBefore = includeKerf ? getKerfPaths(doc) : null;
  const kerfEntities = includeKerf ? doc.entities.filter((e) => Boolean(e.camKerf)) : [];
  const byId = new Map(packed.map((e) => [e.id, e]));
  const split = splitCutByNestSheet(doc, packed.map((e) => e.id));
  const mmToDoc = (mm: number) => mm / (UNIT_TO_MM_EXPORT[doc.settings.units] ?? 1);
  const shiftList = (ents: readonly CadEntity[], dx: number, dy: number): CadEntity[] =>
    Math.abs(dx) <= 1e-9 && Math.abs(dy) <= 1e-9
      ? [...ents]
      : ents.map((e) => ({ ...translateEntity(e, dx, dy), id: e.id }));
  const collectSheetKerfs = (partIds: ReadonlySet<string>) =>
    kerfEntities.filter((k) => {
      const srcIds = k.camKerf!.sourceIds?.length ? k.camKerf!.sourceIds : [k.camKerf!.sourceId];
      return srcIds.every((id) => partIds.has(id));
    });

  const placedBoxes: Array<{ minX: number; minY: number; maxX: number; maxY: number }> = [];
  const overlapsPlaced = (b: { minX: number; minY: number; maxX: number; maxY: number }) =>
    placedBoxes.some(
      (p) => b.minX < p.maxX - 1e-3 && b.maxX > p.minX + 1e-3 && b.minY < p.maxY - 1e-3 && b.maxY > p.minY + 1e-3,
    );
  const maxPlacedRight = () => (placedBoxes.length > 0 ? Math.max(...placedBoxes.map((p) => p.maxX)) : 0);

  const outEntities: CadEntity[] = [];
  let baseOrigin: { x: number; y: number } | null = null;
  const shifts: Array<{ x: number; y: number; w: number; h: number; dx: number; dy: number }> = [];

  for (const sh of split.sheets) {
    const shEnts = sh.ids.map((id) => byId.get(id)).filter((e): e is CadEntity => Boolean(e));
    if (shEnts.length === 0) continue;
    // A legacy nest without a corner cannot tell us the edge allowance. Keep its coordinates.
    if (!sh.origin || !sh.size) {
      outEntities.push(...shEnts, ...collectSheetKerfs(new Set(sh.ids)));
      continue;
    }
    const { origin, size } = sh;

    let dx: number;
    let dy: number;
    let targetBox: { minX: number; minY: number; maxX: number; maxY: number };

    if (!baseOrigin) {
      baseOrigin = origin;
      dx = -origin.x;
      dy = -origin.y;
      targetBox = { minX: 0, minY: 0, maxX: size.w, maxY: size.h };
    } else {
      const relX = origin.x - baseOrigin.x;
      const relY = origin.y - baseOrigin.y;
      const candBox = { minX: relX, minY: relY, maxX: relX + size.w, maxY: relY + size.h };
      if (!overlapsPlaced(candBox)) {
        dx = -baseOrigin.x;
        dy = -baseOrigin.y;
        targetBox = candBox;
      } else {
        const gap = Math.max(size.w * 0.12, mmToDoc(100));
        const nextX = maxPlacedRight() + gap;
        dx = nextX - origin.x;
        dy = -origin.y;
        targetBox = { minX: nextX, minY: 0, maxX: nextX + size.w, maxY: size.h };
      }
    }

    placedBoxes.push(targetBox);
    shifts.push({ ...origin, ...size, dx, dy });
    // The live frame may have moved since nesting. Once removed, this is the only sheet reference left for CAM.
    const sheetBox = { x: targetBox.minX, y: targetBox.minY, ...size };
    const sheetPartIds = new Set(shEnts.map((e) => e.id));
    for (const e of shiftList(shEnts, dx, dy)) {
      const { remnantIds: _stock, ...tag } = e.nestCopy!;
      outEntities.push({ ...e, nestCopy: { ...tag, sheetBox } });
    }
    const shKerfs = collectSheetKerfs(sheetPartIds);
    if (shKerfs.length > 0) {
      outEntities.push(...shiftList(shKerfs, dx, dy));
    }
  }

  if (split.rest.length > 0) {
    const restEnts = split.rest.map((id) => byId.get(id)).filter((e): e is CadEntity => Boolean(e));
    const restPartIds = new Set(restEnts.map((e) => e.id));
    const restKerfs = collectSheetKerfs(restPartIds);
    const rb = entityListBBox(restEnts, doc);
    if (rb) {
      let rdx = 0;
      let rdy = 0;
      if (placedBoxes.length === 0) {
        rdx = -rb.minX;
        rdy = -rb.minY;
      } else {
        const refDx = baseOrigin ? -baseOrigin.x : 0;
        const refDy = baseOrigin ? -baseOrigin.y : 0;
        const cand = { minX: rb.minX + refDx, minY: rb.minY + refDy, maxX: rb.maxX + refDx, maxY: rb.maxY + refDy };
        if (!overlapsPlaced(cand)) {
          rdx = refDx;
          rdy = refDy;
        } else {
          const gap = Math.max((rb.maxX - rb.minX) * 0.12, mmToDoc(100));
          const nextX = maxPlacedRight() + gap;
          rdx = nextX - rb.minX;
          rdy = -rb.minY;
        }
      }
      outEntities.push(...shiftList(restEnts, rdx, rdy));
      if (restKerfs.length > 0) outEntities.push(...shiftList(restKerfs, rdx, rdy));
    } else {
      outEntities.push(...restEnts, ...restKerfs);
    }
  }

  // Re-sign shifted kerf toolpaths that were fresh before export (fast-path on reopen),
  // and never promote paths that were already stale before export.
  const moveCamera = (camera: CadDocument['camera']) => {
    const shift = shifts.find(s => camera.x >= s.x && camera.x <= s.x + s.w && camera.y >= s.y && camera.y <= s.y + s.h) ?? shifts[0];
    return shift ? { ...camera, x: camera.x + shift.dx, y: camera.y + shift.dy } : camera;
  };
  const outDoc: CadDocument = {
    ...doc,
    name: `${doc.name}${suffix}`,
    entities: outEntities,
    camera: moveCamera(doc.camera),
    namedViews: doc.namedViews.map(v => ({ ...v, camera: moveCamera(v.camera) })),
    ...(stripLayouts ? { blocks: {}, layouts: [] } : { layouts: doc.layouts.map(l => ({
      ...l,
      paperEntities: [],
      viewports: l.viewports?.map(v => ({ ...v, camera: moveCamera(v.camera) })),
    })) }),
  };
  if (kerfInfoBefore && outEntities.some((e) => Boolean(e.camKerf))) {
    const analysis = analyzeCamContours(outDoc);
    const outById = new Map(outEntities.map((e) => [e.id, e]));
    outDoc.entities = outEntities.map((e) => {
      if (!e.camKerf) return e;
      const k = { ...e.camKerf, sheetOffset: true };
      const prev = kerfInfoBefore.get(k.sourceId);
      const wasFresh = prev?.kerfId === e.id && prev.fresh;
      if (!wasFresh) {
        return { ...e, camKerf: { ...k, sourceSig: '' } };
      }
      const contour = analysis.contourById.get(k.sourceId);
      const srcSingle = outById.get(k.sourceId);
      const nextSourceSig = contour
        ? camContourSignature(outDoc, contour, outById)
        : srcSingle
          ? camGeometrySignature(srcSingle)
          : k.sourceSig;
      return {
        ...e,
        camKerf: {
          ...k,
          sourceSig: nextSourceSig,
          pathSig: camGeometrySignature(e),
        },
      };
    });
  }
  return outDoc;
}

export type NestExportChoice = 'sheets' | 'whole' | 'cancel';

/** Texts of the question shown when the whole drawing is exported with the mouse. */
export function nestExportQuestionText(info: NestExportInfo, lang: AppLanguage) {
  return {
    title: trUi('Export the sheets only?', lang),
    message: info.doubled
      ? trUi(
        'The drawing holds both the original parts and their packed copies on the sheets. A file of the whole drawing makes the laser cut every part twice.',
        lang,
      )
      : trUi(
        'Besides the packed parts, the drawing holds the sheet frames and labels. A file of the whole drawing makes the laser cut them too.',
        lang,
      ),
    detail: trFmt(
      'Sheets only is the file for cutting: the packed parts ({count}) without the originals and sheet frames. Your drawing is not changed.',
      { count: info.packedParts },
      lang,
    ),
    /** Said with Whole drawing: what else it holds that is not for cutting ('' when nothing). */
    wholeNote: nestNotForCuttingText(info.notForCutting, lang),
    sheets: trUi('Sheets only (recommended)', lang),
    whole: trUi('Whole drawing', lang),
    cancel: trUi('Cancel', lang),
  };
}

/** "Whole drawing also holds what is not for cutting: 2 dimensions, 3 helper lines." ('' when there is nothing). */
export function nestNotForCuttingText(n: NestNotForCutting | undefined, lang: AppLanguage): string {
  const items = notForCuttingItems(n, lang);
  if (items.length === 0) return '';
  return trFmt('Whole drawing also holds what is not for cutting: {list}.', { list: items.join(', ') }, lang, 'nestWhole');
}

/** "2 dimensions", "3 helper lines" … as the question counts them. */
export function notForCuttingItems(n: NestNotForCutting | undefined, lang: AppLanguage): string[] {
  if (!n) return [];
  return [
    n.dimensions > 0 ? trFmt(n.dimensions === 1 ? '1 dimension' : '{count} dimensions', { count: n.dimensions }, lang, 'nestWhole') : '',
    n.helperLines > 0 ? trFmt(n.helperLines === 1 ? '1 helper line' : '{count} helper lines', { count: n.helperLines }, lang, 'nestWhole') : '',
    n.helperTexts > 0 ? trFmt(n.helperTexts === 1 ? '1 helper text' : '{count} helper texts', { count: n.helperTexts }, lang, 'nestWhole') : '',
  ].filter(Boolean);
}

/**
 * The notice after a sheets-only file, SVG or DXF (svg-skaerefil-lag-01): what is not in it, by layer, as in the DXF
 * of 2D Nesting, and how lines that belong to a part get in. '' when nothing was left out.
 */
export function nestSheetsLeftOutNotice(info: NestExportInfo, lang: AppLanguage): string {
  // Dimensions and helper layers are counted as the question counts them (the whole drawing), not again per layer on
  // the parts with other numbers (User Test R2: "MAAL: 1" next to "3 dimensions"). Other layers stay named per layer.
  const helper = new Set(info.helperLayers ?? []);
  const notForCutting = notForCuttingItems(info.notForCutting, lang);
  const own = info.left.byLayer
    ? { ...info.left, byLayer: info.left.byLayer.filter((l) => !helper.has(l.layer)) }
    : info.left;
  const list = [
    notForCutting.length ? trFmt('what is not for cutting ({list})', { list: notForCutting.join(', ') }, lang, 'nestWhole') : '',
    nestLeftOutList(own, lang),
  ].filter(Boolean).join(', ');
  if (!list) return '';
  // The way to keep them only where 2D Nesting has it: a layer it asks about (XYZ), not dimensions or centre lines.
  if (!info.keepableLayers?.length) return nestNotInFileText(list, lang);
  return `${nestNotInFileText(list, lang)} ${trFmt(
    'To keep lines that belong to a part, choose “{button}” for their layer in 2D Nesting and nest again.',
    { button: trUi('Keep as marking (not cut)', lang, 'nestLayers') },
    lang,
    'nestWhole',
  )}`;
}

/** Command line, scripts and CLI never stop on a question: they keep writing the whole drawing and say this. */
const NEST_EXPORT_WARNING =
  'Warning: the file holds both the original parts and their packed copies, so a laser cuts every part twice. For the laser, export again and choose Sheets only.';

export function nestExportWarning(lang: AppLanguage): string {
  return trUi(NEST_EXPORT_WARNING, lang);
}

const NEST_WARNING_COMMANDS = { publish: 'PUBLISH', etransmit: 'ETRANSMIT' } as const;

/** The warning as a history line of a dialog ("PUBLISH: Warning: …"), shown in the UI language also after a switch. */
export function nestExportWarningLine(dialog: keyof typeof NEST_WARNING_COMMANDS): string {
  return historyLine('{cmd}: {guidance}', { cmd: NEST_WARNING_COMMANDS[dialog], guidance: historyPart(NEST_EXPORT_WARNING) });
}

/** Shown after Save as DXF/DWG: the drawing file always keeps the whole drawing. */
export function nestSavedWholeNotice(lang: AppLanguage): string {
  return trUi(
    'Saved the whole drawing, with the originals and their packed copies. For the laser, export the sheets only.',
    lang,
  );
}

/** Shown when NEST has placed the copies next to the originals (or replaced them; the frames are still there). */
export function nestAppliedNotice(lang: AppLanguage, doubled = true): string {
  return doubled
    ? trUi('Nesting done. The originals are still in the drawing. For the laser, export the sheets only.', lang)
    : trUi('Nesting done. For the laser, export the sheets only, without the sheet frames and labels.', lang);
}

export function nestExportSheetsLabel(lang: AppLanguage): string {
  return trUi('Export sheets only (DXF)', lang);
}

export function nestSheetsExportedLog(fileName: string, info: NestExportInfo, lang: AppLanguage): string {
  const head = trFmt(
    'Sheets only: “{file}” holds the packed parts ({count}) without the originals and sheet frames.',
    { file: fileName, count: info.packedParts },
    lang,
  );
  const sheets = nestSheetsSummary(info.sheetParts, info.left, lang, 'file');
  return sheets ? `${head} ${sheets}` : head;
}

/** After Apply: the sheets and their parts, and what is not on them (empty for a nest without tagged sheets). */
export function nestAppliedSummary(info: NestExportInfo, lang: AppLanguage): string {
  return nestSheetsSummary(info.sheetParts, info.left, lang, 'sheets');
}

/** CLI and AI agents (English, never a question): the file is written as before, with this warning. */
export const NEST_EXPORT_AGENT_WARNING =
  'Warning: the drawing holds both the original parts and their packed nesting copies, so a laser cuts every part twice. Delete the originals first, or export from the Desk2D app and choose Sheets only.';

/** A remembered or given answer for one drawing of a batch export. */
export interface NestBatchAnswer<T> {
  source: T;
  info: NestExportInfo;
  choice: Exclude<NestExportChoice, 'cancel'>;
}

/**
 * Batch export of several open drawings (DXF, DWG, SVG or PDF): every drawing that a laser would cut twice gets the
 * same question as Export DXF, one drawing at a time. "Sheets only" puts the cutting file of that drawing in its place
 * (named `<name>_sheets`); the drawings themselves are not changed. Returns null when the user cancels, and nothing
 * is written then. Drawings without a nest are passed through unchanged and never asked about.
 */
export async function resolveNestBatchSources<T extends { doc: CadDocument }>(
  sources: readonly T[],
  choose: (source: T, info: NestExportInfo) => Promise<NestExportChoice>,
  options?: { forPlot?: boolean },
): Promise<{ sources: T[]; answers: NestBatchAnswer<T>[] } | null> {
  const out: T[] = [];
  const answers: NestBatchAnswer<T>[] = [];
  for (const source of sources) {
    const info = inspectNestExport(source.doc);
    if (!info.ask) {
      out.push(source);
      continue;
    }
    const choice = await choose(source, info);
    if (choice === 'cancel') return null;
    answers.push({ source, info, choice });
    out.push(choice === 'sheets' ? { ...source, doc: nestSheetsOnlyDoc(source.doc, '_sheets', options) } : source);
  }
  return { sources: out, answers };
}

/**
 * Split Parts on the whole drawing after NEST: split the parts on the sheets, as many as were ordered, and leave out
 * the originals they were packed from and the sheet frames and labels, so every ordered part is cut once (User Test
 * R1 B5). Other drawing content stays in. Without a nest the scope is the whole drawing as before (undefined). A
 * selection is the user's own choice and is never changed.
 */
export function nestSplitPartsScope(doc: Pick<CadDocument, 'entities'>): string[] | undefined {
  if (!doc.entities.some((e) => e.nestCopy)) return undefined;
  const packedFrom = new Set<string>();
  for (const e of doc.entities) if (e.nestCopy?.role === 'part') for (const id of e.nestCopy.sourceIds ?? []) packedFrom.add(id);
  return doc.entities
    .filter((e) => (e.nestCopy ? e.nestCopy.role === 'part' : !packedFrom.has(e.id)))
    .map((e) => e.id);
}

/** Shown in Split Parts when the whole drawing holds a nest. */
export function nestSplitPartsNotice(lang: AppLanguage): string {
  return trUi(
    'After 2D Nesting: the parts on the sheets are split, as many as you ordered. The originals, sheet frames and labels are left out, so every part is cut once.',
    lang,
  );
}
