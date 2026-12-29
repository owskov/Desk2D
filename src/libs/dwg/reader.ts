import { readCustomPattern, hideMaskFrames, restoreHatchLinks } from '@core/cadExchangeGeometry';
import { TableImportLimitError } from '../dxf/tableImportLimit';
import { PAPER_HEIGHT_APP, readPaperHeight } from '@core/paperHeight';
import { DESK2D_TEXT_CAP_APPID, dxfFactorToLineSpacing, estimateTextWidth, restoreLegacyDesk2dMTextSpacing, TEXT_CHAR_WIDTH } from '@core/textMetrics';
import { applyParsedDimAltPost, applyParsedDimPost, restoreBlockDimensionSpace } from '@core/entityOps';
import { importedFont } from '@core/cadExchange';
import { ARC_EXTENT_XDATA_TAG, parseArcExtentXdata } from '@core/radialArcExtent';
import { applyOwnTitleBlockDefault } from '@core/titleBlockDetect';
import { applySheetFieldsFromFile, restoreFileTitleBlocks } from '@core/titleBlockFile';
import { julianDateToMs } from '@core/compareOrder';
import type {
  DwgArcEntity,
  DwgBlockRecordTableEntry,
  DwgCircleEntity,
  DwgDatabase,
  DwgDimensionEntity,
  DwgEllipseEntity,
  DwgEntity,
  DwgHatchEntity,
  DwgInsertEntity,
  DwgLeaderEntity,
  DwgLineEntity,
  DwgLWPolylineEntity,
  DwgMLineEntity,
  DwgMTextEntity,
  DwgPointEntity,
  DwgPolyline2dEntity,
  DwgRayEntity,
  DwgSolidEntity,
  DwgSplineEntity,
  DwgTableEntity,
  DwgTextEntity,
  DwgViewportEntity,
  DwgWipeoutEntity,
  DwgXlineEntity,
  LibreDwg,
} from '@mlightcad/libredwg-web';
import {
  angleBetweenPoints,
  arcSweepCCW,
  bulgeToArc,
  compactExactLoops,
  exactLoopBuilder,
  type ExactLoopArea,
  DEG2RAD,
  dist,
  HatchPatternName, HATCH_PATTERNS,
  midpoint,
  normalizeAngle,
  normalizePolylineWidths,
  Point2D,
  PolylineVertex,
  sampleArc,
  sampleEllipse,
  sampleEllipticalArc,
  sampleNurbsCurve,
  sampleSpline,
  unitDir,
} from '@geom/index';
import {
  aciToHex,
  ALL_LINETYPES,
  BlockDefinition,
  CadDocument,
  CadEntity,
  CadUnit,
  cloneEntity,
  createBlankDocument,
  withoutUnusedStarterLayers,
  createLegacyImportDimStyle,
  createLegacyImportSettings,
  createId,
  DimStyle,
  DrawingSettings,
  dxfTrueColorToHex,
  dimDecimalSeparatorFromFile,
  EntityColor,
  hexToClosestAci,
  InsertEntity,
  keepStyleDecimalSeparator,
  Layer,
  LayoutConfig,
  LinetypeName,
  LinetypeDefinition,
  PaperViewport,
  attributeKey,
  TextEntity,
  TextStyle,
  translateEntity,
  ucsFromFileAxes,
} from '@core/index';
import { cleanLinetypePattern, fileLinetypeNameOf } from '@core/linetypePatterns';
import { settleFileLinetypes } from '@core/fileLinetypes';
import { DESK2D_COLOR_APPID, DESK2D_DWG_APPID, XREF_LAYER_SEPARATOR } from './r2000Writer';
import { parseXrefFileMeta, restoreXrefsFromBlocks, type XrefFileMeta } from '@core/xrefExchange';
import { noteProductionData, restoreProductionData } from '@cam/productionExchange';
import { restoreWblockData } from './wblockConstraints';
import { parseArrayXdata, restoreArraysFromFile, type ArrayFileTag } from '@core/arrayExchange';
import { paperEntitiesToMm, paperUnitMm } from '../dxf/paperUnits';
import { carryGuessedSheetPaper, noteGuessedSheetPaper, paperFromMediaName } from '../dxf/sheetPaper';
import { noteRailData, parseWireNetXdata, restoreWireNets, WIRE_LABEL_XDATA_TAG, WIRE_NET_XDATA_TAG, type WireNetXdata } from '@core/wireNetExchange';
import { getTableRecord, putTableRecord, resolveTableNameCase } from '@core/tableNames';
import { emptyOpenReplacements, noteHatchPattern, noteLinetype, noteSolidFill, type OpenReplacements } from '@core/openReplacements';
import { applyFileObjects } from '@core/fileObjects';
import { applyFileClipFilters, fileClipFilters, hasBlockClipReadNote, type FileSpatialFilter } from '@core/blockClip';
import { imageFromFileRecord, PENDING_IMAGE_DEF, resolveImageFiles } from '@core/imageExchange';
import { applyFileDimensionAssociations, type FileDimAssoc, type FileDimAssocRef } from '@core/dimensionAssociation';
import { fileDimLayer } from '@core/dimLayerFile';
import { cleanViewportBorderFields, normalizeViewportTwistRad, viewportDcsToWcsCenter } from '@core/paperSheet';
import {
  adjustMTextAnchorToTopLeft,
  cleanAutoCadMText,
  decodeAutoCadText,
  decodeDxfBytes,
  decodeDxfSymbolName,
  inferPaperSizeFromMm,
  inferTextStyleFontMeta,
  mapDxfLinetype,
  parseDxfDimensionDstyle,
  parseDxfWithStats,
  parseGdtControlFrameText,
  unwrapPeriodicSpline,
  unsupportedInsunitsReason,
} from '@dxf/index';

let libreDwgPromise: Promise<LibreDwg> | null = null;

// dxf-besked-erstattet-01: what the conversion in progress replaced. Set only while dwgDatabaseToCadDocument runs,
// which is synchronous, so two readings never share it.
let dwgReplaced: OpenReplacements | undefined;

/**
 * Lazily initialize the GNU LibreDWG WebAssembly module (works in both Browser and Node.js/Vitest).
 * Dynamically imports `@mlightcad/libredwg-web` so the main app bundle stays fast and lightweight!
 */
export async function getLibreDwg(customWasmDir?: string): Promise<LibreDwg> {
  if (!libreDwgPromise) {
    const rawDir =
      customWasmDir ??
      (typeof window !== 'undefined'
        ? new URL('./wasm', (typeof document !== 'undefined' && document.baseURI) || window.location.href).href
        : './node_modules/@mlightcad/libredwg-web/wasm');
    // @mlightcad/libredwg-web appends `/${filename}`, so strip trailing slashes to avoid `/wasm//libredwg-web.wasm` cache misses!
    const dir = rawDir.replace(/\/+$/, '');
    libreDwgPromise = import('@mlightcad/libredwg-web')
      .then((m) => m.LibreDwg.create(dir))
      .catch((err) => {
        libreDwgPromise = null;
        throw err;
      });
  }
  return libreDwgPromise;
}

export function detectDwgVersion(bytes: Uint8Array): string {
  if (bytes.length < 6) return 'UNKNOWN';
  return String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]);
}

/** The Desk2D linetype for a DWG name; a name it does not have is counted for the note on opening. */
/** A polyline vertex width from LibreDWG, or undefined when the file has none. */
const dwgVertexWidth = (w: unknown): number | undefined =>
  typeof w === 'number' && Number.isFinite(w) ? Math.max(0, w) : undefined;

function mapLinetype(raw?: string, onLayer = false): LinetypeName {
  const mapped = mapDwgLinetype(raw);
  if (dwgReplaced && raw) noteLinetype(dwgReplaced, raw, mapped, onLayer);
  return mapped;
}

// ACAD_ISO02W100 and the other ISO 128 / JIS names were read as CONTINUOUS here but as DASHED etc. from DXF
// (dxf-besked-erstattet-01): one rule for both formats.
const mapDwgLinetype = (raw?: string): LinetypeName => mapDxfLinetype(raw?.trim());

/** The file's own linetype name beside the built-in one (linjetype-skala-03), when they differ. */
const dwgLinetypeName = fileLinetypeNameOf;

/**
 * An object's linetype name from its DWG linetype flags (R2000 and later: 0 ByLayer, 1 ByBlock, 2 Continuous,
 * 3 a linetype handle). Only the flag 3 carries a handle, and LibreDWG-web's reader names the linetype from that handle
 * alone, so a ByBlock or Continuous object came back with no name and opened as ByLayer (dwg-byblock-linjetype-01).
 * A name found through a handle (every R13/R14 object, and flag 3) is kept.
 */
export function dwgLinetypeFromFlags(flags: number | undefined, name: string): string {
  if (name) return name;
  if (flags === 1) return 'ByBlock';
  if (flags === 2) return 'Continuous';
  if (flags === 0) return 'ByLayer';
  return name;
}

type DwgEntityLtypeRef = { handle?: unknown; lineType?: string; attribs?: unknown };

/** Name ByBlock and Continuous objects (model, paper, blocks and attributes) from their linetype flags. */
function applyDwgLinetypeFlags(libredwg: LibreDwg, dwgPtr: number, database: DwgDatabase): void {
  const unnamed = new Map<string, DwgEntityLtypeRef[]>();
  const note = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const e of list as DwgEntityLtypeRef[]) {
      if (!e || typeof e !== 'object') continue;
      const h = String(e.handle ?? '').trim().toUpperCase();
      if (h && !e.lineType) {
        const same = unnamed.get(h);
        if (same) same.push(e);
        else unnamed.set(h, [e]);
      }
      note(e.attribs);
    }
  };
  note(database.entities);
  for (const br of (database.tables?.BLOCK_RECORD?.entries ?? []) as Array<{ entities?: unknown }>) note(br.entities);
  if (unnamed.size === 0) return;
  try {
    const ld = libredwg as any;
    const numObjs = Number(ld.dwg_get_num_objects?.(dwgPtr) ?? 0);
    for (let i = 0; i < numObjs && unnamed.size > 0; i++) {
      const obj = ld.dwg_get_object(dwgPtr, i);
      if (!obj) continue;
      const hObj = ld.dwg_object_get_handle_object(obj);
      const key = hObj && hObj.value !== undefined ? BigInt(hObj.value).toString(16).toUpperCase() : '';
      const ents = key ? unnamed.get(key) : undefined;
      if (!ents) continue;
      unnamed.delete(key);
      const tio = ld.dwg_object_to_entity_tio(obj);
      const res = tio ? ld.dwg_dynapi_common_value?.(tio, 'ltype_flags') : null;
      if (!res?.success || typeof res.data !== 'number') continue;
      const name = dwgLinetypeFromFlags(res.data, '');
      if (name !== 'ByLayer') for (const e of ents) e.lineType = name;
    }
  } catch {
    // A LibreDWG build without the common dynapi: the objects stay ByLayer, as before.
  }
}

/** The file's own LTYPE pattern lengths (drawing units, signed), by upper-case name. */
function dwgLinetypePatterns(db: DwgDatabase): Record<string, number[]> | undefined {
  let out: Record<string, number[]> | undefined;
  for (const t of (db.tables?.LTYPE?.entries ?? []) as Array<{ name?: unknown; pattern?: Array<{ elementLength?: unknown }> }>) {
    const name = typeof t.name === 'string' ? t.name.trim().toUpperCase() : '';
    if (!name || !Array.isArray(t.pattern)) continue;
    const p = cleanLinetypePattern(t.pattern.map((e) => Number(e?.elementLength)));
    if (p) (out ??= {})[name] = p;
  }
  return out;
}

/**
 * linjetyper-bevares-01: the spelling and description of the file's linetypes, and which have text or shapes. Those
 * are not kept: the reader does not give the text style they point to, so a save writes them as before.
 */
function dwgLinetypeDefinitions(db: DwgDatabase): Record<string, LinetypeDefinition> | undefined {
  let out: Record<string, LinetypeDefinition> | undefined;
  for (const t of (db.tables?.LTYPE?.entries ?? []) as Array<{ name?: unknown; description?: unknown; pattern?: Array<{ elementTypeFlag?: unknown }> }>) {
    const spelled = typeof t.name === 'string' ? t.name.trim() : '';
    const key = spelled.toUpperCase();
    if (!key || key === 'BYLAYER' || key === 'BYBLOCK') continue;
    const description = typeof t.description === 'string' ? t.description : '';
    const complex = Array.isArray(t.pattern) && t.pattern.some((e) => (Number(e?.elementTypeFlag) & 6) !== 0);
    const def: LinetypeDefinition = {
      ...(spelled !== key ? { name: spelled } : {}),
      ...(description ? { description } : {}),
      ...(complex ? { complex: {} } : {}),
    };
    if (Object.keys(def).length > 0) (out ??= {})[key] = def;
  }
  return out;
}

/** DESK2D_COLOR XDATA on an object: the exact color Desk2D stored next to its nearest palette index. */
function desk2dColorOf(xdata: unknown): string | undefined {
  if (!Array.isArray(xdata)) return undefined;
  for (const app of xdata as Array<{ appName?: unknown; value?: Array<{ code?: number; value?: unknown }> }>) {
    if (normalizeXdataAppName(app?.appName) !== DESK2D_COLOR_APPID || !Array.isArray(app.value)) continue;
    const v = String(app.value.find((x) => x?.code === 1000)?.value ?? '').trim().toLowerCase();
    if (/^#[0-9a-f]{6}$/.test(v)) return v;
  }
  return undefined;
}

/**
 * An object's color. The exact color Desk2D stored is used only while the file's own index is still the nearest
 * to it and the file has no true color of its own, so a color changed in another program wins. A true color the
 * file itself holds is marked (`colorTrueColor`): a DWG save then says that other programs see its nearest index.
 */
export function dwgEntityColor(ent: { colorIndex?: number; color?: number; xdata?: unknown }): { color: EntityColor; colorTrueColor?: true } {
  const idx = ent.colorIndex;
  const own = typeof ent.color === 'number' && ent.color > 0 ? dxfTrueColorToHex(ent.color & 0xffffff).toLowerCase() : undefined;
  const indexed = idx !== undefined && Math.abs(idx) >= 1 && Math.abs(idx) <= 255 ? aciToHex(Math.abs(idx)).toLowerCase() : undefined;
  const nativeTrue = own !== undefined && own !== indexed;
  const saved = desk2dColorOf(ent.xdata);
  if (saved && !nativeTrue && indexed && Math.abs(idx!) === hexToClosestAci(saved)) return { color: saved };
  const color = mapColor(idx, ent.color);
  return nativeTrue && color.startsWith('#') ? { color, colorTrueColor: true } : { color };
}

function mapColor(colorIndex?: number, trueColor?: number): EntityColor {
  if (trueColor !== undefined && trueColor > 0) {
    return dxfTrueColorToHex(trueColor);
  }
  if (colorIndex === undefined || colorIndex === 256) return 'BYLAYER';
  if (colorIndex === 0) return 'BYBLOCK';
  return aciToHex(Math.abs(colorIndex));
}

const DWG_LWEIGHT_TABLE: readonly number[] = [
  0.0, 0.05, 0.09, 0.13, 0.15, 0.18, 0.2, 0.25,
  0.3, 0.35, 0.4, 0.5, 0.53, 0.6, 0.7, 0.8,
  0.9, 1.0, 1.06, 1.2, 1.4, 1.58, 2.0, 2.11,
];

function snapStandardLineweightMm(mm: number): number {
  let best = DWG_LWEIGHT_TABLE[0];
  let bestDiff = Math.abs(mm - best);
  for (let i = 1; i < DWG_LWEIGHT_TABLE.length; i++) {
    const d = Math.abs(mm - DWG_LWEIGHT_TABLE[i]);
    if (d < bestDiff) {
      best = DWG_LWEIGHT_TABLE[i];
      bestDiff = d;
    }
  }
  return best;
}

/** Map LibreDWG entity `linewt` enum (`29`=ByLayer, `30`=ByBlock, `31`=Default, `0..23`=standard mm table). */
/** Largest |Z| on a raw DWG entity's points (start/end/centre/insertion/position, vertices, spline points, elevation). */
export function dwgRawElevation(ent: unknown): number {
  const e = ent as Record<string, any> | null;
  if (!e || typeof e !== 'object') return 0;
  let z = 0;
  const take = (v: unknown) => { const n = Math.abs(Number(v)); if (Number.isFinite(n) && n > z) z = n; };
  for (const k of ['startPoint', 'endPoint', 'center', 'insertionPoint', 'position', 'point', 'textPoint', 'corner1', 'corner2', 'corner3', 'corner4']) take(e[k]?.z);
  take(e.elevation);
  for (const list of [e.vertices, e.controlPoints, e.fitPoints]) if (Array.isArray(list)) for (const v of list) take(v?.z);
  return z;
}

function mapEntityLineweight(lw?: number, isPreR2000 = false): number {
  if (lw === undefined || lw === null || lw < 0) return -1;
  if (lw === 29) return -1; // ByLayer
  if (lw === 30) return -2; // ByBlock: the block copy's lineweight (stregtykkelse-byblock-01)
  if (lw === 31) return -3; // Default ($LWDEFAULT, drawn as 0.25 mm)
  if (lw === 0) return isPreR2000 ? -1 : 0; // Pre-R2000 DWGs (R14/R10) lack lineweights -> ByLayer
  if (lw <= 23) return DWG_LWEIGHT_TABLE[lw] ?? -1;
  if (lw <= 250) return snapStandardLineweightMm(lw / 100);
  return -1;
}

/** Map LibreDWG layer `linewt` enum (`29`/`30`/`31`/absent -> `0.25` mm default, `0..23` -> standard mm table). */
/** A layer lineweight of Default (or none, before R2000), which Desk2D shows as 0.25 mm. */
function isDefaultLayerLineweight(lw?: number, isPreR2000 = false): boolean {
  return lw === undefined || lw === null || lw < 0 || lw === 29 || lw === 30 || lw === 31 || (lw === 0 && isPreR2000);
}

function mapLayerLineweight(lw?: number, isPreR2000 = false): number {
  if (lw === undefined || lw === null || lw < 0 || lw === 29 || lw === 30 || lw === 31) return 0.25;
  if (lw === 0) return isPreR2000 ? 0.25 : 0;
  if (lw <= 23) return DWG_LWEIGHT_TABLE[lw] ?? 0.25;
  if (lw <= 250) return snapStandardLineweightMm(lw / 100);
  return 0.25;
}

/**
 * Repair pre-R2007 (`AC1015`/`AC1018`) LibreDWG `MLEADER_Content_MText.text` strings where
 * `@mlightcad/libredwg-web` mistakenly read an 8-bit ASCII `char*` buffer as UTF-16LE
 * (e.g. `xx\P\pxt1;xx` -> `硸停灜瑸㬱硸`).
 */
function repairGarbledUtf16Ascii(raw: string): string {
  if (!raw || raw.length === 0) return raw;
  const isPrintableAscii = (b: number): boolean =>
    b === 0x09 || b === 0x0a || b === 0x0d || (b >= 0x20 && b <= 0x7e);
  let hasHighPair = false;
  for (let i = 0; i < raw.length; i++) {
    const cp = raw.charCodeAt(i);
    const lo = cp & 0xff;
    const hi = (cp >>> 8) & 0xff;
    if (hi === 0) {
      // Only a final trailing odd-length byte (`hi === 0` on the very last code unit) can come from UTF-16LE over ASCII
      if (i !== raw.length - 1 || !isPrintableAscii(lo)) return raw;
    } else {
      if (!isPrintableAscii(lo) || !isPrintableAscii(hi)) return raw;
      hasHighPair = true;
    }
  }
  if (!hasHighPair) return raw;
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const cp = raw.charCodeAt(i);
    const lo = cp & 0xff;
    const hi = (cp >>> 8) & 0xff;
    if (lo !== 0) out += String.fromCharCode(lo);
    if (hi !== 0) out += String.fromCharCode(hi);
  }
  return out;
}

function cleanMTextContent(raw?: string): string {
  return raw ? cleanAutoCadMText(raw) : '';
}

function pushUniqueLoopPts(out: Point2D[], pts: readonly Point2D[]): void {
  for (const pt of pts) {
    if (out.length === 0 || dist(out[out.length - 1], pt) > 1e-6) {
      out.push({ x: pt.x, y: pt.y });
    }
  }
}

const KNOWN_HATCH_PATTERNS = new Set(HATCH_PATTERNS);

/**
 * Per-dimension `DSTYLE` overrides from libredwg XDATA, read the same way as DXF. libredwg can mis-decode the
 * APPID name, so the DSTYLE marker is looked for in every application's data.
 */
function parseDwgXdataDimensionDstyle(xdata?: unknown): ReturnType<typeof parseDxfDimensionDstyle> {
  if (!Array.isArray(xdata)) return {};
  for (const app of xdata as Array<{ value?: Array<{ code?: number; value?: unknown }> }>) {
    const items = app?.value;
    if (!Array.isArray(items)) continue;
    if (!items.some((it) => it?.code === 1000 && String(it.value ?? '').toUpperCase() === 'DSTYLE')) continue;
    return parseDxfDimensionDstyle([
      { code: 1001, value: 'ACAD' },
      ...items.map((it) => ({ code: Number(it?.code), value: String(it?.value ?? '') })),
    ]);
  }
  return {};
}

/** DESK2D XDATA on the INSERT of an anonymous (`*U`) dynamic-block instance written by `writeDwgR2000`. */
interface Desk2dDynamicInsertMeta {
  block: string;
  dynamicValues: NonNullable<InsertEntity['dynamicValues']>;
  attributeOverrides?: InsertEntity['attributeOverrides'];
}

/** Wire and pipe connections (FR-044) found on model-space objects, restored once the pins of the blocks are known. */
const dwgWireMeta = new WeakMap<CadEntity, WireNetXdata>();
const dwgWireLabelMeta = new WeakMap<CadEntity, string>();

/** `DESK2D` XDATA strings (code 1000) of an object, or undefined. */
function desk2dXdataStrings(xdata: unknown): string[] | undefined {
  if (!Array.isArray(xdata)) return undefined;
  for (const app of xdata as Array<{ appName?: unknown; value?: Array<{ code?: number; value?: unknown }> }>) {
    if (normalizeXdataAppName(app?.appName) !== 'DESK2D' || !Array.isArray(app.value)) continue;
    return app.value.filter((v) => v?.code === 1000).map((v) => String(v.value ?? ''));
  }
  return undefined;
}

function noteDwgWireXdata(ent: CadEntity, xdata: unknown): void {
  const strings = desk2dXdataStrings(xdata);
  if (!strings?.length) return;
  const tag = strings[0].trim().toUpperCase();
  if (tag === WIRE_NET_XDATA_TAG && ent.type === 'polyline') {
    const meta = parseWireNetXdata(strings.slice(1));
    if (meta) dwgWireMeta.set(ent, meta);
  } else if (tag === WIRE_LABEL_XDATA_TAG && ent.type === 'text' && strings[1]) {
    dwgWireLabelMeta.set(ent, strings[1].trim());
  }
}

/** Array data (dwg-moenster-advarsel-01) on objects read as exactly one Desk2D object, restored once the file is read. */
const dwgArrayTags = new WeakMap<CadEntity, ArrayFileTag>();

function noteDwgModelXdata(ent: CadEntity, xdata: unknown): void {
  const strings = desk2dXdataStrings(xdata);
  if (strings) {
    noteRailData(ent, strings);
    noteProductionData(ent, strings);
  }
  const tag = strings?.length ? parseArrayXdata(strings) : undefined;
  if (tag) dwgArrayTags.set(ent, tag);
}

/** Restores the connections whose wires still end on their pins (after the blocks got their pins back). */
function restoreDwgWireNets(doc: CadDocument): void {
  const wires = new Map<CadEntity, WireNetXdata>();
  const labels = new Map<CadEntity, string>();
  for (const e of doc.entities) {
    const meta = dwgWireMeta.get(e);
    if (meta) wires.set(e, meta);
    const label = dwgWireLabelMeta.get(e);
    if (label) labels.set(e, label);
  }
  restoreWireNets(doc, wires, labels);
}

/**
 * Inserts read from `*U` blocks that carry Desk2D dynamic-copy metadata; resolved against the finished
 * block table by `restoreDesk2dDynamicInserts` (keyed by object so no extra field leaks onto entities).
 */
const desk2dDynamicInsertMeta = new WeakMap<InsertEntity, Desk2dDynamicInsertMeta>();

function parseDesk2dDynamicInsertXdata(xdata: unknown): Desk2dDynamicInsertMeta | undefined {
  if (!Array.isArray(xdata)) return undefined;
  for (const app of xdata as Array<{ appName?: unknown; value?: Array<{ code?: number; value?: unknown }> }>) {
    if (normalizeXdataAppName(app?.appName) !== 'DESK2D' || !Array.isArray(app.value)) continue;
    const json = app.value
      .filter((v) => v?.code === 1000)
      .map((v) => String(v.value ?? ''))
      .join('');
    try {
      const meta = JSON.parse(json);
      const ins = meta && typeof meta === 'object' && meta.v === 1 ? meta.insert : undefined;
      if (!ins || typeof ins !== 'object' || typeof ins.block !== 'string' || !ins.block) continue;
      const dvRaw = ins.dynamicValues && typeof ins.dynamicValues === 'object' ? ins.dynamicValues : {};
      const dynamicValues: Desk2dDynamicInsertMeta['dynamicValues'] = {};
      for (const k of ['stretchX', 'stretchY', 'extraRotation'] as const) {
        const n = Number(dvRaw[k]);
        if (dvRaw[k] !== undefined && Number.isFinite(n)) dynamicValues[k] = n;
      }
      if (typeof dvRaw.flipX === 'boolean') dynamicValues.flipX = dvRaw.flipX;
      if (typeof dvRaw.flipY === 'boolean') dynamicValues.flipY = dvRaw.flipY;
      if (typeof dvRaw.visibilityState === 'string') dynamicValues.visibilityState = dvRaw.visibilityState;
      const out: Desk2dDynamicInsertMeta = { block: ins.block, dynamicValues };
      if (ins.attributeOverrides && typeof ins.attributeOverrides === 'object' && !Array.isArray(ins.attributeOverrides)) {
        const ovs: NonNullable<InsertEntity['attributeOverrides']> = {};
        for (const [tag, ov] of Object.entries(ins.attributeOverrides as Record<string, unknown>)) {
          if (tag === '__proto__' || tag === 'constructor' || tag === 'prototype') continue;
          if (ov && typeof ov === 'object') ovs[tag] = ov as NonNullable<InsertEntity['attributeOverrides']>[string];
        }
        out.attributeOverrides = ovs;
      }
      return out;
    } catch {
      // Malformed/foreign DESK2D payload: ignore
    }
  }
  return undefined;
}

/** INSERTs of XREFs saved by Desk2D (dwg-xref-tab-01), turned back into XREFs by `restoreXrefsFromBlocks`. */
const desk2dXrefMeta = new WeakMap<InsertEntity, XrefFileMeta>();

function parseDesk2dXrefXdata(xdata: unknown): XrefFileMeta | undefined {
  const strings = desk2dXdataStrings(xdata);
  return strings?.length && strings[0].startsWith('{') ? parseXrefFileMeta(strings.join('')) : undefined;
}

/**
 * A stretched / visibility-state copy is written as an INSERT of an anonymous `*U` block holding the
 * resolved geometry (so other CAD programs show the right shape) plus DESK2D XDATA. Turn such inserts back
 * into editable copies of the original block (dynamic values, attribute values, grips) and drop `*U` blocks
 * that were only used for that.
 */
function restoreDesk2dDynamicInserts(doc: CadDocument): void {
  const restoredAnon = new Set<string>();
  const stillUsed = new Set<string>();
  const visit = (list: readonly CadEntity[] | undefined): void => {
    for (const e of list ?? []) {
      if (e.type !== 'insert') continue;
      const meta = desk2dDynamicInsertMeta.get(e);
      const original = meta ? decodeDxfSymbolName(meta.block) : '';
      if (meta && original && original !== e.blockName && Object.prototype.hasOwnProperty.call(doc.blocks, original)) {
        const dv = meta.dynamicValues;
        restoredAnon.add(e.blockName);
        e.blockName = original;
        // The writer put flips into the INSERT scale sign and the extra rotation into its rotation.
        e.scaleX = (e.scaleX || 1) * (dv.flipX ? -1 : 1);
        e.scaleY = (e.scaleY || 1) * (dv.flipY ? -1 : 1);
        e.rotation = (e.rotation || 0) - (dv.extraRotation ?? 0);
        e.dynamicValues = { ...dv };
        if (meta.attributeOverrides && Object.keys(meta.attributeOverrides).length > 0) {
          e.attributeOverrides = meta.attributeOverrides;
        } else {
          delete e.attributeOverrides;
        }
      }
      stillUsed.add(e.blockName);
    }
  };
  visit(doc.entities);
  for (const l of doc.layouts ?? []) visit(l.paperEntities);
  for (const b of Object.values(doc.blocks)) visit(b?.entities);
  for (const name of restoredAnon) {
    if (!stillUsed.has(name)) delete doc.blocks[name];
  }
}

interface Ang2LnRawData {
  a1: Point2D;
  a2: Point2D;
  b1: Point2D;
  b2: Point2D;
  arcPt?: Point2D;
}

function solve2LineAngularGeometry(raw: Ang2LnRawData, fallbackArcPt: Point2D): {
  vertex: Point2D;
  p2: Point2D;
  p3: Point2D;
  arcPt: Point2D;
} {
  const { a1, a2, b1, b2 } = raw;
  const arcPt = raw.arcPt ?? fallbackArcPt;
  const d1x = a2.x - a1.x;
  const d1y = a2.y - a1.y;
  const d2x = b2.x - b1.x;
  const d2y = b2.y - b1.y;
  const det = d1x * d2y - d1y * d2x;
  const vertex: Point2D =
    Math.abs(det) > 1e-9
      ? {
          x: a1.x + (((b1.x - a1.x) * d2y - (b1.y - a1.y) * d2x) / det) * d1x,
          y: a1.y + (((b1.x - a1.x) * d2y - (b1.y - a1.y) * d2x) / det) * d1y,
        }
      : b1;
  const u1 = unitDir(a1, a2);
  const u2 = unitDir(b1, b2);
  const arcAngle = normalizeAngle(angleBetweenPoints(vertex, arcPt));
  const rayLen = Math.max(10, dist(vertex, arcPt));
  let bestS1 = 1;
  let bestS2 = 1;
  for (const s1 of [1, -1]) {
    for (const s2 of [1, -1]) {
      const ang1 = normalizeAngle(Math.atan2(s1 * u1.y, s1 * u1.x));
      const ang2 = normalizeAngle(Math.atan2(s2 * u2.y, s2 * u2.x));
      let sA = ang1;
      let sweep = arcSweepCCW(ang1, ang2);
      if (sweep > Math.PI) {
        sA = ang2;
        sweep = arcSweepCCW(ang2, ang1);
      }
      const rel = normalizeAngle(arcAngle - sA);
      if (rel <= sweep + 1e-4) {
        bestS1 = s1;
        bestS2 = s2;
      }
    }
  }
  return {
    vertex,
    p2: { x: vertex.x + bestS1 * u1.x * rayLen, y: vertex.y + bestS1 * u1.y * rayLen },
    p3: { x: vertex.x + bestS2 * u2.x * rayLen, y: vertex.y + bestS2 * u2.y * rayLen },
    arcPt,
  };
}

function parseDwgXdataDstyle(xdata: unknown): { dimTxt?: number; dimScale?: number } {
  if (!Array.isArray(xdata)) return {};
  let dimTxt: number | undefined;
  let dimScale: number | undefined;
  for (const app of xdata as any[]) {
    // An R2000 file's application name can come back as UTF-16 pairs ("䍁䑁" for ACAD): compare it as the others do.
    if (normalizeXdataAppName(app?.appName) !== 'ACAD') continue;
    const vals = Array.isArray(app?.value) ? app.value : [];
    let inDstyle = false;
    let pendingCode: number | null = null;
    for (const v of vals) {
      if (v?.code === 1000 && String(v.value ?? '').toUpperCase() === 'DSTYLE') {
        inDstyle = true;
      } else if (inDstyle && v?.code === 1002 && String(v.value ?? '') === '}') {
        inDstyle = false;
        pendingCode = null;
      } else if (inDstyle && v?.code === 1070) {
        pendingCode = Number(v.value);
      } else if (inDstyle && v?.code === 1040 && pendingCode !== null) {
        const n = Number(v.value);
        if (Number.isFinite(n) && n > 0) {
          if (pendingCode === 140) dimTxt = n;
          else if (pendingCode === 40) dimScale = n;
        }
        pendingCode = null;
      }
    }
  }
  return { dimTxt, dimScale };
}

const RESERVED_DWG_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DWG_MINSERT_INSTANCES = 50_000;
const MAX_DWG_TABLE_ROWS = 5_000;
const MAX_DWG_TABLE_COLS = 2_000;
const MAX_F2D_TABLE_COLS = 1_000;
const MAX_DWG_TABLE_CELLS = 100_000;
const MAX_DWG_TABLE_BLOCK_EXPANSION = 250_000;

interface DwgExpansionBudget {
  minsertRemaining: number;
  tableCellsRemaining: number;
  tableBlockEntsRemaining: number;
}

function createDwgExpansionBudget(): DwgExpansionBudget {
  return {
    minsertRemaining: MAX_DWG_MINSERT_INSTANCES,
    tableCellsRemaining: MAX_DWG_TABLE_CELLS,
    tableBlockEntsRemaining: MAX_DWG_TABLE_BLOCK_EXPANSION,
  };
}

function convertDwgEntity(
  ent: DwgEntity,
  ang2lnMap?: ReadonlyMap<string, Ang2LnRawData>,
  splineWeightsMap?: ReadonlyMap<string, number[]>,
  rawTextMap?: ReadonlyMap<string, string>,
  isPreR2000 = false,
  anonTableBlocks?: ReadonlyMap<string, CadEntity[]>,
  isPreR2007 = false,
  dimCtx?: { dimStyles?: Map<string, DimStyle>; defaultDimStyle?: DimStyle; ordinateAxis?: ReadonlyMap<string, 'x' | 'y'>; ordinateHorizDir?: ReadonlyMap<string, number> },
  budget?: DwgExpansionBudget,
  /** The file gives each INSERT its ATTRIBs (R13 and later; LibreDWG gives none before), see InsertEntity.exactAttributes. */
  exactAttributes = false,
  patterns?: CadDocument['customHatchPatterns'],
): CadEntity[] {
  const base = {
    id: createId(),
    layer: decodeDxfSymbolName(ent.layer || '0') || '0',
    ...dwgEntityColor(ent as { colorIndex?: number; color?: number; xdata?: unknown }),
    linetype: mapLinetype(ent.lineType),
    ...dwgLinetypeName(ent.lineType, mapDwgLinetype(ent.lineType)),
    lineweight: mapEntityLineweight(ent.lineweight, isPreR2000),
    ltscale: ent.lineTypeScale && ent.lineTypeScale > 0 ? ent.lineTypeScale : 1,
    visible: ent.isVisible !== false,
  };
  // AutoCAD Arbitrary Axis Algorithm: extrusion (0, 0, -1) maps OCS (x, y) -> WCS (-x, y)!
  // Check nested `ent.text.extrusionDirection` too because LibreDWG nests DwgTextBase on ATTRIB/ATTDEF!
  const flipOcsX =
    Number((ent as any).extrusionDirection?.z ?? (ent as any).text?.extrusionDirection?.z ?? 1) < -0.5;
  const ocsX = (x: number): number => (flipOcsX ? -x : x);

  switch (ent.type) {
    case 'LINE': {
      const e = ent as DwgLineEntity;
      if (!e.startPoint || !e.endPoint) return [];
      return [
        {
          ...base,
          type: 'line',
          p1: { x: e.startPoint.x, y: e.startPoint.y },
          p2: { x: e.endPoint.x, y: e.endPoint.y },
        },
      ];
    }

    case 'LWPOLYLINE': {
      const e = ent as DwgLWPolylineEntity;
      if (!e.vertices || e.vertices.length < 2) return [];
      const constW = e.constantWidth && e.constantWidth > 0 ? e.constantWidth : undefined;
      // Start and end width per segment win over the constant width, as in AutoCAD.
      const widths = normalizePolylineWidths(e.vertices.map((v) => {
        const raw = v as { startWidth?: number; endWidth?: number };
        return {
          x: ocsX(v.x),
          y: v.y,
          ...(v.bulge && Math.abs(v.bulge) > 1e-7 ? { bulge: flipOcsX ? -v.bulge : v.bulge } : {}),
          ...(dwgVertexWidth(raw.startWidth) !== undefined || dwgVertexWidth(raw.endWidth) !== undefined
            ? { startWidth: dwgVertexWidth(raw.startWidth) ?? constW ?? 0, endWidth: dwgVertexWidth(raw.endWidth) ?? constW ?? 0 }
            : {}),
        };
      }), false, constW);
      const vertices: PolylineVertex[] = widths.vertices;
      const resolvedWidth = widths.width;
      // In LibreDWG's DwgLWPolylineEntity, bit 0x200 (512) is CLOSED (bit 0x01 is HAS_EXTRUSION!)
      const flag = e.flag ?? 0;
      const isClosed = (flag & 512) !== 0;
      const poly: CadEntity = {
        ...base,
        type: 'polyline',
        vertices,
        closed: isClosed,
        width: resolvedWidth && resolvedWidth > 0 ? resolvedWidth : undefined,
      };
      noteDwgWireXdata(poly, (ent as { xdata?: unknown }).xdata);
      return [poly];
    }

    case 'POLYLINE2D':
    case 'POLYLINE3D': {
      const e = ent as DwgPolyline2dEntity;
      if (!e.vertices || e.vertices.length < 2) return [];
      const is2d = ent.type === 'POLYLINE2D';
      const filteredVerts = (e.vertices as any[]).filter((v) => {
        const vf = Number(v?.flag ?? 0);
        return (vf & 16) === 0 && !((vf & 128) !== 0 && (vf & 64) === 0);
      });
      if (filteredVerts.length < 2) return [];
      const closed2d = ((e.flag ?? 0) & 1) === 1;
      const widths = normalizePolylineWidths(filteredVerts.map((v: any) => ({
        x: is2d ? ocsX(v.x ?? 0) : (v.x ?? 0),
        y: v.y ?? 0,
        ...(v.bulge && Math.abs(v.bulge) > 1e-7 ? { bulge: is2d && flipOcsX ? -v.bulge : v.bulge } : {}),
        startWidth: dwgVertexWidth(v.startWidth) ?? dwgVertexWidth(e.startWidth) ?? 0,
        endWidth: dwgVertexWidth(v.endWidth) ?? dwgVertexWidth(e.endWidth) ?? 0,
      })), closed2d, undefined);
      const vertices: PolylineVertex[] = widths.vertices;
      const resolvedWidth = widths.width;
      return [
        {
          ...base,
          type: 'polyline',
          vertices,
          closed: closed2d,
          width: resolvedWidth && resolvedWidth > 0 ? resolvedWidth : undefined,
        },
      ];
    }

    case 'CIRCLE': {
      const e = ent as DwgCircleEntity;
      if (!e.center || !e.radius || e.radius <= 0) return [];
      return [
        {
          ...base,
          type: 'circle',
          center: { x: ocsX(e.center.x), y: e.center.y },
          radius: e.radius,
        },
      ];
    }

    case 'ARC': {
      const e = ent as DwgArcEntity;
      if (!e.center || !e.radius || e.radius <= 0) return [];
      const rawStart = e.startAngle ?? 0;
      const rawEnd = e.endAngle ?? Math.PI * 0.5;
      return [
        {
          ...base,
          type: 'arc',
          center: { x: ocsX(e.center.x), y: e.center.y },
          radius: e.radius,
          startAngle: flipOcsX ? normalizeAngle(Math.PI - rawEnd) : rawStart,
          endAngle: flipOcsX ? normalizeAngle(Math.PI - rawStart) : rawEnd,
          clockwise: false,
        },
      ];
    }

    case 'ELLIPSE': {
      const e = ent as DwgEllipseEntity;
      if (!e.center || !e.majorAxisEndPoint) return [];
      const rx = Math.hypot(e.majorAxisEndPoint.x, e.majorAxisEndPoint.y);
      if (rx <= 1e-6) return [];
      const ry = Math.max(1e-6, rx * (e.axisRatio || 0.5));
      const rotation = Math.atan2(e.majorAxisEndPoint.y, e.majorAxisEndPoint.x);
      const s = e.startAngle ?? 0;
      const en = e.endAngle ?? Math.PI * 2;
      const isFull = Math.abs(en - s) >= Math.PI * 2 - 1e-4;
      return [
        {
          ...base,
          type: 'ellipse',
          center: { x: e.center.x, y: e.center.y },
          rx,
          ry,
          rotation,
          ...(isFull
            ? {}
            : flipOcsX
              ? { startAngle: normalizeAngle(-en), endAngle: normalizeAngle(-s) }
              : { startAngle: s, endAngle: en }),
        },
      ];
    }

    case 'SPLINE': {
      const e = ent as DwgSplineEntity as any;
      const degree = Math.max(1, Math.round(e.degree || 3));
      const closed = ((e.flag ?? 0) & 1) === 1;
      if (e.controlPoints && e.controlPoints.length >= 2) {
        const rawCtrlPts: Point2D[] = e.controlPoints.map((p: any) => ({ x: p.x, y: p.y }));
        const rawKnots = Array.isArray(e.knots) ? (e.knots as number[]) : undefined;
        const rawValidKnots = rawKnots && rawKnots.length >= rawCtrlPts.length + degree + 1 ? rawKnots : undefined;
        const handleKey = String(e.handle ?? '').toUpperCase();
        const dynWeights = handleKey ? splineWeightsMap?.get(handleKey) : undefined;
        const rawWeights: number[] =
          Array.isArray(e.weights) && e.weights.length === rawCtrlPts.length
            ? e.weights
            : dynWeights && dynWeights.length === rawCtrlPts.length
              ? dynWeights
              : e.controlPoints.map((p: any) => {
                  const w = Number(p?.w ?? p?.weight);
                  return Number.isFinite(w) && w > 1e-12 ? w : 1;
                });
        const rawValidWeights =
          rawWeights.length === rawCtrlPts.length && rawWeights.some((w) => Math.abs(w - 1) > 1e-9)
            ? rawWeights
            : undefined;
        const unwrapped = unwrapPeriodicSpline(rawCtrlPts, degree, closed, rawValidKnots, rawValidWeights);
        return [
          {
            ...base,
            type: 'spline',
            points: unwrapped.points,
            closed,
            mode: 'cv',
            degree,
            ...(unwrapped.knots ? { knots: unwrapped.knots } : {}),
            ...(unwrapped.weights ? { weights: unwrapped.weights } : {}),
          },
        ];
      }
      if (e.fitPoints && e.fitPoints.length >= 2) {
        return [
          {
            ...base,
            type: 'spline',
            points: e.fitPoints.map((p: any) => ({ x: p.x, y: p.y })),
            closed,
            mode: 'fit',
            degree,
          },
        ];
      }
      return [];
    }

    case 'POINT': {
      const e = ent as DwgPointEntity;
      if (!e.position) return [];
      return [{ ...base, type: 'point', position: { x: e.position.x, y: e.position.y } }];
    }

    case 'XLINE': {
      const e = ent as DwgXlineEntity;
      if (!e.firstPoint || !e.unitDirection) return [];
      return [
        {
          ...base,
          type: 'xline',
          origin: { x: e.firstPoint.x, y: e.firstPoint.y },
          dir: unitDir({ x: 0, y: 0 }, { x: e.unitDirection.x, y: e.unitDirection.y }),
        },
      ];
    }

    case 'RAY': {
      const e = ent as DwgRayEntity;
      if (!e.firstPoint || !e.unitDirection) return [];
      return [
        {
          ...base,
          type: 'ray',
          origin: { x: e.firstPoint.x, y: e.firstPoint.y },
          dir: unitDir({ x: 0, y: 0 }, { x: e.unitDirection.x, y: e.unitDirection.y }),
        },
      ];
    }

    case 'TEXT':
    case 'ATTRIB':
    case 'ATTDEF': {
      const e = ent as DwgTextEntity as any;
      // LibreDWG nests DwgTextBase geometry (`startPoint`, `endPoint`, `textHeight`, `rotation`, `halign`, `valign`)
      // inside `e.text` on ATTRIB and ATTDEF entities!
      const tObj = e.text && typeof e.text === 'object' ? e.text : e;
      const handleKey = String(e.handle ?? '').toUpperCase();
      // Prefer raw undecoded C string from wasmInstance (`rawTextMap`) so libredwg-web's pre-decoding
      // never double-decodes literal `\U+0025%c` / `\U+005CU+00D8` escapes!
      // Outside a block definition ATTDEF displays its tag. Inside a named
      // block the definition import below reads the default value separately.
      const fieldTag = ent.type === 'ATTDEF' ? decodeDxfSymbolName(String(e.tag ?? '').trim()) : '';
      const rawText =
        (handleKey ? rawTextMap?.get(handleKey) : undefined) ??
        (typeof e.text === 'string'
          ? e.text
          : typeof tObj.text === 'string'
            ? tObj.text
            : '');
      if (!fieldTag && !rawText) return [];
      const hAlign = Number(tObj.halign ?? e.halign ?? 0);
      const vAlign = Number(tObj.valign ?? e.valign ?? 0);
      const isAlignedOrFit = hAlign === 3 || hAlign === 5;
      const align = hAlign === 1 || hAlign === 4 ? 'center' : hAlign === 2 ? 'right' : 'left';
      const endPt = tObj.endPoint ?? e.endPoint;
      const startPt = tObj.startPoint ?? e.startPoint;
      const hasAlignPt = !isAlignedOrFit && (hAlign !== 0 || vAlign !== 0) && Boolean(endPt);
      const pStart = { x: ocsX(startPt?.x ?? 0), y: startPt?.y ?? 0 };
      const pEnd = endPt ? { x: ocsX(endPt.x), y: endPt.y } : pStart;
      const rawH = Number(tObj.textHeight ?? e.textHeight);
      let height = Math.max(1e-4, Number.isFinite(rawH) && rawH > 0 ? rawH : 10);
      const baseWf = Number(tObj.xScale ?? e.xScale ?? 1);
      let widthFactor = Number.isFinite(baseWf) && baseWf > 0 ? baseWf : 1;
      const rawObl = Number(tObj.obliqueAngle ?? e.obliqueAngle ?? 0);
      const obliqueDeg = Number.isFinite(rawObl) ? rawObl * (180 / Math.PI) : 0;
      const rawRot = Number(tObj.rotation ?? e.rotation ?? 0) || 0;
      let rotation = flipOcsX ? normalizeAngle(-rawRot) : rawRot;
      const styleName = decodeDxfSymbolName(String(tObj.styleName ?? e.styleName ?? '').trim()) || undefined;
      const decodedText = fieldTag || decodeAutoCadText(rawText);
      if (isAlignedOrFit && endPt) {
        const span = dist(pStart, pEnd);
        if (span > 1e-6) {
          rotation = angleBetweenPoints(pStart, pEnd);
          const natW = Math.max(height * TEXT_CHAR_WIDTH, estimateTextWidth(decodedText, height)) * widthFactor;
          if (natW > 1e-6) {
            if (hAlign === 3) {
              height = Math.max(1e-4, height * (span / natW));
            } else {
              widthFactor = Math.max(1e-9, widthFactor * (span / natW));
            }
          }
        }
      }
      const anchor = hasAlignPt ? pEnd : pStart;
      const vShift = hAlign === 4 || vAlign === 2 ? -0.5 * height : vAlign === 3 ? -height : 0;
      const position: Point2D =
        vShift !== 0
          ? {
              x: anchor.x - Math.sin(rotation) * vShift,
              y: anchor.y + Math.cos(rotation) * vShift,
            }
          : anchor;
      const textEnt: CadEntity = {
        ...base,
        type: 'text',
        position,
        text: decodedText,
        height,
        rotation,
        align,
        ...(styleName ? { styleName } : {}),
        ...(styleName || isAlignedOrFit || Math.abs(widthFactor - 1) > 1e-9 ? { widthFactor } : {}),
        ...(styleName || Math.abs(obliqueDeg) > 1e-4 ? { obliqueDeg } : {}),
      };
      if (fieldTag) {
        // A free field keeps its question, default and flags, so BLOCK can make it a field (insert-feltvaerdier-01).
        const flags = Number(e.flags ?? 0) || 0;
        (textEnt as TextEntity).attDef = {
          tag: fieldTag,
          prompt: decodeAutoCadText(String(e.prompt ?? '')) || fieldTag,
          defaultValue: decodeAutoCadText(rawText),
          ...(flags & 1 ? { invisible: true } : {}),
          ...(flags & 2 ? { constant: true } : {}),
          ...(flags & ~3 & 0xff ? { otherFlags: flags & ~3 & 0xff } : {}),
        };
      }
      if (ent.type === 'TEXT') noteDwgWireXdata(textEnt, e.xdata);
      return [textEnt];
    }

    case 'MTEXT': {
      const e = ent as DwgMTextEntity;
      const cleaned = cleanMTextContent(e.text);
      if (!cleaned) return [];
      let rot = e.rotation !== undefined && Number.isFinite(e.rotation) ? e.rotation : 0;
      if (Math.abs(rot) < 1e-6 && e.direction && Math.hypot(e.direction.x, e.direction.y) > 1e-6) {
        rot = Math.atan2(e.direction.y, e.direction.x);
      }
      const mHeight = Math.max(1e-4, e.textHeight && e.textHeight > 0 ? e.textHeight : 10);
      const rawW = e.rectWidth && e.rectWidth > 0 ? e.rectWidth : 0;
      // The AutoCAD line spacing factor (missing = 1.0 = single spacing).
      const lineSpacing = dxfFactorToLineSpacing(e.lineSpacing);
      const styleName = decodeDxfSymbolName(String((e as any).styleName ?? '').trim()) || undefined;
      const rawPos = { x: e.insertionPoint?.x ?? 0, y: e.insertionPoint?.y ?? 0 };
      const pos = adjustMTextAnchorToTopLeft(
        rawPos,
        Number(e.attachmentPoint ?? 1),
        cleaned,
        mHeight,
        rawW,
        lineSpacing,
        rot,
      );
      return [
        {
          ...base,
          type: 'mtext',
          position: pos,
          text: cleaned,
          height: mHeight,
          width: rawW > 0 ? rawW : Math.max(mHeight * 12, 1e-3),
          rotation: rot,
          lineSpacing,
          ...(styleName ? { styleName } : {}),
        },
      ];
    }

    case 'INSERT': {
      const e = ent as DwgInsertEntity;
      if (!e.name || !e.insertionPoint) return [];
      const blockName = decodeDxfSymbolName(e.name);
      if (!blockName || RESERVED_DWG_KEYS.has(blockName)) return [];
      const rawCols = Math.max(1, Math.trunc(Number(e.columnCount) || 1));
      const rawRows = Math.max(1, Math.trunc(Number(e.rowCount) || 1));
      if (rawCols > 1 || rawRows > 1) {
        const needed = rawCols * rawRows;
        const remaining = budget ? budget.minsertRemaining : MAX_DWG_MINSERT_INSTANCES;
        if (!Number.isSafeInteger(needed) || needed > remaining) {
          throw new Error(
            `DWG import aborted: MINSERT expansion (${rawCols}x${rawRows}) exceeds document safety budget (${MAX_DWG_MINSERT_INSTANCES} instances).`,
          );
        }
        if (budget) budget.minsertRemaining -= needed;
      }
      const cols = rawCols;
      const rows = rawRows;
      const out: CadEntity[] = [];
      const rawRot = e.rotation ?? 0;
      const rot = flipOcsX ? normalizeAngle(-rawRot) : rawRot;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const basePos = { x: ocsX(e.insertionPoint.x), y: e.insertionPoint.y };
      const sx = e.xScale || 1;
      const sy = e.yScale || 1;
      let attrs: Record<string, string> | undefined;
      let attrTags: Record<string, string> | undefined;
      let attrOverrides:
        | Record<
            string,
            {
              position?: Point2D;
              height?: number;
              rotation?: number;
              align?: 'left' | 'center' | 'right';
              invisible?: boolean;
              styleName?: string;
              widthFactor?: number;
              obliqueDeg?: number;
              layer?: string;
              color?: EntityColor;
            }
          >
        | undefined;
      if (e.attribs && e.attribs.length > 0) {
        attrs = {};
        const ovs: NonNullable<typeof attrOverrides> = {};
        for (const a of e.attribs as any[]) {
          const aHandle = String(a?.handle ?? '').toUpperCase();
          const txtObj = a?.text && typeof a.text === 'object' ? a.text : a;
          const rawVal = a?.text as unknown;
          const val =
            (aHandle ? rawTextMap?.get(aHandle) : undefined) ??
            (typeof rawVal === 'string'
              ? rawVal
              : typeof rawVal === 'object' && rawVal !== null && 'text' in rawVal
                ? String((rawVal as { text?: string }).text ?? '')
                : '');
          const tag = decodeDxfSymbolName(a?.tag || 'ATTR') || 'ATTR';
          if (tag === '__proto__' || tag === 'constructor' || tag === 'prototype') continue;
          // A second ATTRIB with the same tag is kept under its own key (attributeKey) and written back as `TAG`.
          let key = attributeKey(tag, 1);
          for (let n = 2; Object.prototype.hasOwnProperty.call(attrs, key); n++) key = attributeKey(tag, n);
          if (key !== tag) (attrTags ??= {})[key] = tag;
          attrs[key] = decodeAutoCadText(val);
          const ov: NonNullable<typeof attrOverrides>[string] = {};
          const aFlags = Number(a?.flags ?? 0);
          if ((aFlags & 1) !== 0) ov.invisible = true;
          const aFlipOcs = Number(txtObj?.extrusionDirection?.z ?? a?.extrusionDirection?.z ?? 1) < -0.5;
          const aOcsX = (x: number) => (aFlipOcs ? -x : x);
          const aHAlign = Number(txtObj?.halign ?? a?.halign ?? 0);
          const aVAlign = Number(txtObj?.valign ?? a?.valign ?? 0);
          const aAlign: 'left' | 'center' | 'right' =
            aHAlign === 1 || aHAlign === 4 ? 'center' : aHAlign === 2 ? 'right' : 'left';
          const aIsAlignedOrFit = aHAlign === 3 || aHAlign === 5;
          const aEndPt = txtObj?.endPoint ?? a?.endPoint ?? a?.alignmentPoint;
          const aStartPt = txtObj?.startPoint ?? a?.startPoint;
          const aUseEnd = !aIsAlignedOrFit && (aHAlign !== 0 || aVAlign !== 0) && Boolean(aEndPt);
          const aAnchor = aUseEnd ? aEndPt : aStartPt;
          const aRawH = Number(txtObj?.textHeight ?? a?.textHeight);
          const aEffH = Number.isFinite(aRawH) && aRawH > 0 ? aRawH : undefined;
          const aRawRot = Number(txtObj?.rotation ?? a?.rotation);
          const aEffRot = Number.isFinite(aRawRot)
            ? aFlipOcs
              ? normalizeAngle(-aRawRot)
              : aRawRot
            : undefined;
          if (aAnchor && Number.isFinite(Number(aAnchor.x)) && Number.isFinite(Number(aAnchor.y))) {
            const ax = aOcsX(Number(aAnchor.x));
            const ay = Number(aAnchor.y);
            const hForShift = aEffH ?? 10;
            const rForShift = aEffRot ?? 0;
            const vShift = aHAlign === 4 || aVAlign === 2 ? -0.5 * hForShift : aVAlign === 3 ? -hForShift : 0;
            ov.position =
              vShift !== 0
                ? { x: ax - Math.sin(rForShift) * vShift, y: ay + Math.cos(rForShift) * vShift }
                : { x: ax, y: ay };
          }
          if (aEffH !== undefined) ov.height = aEffH;
          if (aEffRot !== undefined) ov.rotation = aEffRot;
          if (aAlign !== 'left') ov.align = aAlign;
          const aWf = Number(txtObj?.xScale ?? a?.xScale);
          if (Number.isFinite(aWf) && aWf > 0 && Math.abs(aWf - 1) > 1e-9) ov.widthFactor = aWf;
          const aObl = Number(txtObj?.obliqueAngle ?? a?.obliqueAngle);
          if (Number.isFinite(aObl) && Math.abs(aObl) > 1e-6) ov.obliqueDeg = aObl * (180 / Math.PI);
          const aStyle = decodeDxfSymbolName(String(txtObj?.styleName ?? a?.styleName ?? '').trim()) || undefined;
          if (aStyle) ov.styleName = aStyle;
          // The ATTRIB's own layer and color, as the DXF import keeps them: an attribute without a field in the
          // block has nothing else to take them from.
          const aLayer = decodeDxfSymbolName(String(a?.layer ?? '').trim()) || undefined;
          if (aLayer) ov.layer = aLayer;
          const aColor = dwgEntityColor(a ?? {}).color;
          if (aColor !== 'BYLAYER') ov.color = aColor;
          if (Object.keys(ov).length > 0) ovs[key] = ov;
        }
        if (Object.keys(ovs).length > 0) attrOverrides = ovs;
      }
      const dynMeta = rows === 1 && cols === 1 ? parseDesk2dDynamicInsertXdata((e as { xdata?: unknown }).xdata) : undefined;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const lx = (flipOcsX ? -1 : 1) * c * (e.columnSpacing || 0);
          const ly = r * (e.rowSpacing || 0);
          out.push({
            ...base,
            id: createId(),
            type: 'insert',
            blockName,
            position: {
              x: basePos.x + lx * cosR - ly * sinR,
              y: basePos.y + lx * sinR + ly * cosR,
            },
            scaleX: flipOcsX ? -sx : sx,
            scaleY: sy,
            rotation: rot,
            attributes: attrs,
            ...(attrTags ? { attributeTags: attrTags } : {}),
            ...(exactAttributes ? { exactAttributes: true } : {}),
            ...(attrOverrides && rows === 1 && cols === 1 ? { attributeOverrides: attrOverrides } : {}),
          });
        }
      }
      if (dynMeta && out.length === 1) desk2dDynamicInsertMeta.set(out[0] as InsertEntity, dynMeta);
      const xrefMeta = rows === 1 && cols === 1 ? parseDesk2dXrefXdata((e as { xdata?: unknown }).xdata) : undefined;
      if (xrefMeta && out.length === 1) desk2dXrefMeta.set(out[0] as InsertEntity, xrefMeta);
      return out;
    }

    case 'SOLID':
    case 'TRACE':
    case '3DFACE': {
      const e = ent as DwgSolidEntity;
      if (!e.corner1 || !e.corner2 || !e.corner3) return [];
      const fx = ent.type === '3DFACE' ? (v: number) => v : ocsX;
      noteSolidFill(dwgReplaced, ent.type);
      const p1 = { x: fx(e.corner1.x), y: e.corner1.y };
      const p2 = { x: fx(e.corner2.x), y: e.corner2.y };
      const p3 = { x: fx(e.corner3.x), y: e.corner3.y };
      const p4 = e.corner4 ? { x: fx(e.corner4.x), y: e.corner4.y } : p3;
      // SOLID/TRACE store corners in Z-order (1,2,4,3); 3DFACE stores corners cyclically (1,2,3,4)!
      const loop: Point2D[] =
        dist(p3, p4) <= 1e-7
          ? [p1, p2, p3]
          : ent.type === '3DFACE'
            ? [p1, p2, p3, p4]
            : [p1, p2, p4, p3];
      return [
        {
          ...base,
          type: 'hatch',
          loops: [loop],
          pattern: 'SOLID',
          scale: 1,
          angle: 0,
          solidOpacity: 1,
        },
      ];
    }

    case 'HATCH': {
      const e = ent as DwgHatchEntity;
      const loops: Point2D[][] = [];
      // Exact area per loop from its bulges and arc/ellipse edges (area-polylinjebuer-01).
      const exactTags: (ExactLoopArea | null)[] = [];
      for (const path of e.boundaryPaths ?? []) {
        const pts: Point2D[] = [];
        const exact = exactLoopBuilder();
        if ('vertices' in path && Array.isArray(path.vertices)) {
          const n = path.vertices.length;
          const isClosed = (path as any).isClosed !== false && (path as any).isClosed !== 0;
          const segCount = isClosed ? n : n - 1;
          for (let i = 0; i < segCount; i++) {
            const v1 = path.vertices[i];
            const v2 = path.vertices[(i + 1) % n];
            if (v1.bulge && Math.abs(v1.bulge) > 1e-6) {
              const arc = bulgeToArc(v1, v2, v1.bulge);
              if (arc) {
                const ap = sampleArc(arc, undefined, 64);
                pushUniqueLoopPts(pts, ap);
                exact.bulge(v1, v2, v1.bulge, ap);
                continue;
              }
            }
            pushUniqueLoopPts(pts, [v1, v2]);
          }
        } else if ('edges' in path && Array.isArray(path.edges)) {
          for (const edge of path.edges as any[]) {
            if (edge.type === 1 || (edge.start && edge.end && edge.center === undefined)) {
              pushUniqueLoopPts(pts, [
                { x: edge.start.x, y: edge.start.y },
                { x: edge.end.x, y: edge.end.y },
              ]);
            } else if (edge.type === 2 || (edge.center && edge.radius !== undefined)) {
              const center = { x: edge.center.x, y: edge.center.y };
              const radius = Number(edge.radius) || 0;
              if (radius <= 1e-9) continue;
              const startRad = Number(edge.startAngle ?? 0);
              const endRad = Number(edge.endAngle ?? Math.PI * 2);
              const isCCW = edge.isCCW !== 0 && edge.isCCW !== false;
              if (Math.abs(endRad - startRad) >= Math.PI * 2 - 1e-4) {
                const circ: Point2D[] = [];
                for (let s = 0; s < 96; s++) {
                  const a = (s / 96) * Math.PI * 2;
                  circ.push({ x: center.x + radius * Math.cos(a), y: center.y + radius * Math.sin(a) });
                }
                pushUniqueLoopPts(pts, circ);
                exact.circle(center, radius, circ);
              } else if (isCCW) {
                const ap = sampleArc(
                  {
                    center,
                    radius,
                    startAngle: normalizeAngle(startRad),
                    endAngle: normalizeAngle(endRad),
                    clockwise: false,
                  },
                  undefined,
                  32,
                );
                pushUniqueLoopPts(pts, ap);
                exact.arc(center, radius, ap);
              } else {
                // CW circular arc edge: handle both AutoCAD mirrored CW angles (2*PI - rad) and standard math CW angles
                const acadStart = normalizeAngle(Math.PI * 2 - startRad);
                const acadEnd = normalizeAngle(Math.PI * 2 - endRad);
                const stdStart = normalizeAngle(startRad);
                const stdEnd = normalizeAngle(endRad);
                let chosenStart = acadStart;
                let chosenEnd = acadEnd;
                if (pts.length > 0) {
                  const prev = pts[pts.length - 1];
                  const pAcad = { x: center.x + radius * Math.cos(acadStart), y: center.y + radius * Math.sin(acadStart) };
                  const pStd = { x: center.x + radius * Math.cos(stdStart), y: center.y + radius * Math.sin(stdStart) };
                  if (dist(prev, pStd) < dist(prev, pAcad)) {
                    chosenStart = stdStart;
                    chosenEnd = stdEnd;
                  }
                }
                const ap = sampleArc(
                  {
                    center,
                    radius,
                    startAngle: chosenStart,
                    endAngle: chosenEnd,
                    clockwise: true,
                  },
                  undefined,
                  32,
                );
                pushUniqueLoopPts(pts, ap);
                exact.arc(center, radius, ap);
              }
            } else if (edge.type === 3 || (edge.center && edge.end && edge.lengthOfMinorAxis !== undefined)) {
              const center = { x: edge.center.x, y: edge.center.y };
              const mx = Number(edge.end.x) || 0;
              const my = Number(edge.end.y) || 0;
              const rx = Math.hypot(mx, my);
              if (rx <= 1e-9) continue;
              const ry = rx * Math.max(1e-4, Number(edge.lengthOfMinorAxis) || 0.5);
              const rotation = Math.atan2(my, mx);
              const startRad = Number(edge.startAngle ?? 0);
              const endRad = Number(edge.endAngle ?? Math.PI * 2);
              const isCCW = edge.isCCW !== 0 && edge.isCCW !== false;
              if (Math.abs(endRad - startRad) >= Math.PI * 2 - 1e-4) {
                const full = sampleEllipse({ center, rx, ry, rotation }, 64);
                pushUniqueLoopPts(pts, full);
                exact.ellipse(center, rx, ry, rotation, full);
              } else {
                const sRad = normalizeAngle(isCCW ? startRad : Math.PI * 2 - startRad);
                const eRad = normalizeAngle(isCCW ? endRad : Math.PI * 2 - endRad);
                const sampled = isCCW
                  ? sampleEllipticalArc({ center, rx, ry, rotation, startAngle: sRad, endAngle: eRad }, 48)
                  : sampleEllipticalArc({ center, rx, ry, rotation, startAngle: eRad, endAngle: sRad }, 48).reverse();
                pushUniqueLoopPts(pts, sampled);
                exact.ellipse(center, rx, ry, rotation, sampled);
              }
            } else if (edge.type === 4 || (edge.controlPoints && edge.controlPoints.length >= 2)) {
              const degree = Math.max(1, Math.round(Number(edge.degree) || 3));
              const periodic = Boolean(edge.isPeriodic);
              const fitPts: Point2D[] = Array.isArray(edge.fitDatum)
                ? edge.fitDatum.map((p: any) => ({ x: Number(p.x) || 0, y: Number(p.y) || 0 }))
                : [];
              const ctrlPts: Point2D[] = Array.isArray(edge.controlPoints)
                ? edge.controlPoints.map((cp: any) => ({ x: Number(cp.x) || 0, y: Number(cp.y) || 0 }))
                : [];
              const knots: number[] | undefined = Array.isArray(edge.knots) ? edge.knots : undefined;
              const weights: number[] | undefined = Array.isArray(edge.controlPoints)
                ? edge.controlPoints.map((cp: any) => {
                    const w = Number(cp?.w ?? cp?.weight);
                    return Number.isFinite(w) && w > 1e-12 ? w : 1;
                  })
                : undefined;
              if (ctrlPts.length >= 2) {
                pushUniqueLoopPts(pts, sampleNurbsCurve(ctrlPts, degree, knots, weights, periodic, 48));
              } else if (fitPts.length >= 2) {
                pushUniqueLoopPts(pts, sampleSpline(fitPts, periodic, 16));
              }
            }
          }
        }
        if (pts.length > 2 && dist(pts[0], pts[pts.length - 1]) <= 1e-6) {
          pts.pop();
        }
        if (pts.length >= 3) {
          // Tag before the mirror: an affine map keeps the tag valid.
          exactTags.push(exact.tag(pts));
          loops.push(flipOcsX ? pts.map((pt) => ({ x: -pt.x, y: pt.y })) : pts);
        }
      }
      if (loops.length === 0) return [];
      const exactLoops = compactExactLoops(exactTags);
      const patUpper = (e.patternName || '').toUpperCase() as HatchPatternName;
      const pattern: HatchPatternName =
        e.solidFill === 1
          ? 'SOLID'
          : KNOWN_HATCH_PATTERNS.has(patUpper)
            ? patUpper
            : 'ANSI31';
      const scale = Math.max(1e-4, e.patternScale && e.patternScale > 0 ? e.patternScale : 1);
      const angle = (e.patternAngle || 0) * 180 / Math.PI;
      const custom = patterns && pattern !== 'SOLID' && !KNOWN_HATCH_PATTERNS.has(patUpper) && e.patternType === 2
        ? readCustomPattern(patterns, patUpper, angle, scale, (e.definitionLines ?? []).map(line => ({
            radians: line.angle, x: line.base.x, y: line.base.y, dx: line.offset.x, dy: line.offset.y, dash: line.dashLengths ?? [],
          }))) : undefined;
      if (!custom) noteHatchPattern(dwgReplaced, e.patternName, pattern);
      return [
        {
          ...base,
          type: 'hatch',
          loops,
          ...(e.hatchStyle === 1 ? { islandMode: 'outer' as const } : e.hatchStyle === 2 ? { islandMode: 'ignore' as const } : {}),
          pattern,
          ...(pattern === 'SOLID' ? { solidOpacity: 1 } : {}),
          ...(custom ? { customPatternName: custom } : {}),
          scale, angle,
          ...(exactLoops ? { exactLoops } : {}),
        },
      ];
    }

    case 'DIMENSION': {
      const e = ent as DwgDimensionEntity as any;
      const rawType = e.dimensionType ?? 0;
      const dimKind = rawType & 0x0f;
      const textOverride =
        e.text && e.text.trim() && e.text.trim() !== '<>' ? cleanMTextContent(e.text) : undefined;
      const styleName =
        typeof e.styleName === 'string' && e.styleName.trim()
          ? decodeDxfSymbolName(e.styleName.trim())
          : undefined;
      // The arc a Desk2D radius or diameter measured (DESK2D ARC_EXT), for its extension arc (maal-hjaelpebue-01).
      const desk2dStrings = dimKind === 3 || dimKind === 4 ? desk2dXdataStrings(e.xdata) : undefined;
      const arcExtent = desk2dStrings?.[0]?.trim().toUpperCase() === ARC_EXTENT_XDATA_TAG
        ? parseArcExtentXdata(desk2dStrings.slice(1)) : undefined;
      const dimExtra = {
        ...(styleName ? { styleName } : {}),
        ...parseDwgXdataDimensionDstyle(e.xdata),
        ...(arcExtent ? { arcExtent } : {}),
      };
      const textPos = e.textPoint
        ? { x: e.textPoint.x, y: e.textPoint.y }
        : { x: e.definitionPoint?.x ?? 0, y: e.definitionPoint?.y ?? 0 };
      // A value the user moved (flag 128): the text point is its place (maal-tekst-udenfor-01).
      const moved = (rawType & 128) !== 0 && e.textPoint ? { userTextPos: { x: e.textPoint.x, y: e.textPoint.y } } : {};

      if (dimKind === 3) {
        // Diameter (kind 3): definitionPoint (10) & firstArcPoint/centerPoint (15) are opposite rim points!
        const ptA = { x: e.definitionPoint?.x ?? 0, y: e.definitionPoint?.y ?? 0 };
        const rimSrc = e.firstArcPoint ?? e.centerPoint ?? e.definitionPoint;
        const ptB = { x: rimSrc?.x ?? ptA.x, y: rimSrc?.y ?? ptA.y };
        return [
          {
            ...base,
            ...dimExtra,
            type: 'dimension',
            dimType: 'diameter',
            p1: midpoint(ptA, ptB),
            p2: ptB,
            textPos,
            textOverride,
          },
        ];
      }
      if (dimKind === 4) {
        // Radius (kind 4): definitionPoint (10) = center, firstArcPoint/centerPoint (15) = rim point!
        const center = { x: e.definitionPoint?.x ?? 0, y: e.definitionPoint?.y ?? 0 };
        const rimSrc = e.firstArcPoint ?? e.centerPoint ?? e.definitionPoint;
        const rim = { x: rimSrc?.x ?? center.x, y: rimSrc?.y ?? center.y };
        return [
          {
            ...base,
            ...dimExtra,
            type: 'dimension',
            dimType: 'radius',
            p1: center,
            p2: rim,
            textPos,
            textOverride,
          },
        ];
      }
      if (dimKind === 2) {
        // 2-line Angular (kind 2): LibreDWG convertEx drops xline1end_pt, so recover exact 4 line endpoints from dynapi!
        const handleKey = String(e.handle ?? '').toUpperCase();
        const raw2ln = ang2lnMap?.get(handleKey);
        if (raw2ln) {
          const solved = solve2LineAngularGeometry(raw2ln, textPos);
          return [
            {
              ...base,
              ...dimExtra,
              type: 'dimension',
              dimType: 'angular',
              p1: solved.vertex,
              p2: solved.p2,
              p3: solved.p3,
              textPos: solved.arcPt,
              ...moved,
              textOverride,
            },
          ];
        }
        return [
          {
            ...base,
            ...dimExtra,
            type: 'dimension',
            dimType: 'angular',
            p1: { x: e.centerPoint?.x ?? e.firstArcPoint?.x ?? e.definitionPoint?.x ?? 0, y: e.centerPoint?.y ?? e.firstArcPoint?.y ?? e.definitionPoint?.y ?? 0 },
            p2: { x: e.subDefinitionPoint1?.x ?? 0, y: e.subDefinitionPoint1?.y ?? 0 },
            p3: { x: e.subDefinitionPoint2?.x ?? 0, y: e.subDefinitionPoint2?.y ?? 0 },
            textPos: e.arcPoint ? { x: e.arcPoint.x, y: e.arcPoint.y } : e.definitionPoint ? { x: e.definitionPoint.x, y: e.definitionPoint.y } : textPos,
            ...moved,
            textOverride,
          },
        ];
      }
      if (dimKind === 5) {
        // 3-point Angular (kind 5): definitionPoint (10/20) is the arc location point (arcPoint from convertEx is unused xline2end_pt=0,0)!
        return [
          {
            ...base,
            ...dimExtra,
            type: 'dimension',
            dimType: 'angular',
            p1: { x: e.centerPoint?.x ?? e.firstArcPoint?.x ?? 0, y: e.centerPoint?.y ?? e.firstArcPoint?.y ?? 0 },
            p2: { x: e.subDefinitionPoint1?.x ?? 0, y: e.subDefinitionPoint1?.y ?? 0 },
            p3: { x: e.subDefinitionPoint2?.x ?? 0, y: e.subDefinitionPoint2?.y ?? 0 },
            textPos: e.definitionPoint ? { x: e.definitionPoint.x, y: e.definitionPoint.y } : textPos,
            ...moved,
            textOverride,
          },
        ];
      }
      if (dimKind === 6) {
        const feat = { x: e.subDefinitionPoint1?.x ?? 0, y: e.subDefinitionPoint1?.y ?? 0 };
        const handleKey = String(e.handle ?? '').toUpperCase();
        // def_pt = origin (the UCS origin when the dimension was made); horiz_dir = minus the UCS X axis angle.
        const horizDir = dimCtx?.ordinateHorizDir?.get(handleKey) ?? 0;
        const isXType = ordinateIsX(e, feat, dimCtx?.ordinateAxis?.get(handleKey), horizDir);
        const leaderEnd = e.subDefinitionPoint2 ? { x: e.subDefinitionPoint2.x, y: e.subDefinitionPoint2.y } : textPos;
        const origin = { x: Number(e.definitionPoint?.x) || 0, y: Number(e.definitionPoint?.y) || 0 };
        const axisRot = normalizeAngle(-horizDir);
        const keepDesk2dPrefix = desk2dXdataStrings(e.xdata)?.includes('ORD_PREFIX') ?? false;
        return [
          {
            ...base,
            ...dimExtra,
            type: 'dimension',
            dimType: 'ordinate',
            p1: feat,
            p2: leaderEnd,
            textPos: leaderEnd,
            ordinateAxis: isXType ? 'x' : 'y',
            ...(origin.x !== 0 || origin.y !== 0 ? { ordinateOrigin: origin } : {}),
            ...(axisRot > 1e-12 && Math.PI * 2 - axisRot > 1e-12 ? { ordinateRotation: axisRot } : {}),
            ...(!keepDesk2dPrefix ? { ordinatePlain: true } : {}),
            textOverride,
          },
        ];
      }
      const rotRaw = Number(e.rotationAngle ?? 0);
      const rotRad = Math.abs(rotRaw) > Math.PI * 2 + 0.01 ? rotRaw * DEG2RAD : rotRaw;
      const rotDeg = ((rotRad * 180) / Math.PI % 180 + 180) % 180;
      let linearDir: 'auto' | 'horizontal' | 'vertical' = 'auto';
      let rotation: number | undefined;
      if (dimKind === 0) {
        if (Math.abs(rotDeg - 90) < 1e-3) {
          linearDir = 'vertical';
          rotation = Math.PI * 0.5;
        } else if (Math.abs(rotDeg) < 1e-3 || Math.abs(rotDeg - 180) < 1e-3) {
          linearDir = 'horizontal';
          rotation = 0;
        } else {
          rotation = normalizeAngle(rotRad);
        }
      }
      return [
        {
          ...base,
          ...dimExtra,
          type: 'dimension',
          dimType: dimKind === 1 ? 'aligned' : 'linear',
          ...(Number.isFinite(e.obliqueAngle) && e.obliqueAngle ? { extensionAngle: e.obliqueAngle } : {}),
          p1: { x: e.subDefinitionPoint1?.x ?? 0, y: e.subDefinitionPoint1?.y ?? 0 },
          p2: { x: e.subDefinitionPoint2?.x ?? 0, y: e.subDefinitionPoint2?.y ?? 0 },
          textPos: e.definitionPoint ? { x: e.definitionPoint.x, y: e.definitionPoint.y } : textPos,
          ...moved,
          linearDir,
          ...(rotation !== undefined ? { rotation } : {}),
          textOverride,
        },
      ];
    }

    case 'LEADER': {
      const e = ent as DwgLeaderEntity;
      if (!e.vertices || e.vertices.length < 2) return [];
      return [
        {
          ...base,
          type: 'leader',
          points: e.vertices.map((p) => ({ x: p.x, y: p.y })),
          text: '',
          textHeight: e.textHeight && e.textHeight > 0 ? e.textHeight : 10,
        },
      ];
    }

    case 'MULTILEADER': {
      const e = ent as any;
      const branches: Point2D[][] = [];
      // Support both `@mlightcad/libredwg-web` `leaderSections` + `textContent` AND legacy `contextData.leaders`
      const sections: any[] = Array.isArray(e.leaderSections)
        ? e.leaderSections
        : Array.isArray(e.contextData?.leaderSections)
          ? e.contextData.leaderSections
          : Array.isArray(e.contextData?.leaders)
            ? e.contextData.leaders
            : [];
      for (const sec of sections) {
        const lastPt = sec?.lastLeaderLinePoint;
        const lines: any[] = Array.isArray(sec?.leaderLines) ? sec.leaderLines : [];
        for (const ll of lines) {
          const pts: Point2D[] = [];
          if (Array.isArray(ll?.vertices)) {
            for (const v of ll.vertices) {
              if (v && Number.isFinite(Number(v.x)) && Number.isFinite(Number(v.y))) {
                pts.push({ x: ocsX(Number(v.x)), y: Number(v.y) });
              }
            }
          }
          if (lastPt && Number.isFinite(Number(lastPt.x)) && Number.isFinite(Number(lastPt.y))) {
            const lp = { x: ocsX(Number(lastPt.x)), y: Number(lastPt.y) };
            const prev = pts[pts.length - 1];
            if (!prev || dist(prev, lp) > 1e-6) pts.push(lp);
          }
          if (pts.length >= 2) branches.push(pts);
        }
      }
      if (branches.length === 0) return [];
      const rawTxtOrig =
        typeof e.textContent === 'string'
          ? e.textContent
          : typeof e.contextData?.textContents === 'string'
            ? e.contextData.textContents
            : typeof e.contextData?.textLabel === 'string'
              ? e.contextData.textLabel
              : '';
      const rawTxt = isPreR2007 ? repairGarbledUtf16Ascii(rawTxtOrig) : rawTxtOrig;
      const rawH = Number(e.textHeight ?? e.contextData?.textHeight);
      const textHeight = Number.isFinite(rawH) && rawH > 0 ? rawH : 10;
      const rawArr = Number(e.arrowheadSize);
      const rawStyleName =
        typeof e.textStyleName === 'string' && e.textStyleName.trim()
          ? e.textStyleName
          : typeof e.styleName === 'string' && e.styleName.trim()
            ? e.styleName
            : typeof e.contextData?.textStyle === 'string' && e.contextData.textStyle.trim()
              ? e.contextData.textStyle
              : '';
      const styleName = rawStyleName ? decodeDxfSymbolName(rawStyleName.trim()) : undefined;
      return [
        {
          ...base,
          type: 'leader',
          points: branches[0],
          ...(branches.length > 1 ? { extraLeaders: branches.slice(1) } : {}),
          text: cleanMTextContent(rawTxt),
          textHeight,
          ...(Number.isFinite(rawArr) && rawArr > 0 ? { arrowSize: rawArr } : {}),
          ...(styleName ? { styleName } : {}),
        },
      ];
    }

    case 'TOLERANCE': {
      const e = ent as any;
      const parsed = parseGdtControlFrameText(String(e.text ?? ''));
      const dstyleOv = parseDwgXdataDstyle(e.xdata);
      const rawStyleName = typeof e.styleName === 'string' && e.styleName.trim() ? e.styleName : e.dimStyleName;
      const sRef = typeof rawStyleName === 'string' ? decodeDxfSymbolName(rawStyleName.trim()) : '';
      const refDs = (sRef && dimCtx?.dimStyles && getTableRecord(dimCtx.dimStyles, sRef)) || dimCtx?.defaultDimStyle;
      let height = 3.5;
      if (dstyleOv.dimTxt !== undefined) {
        height = dstyleOv.dimTxt * (dstyleOv.dimScale ?? refDs?.scale ?? 1);
      } else if (refDs && refDs.textHeight > 0) {
        height = refDs.textHeight * (dstyleOv.dimScale ?? refDs.scale ?? 1);
      }
      const xDir = e.xAxisDirection ?? e.xDirection;
      const dx = Number(xDir?.x ?? 1);
      const dy = Number(xDir?.y ?? 0);
      const rot = Math.hypot(dx, dy) > 1e-6 ? Math.atan2(dy, ocsX(dx)) : 0;
      return [
        {
          ...base,
          type: 'tolerance',
          position: { x: ocsX(Number(e.insertionPoint?.x) || 0), y: Number(e.insertionPoint?.y) || 0 },
          height: Math.max(1e-4, height),
          ...(Math.abs(rot) > 1e-6 ? { rotation: rot } : {}),
          ...parsed,
          // Kept so a save writes the frame with the dimension style it came with (dwg-tolerance).
          ...(sRef && refDs && refDs !== dimCtx?.defaultDimStyle && sRef.toLowerCase() !== dimCtx?.defaultDimStyle?.name?.toLowerCase()
            ? { styleName: sRef } : {}),
        },
      ];
    }

    case 'ARC_DIMENSION': {
      const e = ent as any;
      const center = { x: ocsX(Number(e.centerPoint?.x ?? e.arcCenter?.x ?? 0)), y: Number(e.centerPoint?.y ?? e.arcCenter?.y ?? 0) };
      const p1 = { x: ocsX(Number(e.xline1Point?.x ?? e.subDefinitionPoint1?.x ?? 0)), y: Number(e.xline1Point?.y ?? e.subDefinitionPoint1?.y ?? 0) };
      const p2 = { x: ocsX(Number(e.xline2Point?.x ?? e.subDefinitionPoint2?.x ?? 0)), y: Number(e.xline2Point?.y ?? e.subDefinitionPoint2?.y ?? 0) };
      const tp = e.textPoint ?? e.definitionPoint ?? { x: (p1.x + p2.x) * 0.5, y: (p1.y + p2.y) * 0.5 };
      const rawOv = typeof e.text === 'string' ? e.text.trim() : '';
      const textOverride = rawOv && rawOv !== '<>' ? decodeAutoCadText(rawOv) : undefined;
      return [
        {
          ...base,
          type: 'dimension',
          dimType: 'arcLength',
          p1: center,
          p2: p1,
          p3: p2,
          textPos: { x: ocsX(Number(tp.x) || 0), y: Number(tp.y) || 0 },
          ...(textOverride ? { textOverride } : {}),
        },
      ];
    }

    case 'MLINE': {
      const e = ent as DwgMLineEntity;
      if (!e.vertices || e.vertices.length < 2) return [];
      return [
        {
          ...base,
          type: 'mline',
          points: e.vertices.map((v) => ({ x: v.vertex.x, y: v.vertex.y })),
          width: Math.max(1e-4, Math.abs(e.scale || 20)),
          justification: e.justification === 0 ? 'top' : e.justification === 2 ? 'bottom' : 'zero',
          closed: ((e.flags ?? 0) & 2) === 2,
          caps: ((e.flags ?? 0) & 12) === 0,
        },
      ];
    }

    case 'IMAGE': {
      // billede-i-dxf-01: a raster picture that links to its picture file (IMAGEDEF, resolved after the objects are
      // read). It opens as a placeholder until the picture file is given: never a cut line.
      const e = ent as unknown as { position?: Point2D; uPixel?: Point2D; vPixel?: Point2D; imageSize?: Point2D; imageDefHandle?: string;
        clipping?: number; flags?: number; fade?: number; countBoundaryPoints?: number; clippingBoundaryPath?: Array<{ x: number; y: number; z?: number }> };
      if (!e.position || !e.uPixel || !e.vPixel || !e.imageSize) return [];
      // LibreDWG reads the 2D clip vertices into 3D points: read the numbers back in pairs, and only when they fit.
      let clip: Point2D[] | undefined;
      const count = Number(e.countBoundaryPoints) || 0;
      if (e.clipping && count >= 2 && Array.isArray(e.clippingBoundaryPath)) {
        const nums = e.clippingBoundaryPath.flatMap((p) => [p.x, p.y, p.z ?? 0]).slice(0, count * 2);
        const pts = Array.from({ length: count }, (_, i) => ({ x: nums[i * 2], y: nums[i * 2 + 1] }));
        const fits = (v: number, max: number) => Number.isFinite(v) && v >= -1 && v <= max + 1;
        if (pts.every((p) => fits(p.x, e.imageSize!.x) && fits(p.y, e.imageSize!.y))) clip = pts;
      }
      const image = imageFromFileRecord({ position: e.position, u: e.uPixel, v: e.vPixel, pixels: { w: e.imageSize.x, h: e.imageSize.y },
        ...(clip ? { clip } : {}), file: '' });
      if (!image) return [];
      return [{ ...base, type: 'image', ...image, opacity: Math.max(0.05, Math.min(1, 1 - (Number(e.fade) || 0) / 100)),
        file: PENDING_IMAGE_DEF + String(e.imageDefHandle ?? '').trim().toUpperCase().replace(/^0+(?=[0-9A-F])/, '') } as CadEntity];
    }

    case 'WIPEOUT': {
      const e = ent as DwgWipeoutEntity;
      if (!e.clippingBoundaryPath || !e.position) return [];
      let boundary = e.clippingBoundaryPath;
      // Boundary type 1 (rectangular): 2 diagonal vertices -> expand to 4-corner rectangle!
      if (boundary.length === 2) {
        const [a, b] = boundary;
        boundary = [
          { x: a.x, y: a.y },
          { x: b.x, y: a.y },
          { x: b.x, y: b.y },
          { x: a.x, y: b.y },
        ];
      }
      if (boundary.length < 3) return [];
      const ux = e.uPixel?.x ?? 1;
      const uy = e.uPixel?.y ?? 0;
      const vx = e.vPixel?.x ?? 0;
      const vy = e.vPixel?.y ?? 1;
      const w = e.imageSize?.x || 1;
      const h = e.imageSize?.y || 1;
      const pts: Point2D[] = boundary.map((bp) => ({
        x: e.position.x + (bp.x + 0.5) * w * ux + (0.5 - bp.y) * h * vx,
        y: e.position.y + (bp.x + 0.5) * w * uy + (0.5 - bp.y) * h * vy,
      }));
      return [{ ...base, type: 'wipeout', points: pts, showFrame: true }];
    }

    case 'ACAD_TABLE': {
      const e = ent as DwgTableEntity as any;
      const rawCols = Math.max(1, Math.trunc(Number(e.columnCount) || 1));
      const rawRows = Math.max(1, Math.trunc(Number(e.rowCount) || 1));
      const neededCells = rawCols * rawRows;
      const remainingCells = budget ? budget.tableCellsRemaining : MAX_DWG_TABLE_CELLS;
      if (
        rawCols > MAX_DWG_TABLE_COLS ||
        rawRows > MAX_DWG_TABLE_ROWS ||
        !Number.isSafeInteger(neededCells) ||
        neededCells > remainingCells
      ) {
        throw new TableImportLimitError(
          `DWG import aborted: ACAD_TABLE (${rawRows}x${rawCols}) exceeds document safety budget (${MAX_DWG_TABLE_CELLS} cells).`,
        );
      }
      if (budget) budget.tableCellsRemaining -= neededCells;
      const cols = rawCols;
      const rows = rawRows;
      const cells: string[][] = [];
      let hasAnyCellText = false;
      for (let r = 0; r < rows; r++) {
        const row: string[] = [];
        for (let c = 0; c < cols; c++) {
          const cell = e.cells?.[r * rawCols + c];
          const rawCell = cell?.text || '';
          const txt = cleanMTextContent(isPreR2007 ? repairGarbledUtf16Ascii(rawCell) : rawCell);
          if (txt.trim().length > 0) hasAnyCellText = true;
          row.push(txt);
        }
        cells.push(row);
      }
      // In R2000–R2018 DWGs where LibreDWG leaves `cells` empty (or collapses to 1x1),
      // recover full table geometry & cell texts from the table's anonymous `*T*` block record!
      if (!hasAnyCellText && anonTableBlocks) {
        const blkKeyName = typeof e.name === 'string' && e.name.trim() ? e.name.trim().toUpperCase() : '';
        const blkKeyHandle = e.blockRecordHandle ? String(e.blockRecordHandle).toUpperCase() : '';
        const blkEnts =
          (blkKeyName ? anonTableBlocks.get(blkKeyName) : undefined) ??
          (blkKeyHandle ? anonTableBlocks.get(`#${blkKeyHandle}`) : undefined);
        if (blkEnts && blkEnts.length > 0) {
          if (budget) {
            if (blkEnts.length > budget.tableBlockEntsRemaining) {
              throw new TableImportLimitError(
                `DWG import aborted: ACAD_TABLE block expansion exceeds document safety budget (${MAX_DWG_TABLE_BLOCK_EXPANSION} entities).`,
              );
            }
            budget.tableBlockEntsRemaining -= blkEnts.length;
          }
          const ox = Number(e.startPoint?.x ?? 0);
          const oy = Number(e.startPoint?.y ?? 0);
          return blkEnts.map((ch) => ({
            ...translateEntity(cloneEntity(ch, false), ox, oy),
            layer: ch.layer === '0' ? base.layer : ch.layer,
          }));
        }
      }
      // Keep the DWG budget for anonymous block geometry. Only an editable table
      // must also fit the column limit checked by the F2D reader.
      if (cols > MAX_F2D_TABLE_COLS) {
        throw new TableImportLimitError(`DWG import aborted: ACAD_TABLE exceeds ${MAX_F2D_TABLE_COLS} editable columns.`);
      }
      return [
        {
          ...base,
          type: 'table',
          position: { x: e.startPoint?.x ?? 0, y: e.startPoint?.y ?? 0 },
          rows,
          cols,
          colWidths:
            Array.isArray(e.columnWidthArr) && e.columnWidthArr.length >= cols
              ? e.columnWidthArr.slice(0, cols).map((w: number) => Math.max(1e-3, w))
              : Array(cols).fill(60),
          rowHeights:
            Array.isArray(e.rowHeightArr) && e.rowHeightArr.length >= rows
              ? e.rowHeightArr.slice(0, rows).map((h: number) => Math.max(1e-3, h))
              : Array(rows).fill(20),
          cells,
          textHeight: e.cells?.[0]?.textHeight && e.cells[0].textHeight > 0 ? e.cells[0].textHeight : 8,
        },
      ];
    }

    default:
      return [];
  }
}

/**
 * The axis of each ordinate DIMENSION (DWG type 20), from its own "Flags 2" field (bit 0 set = X datum), by handle.
 * libredwg-web reports that bit as 128 in `dimensionType`, where 128 also means "text moved by the user", so the
 * converted type cannot tell an X ordinate from a Y ordinate with moved text.
 * Also fills `horizDir` with the ordinate's `horiz_dir` (DXF 51, radians), which libredwg-web does not convert.
 */
function extractOrdinateAxisMap(libredwg: LibreDwg, dwgPtr: number, horizDir?: Map<string, number>): Map<string, 'x' | 'y'> {
  const map = new Map<string, 'x' | 'y'>();
  try {
    const ld = libredwg as any;
    const numObjs = Number(ld.dwg_get_num_objects?.(dwgPtr) ?? 0);
    for (let i = 0; i < numObjs; i++) {
      const obj = ld.dwg_get_object(dwgPtr, i);
      if (!obj || ld.dwg_object_get_fixedtype(obj) !== 20) continue;
      const hObj = ld.dwg_object_get_handle_object(obj);
      const handleKey = hObj && hObj.value !== undefined ? BigInt(hObj.value).toString(16).toUpperCase() : '';
      const tio = handleKey ? ld.dwg_object_to_entity_tio(obj) : null;
      const flag2 = tio ? ld.dwg_dynapi_entity_value(tio, 'flag2') : null;
      if (flag2?.success && typeof flag2.data === 'number') map.set(handleKey, flag2.data & 1 ? 'x' : 'y');
      const hd = horizDir && tio ? ld.dwg_dynapi_entity_value(tio, 'horiz_dir') : null;
      if (hd?.success && typeof hd.data === 'number' && Number.isFinite(hd.data) && hd.data !== 0) horizDir!.set(handleKey, hd.data);
    }
  } catch {
    // Older libredwg-web without dynapi: the measurement decides (see ordinateIsX).
  }
  return map;
}

/**
 * Extract native DWG VIEWPORT twist angle (`VIEWTWIST`, radians CCW) keyed by uppercase entity handle.
 * LibreDWG-web's entity converter currently queries `"twist_angle"` instead of `"VIEWTWIST"`, leaving
 * `viewTwistAngle` undefined on converted VIEWPORT entities; reading `VIEWTWIST` directly keeps the
 * workaround isolated inside `src/libs/dwg/reader.ts`.
 */
function extractViewportTwistMap(libredwg: LibreDwg, dwgPtr: number): Map<string, number> {
  const map = new Map<string, number>();
  try {
    const ld = libredwg as any;
    const numObjs = Number(ld.dwg_get_num_objects?.(dwgPtr) ?? 0);
    for (let i = 0; i < numObjs; i++) {
      const obj = ld.dwg_get_object(dwgPtr, i);
      if (!obj || ld.dwg_object_get_fixedtype(obj) !== 34) continue; // DWG_TYPE_VIEWPORT = 34
      const hObj = ld.dwg_object_get_handle_object(obj);
      const handleKey = hObj && hObj.value !== undefined ? BigInt(hObj.value).toString(16).toUpperCase() : '';
      const tio = handleKey ? ld.dwg_object_to_entity_tio(obj) : null;
      const res = tio ? ld.dwg_dynapi_entity_value(tio, 'VIEWTWIST') : null;
      if (res?.success && typeof res.data === 'number' && Number.isFinite(res.data)) {
        const rad = normalizeViewportTwistRad(res.data);
        if (rad !== 0) map.set(handleKey, rad);
      }
    }
  } catch {
    // Older libredwg-web without dynapi: fall back to rv.viewTwistAngle in convertDwgViewports.
  }
  return map;
}

/**
 * True for an X-datum ordinate. Its own flag decides when known. Otherwise the stored measurement does when it fits
 * only one axis, measured from the origin along the dimension's UCS axes (`horizDir` = DXF 51 in radians, minus the
 * UCS X angle), and only then the converted type bit 64.
 */
export function ordinateIsX(e: { measurement?: unknown; definitionPoint?: { x?: number; y?: number }; dimensionType?: number },
  feat: Point2D, axis: 'x' | 'y' | undefined, horizDir = 0): boolean {
  if (axis) return axis === 'x';
  const m = Number(e.measurement);
  if (Number.isFinite(m)) {
    const c = Math.cos(-horizDir);
    const s = Math.sin(-horizDir);
    const fx = feat.x - (e.definitionPoint?.x ?? 0);
    const fy = feat.y - (e.definitionPoint?.y ?? 0);
    const dx = Math.abs(Math.abs(fx * c + fy * s) - Math.abs(m));
    const dy = Math.abs(Math.abs(-fx * s + fy * c) - Math.abs(m));
    const tol = 1e-6 * Math.max(1, Math.abs(m));
    if (dx <= tol && dy > tol) return true;
    if (dy <= tol && dx > tol) return false;
  }
  return ((e.dimensionType ?? 0) & 64) !== 0;
}

// convertEx omits WIPEOUTVARIABLES and the boundary handles of each associative HATCH path.
function extractFillLinks(lib: LibreDwg, ptr: number) {
  const links = new Map<string, string[][]>();
  let frame = true;
  try {
    const ld = lib as any;
    const w = ld.wasmInstance;
    const size = Number(w?.dwg_dynapi_subclass_size?.('HATCH_Path'));
    const count = ld.dwg_get_num_objects(ptr);
    for (let i = 0; i < count; i++) {
      const obj = ld.dwg_get_object(ptr, i);
      if (!obj) continue;
      if (ld.dwg_object_get_fixedtype(obj) !== 78) {
        if (ld.dwg_object_get_dxfname(obj) === 'WIPEOUTVARIABLES') {
          const vars = ld.dwg_object_to_object_tio(obj);
          if (vars) frame = ld.dwg_dynapi_entity_value(vars, 'display_frame')?.data !== 0;
        }
        continue;
      }
      const hatch = ld.dwg_object_to_entity_tio(obj);
      if (!hatch || !size) continue;
      const n = ld.dwg_dynapi_entity_value(hatch, 'num_paths')?.data;
      const paths = ld.dwg_dynapi_entity_value(hatch, 'paths')?.data;
      if (!paths || !Number.isInteger(n) || n < 1 || n > count) continue;
      const groups: string[][] = [];
      for (let j = 0; j < n; j++) {
        const path = paths + j * size;
        const field = (key: string) => w.dwg_dynapi_subclass_value(path, 'HATCH_Path', key)?.data;
        const num = field('num_boundary_handles');
        const refs = field('boundary_handles');
        if (!refs || !Number.isInteger(num) || num < 1 || num > count) break;
        groups.push(ld.dwg_ptr_to_object_ref_ptr_array(refs, num)
          .map((ref: number) => dwgHandleText(ld.dwg_ref_get_absref(ref))));
      }
      if (groups.length === n) links.set(dwgHandleText(ld.dwg_object_get_handle_object(obj)?.value), groups);
    }
  } catch {
    // Older readers still give the independent loops and mask geometry.
  }
  return { frame, links };
}

/**
 * maal-kobling-dxf-dwg-01: the DIMASSOC objects (DWG fixed type 627) by the handle of their dimension. libredwg-web
 * does not convert them, so they are read with dynapi. A ref with more than one main object, an intersection object
 * or an external reference path is marked unclear (its dimension then stays a fixed dimension).
 */
function extractDimAssocs(libredwg: LibreDwg, dwgPtr: number): Array<{ dimension: string; assoc: FileDimAssoc }> {
  const out: Array<{ dimension: string; assoc: FileDimAssoc }> = [];
  try {
    const ld = libredwg as any;
    const w = ld.wasmInstance;
    const size = Number(w?.dwg_dynapi_subclass_size?.('DIMASSOC_Ref') ?? 0);
    if (!size) return out;
    const numObjs = Number(ld.dwg_get_num_objects?.(dwgPtr) ?? 0);
    const field = (p: number, f: string) => {
      const v = w.dwg_dynapi_subclass_value(p, 'DIMASSOC_Ref', f);
      return v?.success ? v.data : undefined;
    };
    for (let i = 0; i < numObjs; i++) {
      const obj = ld.dwg_get_object(dwgPtr, i);
      if (!obj || ld.dwg_object_get_fixedtype(obj) !== 627) continue;
      const tio = ld.dwg_object_to_object_tio(obj);
      const value = (f: string) => {
        const v = tio ? ld.dwg_dynapi_entity_value(tio, f) : null;
        return v?.success ? v.data : undefined;
      };
      const dimRef = value('dimensionobj');
      const dimension = dimRef ? dwgHandleText(ld.dwg_ref_get_absref(dimRef)) : '';
      const associativity = Number(value('associativity') ?? 0);
      const refsPtr = Number(value('ref') ?? 0);
      if (!dimension || !refsPtr) continue;
      const refs: FileDimAssocRef[] = [];
      let n = 0;
      for (let bit = 1; bit <= 8; bit <<= 1) if (associativity & bit) n++;
      for (let k = 0; k < n; k++) {
        const p = refsPtr + k * size;
        const mains = Number(field(p, 'num_xrefs') ?? 0);
        const xrefs = field(p, 'xrefs');
        const handles: string[] = mains > 0 && xrefs
          ? ld.dwg_ptr_to_object_ref_ptr_array(xrefs, mains).map((x: unknown) => dwgHandleText(ld.dwg_ref_get_absref(x)))
          : [];
        const pt = field(p, 'osnap_pt') as { x?: number; y?: number } | undefined;
        refs.push({
          osnap: Number(field(p, 'osnap_type') ?? 0),
          geometry: handles[0] ?? '',
          gsMarker: Number(field(p, 'main_gsmarker') ?? 0),
          param: Number(field(p, 'osnap_dist') ?? 0),
          point: { x: Number(pt?.x ?? NaN), y: Number(pt?.y ?? NaN) },
          unclear: handles.length !== 1 || Number(field(p, 'num_intsectobj') ?? 0) > 0 || undefined,
        });
      }
      out.push({ dimension, assoc: { associativity, transSpace: Number(value('trans_space_flag') ?? 0) !== 0, refs } });
    }
  } catch {
    // Older libredwg-web without dynapi: dimensions are read as fixed dimensions.
  }
  return out;
}

function extractAng2LnMap(libredwg: LibreDwg, dwgPtr: number): Map<string, Ang2LnRawData> {
  const map = new Map<string, Ang2LnRawData>();
  try {
    const ld = libredwg as any;
    const numObjs = Number(ld.dwg_get_num_objects?.(dwgPtr) ?? 0);
    for (let i = 0; i < numObjs; i++) {
      const obj = ld.dwg_get_object(dwgPtr, i);
      if (!obj) continue;
      // DWG_TYPE_DIMENSION_ANG2LN === 24
      if (ld.dwg_object_get_fixedtype(obj) !== 24) continue;
      const hObj = ld.dwg_object_get_handle_object(obj);
      const handleKey =
        hObj && hObj.value !== undefined ? BigInt(hObj.value).toString(16).toUpperCase() : '';
      if (!handleKey) continue;
      const tio = ld.dwg_object_to_entity_tio(obj);
      if (!tio) continue;
      const a1 = ld.dwg_dynapi_entity_data(tio, 'xline1start_pt');
      const a2 = ld.dwg_dynapi_entity_data(tio, 'xline1end_pt');
      const b1 = ld.dwg_dynapi_entity_data(tio, 'xline2start_pt');
      const b2 = ld.dwg_dynapi_entity_data(tio, 'def_pt');
      const arc = ld.dwg_dynapi_entity_data(tio, 'xline2end_pt');
      if (a1 && a2 && b1 && b2) {
        map.set(handleKey, {
          a1: { x: Number(a1.x) || 0, y: Number(a1.y) || 0 },
          a2: { x: Number(a2.x) || 0, y: Number(a2.y) || 0 },
          b1: { x: Number(b1.x) || 0, y: Number(b1.y) || 0 },
          b2: { x: Number(b2.x) || 0, y: Number(b2.y) || 0 },
          ...(arc ? { arcPt: { x: Number(arc.x) || 0, y: Number(arc.y) || 0 } } : {}),
        });
      }
    }
  } catch {
    // Graceful fallback if LibreDWG version lacks dynapi object iteration
  }
  return map;
}

function extractSplineWeightsMap(libredwg: LibreDwg, dwgPtr: number): Map<string, number[]> {
  const map = new Map<string, number[]>();
  try {
    const ld = libredwg as any;
    const numObjs = Number(ld.dwg_get_num_objects?.(dwgPtr) ?? 0);
    for (let i = 0; i < numObjs; i++) {
      const obj = ld.dwg_get_object(dwgPtr, i);
      if (!obj) continue;
      // DWG_TYPE_SPLINE === 36
      if (ld.dwg_object_get_fixedtype(obj) !== 36) continue;
      const hObj = ld.dwg_object_get_handle_object(obj);
      const handleKey =
        hObj && hObj.value !== undefined ? BigInt(hObj.value).toString(16).toUpperCase() : '';
      if (!handleKey) continue;
      const tio = ld.dwg_object_to_entity_tio(obj);
      if (!tio) continue;
      const numCtrl = Number(ld.dwg_dynapi_entity_data(tio, 'num_ctrl_pts') ?? 0);
      const ctrlPtr = ld.dwg_dynapi_entity_data(tio, 'ctrl_pts');
      if (numCtrl >= 2 && ctrlPtr && typeof ld.dwg_ptr_to_point4d_array === 'function') {
        const pts4d = ld.dwg_ptr_to_point4d_array(ctrlPtr, numCtrl) as Array<{ w?: number }>;
        if (Array.isArray(pts4d) && pts4d.length === numCtrl) {
          const weights = pts4d.map((p) => {
            const w = Number(p?.w);
            return Number.isFinite(w) && w > 1e-12 ? w : 1;
          });
          if (weights.some((w) => Math.abs(w - 1) > 1e-9)) {
            map.set(handleKey, weights);
          }
        }
      }
    }
  } catch {
    // Graceful fallback if LibreDWG version lacks dynapi point4d access
  }
  return map;
}

interface LayoutPlotSettings {
  paperWidth: number;
  paperHeight: number;
  plotPaperUnit?: number;
  plotRotation: number;
  /** Plot scale 142/143 (paper units = drawing units). */
  scaleNum?: number;
  scaleDen?: number;
  /** Canonical media name (DXF code 4), such as `ISO_A3_(420.00_x_297.00_MM)`; '' when the file has none. */
  mediaName?: string;
}

function extractLayoutPlotSettingsMap(
  libredwg: LibreDwg,
  dwgPtr: number,
): Map<string, LayoutPlotSettings> {
  const map = new Map<string, LayoutPlotSettings>();
  try {
    const ld = libredwg as any;
    const wasm = ld.wasmInstance;
    if (!wasm || typeof wasm.dwg_dynapi_subclass_value !== 'function') return map;
    const numObjs = Number(ld.dwg_get_num_objects?.(dwgPtr) ?? 0);
    for (let i = 0; i < numObjs; i++) {
      const obj = ld.dwg_get_object(dwgPtr, i);
      if (!obj) continue;
      // DWG_TYPE_LAYOUT === 82
      if (ld.dwg_object_get_fixedtype(obj) !== 82) continue;
      const hObj = ld.dwg_object_get_handle_object(obj);
      const handleKey =
        hObj && hObj.value !== undefined ? BigInt(hObj.value).toString(16).toUpperCase() : '';
      if (!handleKey) continue;
      const tio = ld.dwg_object_to_object_tio?.(obj);
      if (!tio) continue;
      const psOff = Number(wasm.dwg_dynapi_entity_field_offset?.(tio, 'plotsettings') ?? -1);
      if (psOff < 0) continue;
      const psPtr = tio + psOff;
      const pwRes = wasm.dwg_dynapi_subclass_value(psPtr, 'Dwg_Object_PLOTSETTINGS', 'paper_width');
      const phRes = wasm.dwg_dynapi_subclass_value(psPtr, 'Dwg_Object_PLOTSETTINGS', 'paper_height');
      const puRes = wasm.dwg_dynapi_subclass_value(psPtr, 'Dwg_Object_PLOTSETTINGS', 'plot_paper_unit');
      const rotRes = wasm.dwg_dynapi_subclass_value(psPtr, 'Dwg_Object_PLOTSETTINGS', 'plot_rotation_mode');
      const paperWidth = pwRes?.success ? Number(pwRes.data) || 0 : 0;
      const paperHeight = phRes?.success ? Number(phRes.data) || 0 : 0;
      const plotPaperUnit = puRes?.success ? Number(puRes.data) : undefined;
      const plotRotation = rotRes?.success ? Number(rotRes.data) || 0 : 0;
      const numRes = wasm.dwg_dynapi_subclass_value(psPtr, 'Dwg_Object_PLOTSETTINGS', 'paper_units');
      const denRes = wasm.dwg_dynapi_subclass_value(psPtr, 'Dwg_Object_PLOTSETTINGS', 'drawing_units');
      const scaleNum = numRes?.success ? Number(numRes.data) : undefined;
      const scaleDen = denRes?.success ? Number(denRes.data) : undefined;
      const mediaRes = wasm.dwg_dynapi_subclass_value(psPtr, 'Dwg_Object_PLOTSETTINGS', 'canonical_media_name');
      const mediaName = mediaRes?.success && typeof mediaRes.data === 'string' ? mediaRes.data.trim() : '';
      map.set(handleKey, { paperWidth, paperHeight, plotPaperUnit, plotRotation, scaleNum, scaleDen, mediaName });
    }
  } catch {
    // Graceful fallback if LibreDWG version lacks subclass dynapi access
  }
  return map;
}

/**
 * Extract raw undecoded text strings directly from LibreDWG WASM before `libredwg-web`'s JS wrapper
 * runs `decodeUnicodeEscapes()` (which otherwise pre-expands `\U+0025`/`\U+005C` and causes double-decoding
 * on TEXT/ATTRIB/ATTDEF, and works around `convertAttdef()` dropping `default_value`!).
 */
function extractRawTextMap(
  libredwg: LibreDwg,
  dwgPtr: number,
): Map<string, string> {
  const map = new Map<string, string>();
  try {
    const ld = libredwg as any;
    const wasm = ld.wasmInstance;
    const numObjs = Number(ld.dwg_get_num_objects?.(dwgPtr) ?? 0);
    for (let i = 0; i < numObjs; i++) {
      const obj = ld.dwg_get_object(dwgPtr, i);
      if (!obj) continue;
      // DWG_TYPE_TEXT=1, DWG_TYPE_ATTRIB=2, DWG_TYPE_ATTDEF=3
      const ft = ld.dwg_object_get_fixedtype(obj);
      if (ft !== 1 && ft !== 2 && ft !== 3) continue;
      const hObj = ld.dwg_object_get_handle_object(obj);
      const handleKey =
        hObj && hObj.value !== undefined ? BigInt(hObj.value).toString(16).toUpperCase() : '';
      if (!handleKey) continue;
      const tio = ld.dwg_object_to_entity_tio?.(obj);
      if (!tio) continue;
      const fieldName = ft === 3 ? 'default_value' : 'text_value';
      const res = wasm?.dwg_dynapi_entity_value?.(tio, fieldName);
      if (res?.success) {
        const str =
          res.bin && ld.decoder
            ? ld.decoder.decode(res.bin)
            : typeof res.data === 'string'
              ? res.data
              : undefined;
        if (typeof str === 'string') {
          map.set(handleKey, str);
        }
      }
    }
  } catch {
    // Graceful fallback if LibreDWG version lacks raw wasm dynapi iteration
  }
  return map;
}

/** maal-paa-valgt-lag-01: DICTIONARYVAR objects (fixed type 625) by handle, read with dynapi like DIMASSOC. */
function extractDictionaryVars(libredwg: LibreDwg, dwgPtr: number): Map<string, string> {
  const map = new Map<string, string>();
  try {
    const ld = libredwg as any;
    const wasm = ld.wasmInstance;
    const numObjs = Number(ld.dwg_get_num_objects?.(dwgPtr) ?? 0);
    for (let i = 0; i < numObjs; i++) {
      const obj = ld.dwg_get_object(dwgPtr, i);
      if (!obj || ld.dwg_object_get_fixedtype(obj) !== 625) continue;
      const hObj = ld.dwg_object_get_handle_object(obj);
      const handleKey = hObj && hObj.value !== undefined ? BigInt(hObj.value).toString(16).toUpperCase() : '';
      const tio = handleKey ? ld.dwg_object_to_object_tio?.(obj) : null;
      const res = tio ? wasm?.dwg_dynapi_entity_value?.(tio, 'strvalue') : null;
      const str = res?.success ? (res.bin && ld.decoder ? ld.decoder.decode(res.bin) : res.data) : undefined;
      if (typeof str === 'string') map.set(handleKey, str);
    }
  } catch {
    // Older libredwg-web without dynapi: DIMLAYER stays Automatic.
  }
  return map;
}

/** DIMLAYER of a DWG (AcDbVariableDictionary → DICTIONARYVAR), if the drawing sets it. */
function dwgDimLayer(db: DwgDatabase, vars: ReadonlyMap<string, string>): string | undefined {
  if (!vars.size) return undefined;
  const objects = ((db as { objects?: Record<string, unknown> }).objects ?? {}) as Record<string, unknown[] | undefined>;
  const dicts = new Map<string, Array<[string, string]>>();
  for (const d of (objects.DICTIONARY ?? []) as Array<{ handle?: unknown; entries?: Record<string, unknown> }>) {
    dicts.set(dwgHandleText(d.handle), Object.entries(d.entries ?? {}).map(([k, v]) => [k, dwgHandleText(v)]));
  }
  return fileDimLayer(dicts, new Map([...vars].map(([h, v]) => [dwgHandleText(h), v])), decodeDxfSymbolName);
}

interface StyleExtraData {
  textSize: number;
  fontFile: string;
}

/**
 * Extract `text_size` (fixed text height) and `font_file` directly from `DWG_TYPE_STYLE` (53) objects,
 * working around `@mlightcad/libredwg-web`'s `convertStyle` hardcoding `fixedTextHeight: 0`.
 */
function extractStyleExtrasMap(
  libredwg: LibreDwg,
  dwgPtr: number,
): Map<string, StyleExtraData> {
  const map = new Map<string, StyleExtraData>();
  try {
    const ld = libredwg as any;
    const numObjs = Number(ld.dwg_get_num_objects?.(dwgPtr) ?? 0);
    for (let i = 0; i < numObjs; i++) {
      const obj = ld.dwg_get_object(dwgPtr, i);
      if (!obj || ld.dwg_object_get_fixedtype(obj) !== 53) continue; // DWG_TYPE_STYLE = 53
      const hObj = ld.dwg_object_get_handle_object(obj);
      const handleKey =
        hObj && hObj.value !== undefined ? BigInt(hObj.value).toString(16).toUpperCase() : '';
      const tio = ld.dwg_object_to_object_tio?.(obj);
      if (!tio) continue;
      const textSize = Number(ld.dwg_dynapi_entity_data?.(tio, 'text_size') ?? 0) || 0;
      const fontFile = String(ld.dwg_dynapi_entity_data?.(tio, 'font_file') ?? '').trim();
      const sName = decodeDxfSymbolName(String(ld.dwg_dynapi_entity_data?.(tio, 'name') ?? '').trim());
      const rec: StyleExtraData = { textSize, fontFile };
      if (handleKey) map.set(`H:${handleKey}`, rec);
      if (sName) map.set(`N:${sName.toUpperCase()}`, rec);
    }
  } catch {
    // Graceful fallback
  }
  return map;
}

/** Look up dynapi STYLE extra data by normalized hex handle first (`H:<HEX>`), then by upper-case name (`N:<NAME>`). */
export function resolveDwgStyleExtra(
  rawHandle: unknown,
  styleName: string,
  styleExtrasMap: ReadonlyMap<string, StyleExtraData> | undefined,
): StyleExtraData | undefined {
  if (!styleExtrasMap) return undefined;
  const sHandle = dwgHandleText(rawHandle);
  return (
    (sHandle ? styleExtrasMap.get(`H:${sHandle}`) : undefined) ??
    (styleName ? styleExtrasMap.get(`N:${styleName.toUpperCase()}`) : undefined)
  );
}

/** Extract TrueType family (`1000`) and bold/italic flags (`1071`) from a STYLE record's `ACAD` XDATA. */
export function extractDwgAcadStyleXdata(
  xdata: unknown,
  initialFamily = '',
): { ttFamily: string; ttFlags: number } {
  let ttFamily = initialFamily;
  let ttFlags = 0;
  for (const xd of (Array.isArray(xdata) ? xdata : []) as any[]) {
    if (normalizeXdataAppName(xd?.appName) === 'ACAD') {
      for (const v of (xd?.value ?? []) as any[]) {
        if (v?.code === 1000 && !ttFamily) ttFamily = String(v.value ?? '');
        else if (v?.code === 1071) ttFlags = Number(v.value) || 0;
      }
    }
  }
  return { ttFamily, ttFlags };
}

/**
 * LibreDWG-web decodes pre-R2007 (8-bit) XDATA application names as UTF-16, so `DESK2D` can surface as
 * `䕄䭓䐲`. Re-split any wide code units back into their little-endian byte pairs before comparing.
 */
function normalizeXdataAppName(raw: unknown): string {
  const s = String(raw ?? '');
  if (!/[\u0100-\uffff]/.test(s)) return s.trim().toUpperCase();
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    // The byte string can end halfway through a UTF-16 unit. Ignore any following buffer contents.
    if (!(c & 0xff)) break;
    out += String.fromCharCode(c & 0xff);
    if (c <= 0xff) break;
    out += String.fromCharCode(c >>> 8);
  }
  return out.trim().toUpperCase();
}

/**
 * Desk2D block metadata (dynamic parameters, attribute links, auto-wipeout, connection pins, description)
 * written by `writeDwgR2000` as `DESK2D` XDATA (JSON in 1000-group strings). It is stored on the
 * BLOCK_HEADER record and mirrored on its BLOCK (AcDbBlockBegin) entity; LibreDWG-web only exposes entity
 * XDATA, so read it from the BLOCK entity. Keyed by upper-case decoded block name.
 */
function extractDesk2dBlockMetaMap(libredwg: LibreDwg, dwgPtr: number): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>();
  try {
    const ld = libredwg as any;
    const numObjs = Number(ld.dwg_get_num_objects?.(dwgPtr) ?? 0);
    for (let i = 0; i < numObjs; i++) {
      const obj = ld.dwg_get_object(dwgPtr, i);
      if (!obj || ld.dwg_object_get_fixedtype(obj) !== 49) continue; // DWG_TYPE_BLOCK_HEADER = 49
      const tio = ld.dwg_object_to_object_tio?.(obj);
      if (!tio) continue;
      const name = decodeDxfSymbolName(String(ld.dwg_dynapi_entity_data?.(tio, 'name') ?? '').trim());
      // User blocks, plus layout paper blocks (*Paper_Space…) that carry Desk2D layout viewports.
      if (!name || (name.startsWith('*') && name.toUpperCase() !== '*MODEL_SPACE' && !/^\*PAPER_SPACE\d*$/i.test(name))) continue;
      const ref = ld.dwg_dynapi_entity_data?.(tio, 'block_entity');
      const blockObj = ref ? ld.dwg_ref_get_object?.(ref) : null;
      if (!blockObj || ld.dwg_object_get_fixedtype(blockObj) !== 4) continue; // DWG_TYPE_BLOCK = 4
      const ent = ld.dwg_object_to_entity?.(blockObj);
      const xdata = ent ? ld.dwg_object_entity_get_xdata?.(ent) : null;
      if (!Array.isArray(xdata)) continue;
      for (const app of xdata as Array<{ appName?: unknown; value?: Array<{ code?: number; value?: unknown }> }>) {
        if (normalizeXdataAppName(app?.appName) !== 'DESK2D') continue;
        const json = (app.value ?? [])
          .filter((v) => v?.code === 1000)
          .map((v) => String(v.value ?? ''))
          .join('');
        try {
          const meta = JSON.parse(json);
          if (meta && typeof meta === 'object' && !Array.isArray(meta) && meta.v === 1) {
            // Paper block headers can all store the same unnumbered name in R2000.
            map.set(meta.layoutName ? `*PAPER_SPACE:${i}` : name.toUpperCase(), meta as Record<string, unknown>);
          }
        } catch {
          // Malformed/foreign DESK2D payload: ignore
        }
      }
    }
  } catch {
    // Graceful fallback
  }
  return map;
}

function validatedViewports(values: unknown[]): PaperViewport[] {
  // Only well-formed viewports (a malformed payload must not reach the renderer).
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  return values
    .filter((v): v is PaperViewport => {
      const o = v as Partial<PaperViewport> | null;
      return Boolean(
        o && typeof o === 'object' && typeof o.id === 'string' && num(o.x) && num(o.y) && num(o.width) && (o.width as number) > 0 &&
          num(o.height) && (o.height as number) > 0 && num(o.scale) &&
          o.camera && num(o.camera.x) && num(o.camera.y) && num(o.camera.zoom) && o.camera.zoom > 0,
      );
    })
    .map((v) => {
      // Optional parts are kept only when well-formed (a bad clip outline / override map is dropped, not rendered).
      const clipOk =
        Array.isArray(v.clipPolygon) &&
        v.clipPolygon.length >= 3 &&
        v.clipPolygon.every((p) => p && typeof p === 'object' && num(p.x) && num(p.y));
      const ov = v.layerOverrides;
      const ovOk =
        ov !== null && typeof ov === 'object' && !Array.isArray(ov) &&
        Object.entries(ov).every(([k, o]) => {
          if (k === '__proto__' || k === 'constructor' || k === 'prototype' || o === null || typeof o !== 'object' || Array.isArray(o)) return false;
          const r = o as Record<string, unknown>;
          return (
            (r.color === undefined || typeof r.color === 'string') &&
            (r.linetype === undefined || typeof r.linetype === 'string') &&
            (r.lineweight === undefined || num(r.lineweight)) &&
            (r.transparency === undefined || (num(r.transparency) && (r.transparency as number) >= 0 && (r.transparency as number) <= 1)) &&
            (r.visible === undefined || typeof r.visible === 'boolean') &&
            (r.frozen === undefined || typeof r.frozen === 'boolean')
          );
        });
      const { clipPolygon: _c, layerOverrides: _l, viewTwistAngle: rawTwist, ...rest } = cleanViewportBorderFields(v);
      const twistRad = num(rawTwist) ? normalizeViewportTwistRad(rawTwist) : 0;
      return {
        ...rest,
        ...(twistRad !== 0 ? { viewTwistAngle: twistRad } : {}),
        ...(clipOk ? { clipPolygon: v.clipPolygon } : {}),
        ...(ovOk ? { layerOverrides: ov } : {}),
        locked: Boolean(v.locked),
        frozenLayers: Array.isArray(v.frozenLayers) ? v.frozenLayers.filter((n) => typeof n === 'string') : [],
      };
    });
}

function viewportSettings(rv: DwgViewportEntity, native: PaperViewport): PaperViewport {
  const strings = desk2dXdataStrings(rv.xdata);
  if (!strings?.length) return native;
  try {
    const meta = JSON.parse(strings.join(''));
    if (meta?.v !== 1 || !meta.viewport) return native;
    const [saved] = validatedViewports([meta.viewport]);
    if (!saved) return native;
    // Never undo a pan, scale, rotation, layer change or new frame made by another editor.
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-8;
    if (!near(saved.width, rv.width) || !near(saved.height, rv.height) ||
        !near(saved.x + saved.width / 2, rv.viewportCenter.x) || !near(saved.y + saved.height / 2, rv.viewportCenter.y) ||
        !near(meta.viewHeight, rv.viewHeight) || !near(meta.display.x, rv.displayCenter.x) || !near(meta.display.y, rv.displayCenter.y) ||
        rv.targetPoint?.x || rv.targetPoint?.y || !near(saved.viewTwistAngle ?? 0, native.viewTwistAngle ?? 0)) return native;
    const ids = rv.frozenLayerIds ?? [];
    const sameLayers = Array.isArray(meta.layers) && meta.layers.length === ids.length &&
      meta.layers.every((id: string, i: number) => id === ids[i]);
    if (!sameLayers || !Array.isArray(meta.viewport.frozenLayers)) {
      saved.frozenLayers = native.frozenLayers;
      delete saved.layerOverrides;
    }
    return { ...saved, locked: native.locked };
  } catch {
    return native;
  }
}

function applyDesk2dBlockMetadata(doc: CadDocument, metaMap: Map<string, Record<string, unknown>>): void {
  if (metaMap.size === 0) return;
  // Legacy files kept viewports only on the paper block. New files carry them on the entities.
  for (const meta of metaMap.values()) {
    if (typeof meta.layoutName !== 'string') continue;
    // The file stores the layout name escaped (non-ASCII as U+ escapes), like the layout record itself.
    const want = decodeDxfSymbolName(meta.layoutName).trim().toUpperCase();
    const layout = doc.layouts?.find((l) => l.name.trim().toUpperCase() === want);
    if (!layout) continue;
    // Page Setup fields (title block on/off, title, drawing number …).
    applySheetFieldsFromFile(layout, meta.sheet);
    if (!Array.isArray(meta.layoutViewports) || layout.viewports?.length) continue;
    const vps = validatedViewports(meta.layoutViewports);
    if (vps.length > 0) layout.viewports = vps;
  }
  for (const [key, block] of Object.entries(doc.blocks)) {
    const meta = metaMap.get(key.toUpperCase());
    if (!meta) continue;
    if (Array.isArray(meta.dynamicParams)) block.dynamicParams = meta.dynamicParams as BlockDefinition['dynamicParams'];
    if (Array.isArray(meta.attrParamLinks)) block.attrParamLinks = meta.attrParamLinks as BlockDefinition['attrParamLinks'];
    if (typeof meta.autoWipeout === 'boolean') block.autoWipeout = meta.autoWipeout;
    if (typeof meta.wipeoutPadding === 'number' && Number.isFinite(meta.wipeoutPadding)) {
      block.wipeoutPadding = meta.wipeoutPadding;
    }
    if (Array.isArray(meta.connectionPins)) block.connectionPins = meta.connectionPins as BlockDefinition['connectionPins'];
    if (typeof meta.description === 'string' && meta.description) block.description = meta.description;
    if (typeof meta.units === 'string' && ['mm', 'cm', 'm', 'in', 'ft'].includes(meta.units)) block.units = meta.units as BlockDefinition['units'];
  }
}

/** A layer of `doc` by its name as the file spells it, else by the first spelling of the name (lag-navne-store-smaa-01). */
function layerLookup(doc: CadDocument): (name: string) => Layer | undefined {
  const exact = new Map<string, Layer>();
  const upper = new Map<string, Layer>();
  for (const l of doc.layers) {
    if (!exact.has(l.name)) exact.set(l.name, l);
    const key = l.name.toUpperCase();
    if (!upper.has(key)) upper.set(key, l);
  }
  return (name) => exact.get(name) ?? upper.get(name.toUpperCase());
}

/**
 * Layer colors beyond the palette. A layer's own true color (R2004+) is kept and marked as the file's
 * (`sourceTrueColor`), so a DWG save says that other programs see its nearest index. Otherwise the exact color
 * Desk2D stored (DESK2D_COLOR on *Model_Space) is used while the layer's index is still the nearest to it.
 */
function applyLayerExactColors(doc: CadDocument, libredwg: LibreDwg, dwgPtr: number): void {
  try {
    const ld = libredwg as any;
    const saved = new Map<string, string>();
    const layers: Array<{ name: string; index: number; native?: string }> = [];
    const numObjs = Number(ld.dwg_get_num_objects?.(dwgPtr) ?? 0);
    for (let i = 0; i < numObjs; i++) {
      const obj = ld.dwg_get_object(dwgPtr, i);
      const type = obj ? ld.dwg_object_get_fixedtype(obj) : -1;
      if (type !== 49 && type !== 51) continue; // BLOCK_HEADER, LAYER
      const tio = ld.dwg_object_to_object_tio?.(obj);
      if (!tio) continue;
      const name = decodeDxfSymbolName(String(ld.dwg_dynapi_entity_data?.(tio, 'name') ?? '').trim());
      if (type === 51) {
        // R13–R2000 store the index. R2004+ store method << 24 | value: 0xC2 a true color, 0xC3 an index (low byte).
        const c = ld.dwg_dynapi_entity_data?.(tio, 'color') as { index?: number; rgb?: number; method?: number } | null;
        const rgb = Number(c?.rgb) >>> 0;
        const method = Number(c?.method) || rgb >>> 24;
        let index = Math.abs(Number(c?.index));
        if (method === 0xc3 && !(index >= 1 && index <= 255)) index = rgb & 0xff;
        layers.push({ name, index, ...(method === 0xc2 ? { native: dxfTrueColorToHex(rgb & 0xffffff).toLowerCase() } : {}) });
        continue;
      }
      if (name.toUpperCase() !== '*MODEL_SPACE') continue;
      const ref = ld.dwg_dynapi_entity_data?.(tio, 'block_entity');
      const blockObj = ref ? ld.dwg_ref_get_object?.(ref) : null;
      const ent = blockObj ? ld.dwg_object_to_entity?.(blockObj) : null;
      const xdata = ent ? ld.dwg_object_entity_get_xdata?.(ent) : null;
      for (const app of (Array.isArray(xdata) ? xdata : []) as Array<{ appName?: unknown; value?: Array<{ code?: number; value?: unknown }> }>) {
        if (normalizeXdataAppName(app?.appName) !== DESK2D_COLOR_APPID) continue;
        try {
          const meta = JSON.parse((app.value ?? []).filter((v) => v?.code === 1000).map((v) => String(v.value ?? '')).join(''));
          if (meta?.v !== 1 || !meta.layers || typeof meta.layers !== 'object') continue;
          for (const [key, hex] of Object.entries(meta.layers as Record<string, unknown>)) {
            if (typeof hex === 'string' && /^#[0-9a-f]{6}$/i.test(hex)) saved.set(decodeDxfSymbolName(key).toUpperCase(), hex.toLowerCase());
          }
        } catch {
          // Malformed or foreign payload: ignore
        }
      }
    }
    const byName = layerLookup(doc);
    for (const { name, index, native } of layers) {
      const layer = byName(name);
      if (!layer) continue;
      if (native) {
        layer.color = native;
        layer.sourceTrueColor = native;
        delete layer.colorAci;
        continue;
      }
      if (!(index >= 1 && index <= 255)) continue;
      // An indexed layer color. LibreDWG-web reports R2004+ indexed layers as white, so set it from the index.
      const exact = saved.get(name.toUpperCase());
      layer.color = exact && hexToClosestAci(exact) === index ? exact : aciToHex(index);
      layer.colorAci = index;
    }
  } catch {
    // Graceful fallback: palette colors
  }
}

/**
 * A layer that is switched OFF stores a negative ACI color index. LibreDWG-web's `convertEx` reports such
 * layers as color 256 and `off: false`, so read the signed index via dynapi and restore color + visibility.
 */
function applyOffLayerColors(doc: CadDocument, libredwg: LibreDwg, dwgPtr: number): void {
  try {
    const ld = libredwg as any;
    const byName = layerLookup(doc);
    const numObjs = Number(ld.dwg_get_num_objects?.(dwgPtr) ?? 0);
    for (let i = 0; i < numObjs; i++) {
      const obj = ld.dwg_get_object(dwgPtr, i);
      if (!obj || ld.dwg_object_get_fixedtype(obj) !== 51) continue; // DWG_TYPE_LAYER = 51
      const tio = ld.dwg_object_to_object_tio?.(obj);
      if (!tio) continue;
      const idx = Number(ld.dwg_dynapi_entity_data?.(tio, 'color')?.index);
      if (!Number.isFinite(idx) || idx >= 0 || idx < -255) continue;
      const name = decodeDxfSymbolName(String(ld.dwg_dynapi_entity_data?.(tio, 'name') ?? '').trim());
      const layer = byName(name);
      if (!layer) continue;
      layer.visible = false;
      layer.color = aciToHex(-idx);
    }
  } catch {
    // Graceful fallback
  }
}

const DWG_AUX_ENTITY_TYPES = new Set(['VIEWPORT', 'ATTDEF', 'ATTRIB', 'SEQEND', 'VERTEX', 'ENDBLK']);

function unitFromDwgCode(uCode: unknown): CadUnit | null {
  if (uCode === 1) return 'in';
  if (uCode === 2) return 'ft';
  if (uCode === 4) return 'mm';
  if (uCode === 5) return 'cm';
  if (uCode === 6) return 'm';
  return null;
}

/** Convert a LibreDWG database, counting what the conversion replaced (`replaced`, for the note on opening). */
export function dwgDatabaseToCadDocument(...args: Parameters<typeof convertDwgDatabase>): ReturnType<typeof convertDwgDatabase> & { replaced: OpenReplacements } {
  const read = convertCountingReplacements(...args);
  return { ...read, doc: resolveCaseNames(read.doc, read.replaced) };
}

/**
 * "Wall" and "WALL" are one name elsewhere: keep both records' properties and note what changed (lag-navne-store-smaa-01).
 * Runs after everything that finds a layer by the file's spelling.
 */
function resolveCaseNames(doc: CadDocument, replaced: OpenReplacements): CadDocument {
  const res = resolveTableNameCase(doc);
  if (res.changes.length) replaced.names = [...(replaced.names ?? []), ...res.changes];
  return res.doc;
}

function convertCountingReplacements(...args: Parameters<typeof convertDwgDatabase>): ReturnType<typeof convertDwgDatabase> & { replaced: OpenReplacements } {
  const previous = dwgReplaced;
  const replaced = emptyOpenReplacements();
  dwgReplaced = replaced;
  try {
    return { ...convertDwgDatabase(...args), replaced };
  } finally {
    dwgReplaced = previous;
  }
}

function convertDwgDatabase(
  db: DwgDatabase,
  name: string,
  ang2lnMap?: ReadonlyMap<string, Ang2LnRawData>,
  splineWeightsMap?: ReadonlyMap<string, number[]>,
  layoutPlotMap?: ReadonlyMap<string, LayoutPlotSettings>,
  rawTextMap?: ReadonlyMap<string, string>,
  styleExtrasMap?: ReadonlyMap<string, StyleExtraData>,
  versionHint?: string,
  ordinateAxisMap?: ReadonlyMap<string, 'x' | 'y'>,
  ordinateHorizDirMap?: ReadonlyMap<string, number>,
  dimAssocs?: ReadonlyArray<{ dimension: string; assoc: FileDimAssoc }>,
  viewportTwistMap?: ReadonlyMap<string, number>,
  fills?: ReturnType<typeof extractFillLinks>,
  wblock?: unknown,
): { doc: CadDocument; droppedCount: number; droppedTypes: Record<string, number>; tablesLowered: number } {
  // Header units & drafting defaults (rebuilt from createDefaultSettings(units) so Imperial DWGs get inch defaults!)
  const hdr = db.header as any;
  const verStr = String(versionHint ?? hdr?.ACADVER ?? hdr?.$ACADVER ?? '').toUpperCase();
  const isPreR2000 = /^AC10(0[2-9]|1[0-4])$/.test(verStr) || /^MC0\./.test(verStr);
  // Only R2004 (AC1018) and earlier DWGs store 8-bit ASCII strings that LibreDWG can misread as UTF-16LE.
  // R2007+ (AC1021–AC1032) are natively UTF-16LE and MUST NOT run `repairGarbledUtf16Ascii` (protects valid CJK like `木材`!).
  const isPreR2007 = /^AC10(0[2-9]|1[0-8])$/.test(verStr) || /^MC0\./.test(verStr);
  // Before R13 LibreDWG gives an INSERT no ATTRIBs, so such copies keep showing their block's defaults.
  const exactAttributes = !/^AC10(0[2-9]|1[01])$/.test(verStr) && !/^MC0\./.test(verStr);
  const detectedUnits: CadUnit =
    unitFromDwgCode(hdr?.INSUNITS) ??
    (hdr?.USERI4 === 0x4632 ? unitFromDwgCode(hdr?.USERI5) : null) ??
    (hdr?.LUNITS === 3 || hdr?.LUNITS === 4 ? 'in' : 'mm');
  const doc = createBlankDocument(name, detectedUnits);
  doc.importedCadFormat = 'dwg';
  // When the file says it was last saved: DWG Compare uses it to tell older from newer (sammenlign-retning-01).
  const savedMs = dwgHeaderDateMs(hdr?.TDUPDATE);
  if (savedMs !== null) doc.sourceSavedAt = new Date(savedMs).toISOString();
  const hdrSettings: Partial<DrawingSettings> = {};
  if (hdr?.LTSCALE && hdr.LTSCALE > 0) hdrSettings.ltscale = hdr.LTSCALE;
  if (hdr?.TEXTSIZE && hdr.TEXTSIZE > 0) hdrSettings.textHeight = hdr.TEXTSIZE;
  if (hdr?.FILLETRAD !== undefined && Number.isFinite(hdr.FILLETRAD) && hdr.FILLETRAD >= 0) {
    hdrSettings.filletRadius = hdr.FILLETRAD;
  }
  if (hdr?.CHAMFERA !== undefined && Number.isFinite(hdr.CHAMFERA) && hdr.CHAMFERA >= 0) {
    hdrSettings.chamferDist1 = hdr.CHAMFERA;
  }
  if (hdr?.CHAMFERB !== undefined && Number.isFinite(hdr.CHAMFERB) && hdr.CHAMFERB >= 0) {
    hdrSettings.chamferDist2 = hdr.CHAMFERB;
  }
  if (hdr?.PDSIZE && hdr.PDSIZE > 0) hdrSettings.pdsize = hdr.PDSIZE;
  // PDMODE as in a DXF ($PDMODE): the point style typed with PDMODE or set in Units & Styles comes back on opening.
  if (Number.isInteger(hdr?.PDMODE) && hdr.PDMODE >= 0 && hdr.PDMODE <= 100) hdrSettings.pdmode = hdr.PDMODE;
  if (Number.isInteger(hdr?.LUNITS) && hdr.LUNITS >= 1 && hdr.LUNITS <= 5) hdrSettings.lengthFormat = hdr.LUNITS;
  if (hdr?.LUPREC !== undefined && Number.isFinite(hdr.LUPREC) && hdr.LUPREC >= 0 && hdr.LUPREC <= 8) {
    hdrSettings.precision = hdr.LUPREC;
  }
  doc.settings = {
    ...createLegacyImportSettings(detectedUnits),
    ...hdrSettings,
    units: detectedUnits,
    // Patterns of a DWG are drawing units (linetypeScale.ts); PSLTSCALE 0 sizes viewport linetypes like model space.
    linetypeUnits: 'drawing',
    ...((linetypePatterns) => (linetypePatterns ? { linetypePatterns } : {}))(dwgLinetypePatterns(db)),
    ...((linetypeDefinitions) => (linetypeDefinitions ? { linetypeDefinitions } : {}))(dwgLinetypeDefinitions(db)),
    ...(hdr?.PSLTSCALE === 0 || hdr?.PSLTSCALE === false ? { psltscale: false } : {}),
  };
  // tekst-i-drejet-ucs-01: the file's current UCS (origin and X axis), so a rotated or moved UCS survives a save.
  const hdrPoint = (v: unknown): { x?: number; y?: number } | undefined => {
    if (Array.isArray(v)) return { x: Number(v[0]), y: Number(v[1]) };
    if (v && typeof v === 'object') return { x: Number((v as { x?: unknown }).x), y: Number((v as { y?: unknown }).y) };
    return undefined;
  };
  const fileUcs = ucsFromFileAxes(hdrPoint(hdr?.UCSORG), hdrPoint(hdr?.UCSXDIR));
  if (fileUcs) doc.ucs = fileUcs;
  // Units provenance (set AFTER the settings are rebuilt above). A declared code Desk2D cannot
  // represent is flagged and kept for save; units that were only inferred / assumed get a note.
  const insCode = typeof hdr?.INSUNITS === 'number' && hdr.INSUNITS !== 0 ? hdr.INSUNITS : hdr?.USERI4 === 0x4632 && typeof hdr?.USERI5 === 'number' ? hdr.USERI5 : null;
  const badUnits = unsupportedInsunitsReason(insCode, 'DWG');
  if (badUnits) {
    doc.settings.unsupportedSourceUnits = badUnits;
    doc.settings.unsupportedSourceUnitsCode = insCode ?? undefined;
  } else if (!unitFromDwgCode(hdr?.INSUNITS) && !(hdr?.USERI4 === 0x4632 && unitFromDwgCode(hdr?.USERI5))) {
    doc.settings.importUnitsNote =
      hdr?.LUNITS === 3 || hdr?.LUNITS === 4
        ? 'Units not declared by INSUNITS — read as inches from LUNITS; check the size before cutting.'
        : 'The DWG does not declare units — read as millimetres; check the size before cutting.';
  }

  // Parse DIMSTYLE table entries (named styles, tolerances, limits, alt units, unitSuffix, ticks, scale/unit/rounding)
  const dimStylesMap = new Map<string, DimStyle>();
  const dimStyleEntries = ((db.tables as any)?.DIMSTYLE?.entries ?? []) as any[];
  for (const rawDs of dimStyleEntries) {
    const dsName = typeof rawDs?.name === 'string' ? decodeDxfSymbolName(rawDs.name.trim()) : '';
    if (!dsName) continue;
    const ds = createLegacyImportDimStyle(detectedUnits);
    ds.name = dsName;
    const rawDimTxt = Number(rawDs.DIMTXT ?? rawDs.dimtxt);
    const rawDimScale = Number(rawDs.DIMSCALE ?? rawDs.dimscale);
    if (rawDimTxt > 0) ds.textHeight = rawDimTxt;
    if (rawDimScale > 0) ds.scale = rawDimScale;
    if (rawDs.DIMASZ > 0) ds.arrowSize = rawDs.DIMASZ;
    if (rawDs.DIMSCALE > 0) ds.scale = rawDs.DIMSCALE;
    if (Number.isFinite(rawDs.DIMEXO) && rawDs.DIMEXO >= 0) ds.extOffset = rawDs.DIMEXO;
    if (Number.isFinite(rawDs.DIMEXE) && rawDs.DIMEXE >= 0) ds.extExtend = rawDs.DIMEXE;
    // DIMSE1 / DIMSE2: extension line off (the extension arc of a radius or diameter, maal-hjaelpebue-01).
    for (const [key, field] of [['DIMSE1', 'suppressExt1'], ['DIMSE2', 'suppressExt2']] as const) {
      // Only "off" is kept: missing means drawn, as every Desk2D style.
      if (Number(rawDs[key] ?? rawDs[key.toLowerCase()]) === 1) ds[field] = true;
    }
    if (Number.isFinite(rawDs.DIMDLI) && rawDs.DIMDLI >= 0) ds.lineIncrement = rawDs.DIMDLI;
    if (Number.isFinite(rawDs.DIMDEC) && rawDs.DIMDEC >= 0 && rawDs.DIMDEC <= 8) ds.precision = rawDs.DIMDEC;
    if (Number.isFinite(rawDs.DIMLFAC) && Math.abs(rawDs.DIMLFAC) > 1e-9) ds.linearFactor = rawDs.DIMLFAC;
    if (Number.isFinite(rawDs.DIMRND) && rawDs.DIMRND >= 0) ds.roundOff = rawDs.DIMRND;
    if ([0, 1, 2].includes(rawDs.DIMFRAC)) ds.fractionFormat = rawDs.DIMFRAC;
    if (Number.isFinite(rawDs.DIMLUNIT) && rawDs.DIMLUNIT >= 1 && rawDs.DIMLUNIT <= 6) ds.unitFormat = rawDs.DIMLUNIT;
    if (Number.isFinite(rawDs.DIMZIN) && rawDs.DIMZIN >= 0) ds.zeroSuppression = rawDs.DIMZIN;
    const dsSep = dimDecimalSeparatorFromFile(rawDs.DIMDSEP);
    // '.' is the default and is kept as no value of its own, as Desk2D writes it.
    if (dsSep === ',') ds.decimalSeparator = ',';
    if (rawDs.DIMTSZ > 0) ds.tickStyle = 'archtick';
    const blkName = String(rawDs.DIMBLK ?? '').toUpperCase();
    if (blkName.includes('DOT')) ds.tickStyle = 'dot';
    else if (blkName.includes('TICK') || blkName.includes('OBLIQUE')) ds.tickStyle = 'archtick';
    const rawPost = typeof rawDs.DIMPOST === 'string' ? decodeAutoCadText(rawDs.DIMPOST) : '';
    applyParsedDimPost(ds, rawPost);
    const rawAlt = typeof rawDs.DIMAPOST === 'string' ? decodeAutoCadText(rawDs.DIMAPOST) : '';
    applyParsedDimAltPost(ds, rawAlt);
    if (rawDs.DIMLIM === 1) {
      ds.toleranceMode = 'limits';
    } else if (rawDs.DIMTOL === 1) {
      const up = Number(rawDs.DIMTP) || 0;
      const lo = Number(rawDs.DIMTM) || 0;
      ds.toleranceMode = Math.abs(up - lo) < 1e-9 ? 'symmetrical' : 'deviation';
    }
    if (Number.isFinite(rawDs.DIMTP)) ds.toleranceUpper = rawDs.DIMTP;
    if (Number.isFinite(rawDs.DIMTM)) ds.toleranceLower = rawDs.DIMTM;
    if (Number.isFinite(rawDs.DIMTDEC) && rawDs.DIMTDEC >= 0 && rawDs.DIMTDEC <= 8 && rawDs.DIMTDEC !== ds.precision) {
      ds.tolerancePrecision = rawDs.DIMTDEC;
    }
    if (rawDs.DIMALT === 1) ds.altUnits = true;
    if (rawDs.DIMALTF > 0) ds.altScale = rawDs.DIMALTF;
    if (Number.isFinite(rawDs.DIMALTD) && rawDs.DIMALTD >= 0 && rawDs.DIMALTD <= 8 && rawDs.DIMALTD !== ds.precision) {
      ds.altPrecision = rawDs.DIMALTD;
    }
    if (rawDs.DIMAUNIT === 1 || rawDs.DIMAUNIT === 2 || rawDs.DIMAUNIT === 3) ds.angularUnitFormat = rawDs.DIMAUNIT;
    if (Number.isFinite(rawDs.DIMADEC) && rawDs.DIMADEC >= 0 && rawDs.DIMADEC <= 8 && rawDs.DIMADEC !== Math.min(ds.precision, 2)) {
      ds.angularPrecision = rawDs.DIMADEC;
    }
    if (Number.isFinite(rawDs.DIMAZIN) && rawDs.DIMAZIN >= 1 && rawDs.DIMAZIN <= 3) ds.angularZeroSuppression = rawDs.DIMAZIN;
    readDwgDimFitVars(ds, rawDs);
    putTableRecord(dimStylesMap, ds);
  }

  // Reconcile active DIMSTYLE from table (if matched) or header fallback
  const activeStyleName = typeof hdr?.DIMSTYLE === 'string' ? decodeDxfSymbolName(hdr.DIMSTYLE.trim()) : '';
  const matchedTableStyle = activeStyleName ? getTableRecord(dimStylesMap, activeStyleName) : undefined;
  if (matchedTableStyle) {
    doc.dimStyle = { ...matchedTableStyle };
  } else {
    if (activeStyleName) doc.dimStyle.name = activeStyleName;
    if (hdr?.DIMTXT && hdr.DIMTXT > 0) doc.dimStyle.textHeight = hdr.DIMTXT;
    readDwgDimFitVars(doc.dimStyle, hdr);
    if (hdr?.DIMASZ && hdr.DIMASZ > 0) doc.dimStyle.arrowSize = hdr.DIMASZ;
    if (hdr?.DIMSCALE && hdr.DIMSCALE > 0) doc.dimStyle.scale = hdr.DIMSCALE;
    if (hdr?.DIMEXO !== undefined && Number.isFinite(hdr.DIMEXO) && hdr.DIMEXO >= 0) doc.dimStyle.extOffset = hdr.DIMEXO;
    if (hdr?.DIMEXE !== undefined && Number.isFinite(hdr.DIMEXE) && hdr.DIMEXE >= 0) doc.dimStyle.extExtend = hdr.DIMEXE;
    if (hdr?.DIMDLI !== undefined && Number.isFinite(hdr.DIMDLI) && hdr.DIMDLI >= 0) doc.dimStyle.lineIncrement = hdr.DIMDLI;
    if (hdr?.DIMDEC !== undefined && Number.isFinite(hdr.DIMDEC) && hdr.DIMDEC >= 0 && hdr.DIMDEC <= 8) {
      doc.dimStyle.precision = hdr.DIMDEC;
    } else if (hdr?.LUPREC !== undefined && Number.isFinite(hdr.LUPREC) && hdr.LUPREC >= 0 && hdr.LUPREC <= 8) {
      doc.dimStyle.precision = hdr.LUPREC;
    }
    if (hdr?.DIMLFAC !== undefined && Number.isFinite(hdr.DIMLFAC) && Math.abs(hdr.DIMLFAC) > 1e-9) {
      doc.dimStyle.linearFactor = hdr.DIMLFAC;
    }
    if (hdr?.DIMRND !== undefined && Number.isFinite(hdr.DIMRND) && hdr.DIMRND >= 0) {
      doc.dimStyle.roundOff = hdr.DIMRND;
    }
    if ([0, 1, 2].includes(hdr?.DIMFRAC)) doc.dimStyle.fractionFormat = hdr.DIMFRAC;
    if (hdr?.DIMLUNIT !== undefined && Number.isFinite(hdr.DIMLUNIT) && hdr.DIMLUNIT >= 1 && hdr.DIMLUNIT <= 6) {
      doc.dimStyle.unitFormat = hdr.DIMLUNIT;
    }
    if (hdr?.DIMZIN !== undefined && Number.isFinite(hdr.DIMZIN) && hdr.DIMZIN >= 0) {
      doc.dimStyle.zeroSuppression = hdr.DIMZIN;
    }
    if (hdr?.DIMTSZ && hdr.DIMTSZ > 0) doc.dimStyle.tickStyle = 'archtick';
    const hBlk = String(hdr?.DIMBLK ?? '').toUpperCase();
    if (hBlk.includes('DOT')) doc.dimStyle.tickStyle = 'dot';
    else if (hBlk.includes('TICK') || hBlk.includes('OBLIQUE')) doc.dimStyle.tickStyle = 'archtick';
    if (typeof hdr?.DIMPOST === 'string') applyParsedDimPost(doc.dimStyle, decodeAutoCadText(hdr.DIMPOST));
    if (typeof hdr?.DIMAPOST === 'string') applyParsedDimAltPost(doc.dimStyle, decodeAutoCadText(hdr.DIMAPOST));
    if (hdr?.DIMLIM === 1) {
      doc.dimStyle.toleranceMode = 'limits';
    } else if (hdr?.DIMTOL === 1) {
      const up = Number(hdr.DIMTP) || 0;
      const lo = Number(hdr.DIMTM) || 0;
      doc.dimStyle.toleranceMode = Math.abs(up - lo) < 1e-9 ? 'symmetrical' : 'deviation';
    }
    if (Number.isFinite(hdr?.DIMTP)) doc.dimStyle.toleranceUpper = hdr.DIMTP;
    if (Number.isFinite(hdr?.DIMTM)) doc.dimStyle.toleranceLower = hdr.DIMTM;
    if (Number.isFinite(hdr?.DIMTDEC) && hdr.DIMTDEC >= 0 && hdr.DIMTDEC <= 8 && hdr.DIMTDEC !== doc.dimStyle.precision) {
      doc.dimStyle.tolerancePrecision = hdr.DIMTDEC;
    }
    if (hdr?.DIMALT === 1) doc.dimStyle.altUnits = true;
    if (hdr?.DIMALTF > 0) doc.dimStyle.altScale = hdr.DIMALTF;
    if (Number.isFinite(hdr?.DIMALTD) && hdr.DIMALTD >= 0 && hdr.DIMALTD <= 8 && hdr.DIMALTD !== doc.dimStyle.precision) {
      doc.dimStyle.altPrecision = hdr.DIMALTD;
    }
    if (hdr?.DIMAUNIT === 1 || hdr?.DIMAUNIT === 2 || hdr?.DIMAUNIT === 3) doc.dimStyle.angularUnitFormat = hdr.DIMAUNIT;
    if (Number.isFinite(hdr?.DIMADEC) && hdr.DIMADEC >= 0 && hdr.DIMADEC <= 8 && hdr.DIMADEC !== Math.min(doc.dimStyle.precision, 2)) {
      doc.dimStyle.angularPrecision = hdr.DIMADEC;
    }
    if (Number.isFinite(hdr?.DIMAZIN) && hdr.DIMAZIN >= 1 && hdr.DIMAZIN <= 3) doc.dimStyle.angularZeroSuppression = hdr.DIMAZIN;
  }
  if (!doc.dimStyle.name) doc.dimStyle.name = 'ISO-25';
  // DIMDSEP: the header value is the current setting for new dimensions, also when the style says otherwise.
  const headerDimSep = dimDecimalSeparatorFromFile(hdr?.DIMDSEP);
  const activeRecordSep = matchedTableStyle ? matchedTableStyle.decimalSeparator : headerDimSep;
  if (headerDimSep === ',') doc.dimStyle.decimalSeparator = ',';
  else if (headerDimSep === '.') delete doc.dimStyle.decimalSeparator;
  putTableRecord(dimStylesMap, doc.dimStyle);
  doc.dimStyles = Array.from(dimStylesMap.values());

  // Parse STYLE table entries (preserving fixedTextHeight via dynapi `text_size`, fontFamily, bold, italic, widthFactor, obliqueDeg)
  const textStylesMap = new Map<string, TextStyle>();
  for (const ts of doc.textStyles ?? []) {
    if (ts.name) textStylesMap.set(ts.name.toUpperCase(), { ...ts });
  }
  // The blank drawing's styles and layers give way to the file's own; a second spelling of a file's name does not.
  const starterStyleKeys = new Set(textStylesMap.keys());
  for (const rawTs of ((db.tables as any)?.STYLE?.entries ?? []) as any[]) {
    const sName = typeof rawTs?.name === 'string' ? decodeDxfSymbolName(rawTs.name.trim()) : '';
    if (!sName || (Number(rawTs.standardFlag ?? 0) & 1) !== 0) continue;
    const extra = resolveDwgStyleExtra(rawTs?.handle, sName, styleExtrasMap);
    const rawH = Number(
      (extra && extra.textSize > 0 ? extra.textSize : undefined) ??
        rawTs.fixedTextHeight ??
        rawTs.height ??
        0,
    );
    const rawWf = Number(rawTs.widthFactor ?? 1);
    const rawObl = Number(rawTs.obliqueAngle ?? 0);
    const oblDeg = Number.isFinite(rawObl)
      ? Math.abs(rawObl) <= Math.PI * 0.5 + 0.01 && Math.abs(rawObl) > 0
        ? rawObl * (180 / Math.PI)
        : rawObl
      : 0;
    const fontFile = String(extra?.fontFile || rawTs.font || '').trim();
    const { ttFamily, ttFlags } = extractDwgAcadStyleXdata(rawTs.xdata, String(rawTs.extendedFont ?? '').trim());
    const fontMeta = inferTextStyleFontMeta(fontFile, ttFamily, ttFlags);
    putTableRecord(textStylesMap, {
      name: sName,
      ...importedFont(fontFile, ttFamily, fontMeta),
      fontFamily: fontMeta.fontFamily,
      height: Number.isFinite(rawH) && rawH > 0 ? rawH : 0,
      widthFactor: Number.isFinite(rawWf) && rawWf > 0 ? rawWf : 1,
      obliqueDeg: oblDeg,
      bold: fontMeta.bold,
      italic: fontMeta.italic,
    }, starterStyleKeys);
  }

  // Layers
  const layerMap = new Map<string, Layer>();
  const layerHandleToName = new Map<string, string>();
  for (const l of doc.layers) layerMap.set(l.name.toUpperCase(), l);
  const starterLayerKeys = new Set(layerMap.keys());
  const sourceLayers = new Set<string>();
  for (const entry of db.tables?.LAYER?.entries ?? []) {
    if (!entry.name) continue;
    const layerName = decodeDxfSymbolName(entry.name);
    sourceLayers.add(layerName.toUpperCase());
    const lHandle = String((entry as any).handle ?? '').toUpperCase();
    if (lHandle) layerHandleToName.set(lHandle, layerName);
    const lt = mapLinetype(entry.lineType, true);
    // R13–R2000 LAYER colors are ACI-only (CMC = BS index); LibreDWG-web still reports `color: 0xFFFFFF`
    // for them, which would turn every layer white. Only trust the true color from R2004 (AC1018) on.
    const layerHasTrueColor = !/^AC10(0[2-9]|1[0-5])$/.test(verStr) && !/^MC0\./.test(verStr);
    // From R2004 on, an indexed layer has its index (1–255) and LibreDWG-web reports its color as 0xFFFFFF too;
    // only a true-color layer has index 256. So an index always wins, in every version.
    const indexed = Math.abs(entry.colorIndex ?? 0) >= 1 && Math.abs(entry.colorIndex ?? 0) <= 255;
    const col =
      layerHasTrueColor && !indexed && entry.color && entry.color > 0
        ? dxfTrueColorToHex(entry.color)
        : aciToHex(Math.abs(entry.colorIndex || 7));
    putTableRecord(layerMap, {
      name: layerName,
      color: col,
      colorAci: Math.abs(entry.colorIndex || 7),
      linetype: lt === 'BYLAYER' ? 'CONTINUOUS' : lt,
      ...dwgLinetypeName(entry.lineType, lt),
      lineweight: mapLayerLineweight(entry.lineweight, isPreR2000),
      ...(isDefaultLayerLineweight(entry.lineweight, isPreR2000) ? { lineweightDefault: true as const } : {}),
      visible: !entry.off && (entry.colorIndex ?? 7) >= 0,
      frozen: !!entry.frozen,
      locked: !!entry.locked,
      printable: entry.plotFlag !== 0 && layerName.toUpperCase() !== 'DEFPOINTS',
    }, starterLayerKeys);
  }

  // Blocks & Space separation (`*Model_Space` vs `*Paper_Space*` so Paper Space entities NEVER merge into Model Space!)
  const unitMm =
    detectedUnits === 'in' ? 25.4 : detectedUnits === 'ft' ? 304.8 : detectedUnits === 'cm' ? 10 : detectedUnits === 'm' ? 1000 : 1;
  const convertDwgViewports = (rawVps: any[], paperScaleToMm = 1, layoutViewport?: string): PaperViewport[] => {
    const out: PaperViewport[] = [];
    // LibreDWG numbers views across blocks and reports status 0 for an inactive paper block.
    // Its first entity is the overall view when the layout points to it. Bit 17 still means off.
    const inactive = layoutViewport && rawVps[0]?.handle === layoutViewport && rawVps[0]?.status === 0;
    for (const rv of rawVps) {
      const vpId = Number(rv?.viewportId ?? 0);
      const status = Number(rv?.status ?? 1);
      const flags = Number(rv?.statusBitFlags ?? 0);
      if (vpId === 1 || (inactive ? rv === rawVps[0] : status === 0) || (flags & 131072) !== 0) continue;
      const wRaw = Number(rv?.width ?? 0);
      const hRaw = Number(rv?.height ?? 0);
      if (wRaw <= 1e-4 || hRaw <= 1e-4) continue;
      const wMm = wRaw * paperScaleToMm;
      const hMm = hRaw * paperScaleToMm;
      const cxMm = Number(rv?.viewportCenter?.x ?? 0) * paperScaleToMm;
      const cyMm = Number(rv?.viewportCenter?.y ?? 0) * paperScaleToMm;
      const viewH = Number(rv?.viewHeight ?? 0);
      let scale = 0;
      if (viewH > 1e-6) {
        const rawScale = (viewH * unitMm) / hMm;
        const nearestInt = Math.round(rawScale);
        scale = Math.abs(rawScale - nearestInt) < 1e-3 && nearestInt > 0 ? nearestInt : Number(rawScale.toFixed(4));
      }
      const frozen: string[] = [];
      for (const fid of (rv?.frozenLayerIds ?? []) as string[]) {
        const nm = layerHandleToName.get(String(fid).toUpperCase());
        if (nm) frozen.push(nm);
      }
      const hKey = String(rv?.handle ?? '').trim().toUpperCase().replace(/^0+(?=[0-9A-F])/, '');
      const rawTwist = viewportTwistMap?.get(hKey) ?? (typeof rv?.viewTwistAngle === 'number' ? rv.viewTwistAngle : 0);
      const twistRad = normalizeViewportTwistRad(rawTwist);
      const centerWcs = viewportDcsToWcsCenter(
        { x: Number(rv?.targetPoint?.x ?? 0), y: Number(rv?.targetPoint?.y ?? 0) },
        { x: Number(rv?.displayCenter?.x ?? 0), y: Number(rv?.displayCenter?.y ?? 0) },
        twistRad,
      );
      out.push(viewportSettings(rv, {
        id: createId(),
        x: Number((cxMm - wMm * 0.5).toFixed(3)),
        y: Number((cyMm - hMm * 0.5).toFixed(3)),
        width: Number(wMm.toFixed(3)),
        height: Number(hMm.toFixed(3)),
        camera: {
          x: centerWcs.x,
          y: centerWcs.y,
          zoom: 1,
        },
        scale,
        ...(twistRad !== 0 ? { viewTwistAngle: twistRad } : {}),
        locked: (flags & 16384) !== 0,
        frozenLayers: frozen,
        // The frame's layer: on one that does not print (such as DEFPOINTS) the frame stays off paper.
        ...(() => {
          const ln = decodeDxfSymbolName(String(rv?.layer ?? '').trim());
          return ln && ln !== '0' ? { layer: ln } : {};
        })(),
      }));
    }
    return out;
  };

  // Pre-collect anonymous `*T*` table blocks BEFORE converting Model Space so R2000–R2018 ACAD_TABLE
  // records with empty `cells` can recover their full gridlines and cell texts cleanly!
  const pushAll = <T>(target: T[], items: readonly T[]): void => {
    for (let i = 0; i < items.length; i++) target.push(items[i]);
  };
  const dimCtx = { dimStyles: dimStylesMap, defaultDimStyle: doc.dimStyle, ordinateAxis: ordinateAxisMap, ordinateHorizDir: ordinateHorizDirMap };
  const dwgBudget = createDwgExpansionBudget();
  const anonTableBlocks = new Map<string, CadEntity[]>();
  const allBlockRecs = (db.tables?.BLOCK_RECORD?.entries ?? []) as DwgBlockRecordTableEntry[];
  for (const blk of allBlockRecs) {
    if (!blk.name) continue;
    const upper = decodeDxfSymbolName(blk.name).toUpperCase();
    if (!upper.startsWith('*T')) continue;
    const ents: CadEntity[] = [];
    for (const ce of blk.entities ?? []) {
      pushAll(ents, convertDwgEntity(ce, ang2lnMap, splineWeightsMap, rawTextMap, isPreR2000, undefined, isPreR2007, dimCtx, dwgBudget, exactAttributes));
    }
    if (ents.length > 0) {
      anonTableBlocks.set(upper, ents);
      const recH = String((blk as any).handle ?? '').toUpperCase();
      if (recH) anonTableBlocks.set(`#${recH}`, ents);
    }
  }

  let droppedCount = 0;
  // Per type, for the note when such a drawing is saved again (see DwgSourceLosses).
  const droppedTypes: Record<string, number> = {};
  let tablesLowered = 0;
  // grupper-lagtilstande-gem-01: the file handle each drawing object came from, for the groups of the file.
  const patterns: NonNullable<CadDocument['customHatchPatterns']> = [];
  const sourceHandle = new WeakMap<CadEntity, string>();
  const convertAndTrack = (ce: DwgEntity): CadEntity[] => {
    const tracked = convertTracked(ce);
    const h = String((ce as { handle?: unknown })?.handle ?? '').trim().toUpperCase().replace(/^0+(?=[0-9A-F])/, '');
    if (h) for (const e of tracked) sourceHandle.set(e, h);
    if (tracked.length === 1) {
      const data = (ce as { xdata?: unknown })?.xdata;
      noteDwgModelXdata(tracked[0], data);
      if (Array.isArray(data)) {
        const height = data.find(app => normalizeXdataAppName(app?.appName) === PAPER_HEIGHT_APP);
        if (height?.value?.[0]?.code === 1000) readPaperHeight(tracked[0], height.value[0].value);
      }
    }
    return tracked;
  };
  const convertTracked = (ce: DwgEntity): CadEntity[] => {
    const out = convertDwgEntity(
      ce,
      ang2lnMap,
      splineWeightsMap,
      rawTextMap,
      isPreR2000,
      anonTableBlocks,
      isPreR2007,
      dimCtx,
      dwgBudget,
      exactAttributes,
      patterns,
    );
    if (out.length === 0 && ce?.type && !DWG_AUX_ENTITY_TYPES.has(String(ce.type).toUpperCase())) {
      droppedCount++;
      const type = String(ce.type).toUpperCase();
      droppedTypes[type] = (droppedTypes[type] ?? 0) + 1;
    } else if (out.length && String(ce?.type).toUpperCase() === 'ACAD_TABLE') tablesLowered++;
    // Remember a height (Z) that was flattened away, so Pre-Export Check can report it (like the DXF import).
    const z = dwgRawElevation(ce);
    return z > 1e-9 ? out.map((e) => ({ ...e, importedZ: z })) : out;
  };

  const blocks: Record<string, BlockDefinition> = {};
  let modelSpaceBlockEnts: CadEntity[] | null = null;
  let hasModelSpaceRawEnts = false;
  const paperByName = new Map<string, CadEntity[]>();
  const paperVpsByName = new Map<string, any[]>();
  const paperByHandle = new Map<string, { name: string; layoutHandle: string; entities: CadEntity[]; rawViewports: any[] }>();
  let totalPaperEntCount = 0;
  for (const blk of allBlockRecs) {
    if (!blk.name) continue;
    const decodedBlkName = decodeDxfSymbolName(blk.name);
    const upper = decodedBlkName.toUpperCase();
    if (upper === '*MODEL_SPACE') {
      if ((blk.entities?.length ?? 0) > 0) hasModelSpaceRawEnts = true;
      modelSpaceBlockEnts = (blk.entities ?? []).flatMap((ce) => convertAndTrack(ce));
      continue;
    }
    if (upper === '*PAPER_SPACE' || /^\*PAPER_SPACE(\d+)$/.test(upper)) {
      const rawVps: any[] = [];
      const pEnts: CadEntity[] = [];
      for (const ce of blk.entities ?? []) {
        if (ce.type === 'VIEWPORT') {
          rawVps.push(ce);
        } else {
          pushAll(pEnts, convertAndTrack(ce));
        }
      }
      paperByName.set(upper, pEnts);
      if (rawVps.length > 0) paperVpsByName.set(upper, rawVps);
      totalPaperEntCount += pEnts.length;
      const recHandle = String((blk as any).handle ?? '').toUpperCase();
      const lytHandle = String((blk as any).layout ?? '').toUpperCase();
      if (recHandle) {
        paperByHandle.set(recHandle, { name: upper, layoutHandle: lytHandle, entities: pEnts, rawViewports: rawVps });
      }
      continue;
    }
    if (upper.startsWith('*D') || upper === '*F2D_LYT') continue;
    const basePt = { x: blk.basePoint?.x ?? 0, y: blk.basePoint?.y ?? 0 };
    const attDefs: NonNullable<BlockDefinition['attDefs']> = [];
    const attDefHandles: number[] = [];
    const preconvertedAnon = upper.startsWith('*T') ? anonTableBlocks.get(upper) : undefined;
    const childEntities: CadEntity[] = preconvertedAnon ? [...preconvertedAnon] : [];
    for (const ce of blk.entities ?? []) {
      if (ce.type === 'ATTDEF') {
        const ae = ce as any;
        const txtObj = ae.text && typeof ae.text === 'object' ? ae.text : ae;
        const tag = decodeDxfSymbolName(String(ae.tag ?? '').trim());
        const prompt = decodeAutoCadText(String(ae.prompt ?? ''));
        const handleKey = String(ae.handle ?? '').toUpperCase();
        const dynDefault = handleKey ? rawTextMap?.get(handleKey) : undefined;
        const rawDefault =
          dynDefault !== undefined
            ? dynDefault
            : typeof ae.text === 'string'
              ? ae.text
              : typeof txtObj.text === 'string'
                ? txtObj.text
                : '';
        const defaultValue = decodeAutoCadText(rawDefault);
        if (tag) {
          const flipOcsX = Number(txtObj.extrusionDirection?.z ?? ae.extrusionDirection?.z ?? 1) < -0.5;
          const ocsX = (x: number): number => (flipOcsX ? -x : x);
          const hAlign = Number(txtObj.halign ?? ae.halign ?? 0);
          const vAlign = Number(txtObj.valign ?? ae.valign ?? 0);
          const align: 'left' | 'center' | 'right' =
            hAlign === 1 || hAlign === 4 ? 'center' : hAlign === 2 ? 'right' : 'left';
          const isAlignedOrFit = hAlign === 3 || hAlign === 5;
          const endPt = txtObj.endPoint ?? ae.endPoint;
          const startPt = txtObj.startPoint ?? ae.startPoint ?? ae.insertionPoint;
          const useEnd = !isAlignedOrFit && (hAlign !== 0 || vAlign !== 0) && Boolean(endPt);
          const anchorPt = useEnd ? endPt : startPt;
          const ax = anchorPt ? ocsX(Number(anchorPt.x) || 0) : basePt.x;
          const ay = anchorPt ? Number(anchorPt.y) || 0 : basePt.y;
          const rawH = Number(txtObj.textHeight ?? ae.textHeight);
          const height = Math.max(1e-4, Number.isFinite(rawH) && rawH > 0 ? rawH : 10);
          const rawRot = Number(txtObj.rotation ?? ae.rotation ?? 0) || 0;
          const rotation = flipOcsX ? normalizeAngle(-rawRot) : rawRot;
          const vShift = hAlign === 4 || vAlign === 2 ? -0.5 * height : vAlign === 3 ? -height : 0;
          const worldX = vShift !== 0 ? ax - Math.sin(rotation) * vShift : ax;
          const worldY = vShift !== 0 ? ay + Math.cos(rotation) * vShift : ay;
          const invisible = (Number(ae.flags ?? 0) & 1) !== 0;
          const constant = (Number(ae.flags ?? 0) & 2) !== 0;
          const attStyle = decodeDxfSymbolName(String(txtObj.styleName ?? ae.styleName ?? '').trim()) || undefined;
          const attWf = Number(txtObj.xScale ?? ae.xScale);
          const attObl = Number(txtObj.obliqueAngle ?? ae.obliqueAngle);
          const attLayer = decodeDxfSymbolName(String(ae.layer ?? '').trim()) || undefined;
          const attColor = mapColor(ae.colorIndex, ae.color);
          attDefHandles.push(parseInt(handleKey, 16));
          attDefs.push({
            tag,
            prompt: prompt || tag,
            defaultValue,
            position: { x: worldX - basePt.x, y: worldY - basePt.y },
            height,
            rotation,
            ...(align !== 'left' ? { align } : {}),
            ...(invisible ? { invisible: true } : {}),
            ...(constant ? { constant: true } : {}),
            ...((Number(ae.flags ?? 0) & ~3 & 0xff) > 0 ? { otherFlags: Number(ae.flags ?? 0) & ~3 & 0xff } : {}),
            ...(attStyle ? { styleName: attStyle } : {}),
            ...(Number.isFinite(attWf) && attWf > 0 && Math.abs(attWf - 1) > 1e-9 ? { widthFactor: attWf } : {}),
            ...(Number.isFinite(attObl) && Math.abs(attObl) > 1e-6 ? { obliqueDeg: attObl * (180 / Math.PI) } : {}),
            ...(attLayer && attLayer !== '0' ? { layer: attLayer } : {}),
            ...(attColor && attColor !== 'BYLAYER' ? { color: attColor } : {}),
          });
        }
        continue;
      }
      if (!preconvertedAnon) {
        const converted = convertAndTrack(ce);
        if (ce.type === 'DIMENSION' && converted[0]?.type === 'dimension') {
          restoreBlockDimensionSpace(converted[0], doc, Number((ce as DwgDimensionEntity).measurement));
        }
        pushAll(childEntities, converted);
      }
    }
    // R13–R2000 blocks: LibreDWG's walk of the block's entity chain skips every ATTDEF but the last, so the others
    // arrive afterwards and the order of the attribute definitions (the order of the prompts) changes on every DWG
    // save. Put them back in the file's object order. R2004+ keeps an explicit owned-entity list that is already right.
    if (attDefs.length > 1 && /^AC101[2-5]$/.test(verStr) && attDefHandles.every(Number.isFinite)) {
      const order = attDefs.map((ad, i) => ({ ad, h: attDefHandles[i] })).sort((x, y) => x.h - y.h);
      order.forEach(({ ad }, i) => { attDefs[i] = ad; });
    }
    if (childEntities.length === 0 && attDefs.length === 0 && upper.startsWith('*')) continue;
    if (decodedBlkName === '__proto__' || decodedBlkName === 'constructor' || decodedBlkName === 'prototype') continue;
    blocks[decodedBlkName] = {
      name: decodedBlkName,
      basePoint: basePt,
      description: blk.description,
      entities: childEntities,
      ...(attDefs.length > 0 ? { attDefs } : {}),
    };
  }

  // Model Space Entities (use `*Model_Space` BLOCK_RECORD whenever it held raw entities — even if all were dropped —
  // so unsupported entities are NEVER double-counted via `db.entities` fallback!)
  const entities: CadEntity[] =
    modelSpaceBlockEnts && (hasModelSpaceRawEnts || modelSpaceBlockEnts.length > 0 || totalPaperEntCount > 0)
      ? modelSpaceBlockEnts
      : (db.entities ?? []).flatMap((ent) => convertAndTrack(ent));

  // Native AutoCAD LAYOUT objects (preserving multi-sheet names, paper sizes, tab order, and 1-to-1 Paper Space entities)
  const makeDwgSheet = (index: number, sheetName?: string, paperW = 420, paperH = 297): LayoutConfig => {
    const inferred = inferPaperSizeFromMm(paperW, paperH);
    return {
      id: `layout-${index + 1}`,
      name: sheetName || `Layout ${index + 1} (${inferred.paperSize})`,
      paperSize: inferred.paperSize,
      orientation: inferred.orientation,
      scale: 0,
      monochrome: false,
      showTitleBlock: true,
      title: doc.name,
      autoTitle: doc.name,
      // No demo title-block text on imported sheets (the user fills in their own).
      author: '',
      drawingNumber: '',
      revision: '',
      paperEntities: [],
    };
  };

  const rawNativeLayouts = (((db.objects as any)?.LAYOUT ?? []) as any[]).filter((lyt) => {
    const nm = decodeDxfSymbolName(String(lyt?.layoutName ?? '')).trim();
    const psId = String(lyt?.paperSpaceTableId ?? '').toUpperCase();
    const matched = psId ? paperByHandle.get(psId) : undefined;
    if (matched?.name === '*MODEL_SPACE') return false;
    if (nm.toUpperCase() === 'MODEL' && !matched) return false;
    return nm.length > 0 || Boolean(matched);
  });

  const appNames = (((db.tables as any)?.APPID?.entries ?? []) as Array<{ name?: unknown }>).map(
    (a) => String(a?.name ?? '').trim().toUpperCase(),
  );
  const writtenByDesk2d = appNames.includes(DESK2D_DWG_APPID);
  if (rawNativeLayouts.length > 0) {
    const ordered = [...rawNativeLayouts].sort(
      (a, b) => Number(a?.tabOrder ?? 999) - Number(b?.tabOrder ?? 999),
    );
    doc.layouts = ordered.map((lyt, idx) => {
      const sheetName = decodeDxfSymbolName(String(lyt?.layoutName ?? '')).trim() || `Layout ${idx + 1}`;
      const lytHandle = String(lyt?.handle ?? '').toUpperCase();
      const ps = lytHandle ? layoutPlotMap?.get(lytHandle) : undefined;
      const sizeW = ps?.paperWidth || Number(lyt?.paperWidth ?? 0);
      const sizeH = ps?.paperHeight || Number(lyt?.paperHeight ?? 0);
      // toast-over-gembanner-01 (S4): no paper size, but the file still names the paper: keep that paper.
      const media = sizeW > 10 && sizeH > 10 ? null : paperFromMediaName(ps?.mediaName);
      const plotW = media ? media.w : sizeW;
      const plotH = media ? media.h : sizeH;
      const plotRot = ps?.plotRotation ?? Number(lyt?.plotRotation ?? 0);
      const plotPaperUnit = ps?.plotPaperUnit;
      const limW = Math.abs(Number(lyt?.maxLimit?.x ?? 0) - Number(lyt?.minLimit?.x ?? 0));
      const limH = Math.abs(Number(lyt?.maxLimit?.y ?? 0) - Number(lyt?.minLimit?.y ?? 0));
      // Autodesk AcDbPlotSettings: `44/45` are physical media width/height in mm; `73` rotates 90°/270° CCW (swapping W/H).
      let w = 420;
      let h = 297;
      if (plotW > 10 && plotH > 10) {
        const swap = plotRot === 1 || plotRot === 3;
        w = swap ? plotH : plotW;
        h = swap ? plotW : plotH;
      } else if (limW > 1 && limH > 1) {
        const isInchLimits =
          plotPaperUnit === 0 ||
          (plotPaperUnit === undefined && detectedUnits === 'in' && Math.max(limW, limH) <= 60);
        const factor = isInchLimits ? 25.4 : 1;
        w = limW * factor;
        h = limH * factor;
      }
      const sheet = makeDwgSheet(idx, sheetName, w, h);
      // The file gives no paper for this sheet: it keeps the guessed size, and the open says so.
      if (!(plotW > 10 && plotH > 10)) noteGuessedSheetPaper(doc, sheet.name);
      // ark-tommer-forkert-01: objects, viewports and sheet size in the same unit (mm), as for DXF.
      const fromPlot = plotW > 10 && plotH > 10;
      // Desk2D keeps sheets in mm; until 1.0.0-beta.38 its DWG writer still stamped inch paper units on the sheets of an
      // inch drawing, so a DWG written by Desk2D (DESK2D application id) is never converted again.
      const sheetUnitMm = writtenByDesk2d ? 1 : paperUnitMm({ plotPaperUnits: plotPaperUnit, scaleNum: ps?.scaleNum, scaleDen: ps?.scaleDen, paperW: fromPlot ? w : 0, paperH: fromPlot ? h : 0, limW, limH });
      const psId = String(lyt?.paperSpaceTableId ?? '').toUpperCase();
      let matched = psId ? paperByHandle.get(psId) : undefined;
      if (!matched && lytHandle) {
        for (const entry of paperByHandle.values()) {
          if (entry.layoutHandle === lytHandle) {
            matched = entry;
            break;
          }
        }
      }
      if (!matched) {
        const fallbackBlkName = idx === 0 ? '*PAPER_SPACE' : `*PAPER_SPACE${idx - 1}`;
        const ents = paperByName.get(fallbackBlkName);
        if (ents && ents.length > 0) sheet.paperEntities = paperEntitiesToMm([...ents], sheetUnitMm, doc);
        const vps = convertDwgViewports(paperVpsByName.get(fallbackBlkName) ?? [], sheetUnitMm);
        if (vps.length > 0) sheet.viewports = vps;
      } else {
        if (matched.entities.length > 0) sheet.paperEntities = paperEntitiesToMm([...matched.entities], sheetUnitMm, doc);
        const vps = convertDwgViewports(matched.rawViewports, sheetUnitMm, lyt.viewportId);
        if (vps.length > 0) sheet.viewports = vps;
      }
      return sheet;
    });
  } else if (totalPaperEntCount > 0 || paperVpsByName.size > 0) {
    // Fallback without OBJECTS/LAYOUT: order `*Paper_Space` first, then numeric `*Paper_Space{N}` sequentially
    const allKeys = new Set<string>([
      ...Array.from(paperByName.entries()).filter(([, pEnts]) => pEnts.length > 0).map(([k]) => k),
      ...Array.from(paperVpsByName.entries())
        .filter(([, vps]) => convertDwgViewports(vps).length > 0)
        .map(([k]) => k),
    ]);
    const nonEmptyPaper = Array.from(allKeys).sort((a, b) => {
      if (a === '*PAPER_SPACE') return -1;
      if (b === '*PAPER_SPACE') return 1;
      const na = parseInt(/^\*PAPER_SPACE(\d+)$/.exec(a)?.[1] ?? '0', 10);
      const nb = parseInt(/^\*PAPER_SPACE(\d+)$/.exec(b)?.[1] ?? '0', 10);
      return na - nb;
    });
    let nextExtraSlot = 1;
    for (const blkName of nonEmptyPaper) {
      const targetIdx = blkName === '*PAPER_SPACE' ? 0 : nextExtraSlot++;
      while (doc.layouts.length <= targetIdx) {
        doc.layouts.push(makeDwgSheet(doc.layouts.length));
      }
      const pEnts = paperByName.get(blkName);
      if (pEnts && pEnts.length > 0) {
        doc.layouts[targetIdx].paperEntities = [...(doc.layouts[targetIdx].paperEntities ?? []), ...pEnts];
      }
      const vps = convertDwgViewports(paperVpsByName.get(blkName) ?? []);
      if (vps.length > 0) {
        doc.layouts[targetIdx].viewports = vps;
      }
    }
  }

  // Ensure every referenced layer (Model Space & Paper Space) exists
  const allRefEntities: CadEntity[] = [
    ...entities,
    ...doc.layouts.flatMap((l) => l.paperEntities ?? []),
  ];
  for (const e of allRefEntities) {
    if (!layerMap.has(e.layer.toUpperCase())) {
      layerMap.set(e.layer.toUpperCase(), {
        name: e.layer,
        color: '#e6edf3',
        linetype: 'CONTINUOUS',
        lineweight: 0.25,
        visible: true,
        frozen: false,
        locked: false,
        printable: true,
      });
    }
  }

  if (textStylesMap.size > 0) {
    doc.textStyles = Array.from(textStylesMap.values());
  }

  doc.layers = Array.from(layerMap.values());
  doc.blocks = blocks;
  doc.entities = entities;
  keepStyleDecimalSeparator(doc, doc.dimStyle.name, activeRecordSep, headerDimSep);
  // An older Desk2D stored its own line spacing in MTEXT; today's registers DESK2D_TEXTCAP and stores the AutoCAD factor.
  if (writtenByDesk2d && !appNames.includes(DESK2D_TEXT_CAP_APPID)) {
    restoreLegacyDesk2dMTextSpacing([
      entities,
      ...Object.values(blocks).map((b) => b.entities),
      ...doc.layouts.flatMap((l) => (l.paperEntities ? [l.paperEntities] : [])),
    ]);
  }
  doc.layers = withoutUnusedStarterLayers(doc, sourceLayers);
  settleFileLinetypes(doc, dwgReplaced);
  // maal-paa-valgt-lag-01: the file's current layer (CLAYER), as for DXF, so new objects go where the drawing left off.
  const clayer = typeof hdr?.CLAYER === 'string' ? decodeDxfSymbolName(hdr.CLAYER.trim()) : '';
  const currentHit = clayer ? doc.layers.find((l) => l.name.toLowerCase() === clayer.toLowerCase()) : undefined;
  if (currentHit) doc.currentLayer = currentHit.name;
  restoreDesk2dDynamicInserts(doc);
  if (patterns.length) doc.customHatchPatterns = patterns;
  if (fills) {
    if (!fills.frame) hideMaskFrames(doc);
    restoreHatchLinks(doc, fills.links, e => sourceHandle.get(e));
  }
  applyDwgGroupsAndLayerStates(doc, db, sourceHandle, layerHandleToName);
  // blok-beskaering-01: XCLIP of a block or XREF, before the XREFs Desk2D wrote are made XREFs again.
  applyDwgBlockClips(doc, db, allBlockRecs, sourceHandle);
  // After the groups: an XREF keeps the group of the INSERT it was written as.
  restoreXrefsFromBlocks(doc, (ins) => desk2dXrefMeta.get(ins), decodeDxfSymbolName, XREF_LAYER_SEPARATOR);
  // A sheet with its own title block never gets Desk2D's printed on top of it.
  applyOwnTitleBlockDefault(doc, doc.layouts);
  // maal-kobling-dxf-dwg-01: after the groups, which find their objects by the objects read.
  if (dimAssocs?.length || wblock) {
    const byHandle = dwgObjectsByHandle(doc, sourceHandle);
    if (wblock) restoreWblockData(doc, wblock, byHandle);
    if (dimAssocs?.length) applyFileDimensionAssociations(doc, dimAssocs, byHandle);
  }
  // billede-i-dxf-01: each picture gets the file its IMAGEDEF names (relative, or only the name).
  const imageDefs = new Map<string, { file: string }>();
  for (const d of ((db.objects as { IMAGEDEF?: Array<{ handle?: unknown; fileName?: unknown }> } | undefined)?.IMAGEDEF ?? [])) {
    const handle = String(d?.handle ?? '').trim().toUpperCase().replace(/^0+(?=[0-9A-F])/, '');
    if (handle) imageDefs.set(handle, { file: typeof d.fileName === 'string' ? d.fileName : '' });
  }
  resolveImageFiles(doc, imageDefs);
  return { doc, droppedCount, droppedTypes, tablesLowered };
}

/** The drawing objects (model space and sheets) by the file handle they came from. */
function dwgObjectsByHandle(doc: CadDocument, sourceHandle: WeakMap<CadEntity, string>): Map<string, CadEntity[]> {
  const byHandle = new Map<string, CadEntity[]>();
  for (const list of [doc.entities, ...(doc.layouts ?? []).map((l) => l.paperEntities ?? [])]) {
    for (const e of list) {
      const h = sourceHandle.get(e);
      if (!h) continue;
      const at = byHandle.get(h);
      if (at) at.push(e);
      else byHandle.set(h, [e]);
    }
  }
  return byHandle;
}

/**
 * blok-beskaering-01: the clip (SPATIAL_FILTER) of each clipped INSERT, found through its ACAD_FILTER dictionaries, as
 * from DXF. What reading could not show or read is counted for the note on opening (`replaced.blockClips`).
 */
function applyDwgBlockClips(doc: CadDocument, db: DwgDatabase, blockRecs: readonly DwgBlockRecordTableEntry[],
  sourceHandle: WeakMap<CadEntity, string>): void {
  const objects = ((db as { objects?: Record<string, unknown> }).objects ?? {}) as Record<string, unknown[] | undefined>;
  const insertXdicts = new Map<string, string>();
  const noteInsert = (ent: unknown) => {
    const e = ent as { type?: unknown; handle?: unknown; ownerDictionaryHardId?: unknown } | null;
    if (e?.type === 'INSERT' && e.ownerDictionaryHardId !== undefined && e.ownerDictionaryHardId !== false && e.ownerDictionaryHardId !== 0) {
      insertXdicts.set(dwgHandleText(e.handle), dwgHandleText(e.ownerDictionaryHardId));
    }
  };
  for (const e of (db.entities ?? []) as unknown[]) noteInsert(e);
  for (const br of blockRecs) for (const e of ((br as { entities?: unknown[] }).entities ?? [])) noteInsert(e);
  const raw = (objects.SPATIAL_FILTER ?? []) as Array<Record<string, unknown>>;
  if (!raw.length && !insertXdicts.size) return;
  const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : NaN);
  const p3 = (v: unknown) => {
    const p = v as { x?: unknown; y?: unknown; z?: unknown } | null;
    return { x: num(p?.x), y: num(p?.y), z: num(p?.z ?? 0) };
  };
  const filters: FileSpatialFilter[] = raw.map((f) => ({
    handle: dwgHandleText(f.handle),
    owner: dwgHandleText(f.ownerHandle),
    points: ((f.vertices ?? []) as unknown[]).map((v) => { const p = p3(v); return { x: p.x, y: p.y }; }),
    inverse: ((f.invertBlockMatrix ?? []) as unknown[]).map(num),
    transform: ((f.matrix ?? []) as unknown[]).map(num),
    origin: p3(f.origin),
    normal: p3(f.extrusionDirection ?? { x: 0, y: 0, z: 1 }),
    shown: f.clipBoundaryVisible !== false,
    ...(f.frontClippingPlaneFlag ? { front: num(f.frontClippingPlaneDistance) } : {}),
    ...(f.backClippingPlaneFlag ? { back: num(f.backClippingPlaneDistance) } : {}),
  }));
  const dicts = new Map<string, { owner: string; entries: Array<[string, string]> }>();
  for (const d of (objects.DICTIONARY ?? []) as Array<{ handle?: unknown; ownerHandle?: unknown; entries?: Record<string, unknown> }>) {
    dicts.set(dwgHandleText(d.handle), { owner: dwgHandleText(d.ownerHandle),
      entries: Object.entries(d.entries ?? {}).map(([k, v]) => [decodeDxfSymbolName(k), dwgHandleText(v)]) });
  }
  const xrecords = new Map<string, { owner: string; data: Array<{ code: number; value: unknown }> }>();
  for (const x of (objects.XRECORD ?? []) as Array<{ handle?: unknown; ownerHandle?: unknown; data?: Array<{ code?: unknown; value?: unknown }> }>) {
    const data = (x.data ?? []).map((p) => ({ code: Number(p.code), value: p.value }));
    if (data.some((d) => d.code === 102)) xrecords.set(dwgHandleText(x.handle), { owner: dwgHandleText(x.ownerHandle), data });
  }
  const note = applyFileClipFilters(doc, fileClipFilters({ filters, dicts, xrecords, insertXdicts }), (e) => sourceHandle.get(e));
  if (hasBlockClipReadNote(note) && dwgReplaced) dwgReplaced.blockClips = note;
}

/** A handle as upper-case hex without leading zeros (LibreDWG gives strings, numbers or bigints). */
function dwgHandleText(v: unknown): string {
  const raw = typeof v === 'bigint' || typeof v === 'number' ? v.toString(16) : String(v ?? '');
  return raw.trim().toUpperCase().replace(/^0+(?=[0-9A-F])/, '');
}

/**
 * grupper-lagtilstande-gem-01: the GROUP objects of ACAD_GROUP become Desk2D groups, and the layer states of
 * ACAD_LAYERSTATES become Desk2D layer states (read the same way as from DXF).
 */
function applyDwgGroupsAndLayerStates(doc: CadDocument, db: DwgDatabase, sourceHandle: WeakMap<CadEntity, string>,
  layerHandleToName: ReadonlyMap<string, string>): void {
  const objects = ((db as { objects?: Record<string, unknown> }).objects ?? {}) as Record<string, unknown[] | undefined>;
  const dicts = new Map<string, Array<[string, string]>>();
  for (const d of (objects.DICTIONARY ?? []) as Array<{ handle?: unknown; entries?: Record<string, unknown> }>) {
    dicts.set(dwgHandleText(d.handle), Object.entries(d.entries ?? {}).map(([k, v]) => [decodeDxfSymbolName(k), dwgHandleText(v)]));
  }
  const groups = new Map<string, { description: string; unnamed: boolean; selectable: boolean; handles: string[] }>();
  for (const g of (objects.GROUP ?? []) as Array<{ handle?: unknown; description?: unknown; unnamed?: unknown; selectable?: unknown; objectHandles?: unknown[] }>) {
    groups.set(dwgHandleText(g.handle), {
      description: decodeDxfSymbolName(String(g.description ?? '')),
      unnamed: !!g.unnamed,
      selectable: g.selectable !== false,
      handles: (g.objectHandles ?? []).map(dwgHandleText),
    });
  }
  const xrecords = new Map<string, Array<{ code: number; value: string | number }>>();
  for (const x of (objects.XRECORD ?? []) as Array<{ handle?: unknown; data?: Array<{ code?: unknown; value?: unknown }> }>) {
    xrecords.set(dwgHandleText(x.handle), (x.data ?? []).map((p) => {
      const code = Number(p.code);
      const v = p.value;
      const value = code === 330 || code === 331 || code === 340 || code === 350 || code === 360 ? dwgHandleText(v)
        : typeof v === 'bigint' ? Number(v) : typeof v === 'number' ? v : String(v ?? '');
      return { code, value };
    }));
  }
  if (!groups.size && !xrecords.size) return;
  const byHandle = dwgObjectsByHandle(doc, sourceHandle);
  const layerName = new Map([...layerHandleToName].map(([h, n]) => [dwgHandleText(h), n]));
  const ltypes = new Map<string, string>();
  for (const t of ((db as { tables?: { LTYPE?: { entries?: Array<{ handle?: unknown; name?: unknown }> } } }).tables?.LTYPE?.entries ?? [])) {
    if (t.name) ltypes.set(dwgHandleText(t.handle), String(t.name));
  }
  applyFileObjects(doc, {
    dicts, groups, xrecords, byHandle, replaced: dwgReplaced,
    layerName: (h) => layerName.get(h),
    linetype: (h) => {
      const lt = ltypes.get(h);
      if (!lt) return undefined;
      // Not counted again: the LAYER table already said what replaced this linetype.
      const mapped = mapDwgLinetype(lt);
      return mapped === 'BYLAYER' ? 'CONTINUOUS' : mapped;
    },
  });
}

/**
 * Autodesk Inventor `.dwg` drawings place 2D sheet views, borders, title blocks, and annotations using
 * `ACIDBLOCKREFERENCE` (`AcIdBlockReference`, a subclass of `AcDbBlockReference` / `INSERT`), which
 * `@mlightcad/libredwg-web`'s `convertEx` omits. Recover every `ACIDBLOCKREFERENCE` directly via
 * LibreDWG's dynapi and inject it as an equivalent `INSERT` into its owning `BLOCK_RECORD` entry.
 */
function injectInventorBlockReferences(libredwg: LibreDwg, dwgPtr: number, database: DwgDatabase): void {
  try {
    const ld = libredwg as any;
    const blockRecs = (database?.tables?.BLOCK_RECORD?.entries ?? []) as DwgBlockRecordTableEntry[];
    if (blockRecs.length === 0) return;

    const blockByHandle = new Map<string, DwgBlockRecordTableEntry>();
    const blockByUpperName = new Map<string, DwgBlockRecordTableEntry>();
    for (const br of blockRecs) {
      const h = String((br as any).handle ?? '').trim().toUpperCase();
      if (h) blockByHandle.set(h, br);
      if (br.name) blockByUpperName.set(String(br.name).trim().toUpperCase(), br);
    }

    const numObjs = Number(ld.dwg_get_num_objects?.(dwgPtr) ?? 0);
    if (!numObjs) return;

    for (let i = 0; i < numObjs; i++) {
      const obj = ld.dwg_get_object?.(dwgPtr, i);
      if (!obj) continue;
      // Fixed type 49 is DWG_TYPE_BLOCK_HEADER
      const dxfName = String(ld.dwg_object_get_dxfname?.(obj) ?? ld.dwg_object_get_name?.(obj) ?? '').toUpperCase();
      if (dxfName !== 'BLOCK_HEADER') continue;

      const bhTio = ld.dwg_object_to_object_tio?.(obj);
      if (!bhTio) continue;
      const rawOwnerName = String(ld.dwg_dynapi_entity_data?.(bhTio, 'name') ?? '').trim();
      const ownerBlk = blockByUpperName.get(rawOwnerName.toUpperCase());
      if (!ownerBlk) continue;

      let cur = ld.get_first_owned_entity?.(obj);
      while (cur) {
        const curName = String(ld.dwg_object_get_dxfname?.(cur) ?? ld.dwg_object_get_name?.(cur) ?? '').toUpperCase();
        if (curName === 'ACIDBLOCKREFERENCE') {
          const etio = ld.dwg_object_to_entity_tio?.(cur);
          if (etio) {
            const bhRef = ld.dwg_dynapi_entity_data?.(etio, 'block_header');
            const targetAbs = bhRef ? Number(ld.dwg_ref_get_absref?.(bhRef) ?? 0) : 0;
            const targetHex = targetAbs > 0 ? targetAbs.toString(16).toUpperCase() : '';
            const targetBlk = targetHex ? blockByHandle.get(targetHex) : undefined;
            if (targetBlk?.name) {
              const insPt = ld.dwg_dynapi_entity_data?.(etio, 'ins_pt') as { x?: number; y?: number; z?: number } | null;
              const sc = ld.dwg_dynapi_entity_data?.(etio, 'scale') as { x?: number; y?: number; z?: number } | null;
              const rot = Number(ld.dwg_dynapi_entity_data?.(etio, 'rotation') ?? 0) || 0;
              const ext = ld.dwg_dynapi_entity_data?.(etio, 'extrusion') as { x?: number; y?: number; z?: number } | null;
              const layerRef = ld.dwg_dynapi_common_value?.(etio, 'layer')?.data;
              const layerObj = layerRef ? ld.dwg_ref_object?.(dwgPtr, layerRef) : null;
              const layerTio = layerObj ? ld.dwg_object_to_object_tio?.(layerObj) : null;
              const layerName = layerTio
                ? String(ld.dwg_dynapi_entity_data?.(layerTio, 'name') ?? '0').trim() || '0'
                : '0';
              const colorObj = ld.dwg_dynapi_common_value?.(etio, 'color')?.data as
                | { index?: number; rgb?: number; method?: number }
                | undefined;
              const trueColor = colorObj && Number(colorObj.rgb) > 0 && Number(colorObj.method) === 0xc2
                ? Number(colorObj.rgb) & 0xffffff
                : undefined;
              const colorIndex = colorObj && typeof colorObj.index === 'number' ? colorObj.index : 256;
              const syntheticInsert: DwgInsertEntity = {
                type: 'INSERT',
                name: targetBlk.name,
                layer: layerName,
                colorIndex,
                ...(trueColor !== undefined ? { color: trueColor } : {}),
                insertionPoint: {
                  x: Number(insPt?.x) || 0,
                  y: Number(insPt?.y) || 0,
                  z: Number(insPt?.z) || 0,
                },
                xScale: Number(sc?.x) || 1,
                yScale: Number(sc?.y) || 1,
                zScale: Number(sc?.z) || 1,
                rotation: rot,
                extrusionDirection: {
                  x: Number(ext?.x) || 0,
                  y: Number(ext?.y) || 0,
                  z: ext && Number.isFinite(Number(ext.z)) ? Number(ext.z) : 1,
                },
              } as DwgInsertEntity;
              if (!Array.isArray(ownerBlk.entities)) {
                (ownerBlk as any).entities = [];
              }
              ownerBlk.entities.push(syntheticInsert);
            }
          }
        }
        cur = ld.get_next_owned_entity?.(obj, cur);
      }
    }
  } catch {
    // Ignore optional dynapi probe failure so standard DWG imports never break
  }
}

/**
 * Pre-conversion safety scanner that checks raw LibreDWG `DWG_TYPE_TABLE` (722) and
 * `DWG_TYPE_MINSERT` (8) row/column counts via dynapi BEFORE `libredwg.convertEx(dwgPtr)`
 * materializes potentially huge rowHeight/colWidth/cell arrays in JS/WASM memory.
 */
export function validateDwgPtrBudgets(libredwg: LibreDwg, dwgPtr: number): void {
  const ld = libredwg as any;
  if (
    typeof ld?.dwg_get_num_objects !== 'function' ||
    typeof ld?.dwg_get_object !== 'function' ||
    typeof ld?.dwg_object_get_fixedtype !== 'function' ||
    typeof ld?.dwg_object_to_entity_tio !== 'function' ||
    typeof ld?.dwg_dynapi_entity_data !== 'function'
  ) {
    return;
  }
  const DWG_TYPE_MINSERT = 8;
  const DWG_TYPE_TABLE = 722;
  let tableCellsRemaining = MAX_DWG_TABLE_CELLS;
  let minsertRemaining = MAX_DWG_MINSERT_INSTANCES;

  const numObjs = Number(ld.dwg_get_num_objects(dwgPtr) ?? 0);
  if (!Number.isFinite(numObjs) || numObjs <= 0) return;

  for (let i = 0; i < numObjs; i++) {
    const obj = ld.dwg_get_object(dwgPtr, i);
    if (!obj) continue;
    const fixedtype = Number(ld.dwg_object_get_fixedtype(obj));
    const dxfname =
      typeof ld.dwg_object_get_dxfname === 'function'
        ? String(ld.dwg_object_get_dxfname(obj) ?? '').toUpperCase()
        : '';

    if (fixedtype === DWG_TYPE_TABLE || dxfname === 'ACAD_TABLE') {
      const tio = ld.dwg_object_to_entity_tio(obj);
      if (!tio) continue;
      const rawRows = Math.max(1, Math.trunc(Number(ld.dwg_dynapi_entity_data(tio, 'num_rows')) || 1));
      const rawCols = Math.max(1, Math.trunc(Number(ld.dwg_dynapi_entity_data(tio, 'num_cols')) || 1));
      const needed = rawRows * rawCols;
      if (
        rawCols > MAX_DWG_TABLE_COLS ||
        rawRows > MAX_DWG_TABLE_ROWS ||
        !Number.isSafeInteger(needed) ||
        needed > tableCellsRemaining
      ) {
        throw new TableImportLimitError(
          `DWG import aborted [ERR_DWG_TABLE_BUDGET]: ACAD_TABLE (${rawRows}x${rawCols}) exceeds document safety budget (${MAX_DWG_TABLE_CELLS} cells).`,
        );
      }
      tableCellsRemaining -= needed;
    } else if (fixedtype === DWG_TYPE_MINSERT) {
      const tio = ld.dwg_object_to_entity_tio(obj);
      if (!tio) continue;
      const rawRows = Math.max(1, Math.trunc(Number(ld.dwg_dynapi_entity_data(tio, 'num_rows')) || 1));
      const rawCols = Math.max(1, Math.trunc(Number(ld.dwg_dynapi_entity_data(tio, 'num_cols')) || 1));
      if (rawCols > 1 || rawRows > 1) {
        const needed = rawRows * rawCols;
        if (!Number.isSafeInteger(needed) || needed > minsertRemaining) {
          throw new Error(
            `DWG import aborted [ERR_DWG_MINSERT_BUDGET]: MINSERT (${rawCols}x${rawRows}) exceeds document safety budget (${MAX_DWG_MINSERT_INSTANCES} instances).`,
          );
        }
        minsertRemaining -= needed;
      }
    }
  }
}

/**
 * What reading a DWG from another program left out or lowered, counted while reading (R13 and later; older files are
 * read through DXF and are not counted). `dropped` is per entity type; `omitted3d` counts 3D/ACIS objects LibreDWG
 * leaves out; `tables` counts tables that became lines and text.
 */
export interface DwgSourceLosses {
  dropped: Record<string, number>;
  omitted3d: number;
  tables: number;
}

/**
 * Convert an already-decoded LibreDWG pointer (R13–R2024 DWG or DXF) into a Free2dCad `CadDocument`,
 * recovering full 2-line angular dimension endpoints, rational spline weights, layout plot settings,
 * raw text strings, STYLE fixed text heights, and Inventor `ACIDBLOCKREFERENCE` views via dynapi.
 */
export function convertLibreDwgPtrToCadDocument(
  libredwg: LibreDwg,
  dwgPtr: number,
  name: string,
  versionHint?: string,
): { doc: CadDocument; unknownEntityCount: number; sourceLosses: DwgSourceLosses; replaced: OpenReplacements } {
  validateDwgPtrBudgets(libredwg, dwgPtr);
  const { database, stats } = libredwg.convertEx(dwgPtr);
  // convertEx omits DIMFRAC from HEADER. The raw header is needed for drawings
  // with no matching DIMSTYLE table entry.
  if (database.header && versionHint && versionHint >= 'AC1015' && libredwg.dwg_dynapi_header_data) {
    const fraction = libredwg.dwg_dynapi_header_data(dwgPtr, 'DIMFRAC');
    if (fraction === 0 || fraction === 1 || fraction === 2) Object.assign(database.header, { DIMFRAC: fraction });
  }
  injectInventorBlockReferences(libredwg, dwgPtr, database);
  applyDwgLinetypeFlags(libredwg, dwgPtr, database);
  const ang2lnMap = extractAng2LnMap(libredwg, dwgPtr);
  const splineWeightsMap = extractSplineWeightsMap(libredwg, dwgPtr);
  const layoutPlotMap = extractLayoutPlotSettingsMap(libredwg, dwgPtr);
  const rawTextMap = extractRawTextMap(libredwg, dwgPtr);
  const styleExtrasMap = extractStyleExtrasMap(libredwg, dwgPtr);
  const ordinateHorizDirMap = new Map<string, number>();
  const ordinateAxisMap = extractOrdinateAxisMap(libredwg, dwgPtr, ordinateHorizDirMap);
  const viewportTwistMap = extractViewportTwistMap(libredwg, dwgPtr);
  const blockMeta = extractDesk2dBlockMetaMap(libredwg, dwgPtr);
  const { doc: converted, droppedCount, droppedTypes, tablesLowered, replaced } = convertCountingReplacements(
    database,
    name,
    ang2lnMap,
    splineWeightsMap,
    layoutPlotMap,
    rawTextMap,
    styleExtrasMap,
    versionHint,
    ordinateAxisMap,
    ordinateHorizDirMap,
    extractDimAssocs(libredwg, dwgPtr),
    viewportTwistMap,
    database.entities.some(e => e.type === 'WIPEOUT' || e.type === 'HATCH') ||
      database.tables.BLOCK_RECORD.entries.some(b => b.entities?.some(e => e.type === 'WIPEOUT' || e.type === 'HATCH'))
      ? extractFillLinks(libredwg, dwgPtr) : undefined,
    blockMeta.get('*MODEL_SPACE')?.wblock,
  );
  applyDesk2dBlockMetadata(converted, blockMeta);
  // Desk2D's title block written for other programs: back into the sheet's fields, off the sheet.
  restoreFileTitleBlocks(converted);
  restoreDwgWireNets(converted);
  applyOffLayerColors(converted, libredwg, dwgPtr);
  applyLayerExactColors(converted, libredwg, dwgPtr);
  // Associative arrays whose members are all still where the array puts them (dwg-moenster-advarsel-01). Before the
  // names are resolved: the tags are keyed by the objects as read.
  restoreArraysFromFile(converted, (e) => dwgArrayTags.get(e));
  const doc = resolveCaseNames(converted, replaced);
  restoreProductionData(doc);
  carryGuessedSheetPaper(converted, doc);
  const dimLayer = dwgDimLayer(database, extractDictionaryVars(libredwg, dwgPtr));
  if (dimLayer) doc.settings = { ...doc.settings, dimLayer };
  // Count 3D/ACIS/proxy entities (such as HELIX, 3DSOLID, REGION, BODY, SURFACE, MESH, OLE2FRAME) owned directly
  // by *Model_Space or *Paper_Space* that LibreDWG's convertEx omits from both database.entities and stats.unknownEntityCount.
  // Note: LibreDWG's raw POLYLINE_3D converts to POLYLINE3D and IS imported by Desk2D, so it is intentionally excluded here.
  const OMITTED_NON2D_NAMES = new Set([
    'HELIX',
    '3DSOLID',
    'REGION',
    'BODY',
    'SURFACE',
    'PLANESURFACE',
    'EXTRUDEDSURFACE',
    'LOFTEDSURFACE',
    'REVOLVEDSURFACE',
    'SWEPTSURFACE',
    'MESH',
    'POLYLINE_MESH',
    'POLYLINE_PFACE',
    'OLE2FRAME',
  ]);
  // Other objects LibreDWG leaves out without counting them. Only named in the note on saving (sourceLosses).
  const OMITTED_OTHER_NAMES = new Set(['PDFUNDERLAY', 'DWFUNDERLAY', 'DGNUNDERLAY', 'LIGHT']);
  const rawOmittedOther: Record<string, number> = {};
  let rawOmitted3d = 0;
  try {
    const ld = libredwg as any;
    const dbTypeCounts = new Map<string, number>();
    const bumpDb = (rawType: unknown) => {
      const t = String(rawType ?? '').toUpperCase().replace(/_/g, '');
      if (t) dbTypeCounts.set(t, (dbTypeCounts.get(t) ?? 0) + 1);
    };
    for (const e of database.entities ?? []) bumpDb((e as any).type);
    for (const br of (database?.tables?.BLOCK_RECORD?.entries ?? []) as DwgBlockRecordTableEntry[]) {
      const bname = String(br?.name ?? '').trim().toUpperCase();
      if (bname !== '*MODEL_SPACE' && !bname.startsWith('*PAPER_SPACE')) continue;
      for (const e of (br as any).entities ?? []) bumpDb((e as any).type);
    }
    const rawNon2dCounts = new Map<string, number>();
    const numObjs = Number(ld.dwg_get_num_objects?.(dwgPtr) ?? 0);
    for (let i = 0; i < numObjs; i++) {
      const obj = ld.dwg_get_object?.(dwgPtr, i);
      if (!obj) continue;
      const objName = String(ld.dwg_object_get_dxfname?.(obj) ?? ld.dwg_object_get_name?.(obj) ?? '').toUpperCase();
      if (objName !== 'BLOCK_HEADER') continue;
      const bhTio = ld.dwg_object_to_object_tio?.(obj);
      if (!bhTio) continue;
      const spaceName = String(ld.dwg_dynapi_entity_data?.(bhTio, 'name') ?? '').trim().toUpperCase();
      if (spaceName !== '*MODEL_SPACE' && !spaceName.startsWith('*PAPER_SPACE')) continue;

      let cur = ld.get_first_owned_entity?.(obj);
      while (cur) {
        const dxfName = String(ld.dwg_object_get_dxfname?.(cur) ?? ld.dwg_object_get_name?.(cur) ?? '').toUpperCase();
        if (OMITTED_NON2D_NAMES.has(dxfName) || OMITTED_OTHER_NAMES.has(dxfName)) {
          const norm = dxfName.replace(/_/g, '');
          rawNon2dCounts.set(norm, (rawNon2dCounts.get(norm) ?? 0) + 1);
        }
        cur = ld.get_next_owned_entity?.(obj, cur);
      }
    }
    for (const [normType, rawCnt] of rawNon2dCounts.entries()) {
      const convertedCnt = dbTypeCounts.get(normType) ?? 0;
      if (rawCnt <= convertedCnt) continue;
      if (OMITTED_OTHER_NAMES.has(normType)) rawOmittedOther[normType] = rawCnt - convertedCnt;
      else rawOmitted3d += rawCnt - convertedCnt;
    }
  } catch {
    // Ignore optional dynapi probe failure
  }
  const unknown = stats?.unknownEntityCount ?? 0;
  return {
    doc,
    replaced,
    sourceLosses: {
      dropped: { ...droppedTypes, ...rawOmittedOther, ...(unknown ? { UNKNOWN: unknown } : {}) },
      omitted3d: rawOmitted3d,
      tables: tablesLowered,
    },
    unknownEntityCount: unknown + droppedCount + rawOmitted3d,
  };
}

/**
 * Pure policy evaluator for LibreDWG read status codes (exported for direct unit testing):
 * - Rejects hard fatal bits (IOERROR=4096 | OUTOFMEM=8192) and any non-zero error with 0 decoded objects.
 * - Rejects INVALIDDWG (2048) on legacy/pre-AC1024 files (only modern section-map AC1024/AC1027/AC1032
 *   may attempt partial recovery when objects > 0).
 * - Surfaces `recoveredWithError` for ALL LibreDWG critical errors (>= 128, including SECTIONNOTFOUND,
 *   PAGENOTFOUND, VALUEOUTOFBOUNDS, INVALIDDWG) so callers ALWAYS warn the user when partial recovery occurred.
 */
export function evaluateDwgReadStatus(
  version: string,
  dwgReadError: number,
  dwgPtr: number,
  numObjs: number,
  dwgErrors?: { IOERROR?: number; OUTOFMEM?: number; INVALIDDWG?: number },
): { allow: boolean; recoveredWithError?: number } {
  const hardFatalMask = (dwgErrors?.IOERROR ?? 4096) | (dwgErrors?.OUTOFMEM ?? 8192);
  const invalidDwgBit = dwgErrors?.INVALIDDWG ?? 2048;
  const isModernSectionMapDwg = version === 'AC1024' || version === 'AC1027' || version === 'AC1032';
  const hasInvalidDwg = (dwgReadError & invalidDwgBit) !== 0;
  const allowPartialRecovery =
    isModernSectionMapDwg &&
    dwgPtr !== 0 &&
    numObjs > 0 &&
    (dwgReadError & hardFatalMask) === 0 &&
    hasInvalidDwg;

  if (
    (dwgReadError & hardFatalMask) !== 0 ||
    (dwgReadError !== 0 && numObjs === 0) ||
    (hasInvalidDwg && !allowPartialRecovery)
  ) {
    return { allow: false };
  }
  const recoveredWithError = dwgReadError >= 128 || hasInvalidDwg ? dwgReadError : undefined;
  return { allow: true, recoveredWithError };
}

/**
 * Parse ANY AutoCAD binary `.dwg` file (R9–R2024 / AC1002–AC1032) using GNU LibreDWG WebAssembly.
 * Uses direct `convertEx` for R13–R2024 (preserving HATCH, SPLINE, ELLIPSE, MTEXT, MLINE, WIPEOUT,
 * ACAD_TABLE, MULTILEADER, TrueColor, Blocks) and `dwg_write_dxf` -> `parseDxf` for pre-R13 (`AC1002`–`AC1009`)
 * so legacy layer assignments & colors are preserved with 100% accuracy!
 */
export async function parseDwg(
  fileData: ArrayBuffer | Uint8Array,
  fileName = 'Imported.dwg',
  wasmDir?: string,
): Promise<{ doc: CadDocument; version: string; unknownEntityCount: number; recoveredWithError?: number; sourceLosses?: DwgSourceLosses; replaced?: OpenReplacements }> {
  const bytes = fileData instanceof Uint8Array ? fileData : new Uint8Array(fileData);
  const version = detectDwgVersion(bytes);
  if (bytes.length < 32 || !/^(AC10\d\d|MC0\.0)$/.test(version)) {
    throw new Error(`Failed to decode DWG: unrecognized DWG signature ("${version || 'empty'}").`);
  }
  const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const cleanName = fileName.replace(/\.dwg$/i, '');

  const libredwg = await getLibreDwg(wasmDir);
  const isPreR13 = /^AC100[2-9]$/.test(version) || /^MC0\./.test(version);

  if (isPreR13) {
    // Reject truncated AC1004 DWG files before LibreDWG silently recovers partial records
    if (version === 'AC1004' && bytes.length >= 0x54) {
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const entStart = dv.getUint32(0x14, true);
      const entEnd = dv.getUint32(0x18, true);
      const blkEntEnd = dv.getUint32(0x24, true);
      let truncated = entStart > entEnd || entEnd > bytes.length || (blkEntEnd > 0 && blkEntEnd > bytes.length);
      for (const descOff of [0x2c, 0x36, 0x40, 0x4a]) {
        const recSize = dv.getUint16(descOff, true);
        const recCount = dv.getUint16(descOff + 2, true);
        const addr = dv.getUint32(descOff + 6, true);
        if (recCount > 0 && addr > 0 && addr + recCount * recSize > bytes.length) {
          truncated = true;
        }
      }
      if (truncated) {
        throw new Error('Failed to decode DWG [ERR_DWG_AC1004_CORRUPT]: truncated or corrupt AC1004 DWG file.');
      }
    }
    const dxfBytes = libredwg.dwg_write_dxf(arrayBuffer);
    if (dxfBytes && dxfBytes.length > 0) {
      const dxfText = decodeDxfBytes(dxfBytes);
      const { doc, replaced } = parseDxfWithStats(dxfText, cleanName);
      // LibreDWG writes no ATTRIBs for a pre-R13 INSERT, so its copies keep showing their block's defaults.
      const inexact = (ents: readonly CadEntity[] | undefined) => {
        for (const e of ents ?? []) if (e.type === 'insert') delete e.exactAttributes;
      };
      inexact(doc.entities);
      for (const b of Object.values(doc.blocks)) inexact(b.entities);
      for (const l of doc.layouts) inexact(l.paperEntities);
      const hasPaperEnts = doc.layouts.some((l) => (l.paperEntities?.length ?? 0) > 0);
      if (doc.entities.length > 0 || hasPaperEnts) {
        // GNU LibreDWG's pre-R13 DXF serializer emits `62 = 0` (BYBLOCK) for entities because
        // pre-R13 color overrides live in `color_r11` (guarded by `flag_r11 & 0x01`) rather than `color.index`.
        // Recover true entity colors & BYLAYER inheritance directly via LibreDWG dynapi.
        try {
          const { Dwg_File_Type, Dwg_Object_Type } = await import('@mlightcad/libredwg-web');
          const r11Ptr = libredwg.dwg_read_data(arrayBuffer, Dwg_File_Type.DWG);
          if (r11Ptr) {
            try {
              const ld = libredwg as any;
              const readR11Color = (entObj: unknown): EntityColor => {
                const tio = ld.dwg_object_to_entity_tio(entObj);
                const flagRes = ld.dwg_dynapi_common_value(tio, 'flag_r11');
                const colorRes = ld.dwg_dynapi_common_value(tio, 'color_r11');
                const flagR11 = flagRes?.success ? Number(flagRes.data) : 0;
                const colorR11 = colorRes?.success ? (Number(colorRes.data) & 0xff) : 0;
                if ((flagR11 & 0x01) !== 0) {
                  return colorR11 === 0
                    ? 'BYBLOCK'
                    : colorR11 >= 1 && colorR11 <= 255
                      ? aciToHex(colorR11)
                      : 'BYLAYER';
                }
                return 'BYLAYER';
              };

              // Build ordered AC1004 STYLE table names (skipping LibreDWG's synthetic initial STANDARD duplicate when custom entries exist)
              const r11StyleNames: string[] = [];
              const totalR11Objs = Number(ld.dwg_get_num_objects?.(r11Ptr) ?? 0);
              for (let oi = 0; oi < totalR11Objs; oi++) {
                const obj = ld.dwg_get_object(r11Ptr, oi);
                if (!obj || ld.dwg_object_get_fixedtype(obj) !== 53) continue; // DWG_TYPE_STYLE
                const stTio = ld.dwg_object_to_object_tio?.(obj);
                const sn = stTio ? decodeDxfSymbolName(String(ld.dwg_dynapi_entity_data?.(stTio, 'name') ?? '').trim()) : '';
                if (sn) r11StyleNames.push(sn);
              }
              // LibreDWG prepends 1 default STANDARD object before the AC1004 STYLE table entries
              const tableStyleNames =
                r11StyleNames.length >= 2 &&
                r11StyleNames[0].toUpperCase() === 'STANDARD' &&
                r11StyleNames[1].toUpperCase() === 'STANDARD'
                  ? r11StyleNames.slice(1)
                  : r11StyleNames;
              const readR11TextStyle = (entObj: unknown): string | undefined => {
                if (ld.dwg_object_get_fixedtype?.(entObj) !== Dwg_Object_Type.DWG_TYPE_TEXT) return undefined;
                const tio = ld.dwg_object_to_entity_tio?.(entObj);
                const stRef = tio ? Number(ld.dwg_dynapi_entity_data?.(tio, 'style') ?? 0) : 0;
                if (!stRef || !ld.wasmInstance?.HEAPU16) return undefined;
                const r11Idx = ld.wasmInstance.HEAPU16[(stRef + 40) >> 1];
                return r11Idx > 0 && r11Idx < tableStyleNames.length ? tableStyleNames[r11Idx] : undefined;
              };

              const rawEnts = libredwg.dwg_getall_entities_in_model_space(r11Ptr) as unknown[];
              if (rawEnts.length === doc.entities.length) {
                for (let i = 0; i < rawEnts.length; i++) {
                  doc.entities[i].color = readR11Color(rawEnts[i]);
                  if (doc.entities[i].type === 'text' && !(doc.entities[i] as any).styleName) {
                    const stName = readR11TextStyle(rawEnts[i]);
                    if (stName) (doc.entities[i] as any).styleName = stName;
                  }
                }
              } else {
                for (const ent of doc.entities) {
                  if (ent.color === 'BYBLOCK') ent.color = 'BYLAYER';
                }
              }

              // Also recover true colors for AC1004 `*P{n}` Paper Space entities via BLOCK_HEADER owned-entity traversal
              if (hasPaperEnts) {
                const skipSubTypes = new Set<number>([
                  Dwg_Object_Type.DWG_TYPE_BLOCK,
                  Dwg_Object_Type.DWG_TYPE_ENDBLK,
                  Dwg_Object_Type.DWG_TYPE_VERTEX_2D,
                  Dwg_Object_Type.DWG_TYPE_VERTEX_3D,
                  Dwg_Object_Type.DWG_TYPE_SEQEND,
                ]);
                const numObjs = Number(ld.dwg_get_num_objects?.(r11Ptr) ?? 0);
                for (let oi = 0; oi < numObjs; oi++) {
                  const obj = ld.dwg_get_object(r11Ptr, oi);
                  if (!obj || ld.dwg_object_get_fixedtype(obj) !== Dwg_Object_Type.DWG_TYPE_BLOCK_HEADER) continue;
                  const bhTio = ld.dwg_object_to_object_tio?.(obj);
                  const rawBlkName = bhTio ? String(ld.dwg_dynapi_entity_data?.(bhTio, 'name') ?? '') : '';
                  const m = /^\*P(\d+)$/i.exec(rawBlkName.trim());
                  if (!m) continue;
                  const lIdx = parseInt(m[1], 10);
                  const targetPaperEnts = doc.layouts[lIdx]?.paperEntities;
                  if (!targetPaperEnts || targetPaperEnts.length === 0) continue;
                  const ownedRaw: unknown[] = [];
                  let cur = ld.get_first_owned_entity?.(obj);
                  while (cur) {
                    const ft = ld.dwg_object_get_fixedtype?.(cur);
                    if (!skipSubTypes.has(ft)) ownedRaw.push(cur);
                    cur = ld.get_next_owned_entity?.(obj, cur);
                  }
                  if (ownedRaw.length === targetPaperEnts.length) {
                    for (let pi = 0; pi < ownedRaw.length; pi++) {
                      targetPaperEnts[pi].color = readR11Color(ownedRaw[pi]);
                      if (targetPaperEnts[pi].type === 'text' && !(targetPaperEnts[pi] as any).styleName) {
                        const stName = readR11TextStyle(ownedRaw[pi]);
                        if (stName) (targetPaperEnts[pi] as any).styleName = stName;
                      }
                    }
                  }
                }
              }
            } finally {
              libredwg.dwg_free(r11Ptr);
            }
          }
        } catch {
          for (const ent of doc.entities) {
            if (ent.color === 'BYBLOCK') ent.color = 'BYLAYER';
          }
        }
        // Also ensure Paper Space entities decoded from AC1004 blocks don't retain LibreDWG's bogus `62=0` BYBLOCK
        for (const l of doc.layouts) {
          for (const pe of l.paperEntities ?? []) {
            if (pe.color === 'BYBLOCK') pe.color = 'BYLAYER';
          }
        }
        return { doc, version, unknownEntityCount: 0, replaced };
      }
    }
  }

  const { Dwg_File_Type, Dwg_Error } = await import('@mlightcad/libredwg-web');
  const ldAny = libredwg as any;
  let dwgPtr = 0;
  let dwgReadError = 0;
  let recoveredWithError: number | undefined;
  if (ldAny.wasmInstance?.dwg_read_file && ldAny.wasmInstance?.FS) {
    const tmpName = `f2d_${Math.random().toString(36).slice(2, 10)}.dwg`;
    try {
      ldAny.wasmInstance.FS.writeFile(tmpName, bytes);
      const res = ldAny.wasmInstance.dwg_read_file(tmpName);
      dwgReadError = Number(res?.error ?? 0);
      dwgPtr = Number(res?.data ?? 0);
    } finally {
      try {
        if (ldAny.wasmInstance.FS.analyzePath(tmpName, false).exists) {
          ldAny.wasmInstance.FS.unlink(tmpName);
        }
      } catch {
        // Ignore cleanup failure
      }
    }
    const numObjs = dwgPtr ? Number(ldAny.dwg_get_num_objects?.(dwgPtr) ?? 0) : 0;
    const statusEval = evaluateDwgReadStatus(version, dwgReadError, dwgPtr, numObjs, Dwg_Error);
    if (!statusEval.allow) {
      if (dwgPtr) {
        try {
          libredwg.dwg_free(dwgPtr);
        } catch {
          // Ignore free failure on corrupt struct
        }
      }
      throw new Error(
        `Failed to decode DWG [ERR_DWG_CORRUPT]: corrupt or invalid DWG file (header "${version}", LibreDWG error ${dwgReadError}).`,
      );
    }
    recoveredWithError = statusEval.recoveredWithError;
  } else {
    dwgPtr = libredwg.dwg_read_data(arrayBuffer, Dwg_File_Type.DWG) ?? 0;
    const numObjs = dwgPtr ? Number(ldAny.dwg_get_num_objects?.(dwgPtr) ?? 1) : 0;
    const statusEval = evaluateDwgReadStatus(version, dwgReadError, dwgPtr, numObjs, Dwg_Error);
    if (!statusEval.allow) {
      if (dwgPtr) {
        try {
          libredwg.dwg_free(dwgPtr);
        } catch {
          // Ignore free failure on corrupt struct
        }
      }
      throw new Error(`Failed to decode DWG binary data (detected header "${version}").`);
    }
    recoveredWithError = statusEval.recoveredWithError;
  }
  if (!dwgPtr) {
    throw new Error(`Failed to decode DWG binary data (detected header "${version}").`);
  }

  try {
    const { doc, unknownEntityCount, sourceLosses, replaced } = convertLibreDwgPtrToCadDocument(libredwg, dwgPtr, cleanName, version);
    const hasPaperEnts = doc.layouts.some((l) => (l.paperEntities?.length ?? 0) > 0);
    if (doc.entities.length === 0 && !hasPaperEnts) {
      if (recoveredWithError !== undefined) {
        throw new Error(
          `Failed to decode DWG [ERR_DWG_CORRUPT]: corrupt or invalid DWG file (header "${version}", LibreDWG error ${dwgReadError}).`,
        );
      }
      const fallbackDxf = libredwg.dwg_write_dxf(arrayBuffer);
      if (fallbackDxf && fallbackDxf.length > 0) {
        const { doc: dxfDoc, replaced: dxfReplaced } = parseDxfWithStats(decodeDxfBytes(fallbackDxf), cleanName);
        if (dxfDoc.entities.length > 0 || dxfDoc.layouts.some((l) => (l.paperEntities?.length ?? 0) > 0)) {
          return { doc: dxfDoc, version, unknownEntityCount, replaced: dxfReplaced };
        }
      }
    }
    return {
      doc,
      version,
      unknownEntityCount,
      sourceLosses,
      replaced,
      ...(recoveredWithError !== undefined ? { recoveredWithError } : {}),
    };
  } finally {
    try {
      libredwg.dwg_free(dwgPtr);
    } catch {
      // Ignore free failure on corrupt or partially recovered struct
    }
  }
}

/**
 * Convert a binary `.dwg` file directly to an ASCII `.dxf` string via GNU LibreDWG WASM.
 */
export async function convertDwgToDxf(
  fileData: ArrayBuffer | Uint8Array,
  wasmDir?: string,
): Promise<string> {
  const bytes = fileData instanceof Uint8Array ? fileData : new Uint8Array(fileData);
  const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const libredwg = await getLibreDwg(wasmDir);
  const dxfBytes = libredwg.dwg_write_dxf(arrayBuffer);
  if (!dxfBytes) {
    throw new Error('Failed to convert DWG to DXF.');
  }
  return new TextDecoder().decode(dxfBytes);
}

/** A DWG header date ($TDUPDATE) as LibreDWG gives it (Date, Julian number or {days, ms}) → ms, or null. */
export function dwgHeaderDateMs(value: unknown): number | null {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) * 1000 : null;
  }
  if (typeof value === 'number') return julianDateToMs(value);
  if (value && typeof value === 'object') {
    const v = value as { days?: unknown; ms?: unknown; value?: unknown };
    if (typeof v.value === 'number') return julianDateToMs(v.value);
    if (typeof v.days === 'number') return julianDateToMs(v.days + (typeof v.ms === 'number' ? v.ms / 86400000 : 0));
  }
  return null;
}

/** DIMTMOVE / DIMATFIT / DIMTIX / DIMTOFL: where a moved or narrow value goes (maal-tekst-udenfor-01). */
function readDwgDimFitVars(ds: DimStyle, raw: any): void {
  if (!raw) return;
  const tmove = Number(raw.DIMTMOVE);
  if (tmove === 0 || tmove === 1 || tmove === 2) ds.textMove = tmove;
  const fit = Number(raw.DIMATFIT);
  if (fit === 0 || fit === 1 || fit === 2 || fit === 3) ds.fit = fit;
  if (raw.DIMTIX !== undefined && raw.DIMTIX !== null) ds.textInside = !!Number(raw.DIMTIX);
  if (raw.DIMTOFL !== undefined && raw.DIMTOFL !== null) ds.lineInside = !!Number(raw.DIMTOFL);
}
