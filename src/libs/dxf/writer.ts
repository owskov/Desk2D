import { referencedDimStyle } from '@core/dimensionStyleRef';
import { dimToleranceMinus } from '@core/dimensionUnits';
import { railMarks } from '@core/wireRails';
import { withLoadedReferences, exchangeLosses, isHatchSource, customPattern, hatchSources, mlineRecord, patternRecord, wipeoutRecord } from '@core/cadExchangeGeometry';
import { withModelSizes, hasPaperHeight, PAPER_HEIGHT_APP, validPaperHeight } from '@core/paperHeight';
import { toleranceFrameText, toleranceStyleName } from '@core/gdtFrameText';
import { DESK2D_TEXT_CAP_APPID, lineSpacingToDxfFactor, TABLE_TITLE_ROW, TABLE_TITLE_SCALE, tableTextBaseline } from '@core/textMetrics';
import { resolveTableNameCase } from '@core/tableNames';
import { arcExtentXdataStrings } from '@core/radialArcExtent';
import { inspectionXdataStrings } from '@core/inspectionXdata';
import { formatUi, trBi, tUi, type AppLanguage } from '@core/i18n';
import { describeTitleFieldIssue, isStoredUserSheetTitle, titleFieldIssues, withFileTitleBlocks } from '@core/titleBlockFile';
import { arcLengthPrimitives } from '@export/arcLengthDimension';
import { emitPaperSpaceViewports } from './paperSpaceWriter';
import { solidAlpha } from './solidAlpha';
import { withViewportBorderLayer } from '@core/paperSheet';
import { boundXrefChild, originalFont } from '@core/cadExchange';
import { XREF_BLOCK_CLIPS, XREF_INSERT_XDATA, xrefsToBlocks } from '@core/xrefExchange';
import { blockClipLossSentence, xrefBlocksNote } from '@export/saveNotice';
import { railXdata, blockPinsXdataStrings, wireConnectionsLostOnSave, WIRE_LABEL_XDATA_TAG, WIRE_NET_XDATA_TAG, wireNetXdataStrings, wireNetRoles } from '@core/wireNetExchange';
import { planProductionExchange, sheetDrawingForExchange } from '@cam/productionExchange';
import { planArrayExchange, type ArrayExchangePlan } from '@core/arrayExchange';
import { pdfUnderlaysInDrawing, withoutPdfUnderlays } from '@core/pdfUnderlayExchange';
import { imageLinkFile, imagePixels, imagesInDrawing, imageToFileRecord } from '@core/imageExchange';
import type { ImageEntity, TextEntity } from '@core/types';
import { freeFieldDef } from '@core/blockFieldEntry';
import {
  angleBetweenPoints,
  arcSweepCCW,
  ellipseArcSweep,
  bboxCenter,
  bboxSize,
  booleanLoops2D,
  booleanLoopsWithCurves2D,
  clipArcToPolygons,
  clipCircleToPolygons,
  clipSegmentToPolygons,
  clipTextToPolygons,
  computeMLineOutlines,
  dist,
  generateHatchSegments,
  isMaterial,
  isArcFullyInsidePolygons,
  isBBoxValid,
  isDiskFullyInsidePolygons,
  isPathFullyInsidePolygons,
  matBlockTransform,
  normalizeAngle,
  Point2D,
  pointInsideAllPolygons,
  polarPoint,
  polylineHasVertexWidths,
  RAD2DEG,
  rotatePoint,
  sampleArcWithClipIntersections,
  sampleCircleWithClipIntersections,
  sampleEllipse,
  samplePolyline,
} from '@geom/index';
import {
  aciToHex,
  ALL_LINETYPES,
  dxfXdataPairBytes,
  encodeRegionCurvesXdata,
  expandOperandEdgeCurves,
  reconstructRegionCurves,
  type RegionCurveSpan,
  type RegionSourceCurve,
  arctextGlyphs,
  BlockDefinition,
  CadDocument,
  CadEntity,
  collectModelOnlyBlockNames,
  blockDimensionMeasurement,
  computeDimensionGeometry,
  joggedDimensionSegments,
  dimensionInspectionLayout,
  computeDimensionTextPos,
  dimensionLinePieces,
  dimensionTolerancePrecision,
  computeDimensionTicks,
  wallSegments,
  ordinateMeasurement,
  DimensionEntity,
  DimStyle,
  DimStyleOverrides,
  dimDecimalSeparatorCode,
  documentBBox,
  effectiveLinearRotation,
  effectiveDimLineIncrement,
  effectiveLeaderTextHeight,
  effectiveMTextWidth,
  effectiveTextHeight,
  getAnnotativeScaleFactor,
  getToleranceDisplayRows,
  hexToClosestAci,
  layerColorAci,
  hexToDxfTrueColor,
  type DrawingSettings,
  exchangeLinetypeName,
  exchangeLinetypePattern,
  exchangeLtscale,
  extraLinetypeNames,
  linetypeDefinitionOf,
  isKeptComplexLinetype,
  type DxfRawPair,
  type LinetypeStyleRecord,
  makeArrowTriangle,
  mtextLineBaselines,
  PAPER_SIZES_MM,
  insertAttributeSlots,
  hasMultilineAttributeValue,
  resolveBlockAttributeTexts,
  resolveDimStyle,
  resolveDynamicInsertEntities,
  sampleSplineEntity,
  sanitizeCustomProperties,
  scaleRichMTextAbsHeights,
  tableCellInset,
  tableTextWidthFactor,
  testWidePolylineInsidePolygons,
  TextStyle,
  transformEntityByMatrix,
  leaderTextPlacement,
  ucsFileAxes,
} from '@core/index';
import { blockHasSpaceDependentField, evaluateFieldText, type FieldEvalContext } from '@scripting/index';
import { isFullEllipseSweep } from './declaredUnits';
import { SaveTooLargeError } from '@core/memoryGuard';
import { dimensionAssociationsLostOnSave, planDimensionAssociations, writtenAsFileDimension, type FileDimAssoc } from '@core/dimensionAssociation';
import { groupsToWrite, orderGroupHandles, type GroupToWrite } from '@core/drawingGroups';
import { DIM_LAYER_VARIABLE, dimLayerToWrite, VARIABLE_DICTIONARY } from '@core/dimLayerFile';
import { layerStateToRecord, layerStateXrecordPairs } from '@core/layerStateRecords';
import { clipFilterToWrite, unreadableClipBlocks } from '@core/blockClip';
import type { InsertClipFilter } from '@core/types';

const MAX_SAFE_HANDLE = Number.MAX_SAFE_INTEGER;
const MAX_SAFE_HANDLE_BIG = BigInt(MAX_SAFE_HANDLE);

/** Per-file writer state shared by every builder of one DXF. */
interface HandleSeq {
  /** Native gradient HATCH records require R2004+. Keep this local to each concurrent export. */
  version: DxfExportVersion;
  /** First sequential handle number; any non-reserved handle in `[seqStart, nextNum)` was issued by `nextHandle`. */
  seqStart: number;
  nextNum: number;
  nextBig: bigint;
  maxCollisionNum: number;
  maxIssuedNum: number;
  maxIssuedBig: bigint;
  reserved: Set<string>;
  used: Set<string>;
  /** Set by `writeDxfBlob`: finished chunks move into Blobs right away instead of staying JS strings. */
  spill?: { isMemoryExhausted?: () => boolean };
  /** Written table names of the file (set by `buildDxfSteps`). */
  names?: DxfNames;
  /** The groups being written (grupper-lagtilstande-gem-01): GROUP handle and the written objects per group id. */
  groups?: GroupWriteState;
  /** The links of associative dimensions being written (maal-kobling-dxf-dwg-01). */
  dimAssoc?: DimAssocWriteState;
  /** The drawing's settings: the file linetype names and patterns to write back (linjetype-skala-03). */
  settings?: DrawingSettings;
  /**
   * blok-beskaering-01: set for a drawing file (not a file for a machine): a clipped block copy stays an INSERT with
   * its clip (SPATIAL_FILTER), written in OBJECTS with its extension dictionary.
   */
  clipFilters?: Array<{ insert: string; xdict: string; filter: InsertClipFilter }>;
  /** The pictures being written as IMAGE (billede-i-dxf-01). */
  images?: ImageWriteState;
  wallStyle?: string;
  hatchLinks?: Map<CadEntity, { handle: string; refs?: string[][]; reactors: Set<string> }>;
}

/** billede-i-dxf-01: one IMAGEDEF per picture file, one IMAGEDEF_REACTOR per IMAGE, all in ACAD_IMAGE_DICT. */
interface ImageWriteState {
  dict: string;
  /** The file each picture links to (eTransmit gives the path inside its ZIP). */
  fileOf: (e: ImageEntity) => string | null;
  /** Per linked file: its IMAGEDEF, pixel size, and the IMAGEs and reactors that use it. */
  defs: Map<string, { handle: string; pixels: { w: number; h: number }; reactors: string[] }>;
  /** Per IMAGE: its reactor. */
  reactors: Array<{ image: string; reactor: string }>;
}

/** maal-kobling-dxf-dwg-01: one DIMASSOC per associative dimension of model space or a sheet. */
interface DimAssocWriteState {
  /** Per dimension id: its DIMASSOC, the extension dictionary that holds it, and the refs (geometry as entity ids). */
  dims: Map<string, { assoc: string; dict: string; plan: FileDimAssoc }>;
  /** Per geometry id: the DIMASSOC objects that point at it (its reactors). */
  reactors: Map<string, string[]>;
  /** The handle each planned dimension and geometry object was written with. */
  written: Map<string, string>;
}

interface GroupWriteState {
  handle: Map<string, string>;
  written: Map<string, Array<{ id: string; handle: string }>>;
  /** BLOCK_RECORD handles of model space and the sheets: only their objects can be in a group. */
  spaces: Set<string>;
  /** Active top-level object being written in one of `spaces`: every DXF record it expands into joins its group. */
  active?: { groupId?: string; memberId: string };
}


function normalizeValidDxfHandle(raw?: string): string | null {
  if (!raw) return null;
  const h = raw.trim().toUpperCase().replace(/^0+(?=[0-9A-F])/, '');
  return /^[0-9A-F]{1,16}$/.test(h) && h !== '0' && h !== 'FFFFFFFFFFFFFFFF' ? h : null;
}

/**
 * Lines are joined into one chunk string every this many lines, so writing a huge drawing never holds
 * tens of millions of small line strings at once (the old peak for a ~200 MB DXF was several GB).
 */
const DXF_BUILDER_FLUSH_LINES = 1 << 16;
/** Stand-in for the `$HANDSEED` value, which is only known once every handle has been issued. */
const HANDSEED_PLACEHOLDER = '\u0000HANDSEED\u0000';

class DxfBuilder {
  private chunks: Array<string | Blob> = [];
  private lines: string[] = [];
  private handleSeq: HandleSeq;
  private hasHandseed = false;
  /** The pending lines hold the $HANDSEED placeholder: that chunk stays a string so it can be patched. */
  private linesHaveHandseed = false;
  /** Records written so far (`0` pairs), and the last record that got Desk2D XDATA (dwg-moenster-advarsel-01). */
  records = 0;
  desk2dRecord = -1;
  /** Conservative binary XDATA byte count accumulated on the current DXF record (reset on every `0` pair). */
  recordXdataBytes = 0;

  constructor(handleSeq: HandleSeq) {
    this.handleSeq = handleSeq;
  }

  /** Remaining XDATA byte budget on the current object, keeping a safe margin below AutoCAD's 16,383-byte limit. */
  remainingXdataBytes(safeLimit = DXF_XDATA_SAFE_MAX_BYTES): number {
    return Math.max(0, safeLimit - this.recordXdataBytes);
  }

  hatchLink(e: CadEntity) { return this.handleSeq.hatchLinks?.get(e); }

  get wallStyle() { return this.handleSeq.wallStyle; }

  get version(): DxfExportVersion {
    return this.handleSeq.version;
  }

  get names(): DxfNames {
    return (this.handleSeq.names ??= new DxfNames());
  }

  /** The clips being written as SPATIAL_FILTER, or undefined when clipped copies are written as their visible part. */
  get clipFilters(): HandleSeq['clipFilters'] {
    return this.handleSeq.clipFilters;
  }

  get settings(): DrawingSettings | undefined {
    return this.handleSeq.settings;
  }

  pair(code: number, value: string | number): void {
    if (code === 0) {
      this.records++;
      this.recordXdataBytes = 0;
    } else if (code >= 1000 && code <= 1071) {
      if (code === 1001 && value === DESK2D_APPID) this.desk2dRecord = this.records;
      this.recordXdataBytes += dxfXdataPairBytes(code, value);
    }
    this.lines.push(String(code), typeof value === 'number' ? formatNum(value) : String(value));
    if (this.lines.length >= DXF_BUILDER_FLUSH_LINES) this.flush();
  }

  private flush(): void {
    if (this.lines.length === 0) return;
    const text = this.lines.join('\n');
    this.lines = [];
    const spill = this.handleSeq.spill;
    if (spill && !this.linesHaveHandseed) {
      if (spill.isMemoryExhausted?.()) throw new SaveTooLargeError();
      this.chunks.push(new Blob([text]));
    } else {
      this.chunks.push(text);
    }
    this.linesHaveHandseed = false;
  }

  appendBuilder(other: DxfBuilder): void {
    this.flush();
    other.flush();
    for (const chunk of other.chunks) this.chunks.push(chunk);
  }

  nextHandle(): string {
    const seq = this.handleSeq;
    while (seq.nextNum <= MAX_SAFE_HANDLE) {
      const num = seq.nextNum++;
      if (num > seq.maxCollisionNum) {
        if (num > seq.maxIssuedNum) seq.maxIssuedNum = num;
        return num.toString(16).toUpperCase();
      }
      const h = num.toString(16).toUpperCase();
      if (!seq.reserved.has(h) && !seq.used.has(h)) {
        seq.used.add(h);
        if (num > seq.maxIssuedNum) seq.maxIssuedNum = num;
        return h;
      }
    }
    const minBig = BigInt(seq.nextNum);
    if (seq.nextBig < minBig) seq.nextBig = minBig;
    while (true) {
      const num = seq.nextBig++;
      const h = num.toString(16).toUpperCase();
      if (!seq.reserved.has(h) && !seq.used.has(h)) {
        seq.used.add(h);
        if (num > seq.maxIssuedBig) seq.maxIssuedBig = num;
        return h;
      }
    }
  }

  /** Scope the active top-level entity's group so every DXF record it expands into joins that group. */
  beginEntityGroup(e: CadEntity, owner: string): boolean {
    const groups = this.handleSeq.groups;
    if (!groups?.spaces.has(owner)) return false;
    groups.active = { groupId: e.groupId, memberId: e.id };
    return true;
  }

  endEntityGroup(): void {
    if (this.handleSeq.groups) this.handleSeq.groups.active = undefined;
  }

  /** The GROUP handle of a top-level object of model space or a sheet, which then counts as written to it. */
  groupReactor(e: CadEntity, owner: string, handle: string): string | undefined {
    const groups = this.handleSeq.groups;
    if (!groups?.spaces.has(owner)) return;
    const groupId = groups.active ? groups.active.groupId : e.groupId;
    const gh = groupId ? groups.handle.get(groupId) : undefined;
    if (!gh) return;
    const list = groups.written.get(groupId!) ?? [];
    list.push({ id: groups.active ? groups.active.memberId : e.id, handle });
    groups.written.set(groupId!, list);
    return gh;
  }

  /**
   * maal-kobling-dxf-dwg-01: the extension dictionary and DIMASSOC reactors of a top-level object of model space or a
   * sheet that is an associative dimension or its geometry. Records the handle it is written with.
   */
  dimAssocLinks(e: CadEntity, owner: string, handle: string): { dict?: string; reactors: string[] } | undefined {
    const links = this.handleSeq.dimAssoc;
    if (!links || !this.handleSeq.groups?.spaces.has(owner)) return;
    const dim = links.dims.get(e.id);
    const reactors = links.reactors.get(e.id);
    if (!dim && !reactors) return;
    links.written.set(e.id, handle);
    return dim ? { dict: dim.dict, reactors: [dim.assoc] } : { reactors: reactors! };
  }

  /**
   * billede-i-dxf-01: the IMAGEDEF a picture links to (one per picture file, made on first use), or null when the
   * picture cannot be linked: no raster data of a known size, or a builder outside a whole file (no OBJECTS).
   */
  imageLink(e: ImageEntity): { file: string; def: string; addImage: (image: string, reactor: string) => void } | null {
    const state = this.handleSeq.images;
    const pixels = imagePixels(e);
    const file = state && pixels ? state.fileOf(e) : null;
    if (!state || !pixels || !file) return null;
    let def = state.defs.get(file);
    if (!def) {
      def = { handle: this.nextHandle(), pixels, reactors: [] };
      state.defs.set(file, def);
    }
    const used = def;
    return {
      file,
      def: used.handle,
      addImage: (image, reactor) => {
        used.reactors.push(reactor);
        state.reactors.push({ image, reactor });
      },
    };
  }

  claimHandle(preferred?: string): string {
    const norm = normalizeValidDxfHandle(preferred);
    if (norm) {
      const seq = this.handleSeq;
      if (norm.length <= 13) {
        const val = parseInt(norm, 16);
        const alreadyUsed =
          seq.used.has(norm) || (val >= seq.seqStart && val < seq.nextNum && !seq.reserved.has(norm));
        if (!alreadyUsed) {
          seq.used.add(norm);
          if (val > seq.maxCollisionNum) seq.maxCollisionNum = val;
          if (val > seq.maxIssuedNum) seq.maxIssuedNum = val;
          return norm;
        }
      } else {
        const val = BigInt(`0x${norm}`);
        const inFastRange = val <= MAX_SAFE_HANDLE_BIG && Number(val) >= seq.seqStart && Number(val) < seq.nextNum;
        const alreadyUsed = seq.used.has(norm) || (inFastRange && !seq.reserved.has(norm));
        if (!alreadyUsed) {
          seq.used.add(norm);
          if (val <= MAX_SAFE_HANDLE_BIG) {
            const num = Number(val);
            if (num > seq.maxCollisionNum) seq.maxCollisionNum = num;
            if (num > seq.maxIssuedNum) seq.maxIssuedNum = num;
          } else if (val > seq.maxIssuedBig) {
            seq.maxIssuedBig = val;
          }
          return norm;
        }
      }
    }
    return this.nextHandle();
  }

  reserveHandseed(): void {
    this.pair(9, '$HANDSEED');
    this.lines.push('5', HANDSEED_PLACEHOLDER);
    this.hasHandseed = true;
    this.linesHaveHandseed = true;
  }

  /** The finished file as parts (concatenated they are the DXF); Blobs only when spilling. */
  private finish(): Array<string | Blob> {
    this.flush();
    if (this.hasHandseed) {
      const seq = this.handleSeq;
      let seed: string;
      if (seq.maxIssuedBig > 0n || seq.nextBig > 0n) {
        const nextBig = seq.nextBig > BigInt(seq.nextNum) ? seq.nextBig : BigInt(seq.nextNum);
        const maxNumBig = BigInt(seq.maxIssuedNum);
        const maxIssued = seq.maxIssuedBig > maxNumBig ? seq.maxIssuedBig : maxNumBig;
        const maxVal = nextBig > maxIssued ? nextBig : maxIssued;
        seed = (maxVal + 1n).toString(16).toUpperCase();
      } else {
        const maxVal = seq.nextNum > seq.maxIssuedNum ? seq.nextNum : seq.maxIssuedNum;
        seed = (maxVal + 1).toString(16).toUpperCase();
      }
      // The HEADER comes first, so the first chunk holding the placeholder holds the real one.
      const k = this.chunks.findIndex((c) => typeof c === 'string' && c.includes(HANDSEED_PLACEHOLDER));
      if (k >= 0) this.chunks[k] = (this.chunks[k] as string).replace(HANDSEED_PLACEHOLDER, seed);
      this.hasHandseed = false;
    }
    const parts: Array<string | Blob> = [];
    for (let i = 0; i < this.chunks.length; i++) {
      const c = this.chunks[i];
      if (i === 0) parts.push(c);
      else if (typeof c === 'string') parts.push(`\n${c}`);
      else parts.push('\n', c);
    }
    parts.push('\n');
    return parts;
  }

  /** The finished file as text parts (concatenated they are the DXF), without one giant string. */
  toParts(): string[] {
    return this.finish() as string[];
  }

  /** The finished file as one Blob (after `spill` most of it already lives outside the JS heap). */
  toBlob(type: string): Blob {
    return new Blob(this.finish(), { type });
  }

  toString(): string {
    return this.toParts().join('');
  }
}

function formatNum(n: number): string {
  if (!Number.isFinite(n)) return '0';
  if ((n | 0) === n) return String(n);
  if (Number.isInteger(n)) return String(n);
  if (n > -4e6 && n < 4e6) {
    const scaled = n * 1e9;
    const rounded = Math.round(scaled);
    const diff = scaled - rounded;
    if (diff > -0.4999 && diff < 0.4999) {
      return String(rounded / 1e9);
    }
  }
  return Number(n.toFixed(9)).toString();
}

function encodeBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

/** Encode symbol/table identifiers (layer, block, dimstyle, layout names, tags) as strict 7-bit `\U+XXXX` for ANSI_1252. */
function encodeDxfSymbolName(s: string): string {
  return s.replace(/[^\x20-\x7e]/g, (ch) => {
    const code = ch.charCodeAt(0);
    return code >= 0x80 && code <= 0xffff
      ? `\\U+${code.toString(16).toUpperCase().padStart(4, '0')}`
      : '_';
  });
}

function decodeDxfUnicodeInSymbol(s: string): string {
  return s.replace(/\\[uU]\+([0-9A-Fa-f]{4})/g, (_, hex: string) => {
    const n = parseInt(hex, 16);
    return Number.isFinite(n) ? String.fromCharCode(n) : '';
  });
}

function sanitizeDxfTableName(s: string): string {
  return encodeDxfSymbolName(
    s
      .trim()
      .replace(/[<>/"`:;?*|=,]/g, '_')
      .replace(/\\(?![uU]\+[0-9A-Fa-f]{4})/g, '_'),
  );
}

/** Anonymous block kinds AutoCAD accepts in a DXF (`*A`, `*E`, `*I` and others fail AUDIT). */
const VALID_ANONYMOUS_BLOCK = /^\*[UXTD]/i;

function cleanBlockName(raw: string): string {
  if (!raw.startsWith('*')) return sanitizeDxfTableName(raw) || 'BLOCK';
  const rest = sanitizeDxfTableName(raw.slice(2));
  return VALID_ANONYMOUS_BLOCK.test(raw) ? `*${raw[1].toUpperCase()}${rest}` : `*U${sanitizeDxfTableName(raw.slice(1))}`;
}

/**
 * Written names of one table. Valid names are kept. AutoCAD discards the whole file for a name with reserved
 * characters or spaces at either end, and for two names that differ only in letter case, so those are renamed in
 * the saved file only, without clashing with another name. Every reference goes through the same map.
 */
class DxfNameTable {
  private readonly written = new Map<string, string>();
  private readonly used = new Set<string>();

  constructor(private readonly clean: (raw: string) => string) {}

  /** Register the names a table defines: valid ones first, so a renamed name never takes a valid one's place. */
  reserve(names: Iterable<string>, alsoUsed: Iterable<string> = []): void {
    for (const u of alsoUsed) this.used.add(u.toUpperCase());
    const rest: string[] = [];
    for (const raw of names) {
      if (this.written.has(raw)) continue;
      const clean = this.clean(raw);
      if (clean === encodeDxfSymbolName(raw) && !this.used.has(clean.toUpperCase())) {
        this.written.set(raw, clean);
        this.used.add(clean.toUpperCase());
      } else rest.push(raw);
    }
    for (const raw of rest) this.allocate(raw);
  }

  has(raw: string): boolean {
    return this.written.has(raw);
  }

  get(raw: string): string | undefined {
    return this.written.get(raw);
  }

  /** A name not defined in the table: gets its own free written name. */
  allocate(raw: string): string {
    const existing = this.written.get(raw);
    if (existing) return existing;
    const base = this.clean(raw);
    let candidate = base;
    for (let n = 2; this.used.has(candidate.toUpperCase()); n++) candidate = `${base}_${n}`;
    this.written.set(raw, candidate);
    this.used.add(candidate.toUpperCase());
    return candidate;
  }

  entries(): IterableIterator<[string, string]> {
    return this.written.entries();
  }
}

/** All table names of one DXF file. Without a drawing (`writeSimpleDxfRecord`), names are written as they are. */
class DxfNames {
  private readonly layers: DxfNameTable;
  private readonly blocks: DxfNameTable;
  private readonly dimStyleTable: DxfNameTable;
  private readonly missingBlocks: string[] = [];
  private anonDim = 0;

  constructor(private readonly doc?: CadDocument) {
    this.layers = new DxfNameTable((raw) => sanitizeDxfTableName(raw) || 'LAYER');
    this.blocks = new DxfNameTable(cleanBlockName);
    this.dimStyleTable = new DxfNameTable((raw) => sanitizeDxfTableName(raw) || 'ISO-25');
    if (!doc) return;
    this.layers.reserve(doc.layers.map((l) => l.name));
    const paperBlocks = (doc.layouts ?? []).map((_, i) => `*PAPER_SPACE${i}`);
    this.blocks.reserve(Object.keys(doc.blocks), ['*MODEL_SPACE', '*PAPER_SPACE', ...paperBlocks]);
    this.dimStyleTable.reserve([doc.dimStyle.name || 'ISO-25', ...(doc.dimStyles ?? []).map((s) => s.name).filter(Boolean)]);
  }

  layer(raw: string): string {
    if (!this.doc) return encodeDxfSymbolName(raw);
    // A layer missing from the table keeps its (cleaned) name: AutoCAD creates it.
    return this.layers.get(raw) ?? (sanitizeDxfTableName(raw) || '0');
  }

  /** Written block name. An INSERT of a block the drawing lacks gets an empty block (Desk2D shows nothing either). */
  block(raw: string): string {
    if (!this.doc) return encodeDxfSymbolName(raw);
    const known = this.blocks.get(raw);
    if (known) return known;
    this.missingBlocks.push(raw);
    return this.blocks.allocate(raw);
  }

  /** Next free `*Dn` name for a dimension's geometry block. */
  anonymousDimBlock(): string {
    let name: string;
    do name = `*D${++this.anonDim}`;
    while (this.doc && this.blocks.has(name));
    return this.doc ? this.blocks.allocate(name) : name;
  }

  /** Use the same named style as the drawing. Preserve unknown names as separate records. */
  dimStyle(raw: string | undefined): string {
    const name = raw || this.doc?.dimStyle.name || 'ISO-25';
    if (!this.doc) return encodeDxfSymbolName(name);
    const exact = this.dimStyleTable.get(name);
    if (exact) return exact;
    const canonical = referencedDimStyle(this.doc, name)?.name ?? name;
    return this.dimStyleTable.get(canonical) ?? this.dimStyleTable.allocate(canonical);
  }

  /** Every DIMSTYLE record to write, with the values each name is shown with. */
  dimStyleRecords(): Array<{ written: string; style: DimStyle }> {
    const doc = this.doc!;
    const active = doc.dimStyle.name || 'ISO-25';
    return Array.from(this.dimStyleTable.entries(), ([raw, written]) => ({
      written,
      style: raw === active ? doc.dimStyle : (doc.dimStyles ?? []).find((s) => s.name === raw) ?? doc.dimStyle,
    }));
  }

  takeMissingBlocks(): string[] {
    return this.missingBlocks.splice(0);
  }
}

interface StyleExportEntry {
  exportedName: string;
  style: TextStyle;
}

interface DxfStyleExportTable {
  standard: TextStyle;
  customEntries: StyleExportEntry[];
  /** Lookup by lowercased original style name -> exported unique sanitized DXF table key + TextStyle */
  byLowerName: Map<string, StyleExportEntry>;
  /** Synthesized STYLE entries for TEXT/MTEXT entities whose inline fontFamily/bold/italic overrides their style. */
  byInlineFont: Map<string, StyleExportEntry>;
}

/** STYLE groups of a record written back for a complex linetype, with the value used when the file had none. */
const RAW_STYLE_DEFAULTS: ReadonlyArray<readonly [number, string]> = [
  [70, '0'], [40, '0'], [41, '1'], [50, '0'], [71, '0'], [42, '2.5'], [3, ''], [4, ''],
];

interface ComplexLinetypeStyles {
  /** LTYPE element groups to write per kept complex linetype, 340 values set to this file's STYLE handles. */
  pairs: Map<string, DxfRawPair[]>;
  /** Handles given out early to exported text styles a complex linetype points to, by exported name. */
  handles: Map<string, string>;
  /** STYLE records this file does not otherwise write (a shape file, or a style that is gone), written as kept. */
  extra: Array<{ handle: string; style: LinetypeStyleRecord }>;
}

/**
 * The STYLE handles the kept complex linetypes point to (linjetyper-bevares-01). A named style that is written anyway
 * keeps its record; any other (a shape file has no name) is written from the record the file had. Equal records share one.
 */
function planComplexLinetypeStyles(
  settings: DrawingSettings,
  names: readonly string[],
  styleTable: DxfStyleExportTable,
  nextHandle: () => string,
): ComplexLinetypeStyles {
  const out: ComplexLinetypeStyles = { pairs: new Map(), handles: new Map(), extra: [] };
  const extraByKey = new Map<string, string>();
  const handleFor = (style: LinetypeStyleRecord): string => {
    const named = style.name.trim();
    const exported = named ? styleTable.byLowerName.get(named.toLowerCase()) : undefined;
    if (exported) {
      let h = out.handles.get(exported.exportedName);
      if (!h) {
        h = nextHandle();
        out.handles.set(exported.exportedName, h);
      }
      return h;
    }
    const key = named ? `name:${named.toUpperCase()}` : `shape:${JSON.stringify(style.pairs)}`;
    let h = extraByKey.get(key);
    if (!h) {
      h = nextHandle();
      extraByKey.set(key, h);
      out.extra.push({ handle: h, style });
    }
    return h;
  };
  for (const name of names) {
    if (!isKeptComplexLinetype(settings, name)) continue;
    const complex = settings.linetypeDefinitions![name].complex!;
    const styles = complex.styles ?? [];
    out.pairs.set(name, complex.pairs!.map(([code, value]): DxfRawPair => {
      if (code !== 340 || !value.startsWith('@')) return [code, value];
      const style = styles[Number(value.slice(1))];
      return [code, style ? handleFor(style) : '0'];
    }));
  }
  return out;
}

/** A STYLE record kept for a complex linetype: its own groups in table order, and only XDATA of the registered ACAD app. */
function emitRawStyleRecord(b: { pair(code: number, value: string | number): void }, handle: string, style: LinetypeStyleRecord): void {
  b.pair(0, 'STYLE');
  b.pair(5, handle);
  b.pair(100, 'AcDbSymbolTableRecord');
  b.pair(100, 'AcDbTextStyleTableRecord');
  b.pair(2, style.name);
  for (const [code, fallback] of RAW_STYLE_DEFAULTS) {
    const found = style.pairs.find(([c]) => c === code);
    b.pair(code, found ? found[1] : fallback);
  }
  let inAcad = false;
  for (const [code, value] of style.pairs) {
    if (code === 1001) inAcad = value.trim().toUpperCase() === 'ACAD';
    if (code >= 1000 && inAcad) b.pair(code, value);
  }
}

/** Build a collision-free STYLE table mapping so sanitized names like `A/B` and `A_B` never silently merge! */
function buildDxfStyleExportTable(doc: CadDocument): DxfStyleExportTable {
  const stdFound = (doc.textStyles ?? []).find((ts) => ts.name?.trim().toLowerCase() === 'standard');
  const standard: TextStyle = stdFound
    ? { ...stdFound, name: 'Standard' }
    : { name: 'Standard', fontFamily: 'sans', height: 0, widthFactor: 1, obliqueDeg: 0, bold: false, italic: false };
  const byLowerName = new Map<string, StyleExportEntry>();
  byLowerName.set('standard', { exportedName: 'Standard', style: standard });
  const usedKeys = new Set<string>(['STANDARD']);
  const customEntries: StyleExportEntry[] = [];
  for (const ts of doc.textStyles ?? []) {
    const rawKey = ts.name?.trim().toLowerCase();
    if (!rawKey || rawKey === 'standard' || byLowerName.has(rawKey)) continue;
    const baseSafe = sanitizeDxfTableName(ts.name) || 'STYLE';
    let candidate = baseSafe;
    let suffix = 2;
    while (usedKeys.has(candidate.toUpperCase())) {
      candidate = `${baseSafe}_${suffix++}`;
    }
    usedKeys.add(candidate.toUpperCase());
    const entry: StyleExportEntry = { exportedName: candidate, style: ts };
    customEntries.push(entry);
    byLowerName.set(rawKey, entry);
  }
  const byInlineFont = new Map<string, StyleExportEntry>();
  const scanInline = (list: readonly CadEntity[]) => {
    for (const ent of list) {
      if (ent.type !== 'text' && ent.type !== 'mtext' && ent.type !== 'leader') continue;
      if (ent.fontFamily === undefined && ent.bold === undefined && ent.italic === undefined) continue;
      const baseEntry = ent.styleName?.trim()
        ? byLowerName.get(ent.styleName.trim().toLowerCase()) ?? { exportedName: 'Standard', style: standard }
        : { exportedName: 'Standard', style: standard };
      const base = baseEntry.style;
      const effFam = ent.fontFamily ?? base.fontFamily ?? 'sans';
      const effBold = Boolean(ent.bold ?? base.bold);
      const effItalic = Boolean(ent.italic ?? base.italic);
      if (effFam === (base.fontFamily ?? 'sans') && effBold === Boolean(base.bold) && effItalic === Boolean(base.italic)) continue;
      const inlineKey = `${baseEntry.exportedName}|${effFam}|${effBold ? 1 : 0}|${effItalic ? 1 : 0}`;
      if (byInlineFont.has(inlineKey)) continue;
      const famTag = effFam === 'mono' ? 'Mono' : effFam === 'serif' ? 'Serif' : 'Sans';
      const weightTag = effBold && effItalic ? '_BI' : effBold ? '_B' : effItalic ? '_I' : '';
      const baseSafe = sanitizeDxfTableName(
        baseEntry.exportedName === 'Standard' ? `Desk2D_${famTag}${weightTag}` : `${baseEntry.exportedName}_${famTag}${weightTag}`,
      ) || `Desk2D_${famTag}${weightTag}`;
      let candidate = baseSafe;
      let suffix = 2;
      while (usedKeys.has(candidate.toUpperCase())) {
        candidate = `${baseSafe}_${suffix++}`;
      }
      usedKeys.add(candidate.toUpperCase());
      const synth: TextStyle = {
        ...base,
        name: candidate,
        fontFamily: effFam,
        bold: effBold,
        italic: effItalic,
        sourceFont: undefined,
      };
      const entry: StyleExportEntry = { exportedName: candidate, style: synth };
      customEntries.push(entry);
      byInlineFont.set(inlineKey, entry);
    }
  };
  scanInline(doc.entities);
  for (const lay of doc.layouts ?? []) if (lay.paperEntities?.length) scanInline(lay.paperEntities);
  for (const blk of Object.values(doc.blocks ?? {})) if (blk.entities?.length) scanInline(blk.entities);
  return { standard, customEntries, byLowerName, byInlineFont };
}

/** Single-line stroke font → standard SHX file so CAD/CAM software engraves centre-line text (FR-023). */
const STROKE_FONT_TO_SHX: Record<string, string> = {
  simplex: 'simplex.shx',
  romans: 'romans.shx',
  iso: 'isocp.shx',
  gothic: 'gothice.shx',
};

function textStyleToDxfFont(ts: TextStyle): { file: string; family: string; ttFlags: number } {
  const original = originalFont(ts);
  if (!original && ts.strokeFont && ts.strokeFont !== 'none' && STROKE_FONT_TO_SHX[ts.strokeFont]) {
    return { file: STROKE_FONT_TO_SHX[ts.strokeFont], family: '', ttFlags: 0 };
  }
  const b = Boolean(ts.bold);
  const it = Boolean(ts.italic);
  const ttFlags =
    (b ? 0x02000000 : 0) |
    (it ? 0x01000000 : 0) |
    (ts.fontFamily === 'mono' ? 0x31 : ts.fontFamily === 'serif' ? 0x12 : 0x22);
  if (original) return { ...original, ttFlags };
  if (ts.fontFamily === 'mono') {
    return {
      file: b && it ? 'consolaz.ttf' : b ? 'consolab.ttf' : it ? 'consolai.ttf' : 'consola.ttf',
      family: 'Consolas',
      ttFlags,
    };
  }
  if (ts.fontFamily === 'serif') {
    return {
      file: b && it ? 'georgiaz.ttf' : b ? 'georgiab.ttf' : it ? 'georgiai.ttf' : 'georgia.ttf',
      family: 'Georgia',
      ttFlags,
    };
  }
  return {
    file: b && it ? 'arialbi.ttf' : b ? 'arialbd.ttf' : it ? 'ariali.ttf' : 'arial.ttf',
    family: 'Arial',
    ttFlags,
  };
}

function resolveExportedDxfStyle(
  styleTable: DxfStyleExportTable | undefined,
  doc: CadDocument,
  styleName?: string,
): StyleExportEntry | null {
  if (!styleName || !styleName.trim()) return null;
  const key = styleName.trim().toLowerCase();
  if (styleTable) return styleTable.byLowerName.get(key) ?? null;
  if (key === 'standard') {
    const std = (doc.textStyles ?? []).find((ts) => ts.name?.trim().toLowerCase() === 'standard');
    return {
      exportedName: 'Standard',
      style: std ?? { name: 'Standard', fontFamily: 'sans', height: 0, widthFactor: 1, obliqueDeg: 0, bold: false, italic: false },
    };
  }
  const matched = (doc.textStyles ?? []).find((ts) => ts.name && ts.name.trim().toLowerCase() === key);
  if (!matched) return null;
  const safe = sanitizeDxfTableName(matched.name);
  return safe ? { exportedName: safe, style: matched } : null;
}

function resolveEntityDxfStyle(
  styleTable: DxfStyleExportTable | undefined,
  doc: CadDocument,
  e: { styleName?: string; fontFamily?: TextStyle['fontFamily']; bold?: boolean; italic?: boolean },
): StyleExportEntry | null {
  const baseEntry = resolveExportedDxfStyle(styleTable, doc, e.styleName);
  if (styleTable && (e.fontFamily !== undefined || e.bold !== undefined || e.italic !== undefined)) {
    const base = baseEntry?.style ?? styleTable.standard;
    const baseName = baseEntry?.exportedName ?? 'Standard';
    const effFam = e.fontFamily ?? base.fontFamily ?? 'sans';
    const effBold = Boolean(e.bold ?? base.bold);
    const effItalic = Boolean(e.italic ?? base.italic);
    const synth = styleTable.byInlineFont.get(`${baseName}|${effFam}|${effBold ? 1 : 0}|${effItalic ? 1 : 0}`);
    if (synth) return synth;
  }
  return baseEntry;
}

/** Encode TEXT strings as pure 7-bit ASCII (`\U+XXXX`) while preserving literal `%%`, `%%%`, `\U+XXXX`, `\M+nXXXX`, `^I`/`^J`/`^M`, and `%`-adjacent symbols. */
export function encodeDxfSpecialChars(s: string): string {
  return s
    .replace(/\\(?=[uUmM]\+[0-9A-Fa-f]{4})/g, '\\U+005C')
    .replace(/%(?=%)/g, '\\U+0025')
    .replace(/\^([IJM])/g, '\\U+005E$1')
    .replace(/[^\x20-\x7e]/g, (ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x80 && code <= 0xffff
        ? `\\U+${code.toString(16).toUpperCase().padStart(4, '0')}`
        : ' ';
    });
}

/** Escape literal MTEXT control sequences (`\`, `{`, `}`, `\U+XXXX`, `\M+nXXXX`, `%%`, `%%%`, `^I`, `^J`, `^M`) safely for AutoCAD, LibreDWG, and Free2dCad. */
function encodeDxfMText(s: string): string {
  return s
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) =>
      line
        .replace(/\\/g, '\\\\')
        .replace(/\{/g, '\\{')
        .replace(/\}/g, '\\}')
        // Insert an empty MTEXT group `{}` inside literal `\U+XXXX`, `\M+nXXXX`, `%%`/`%%%`, `^I`/`^J`/`^M`
        .replace(/\\\\(?=[uUmM]\+[0-9A-Fa-f]{4})/g, '\\\\{}')
        .replace(/%(?=%)/g, '%{}')
        .replace(/\^([IJM])/g, '^{}$1')
        .replace(/[^\x20-\x7e]/g, (ch) => {
          const code = ch.charCodeAt(0);
          return code >= 0x80 && code <= 0xffff
            ? `\\U+${code.toString(16).toUpperCase().padStart(4, '0')}`
            : ' ';
        }),
    )
    .join('\\P');
}

/** Split an encoded MTEXT payload into Autodesk-compliant exact 250-char group `3` chunks + final <250-char group `1` chunk (when group `3` is present). */
function splitMTextChunks(encoded: string, maxLen = 250): string[] {
  if (encoded.length <= maxLen) return [encoded];
  const chunks: string[] = [];
  for (let i = 0; i < encoded.length; i += maxLen) {
    chunks.push(encoded.slice(i, i + maxLen));
  }
  if (chunks.length > 1 && chunks[chunks.length - 1].length === maxLen) {
    chunks.push('');
  }
  return chunks;
}

const LEGAL_DXF_LW_370: readonly number[] = [
  0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211,
];

function snapDxfLineweight370(lwMm: number): number {
  const hundredths = Math.max(0, lwMm * 100);
  let best = LEGAL_DXF_LW_370[0];
  let bestDiff = Math.abs(hundredths - best);
  for (let i = 1; i < LEGAL_DXF_LW_370.length; i++) {
    const d = Math.abs(hundredths - LEGAL_DXF_LW_370[i]);
    if (d < bestDiff) {
      best = LEGAL_DXF_LW_370[i];
      bestDiff = d;
    }
  }
  return best;
}

const GDT_SYMBOL_TO_DXF_CHAR: Record<string, string> = {
  position: 'j',
  perpendicularity: 'b',
  parallelism: 'f',
  concentricity: 'r',
  flatness: 'c',
  straightness: 'u',
  circularity: 'e',
  cylindricity: 'g',
  profileLine: 'k',
  profileSurface: 'd',
  angularity: 'a',
  runout: 'h',
  totalRunout: 't',
  symmetry: 'i',
};

/**
 * maal-kobling-dxf-dwg-01: the extension dictionary (ACAD_DIMASSOC) and DIMASSOC object of each associative dimension
 * written, as other CAD programs write them. Each ref names its object, the kind of point (end, center, node), the
 * polyline segment and the point.
 */
function writeDimAssocObjects(b: DxfBuilder, state: DimAssocWriteState): void {
  for (const [dimId, { assoc, dict, plan }] of state.dims) {
    const dimHandle = state.written.get(dimId);
    if (!dimHandle) continue;
    b.pair(0, 'DICTIONARY');
    b.pair(5, dict);
    b.pair(330, dimHandle);
    b.pair(100, 'AcDbDictionary');
    b.pair(280, 1);
    b.pair(281, 1);
    b.pair(3, 'ACAD_DIMASSOC');
    b.pair(360, assoc);
    b.pair(0, 'DIMASSOC');
    b.pair(5, assoc);
    b.pair(102, '{ACAD_REACTORS');
    b.pair(330, dict);
    b.pair(102, '}');
    b.pair(330, dict);
    b.pair(100, 'AcDbDimAssoc');
    b.pair(330, dimHandle);
    const refs = plan.refs.filter((r) => state.written.has(r.geometry));
    let associativity = 0;
    let k = 0;
    for (const bit of [1, 2, 4, 8]) {
      if (!(plan.associativity & bit)) continue;
      if (state.written.has(plan.refs[k++].geometry)) associativity |= bit;
    }
    b.pair(90, associativity);
    b.pair(70, 0);
    b.pair(71, 0);
    for (const r of refs) {
      b.pair(1, 'AcDbOsnapPointRef');
      b.pair(72, r.osnap);
      b.pair(331, state.written.get(r.geometry)!);
      b.pair(73, 2);
      b.pair(91, r.gsMarker);
      b.pair(40, r.param);
      b.pair(10, r.point.x);
      b.pair(20, r.point.y);
      b.pair(30, 0);
      b.pair(75, 0);
    }
  }
}

/**
 * blok-beskaering-01: per clipped copy, its extension dictionary → ACAD_FILTER dictionary → SPATIAL → SPATIAL_FILTER,
 * as other programs write XCLIP; an inverted clip also gets the filter's own dictionary with its round-trip record.
 */
function writeClipFilterObjects(b: DxfBuilder, clips: NonNullable<HandleSeq['clipFilters']>): void {
  for (const { insert, xdict, filter: f } of clips) {
    const fd = b.nextHandle();
    const sf = b.nextHandle();
    const sx = f.inverted ? b.nextHandle() : undefined;
    b.pair(0, 'DICTIONARY');
    b.pair(5, xdict);
    b.pair(330, insert);
    b.pair(100, 'AcDbDictionary');
    b.pair(280, 1);
    b.pair(281, 1);
    b.pair(3, 'ACAD_FILTER');
    b.pair(360, fd);
    b.pair(0, 'DICTIONARY');
    b.pair(5, fd);
    b.pair(102, '{ACAD_REACTORS');
    b.pair(330, xdict);
    b.pair(102, '}');
    b.pair(330, xdict);
    b.pair(100, 'AcDbDictionary');
    b.pair(280, 1);
    b.pair(281, 1);
    b.pair(3, 'SPATIAL');
    b.pair(360, sf);
    b.pair(0, 'SPATIAL_FILTER');
    b.pair(5, sf);
    if (sx) {
      b.pair(102, '{ACAD_XDICTIONARY');
      b.pair(360, sx);
      b.pair(102, '}');
    }
    b.pair(102, '{ACAD_REACTORS');
    b.pair(330, fd);
    b.pair(102, '}');
    b.pair(330, fd);
    b.pair(100, 'AcDbFilter');
    b.pair(100, 'AcDbSpatialFilter');
    b.pair(70, f.points.length);
    for (const p of f.points) {
      b.pair(10, p.x);
      b.pair(20, p.y);
    }
    const n = f.normal ?? { x: 0, y: 0, z: 1 };
    const o = f.origin ?? { x: 0, y: 0, z: 0 };
    b.pair(210, n.x);
    b.pair(220, n.y);
    b.pair(230, n.z);
    b.pair(11, o.x);
    b.pair(21, o.y);
    b.pair(31, o.z);
    b.pair(71, f.off ? 0 : 1);
    b.pair(72, f.front !== undefined ? 1 : 0);
    if (f.front !== undefined) b.pair(40, f.front);
    b.pair(73, f.back !== undefined ? 1 : 0);
    if (f.back !== undefined) b.pair(41, f.back);
    for (const v of f.inverse) b.pair(40, v);
    for (const v of f.transform) b.pair(40, v);
    if (sx && f.inverted) {
      const xr = b.nextHandle();
      b.pair(0, 'DICTIONARY');
      b.pair(5, sx);
      b.pair(330, sf);
      b.pair(100, 'AcDbDictionary');
      b.pair(280, 1);
      b.pair(281, 1);
      b.pair(3, 'ACAD_XREC_ROUNDTRIP');
      b.pair(360, xr);
      b.pair(0, 'XRECORD');
      b.pair(5, xr);
      b.pair(102, '{ACAD_REACTORS');
      b.pair(330, sx);
      b.pair(102, '}');
      b.pair(330, sx);
      b.pair(100, 'AcDbXrecord');
      b.pair(280, 1);
      for (const [marker, list] of [['ACAD_INVERTEDCLIP_ROUNDTRIP', f.inverted], ['ACAD_INVERTEDCLIP_ROUNDTRIP_COMPARE', f.points]] as const) {
        b.pair(102, marker);
        for (const p of list) {
          b.pair(10, p.x);
          b.pair(20, p.y);
          b.pair(30, 0);
        }
      }
    }
  }
}

function writeCommonProps(b: DxfBuilder, e: CadEntity, ownerHandle: string, inPaperSpace = false, xdict?: string): string {
  const hatch = b.hatchLink(e);
  const handle = hatch?.handle ?? b.claimHandle(e.dxfHandle);
  b.pair(5, handle);
  const group = b.groupReactor(e, ownerHandle, handle);
  const assoc = b.dimAssocLinks(e, ownerHandle, handle);
  const ownDict = assoc?.dict ?? xdict;
  if (ownDict) {
    b.pair(102, '{ACAD_XDICTIONARY');
    b.pair(360, ownDict);
    b.pair(102, '}');
  }
  if (group || assoc?.reactors.length || hatch?.reactors.size) {
    b.pair(102, '{ACAD_REACTORS');
    if (group) b.pair(330, group);
    for (const r of assoc?.reactors ?? []) b.pair(330, r);
    if (hatch) for (const r of hatch.reactors) b.pair(330, r);
    b.pair(102, '}');
  }
  b.pair(330, ownerHandle);
  b.pair(100, 'AcDbEntity');
  if (inPaperSpace) {
    b.pair(67, 1);
  }
  b.pair(8, b.names.layer(e.layer || '0'));
  if (e.linetype !== 'BYLAYER') {
    const ltStr = e.linetype as string;
    const validLt = ltStr === 'BYBLOCK' || (ALL_LINETYPES as readonly string[]).includes(ltStr);
    // linjetype-skala-03: a file linetype (HIDDEN2, DASHEDX2 …) is written under its own name, as it was read.
    if (validLt) b.pair(6, ltStr === 'BYBLOCK' || !b.settings ? ltStr : exchangeLinetypeName(b.settings, ltStr, e.linetypeName));
  }
  if (e.color === 'BYBLOCK') {
    b.pair(62, 0);
  } else if (e.color !== 'BYLAYER') {
    const normColor = e.color.trim().toLowerCase();
    const validColorAci =
      e.colorAci !== undefined &&
      e.colorAci >= 1 &&
      e.colorAci <= 255 &&
      aciToHex(Math.trunc(e.colorAci)).toLowerCase() === normColor;
    const aci = validColorAci ? Math.trunc(e.colorAci!) : hexToClosestAci(e.color);
    b.pair(62, aci);
    if (e.colorTrueColor === true || (!validColorAci && aciToHex(aci).toLowerCase() !== normColor)) {
      b.pair(420, hexToDxfTrueColor(e.color));
    }
  }
  if (e.lineweight >= 0) {
    b.pair(370, snapDxfLineweight370(e.lineweight));
  } else if (e.lineweight === -2 || e.lineweight === -3) {
    b.pair(370, e.lineweight); // ByBlock / Default (stregtykkelse-byblock-01)
  }
  if (e.ltscale !== 1) {
    b.pair(48, e.ltscale);
  }
  const fillAlpha = e.type === 'hatch' && e.pattern === 'SOLID'
    ? solidAlpha(e.solidOpacity ?? 1, e.transparency ?? 0) : undefined;
  // Some readers ignore transparency. Keep the loops, with the native
  // invisible flag as well as a zero alpha for fully transparent solids.
  if (e.visible === false || fillAlpha === 0) {
    b.pair(60, 1);
  }
  if (fillAlpha !== undefined) {
    if (fillAlpha < 255) b.pair(440, 0x02000000 | fillAlpha);
  } else if (e.transparency !== undefined && Number.isFinite(e.transparency) && e.transparency > 0) {
    const alpha = Math.round(Math.max(0, Math.min(1, 1 - e.transparency)) * 255);
    b.pair(440, 0x02000000 | alpha);
  }
  return handle;
}

/** Registered application name for Desk2D XDATA (regions survive a DXF round trip). */
export const DESK2D_APPID = 'DESK2D';

/** Safe per-object XDATA ceiling (strictly below AutoCAD's 16,383-byte hard limit across all APPIDs). */
const DXF_XDATA_SAFE_MAX_BYTES = 15_000;

function emitDesk2dXdata(b: DxfBuilder, tag: string, reals: readonly number[] = [], strings: readonly string[] = []): void {
  const headerBytes =
    dxfXdataPairBytes(1001, DESK2D_APPID) +
    dxfXdataPairBytes(1000, tag) +
    reals.reduce((sum, r) => sum + dxfXdataPairBytes(1040, r), 0);
  const budget = b.remainingXdataBytes();
  if (headerBytes > budget) return;
  const stringsBytes = strings.reduce((sum, t) => sum + dxfXdataPairBytes(1000, t), 0);
  b.pair(1001, DESK2D_APPID);
  b.pair(1000, tag);
  if (headerBytes + stringsBytes <= budget) {
    for (const t of strings) b.pair(1000, t);
  }
  for (const r of reals) b.pair(1040, r);
}

/** Desk2D block data (`{v:1,connectionPins}`, as the DWG writer stores it) on a BLOCK_RECORD or BLOCK. */
function emitDesk2dBlockData(b: DxfBuilder, block: BlockDefinition): void {
  const chunks = blockPinsXdataStrings(block);
  if (!chunks) return;
  b.pair(1001, DESK2D_APPID);
  for (const c of chunks) b.pair(1000, c);
}

const GRADIENT_DXF_NAMES: Record<string, string> = {
  linear: 'LINEAR',
  radial: 'SPHERICAL',
  spherical: 'SPHERICAL',
  cylindrical: 'CYLINDER',
};

/** Numeric/boolean DimStyle override field → [DSTYLE dimvar code, XDATA value code]. */
const DSTYLE_OVERRIDE_CODES: ReadonlyArray<
  [Exclude<keyof DimStyleOverrides, 'decimalSeparator' | 'toleranceMode' | 'dimPost' | 'altPost'>, number, number]
> = [
  ['textHeight', 140, 1040], // DIMTXT
  ['arrowSize', 41, 1040], // DIMASZ
  ['extOffset', 42, 1040], // DIMEXO
  ['extExtend', 44, 1040], // DIMEXE
  ['roundOff', 45, 1040], // DIMRND
  ['toleranceUpper', 47, 1040], // DIMTP
  ['toleranceLower', 48, 1040], // DIMTM
  ['suppressExt1', 75, 1070], // DIMSE1
  ['suppressExt2', 76, 1070], // DIMSE2
  ['zeroSuppression', 78, 1070], // DIMZIN
  ['angularZeroSuppression', 79, 1070], // DIMAZIN
  ['altScale', 143, 1040], // DIMALTF
  ['linearFactor', 144, 1040], // DIMLFAC
  ['altUnits', 170, 1070], // DIMALT
  ['altPrecision', 171, 1070], // DIMALTD
  ['lineInside', 172, 1070], // DIMTOFL
  ['textInside', 174, 1070], // DIMTIX
  ['angularPrecision', 179, 1070], // DIMADEC
  ['precision', 271, 1070], // DIMDEC
  ['tolerancePrecision', 272, 1070], // DIMTDEC
  ['angularUnitFormat', 275, 1070], // DIMAUNIT
  ['fractionFormat', 276, 1070], // DIMFRAC
  ['unitFormat', 277, 1070], // DIMLUNIT
  ['textMove', 279, 1070], // DIMTMOVE
  ['fit', 289, 1070], // DIMATFIT
];

/**
 * The per-dimension `ACAD`/`DSTYLE` override entries (`[dimvar code, XDATA value code, value]`): DIMSCALE, style
 * overrides and kept unknown entries. Shared by the DXF and DWG writers.
 */
export function dimensionDstyleEntries(e: DimensionEntity, doc: CadDocument): Array<[number, number, string | number]> {
  const entries: Array<[number, number, string | number]> = [];
  if (e.dimScale !== undefined && Number.isFinite(e.dimScale) && e.dimScale > 0) entries.push([40, 1040, e.dimScale]);
  const ov = e.styleOverrides;
  if (ov) {
    if (ov.dimPost !== undefined) entries.push([3, 1000, ov.dimPost]); // DIMPOST
    if (ov.altPost !== undefined) entries.push([4, 1000, ov.altPost]); // DIMAPOST
    // Regeneration uses the native precisions, even if the cached text already shows the right digits.
    const ds = resolveDimStyle(e, doc);
    const toleranced = ds.toleranceMode && ds.toleranceMode !== 'none';
    const ownTolerance = ov.toleranceMode !== undefined || ov.toleranceUpper !== undefined ||
      ov.toleranceLower !== undefined || ov.tolerancePrecision !== undefined;
    const angular = e.dimType === 'angular' && toleranced && ownTolerance;
    if (angular && ds.angularPrecision !== undefined) entries.push([179, 1070, ds.angularPrecision]);
    if (toleranced && ownTolerance && ds.tolerancePrecision === undefined && !angular) {
      const digits = Math.min(8, dimensionTolerancePrecision(ds.precision, [ds.toleranceUpper ?? 0, ds.toleranceLower ?? 0]));
      if (digits !== ds.precision || ov.precision !== undefined) entries.push([272, 1070, digits]);
    }
    for (const [field, dimvar, valueCode] of DSTYLE_OVERRIDE_CODES) {
      if (angular && field === 'angularPrecision') continue;
      const raw = field === 'toleranceLower' && ov.toleranceMode === 'symmetrical' && (ov.toleranceUpper !== undefined || ov.toleranceLower !== undefined)
        ? dimToleranceMinus(ds) : ov[field];
      const v = typeof raw === 'boolean' ? Number(raw) : raw;
      if (v !== undefined && Number.isFinite(v)) entries.push([dimvar, valueCode, valueCode === 1070 ? Math.round(v) : v]);
    }
    if (ov.toleranceMode !== undefined) {
      const tol = ov.toleranceMode === 'symmetrical' || ov.toleranceMode === 'deviation' ? 1 : 0;
      const lim = ov.toleranceMode === 'limits' ? 1 : 0;
      entries.push([71, 1070, tol], [72, 1070, lim]); // DIMTOL, DIMLIM
    }
    if (ov.decimalSeparator) entries.push([278, 1070, dimDecimalSeparatorCode(ov.decimalSeparator)]); // DIMDSEP
  }
  for (const [dimvar, valueCode, raw] of e.dstyleUnmapped ?? []) {
    if (valueCode >= 1000 && valueCode !== 1001 && valueCode !== 1002 && valueCode !== 1005) entries.push([dimvar, valueCode, raw]);
  }
  return entries;
}

function writeDimensionDstyleXdata(b: DxfBuilder, e: DimensionEntity, doc: CadDocument): void {
  const entries = dimensionDstyleEntries(e, doc);
  const mappedCount = entries.length - (e.dstyleUnmapped?.length ?? 0);
  if (entries.length > 0) {
    b.pair(1001, 'ACAD');
    b.pair(1000, 'DSTYLE');
    b.pair(1002, '{');
    for (let idx = 0; idx < entries.length; idx++) {
      const [dimvar, valueCode, value] = entries[idx];
      b.pair(1070, dimvar);
      // Mapped string overrides (DIMPOST/DIMAPOST) hold decoded UTF-8; encode non-ASCII for DXF. Unmapped entries are already raw DXF strings.
      b.pair(valueCode, valueCode === 1000 && idx < mappedCount ? encodeDxfSpecialChars(String(value)) : value);
    }
    b.pair(1002, '}');
  }
  // One DESK2D group, as an application may appear only once on an object:
  // - Desk2D-authored ordinates carry X=/Y=; received CAD files omit this tag and render plain values like AutoCAD.
  // - The arc a radius or diameter measures, so Desk2D draws its extension arc again after opening (maal-hjaelpebue-01).
  // - The inspection frame, so Desk2D shows it again after opening (maal-hjaelpebue-02 F3); its *D block draws it.
  const desk2d = [
    ...(e.dimType === 'ordinate' && !e.ordinatePlain ? ['ORD_PREFIX'] : []),
    ...(arcExtentXdataStrings(e) ?? []),
    ...(inspectionXdataStrings(e) ?? []).map(encodeDxfSpecialChars),
  ];
  if (desk2d.length > 0) {
    b.pair(1001, DESK2D_APPID);
    for (const v of desk2d) b.pair(1000, v);
  }
}

function emitDxfGradientColor(b: DxfBuilder, value: number, hex: string): void {
  b.pair(463, value);
  b.pair(63, hexToClosestAci(hex));
  b.pair(421, hexToDxfTrueColor(hex));
}

function emitDxfSolidHatch(
  b: DxfBuilder,
  e: CadEntity,
  loops: readonly Point2D[][],
  ownerHandle: string,
  inPaperSpace = false,
  gradient?: { color1: string; color2: string; style: string; angleDeg: number },
): void {
  const valid = loops.filter((l) => l.length >= 3);
  if (valid.length === 0) return;
  b.pair(0, 'HATCH');
  writeCommonProps(b, e, ownerHandle, inPaperSpace);
  b.pair(100, 'AcDbHatch');
  b.pair(10, 0);
  b.pair(20, 0);
  b.pair(30, 0);
  b.pair(210, 0);
  b.pair(220, 0);
  b.pair(230, 1);
  b.pair(2, 'SOLID');
  b.pair(70, 1);
  b.pair(71, 0);
  b.pair(91, valid.length);
  for (const loop of valid) {
    b.pair(92, 2);
    b.pair(72, 0);
    b.pair(73, 1);
    b.pair(93, loop.length);
    for (const p of loop) {
      b.pair(10, p.x);
      b.pair(20, p.y);
    }
    b.pair(97, 0);
  }
  b.pair(75, 0);
  b.pair(76, 1);
  // For solid fills AutoCAD expects the seed count directly after the pattern type.
  b.pair(98, 0);
  if (gradient) {
    // AutoCAD two-colour gradient fill (AcDbHatch 450..470).
    b.pair(450, 1);
    b.pair(451, 0);
    b.pair(460, (gradient.angleDeg * Math.PI) / 180);
    b.pair(461, 0);
    b.pair(452, 0);
    b.pair(462, 1);
    b.pair(453, 2);
    emitDxfGradientColor(b, 0, gradient.color1);
    emitDxfGradientColor(b, 1, gradient.color2);
    b.pair(470, GRADIENT_DXF_NAMES[gradient.style] ?? 'LINEAR');
  }
}

function emitDxfLine(
  b: DxfBuilder,
  e: CadEntity,
  p1: Point2D,
  p2: Point2D,
  activeClips: readonly (readonly Point2D[])[],
  ownerHandle: string,
  inPaperSpace = false,
): void {
  const segs = activeClips.length > 0 ? clipSegmentToPolygons(p1, p2, activeClips) : [{ p1, p2 }];
  for (const s of segs) {
    b.pair(0, 'LINE');
    writeCommonProps(b, e, ownerHandle, inPaperSpace);
    b.pair(100, 'AcDbLine');
    b.pair(10, s.p1.x);
    b.pair(20, s.p1.y);
    b.pair(30, 0);
    b.pair(11, s.p2.x);
    b.pair(21, s.p2.y);
    b.pair(31, 0);
  }
}

function emitClippedPath(
  b: DxfBuilder,
  e: CadEntity,
  pts: readonly Point2D[],
  closed: boolean,
  activeClips: readonly (readonly Point2D[])[],
  ownerHandle: string,
  inPaperSpace = false,
): void {
  const count = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < count; i++) {
    emitDxfLine(b, e, pts[i], pts[(i + 1) % pts.length], activeClips, ownerHandle, inPaperSpace);
  }
}

function emitPaperHeight(b: DxfBuilder, e: CadEntity, height?: number) {
  if (!validPaperHeight(e.paperHeightMm)) return;
  const scale = e.type === 'table' && height && e.textHeight > 0 ? height / e.textHeight : 1;
  b.pair(1001, PAPER_HEIGHT_APP);
  b.pair(1000, String(e.paperHeightMm * scale));
}

function emitDxfText(
  b: DxfBuilder,
  e: CadEntity,
  pos: Point2D,
  height: number,
  text: string,
  rotation: number,
  activeClips: readonly (readonly Point2D[])[],
  ownerHandle: string,
  align: 'left' | 'center' | 'right' = 'left',
  inPaperSpace = false,
  widthFactor?: number,
  obliqueDeg?: number,
  exportedStyleName?: string | null,
  forceEmitWf = false,
  forceEmitObl = false,
): void {
  if (!text) return;
  let drawPos = pos;
  let drawText = text;
  let drawAlign = align;
  const effWf =
    widthFactor !== undefined && widthFactor > 0
      ? widthFactor
      : (e.type === 'text' || e.type === 'leader') && e.widthFactor !== undefined && e.widthFactor > 0
        ? e.widthFactor
        : 1;
  const effObl =
    obliqueDeg !== undefined
      ? obliqueDeg
      : (e.type === 'text' || e.type === 'leader') && e.obliqueDeg !== undefined
        ? e.obliqueDeg
        : 0;
  if (activeClips.length > 0) {
    const clipped = clipTextToPolygons(pos, text, height, rotation, activeClips, align, effWf, effObl);
    if (!clipped) return;
    drawPos = clipped.pos;
    drawText = clipped.text;
    if (clipped.trimmed) drawAlign = 'left';
  }
  b.pair(0, 'TEXT');
  writeCommonProps(b, e, ownerHandle, inPaperSpace);
  b.pair(100, 'AcDbText');
  b.pair(10, drawPos.x);
  b.pair(20, drawPos.y);
  b.pair(30, 0);
  b.pair(40, Math.max(1e-4, height));
  b.pair(1, encodeDxfSpecialChars(drawText));
  b.pair(50, rotation * RAD2DEG);
  if (forceEmitWf || Math.abs(effWf - 1) > 1e-9) {
    b.pair(41, effWf);
  }
  if (forceEmitObl || Math.abs(effObl) > 1e-4) {
    b.pair(51, effObl);
  }
  if (exportedStyleName) {
    b.pair(7, exportedStyleName);
  }
  const hCode = drawAlign === 'center' ? 1 : drawAlign === 'right' ? 2 : 0;
  if (hCode !== 0) {
    b.pair(72, hCode);
    b.pair(11, drawPos.x);
    b.pair(21, drawPos.y);
    b.pair(31, 0);
  }
  b.pair(100, 'AcDbText');
  emitPaperHeight(b, e, height);
}

/** A free field (ATTDEF outside a block, insert-feltvaerdier-01), written as AutoCAD writes one in ENTITIES. */
function emitFreeAttDef(
  b: DxfBuilder,
  e: TextEntity,
  ownerHandle: string,
  inPaperSpace: boolean,
  exportedStyleName: string | null,
): void {
  const def = freeFieldDef(e);
  b.pair(0, 'ATTDEF');
  writeCommonProps(b, e, ownerHandle, inPaperSpace);
  b.pair(100, 'AcDbText');
  b.pair(10, e.position.x);
  b.pair(20, e.position.y);
  b.pair(30, 0);
  b.pair(40, Math.max(1e-4, e.height));
  b.pair(1, encodeDxfSpecialChars(def.defaultValue));
  b.pair(50, (e.rotation ?? 0) * RAD2DEG);
  if (def.widthFactor !== undefined) b.pair(41, def.widthFactor);
  if (def.obliqueDeg !== undefined) b.pair(51, def.obliqueDeg);
  if (exportedStyleName) b.pair(7, exportedStyleName);
  const hCode = def.align === 'center' ? 1 : def.align === 'right' ? 2 : 0;
  if (hCode !== 0) {
    b.pair(72, hCode);
    b.pair(11, e.position.x);
    b.pair(21, e.position.y);
    b.pair(31, 0);
  }
  b.pair(100, 'AcDbAttributeDefinition');
  b.pair(3, encodeDxfSpecialChars(def.prompt || def.tag));
  b.pair(2, encodeDxfSymbolName(def.tag));
  b.pair(70, (def.invisible ? 1 : 0) | (def.constant ? 2 : 0) | ((def.otherFlags ?? 0) & ~3));
}

interface AnonDimBlockSpec {
  name: string;
  recHandle: string;
  dim: DimensionEntity;
}

function emitDimensionPrimitives(
  b: DxfBuilder,
  e: DimensionEntity,
  doc: CadDocument,
  activeClips: readonly (readonly Point2D[])[],
  ownerHandle: string,
  inPaperSpace = false,
): void {
  const isClipped = activeClips.length > 0;
  const ds = resolveDimStyle(e, doc);
  const g = computeDimensionGeometry(e, doc, true);
  const sc = e.dimScale ?? ds.scale ?? 1;
  const th = ds.textHeight * sc;
  const dimArc = e.dimType === 'arcLength' && g.arc ? arcLengthPrimitives(e, g, doc) : undefined;
  if (g.jogPath && g.jogPath.length >= 2) {
    for (const [a, z] of joggedDimensionSegments(e, g, doc)) {
      emitDxfLine(b, e, a, z, activeClips, ownerHandle, inPaperSpace);
    }
  } else if (g.arc) {
    if (isClipped && !dimArc) {
      emitClippedPath(b, e, sampleArcWithClipIntersections({ ...g.arc, clockwise: false }, activeClips, 48), false, activeClips, ownerHandle, inPaperSpace);
    } else {
      const arcs = dimArc?.arcs ?? [g.arc];
      const parts = isClipped ? arcs.flatMap(arc => clipArcToPolygons(arc, activeClips)) : arcs;
      for (const part of parts) {
        b.pair(0, 'ARC');
        writeCommonProps(b, e, ownerHandle, inPaperSpace);
        b.pair(100, 'AcDbCircle');
        b.pair(10, g.arc.center.x);
        b.pair(20, g.arc.center.y);
        b.pair(30, 0);
        b.pair(40, g.arc.radius);
        b.pair(100, 'AcDbArc');
        b.pair(50, ((part.startAngle * RAD2DEG) % 360 + 360) % 360);
        b.pair(51, ((part.endAngle * RAD2DEG) % 360 + 360) % 360);
      }
    }
  } else {
    for (const [p1, p2] of dimensionLinePieces(g)) emitDxfLine(b, e, p1, p2, activeClips, ownerHandle, inPaperSpace);
  }
  // The leader to a moved angle value; arc lengths take theirs from their strokes below (maal-tekst-udenfor-01).
  if (g.arc && !dimArc) for (const [p1, p2] of g.extraLines ?? []) emitDxfLine(b, e, p1, p2, activeClips, ownerHandle, inPaperSpace);
  for (const tk of computeDimensionTicks(e, g, doc)) {
    if (tk.kind === 'archtick') {
      emitDxfLine(b, e, tk.p1, tk.p2, activeClips, ownerHandle, inPaperSpace);
      if (tk.ext) emitDxfLine(b, e, tk.ext[0], tk.ext[1], activeClips, ownerHandle, inPaperSpace);
    } else {
      let loops: Point2D[][] = [(tk.kind === 'dot' ? tk.loop : tk.triangle).map((p) => ({ x: p.x, y: p.y }))];
      if (isClipped) {
        for (const clip of activeClips) {
          if (loops.length === 0) break;
          loops = booleanLoops2D(loops, [clip.map((p) => ({ x: p.x, y: p.y }))], 'intersect');
        }
      }
      emitDxfSolidHatch(b, e, loops, ownerHandle, inPaperSpace);
    }
  }
  // DIMINSPECT: the frame, its label and its rate, as on screen (maal-hjaelpebue-02 F3).
  const emitInspection = () => {
    const insp = dimensionInspectionLayout(e, g, th);
    if (!insp) return;
    for (const stroke of insp.strokes) {
      for (let i = 1; i < stroke.length; i++) emitDxfLine(b, e, stroke[i - 1], stroke[i], activeClips, ownerHandle, inPaperSpace);
    }
    for (const t of insp.texts) emitDxfText(b, e, t.pos, insp.fontHeight, t.text, insp.angle, activeClips, ownerHandle, 'center', inPaperSpace);
  };
  if (dimArc) {
    for (const [a, z] of dimArc.lines) emitDxfLine(b, e, a, z, activeClips, ownerHandle, inPaperSpace);
    for (const { position, text } of dimArc.labels) {
      emitDxfText(b, e, position, th, text, g.textAngle, activeClips, ownerHandle, 'center', inPaperSpace);
    }
    emitInspection();
    return;
  }
  if (g.ext1Start && g.ext1End) emitDxfLine(b, e, g.ext1Start, g.ext1End, activeClips, ownerHandle, inPaperSpace);
  if (g.ext2Start && g.ext2End) emitDxfLine(b, e, g.ext2Start, g.ext2End, activeClips, ownerHandle, inPaperSpace);
  // The extension arc of a radius or diameter beyond its arc: a true ARC in the dimension's block, so every program
  // shows it (maal-hjaelpebue-01).
  for (const arc of g.arcExtensions ?? []) {
    for (const part of isClipped ? clipArcToPolygons(arc, activeClips) : [arc]) {
      b.pair(0, 'ARC');
      writeCommonProps(b, e, ownerHandle, inPaperSpace);
      b.pair(100, 'AcDbCircle');
      b.pair(10, arc.center.x);
      b.pair(20, arc.center.y);
      b.pair(30, 0);
      b.pair(40, arc.radius);
      b.pair(100, 'AcDbArc');
      b.pair(50, ((part.startAngle * RAD2DEG) % 360 + 360) % 360);
      b.pair(51, ((part.endAngle * RAD2DEG) % 360 + 360) % 360);
    }
  }
  emitDxfText(b, e, computeDimensionTextPos(g, th), th, g.label, g.textAngle, activeClips, ownerHandle, 'center', inPaperSpace);
  emitInspection();
}

interface AnonSpaceBlockSpec {
  name: string;
  recHandle: string;
  builder: DxfBuilder;
}

interface AnonSpaceBlockState {
  list: AnonSpaceBlockSpec[];
  byKey: Map<string, AnonSpaceBlockSpec>;
  usedNames: Set<string>;
  nextIdx: number;
  handleSeq: HandleSeq;
}

function fieldSpaceKey(ctx: FieldEvalContext | undefined): string {
  if (!ctx || ctx.preserveSpaceFields) return '__preserve__';
  const sp = ctx.space ?? 'model';
  return typeof sp === 'object' ? sp.id : String(sp);
}

function emitBlockAttDef(
  builder: DxfBuilder,
  att: BlockDefinition['attDefs'] extends (infer T)[] | undefined ? T : never,
  basePoint: Point2D,
  blkRecHandle: string,
  doc: CadDocument,
  styleTable: DxfStyleExportTable | undefined,
  fieldCtx: FieldEvalContext,
): void {
  const ax = basePoint.x + att.position.x;
  const ay = basePoint.y + att.position.y;
  const hCode = att.align === 'center' ? 1 : att.align === 'right' ? 2 : 0;
  const attStyle = resolveExportedDxfStyle(styleTable, doc, att.styleName);
  const defVal = att.constant
    ? evaluateFieldText(att.defaultValue, doc, undefined, fieldCtx)
    : att.defaultValue;
  builder.pair(0, 'ATTDEF');
  builder.pair(5, builder.nextHandle());
  builder.pair(330, blkRecHandle);
  builder.pair(100, 'AcDbEntity');
  builder.pair(8, builder.names.layer(att.layer || '0'));
  if (att.color === 'BYBLOCK') {
    builder.pair(62, 0);
  } else if (att.color && att.color !== 'BYLAYER') {
    builder.pair(62, hexToClosestAci(att.color));
    builder.pair(420, hexToDxfTrueColor(att.color));
  }
  builder.pair(100, 'AcDbText');
  builder.pair(10, ax);
  builder.pair(20, ay);
  builder.pair(30, 0);
  builder.pair(40, Math.max(1e-4, att.height));
  builder.pair(1, encodeDxfSpecialChars(defVal));
  builder.pair(50, (att.rotation ?? 0) * RAD2DEG);
  if (att.widthFactor !== undefined && att.widthFactor > 0 && Math.abs(att.widthFactor - 1) > 1e-9) {
    builder.pair(41, att.widthFactor);
  }
  if (att.obliqueDeg !== undefined && Math.abs(att.obliqueDeg) > 1e-4) {
    builder.pair(51, att.obliqueDeg);
  }
  if (attStyle) builder.pair(7, attStyle.exportedName);
  if (hCode !== 0) {
    builder.pair(72, hCode);
    builder.pair(11, ax);
    builder.pair(21, ay);
    builder.pair(31, 0);
  }
  builder.pair(100, 'AcDbAttributeDefinition');
  builder.pair(3, encodeDxfSpecialChars(att.prompt || att.tag));
  builder.pair(2, encodeDxfSymbolName(att.tag));
  builder.pair(70, (att.invisible ? 1 : 0) | (att.constant ? 2 : 0) | ((att.otherFlags ?? 0) & ~3));
}

function* writeEntity(
  b: DxfBuilder,
  e: CadEntity,
  doc: CadDocument,
  ownerHandle: string,
  activeClips: Array<readonly Point2D[]> = [],
  anonDimBlocks?: AnonDimBlockSpec[],
  inPaperSpace = false,
  styleTable?: DxfStyleExportTable,
  depth = 0,
  fieldCtx: FieldEvalContext = { space: 'model' },
  anonSpaceBlocks?: AnonSpaceBlockState,
  /** Write annotative text at its stored size (paper space, or a block only drawn in paper space or on a sheet). */
  skipAnnotativeScale = inPaperSpace,
): Generator<void> {
  if (depth > 8) return;
  const scopedGroup = depth === 0 && b.beginEntityGroup(e, ownerHandle);
  try {
  const isClipped = activeClips.length > 0;
  switch (e.type) {
    case 'line':
      emitDxfLine(b, e, e.p1, e.p2, activeClips, ownerHandle, inPaperSpace);
      break;

    case 'polyline':
      if (isClipped) {
        const sampled = samplePolyline(e.vertices, e.closed);
        const hasWidth = Boolean(e.width && e.width > 1e-6);
        if (hasWidth) {
          const check = testWidePolylineInsidePolygons(sampled, e.width!, e.closed, activeClips);
          if (!check.inside) {
            let ribbon = check.ribbon;
            for (const clip of activeClips) {
              if (ribbon.length === 0) break;
              ribbon = booleanLoops2D(ribbon, [clip.map((p) => ({ x: p.x, y: p.y }))], 'intersect');
            }
            emitDxfSolidHatch(b, e, ribbon, ownerHandle, inPaperSpace);
            break;
          }
        } else if (!isPathFullyInsidePolygons(sampled, e.closed, activeClips, 0)) {
          emitClippedPath(b, e, sampled, e.closed, activeClips, ownerHandle, inPaperSpace);
          break;
        }
      }
      b.pair(0, 'LWPOLYLINE');
      writeCommonProps(b, e, ownerHandle, inPaperSpace);
      b.pair(100, 'AcDbPolyline');
      b.pair(90, e.vertices.length);
      b.pair(70, e.closed ? 1 : 0);
      // One width for the whole polyline is the constant width (43); tapered segments write 40/41 per vertex.
      const vertexWidths = polylineHasVertexWidths(e);
      if (e.width && !vertexWidths) b.pair(43, e.width);
      let vertexIndex = 0;
      for (const v of e.vertices) {
        if (++vertexIndex % 2048 === 0) yield;
        // A whole drawing can contain a cutter path with thousands of tiny arcs.
        // Rounding their bulges changes the arc centres and can invalidate the saved path.
        b.pair(10, e.camKerf ? String(v.x) : v.x);
        b.pair(20, e.camKerf ? String(v.y) : v.y);
        if (vertexWidths) {
          b.pair(40, v.startWidth ?? e.width ?? 0);
          b.pair(41, v.endWidth ?? e.width ?? 0);
        }
        if (v.bulge && (e.camKerf || Math.abs(v.bulge) > 1e-7)) {
          b.pair(42, e.camKerf ? String(v.bulge) : v.bulge);
        }
      }
      if (e.engravingStroke) emitDesk2dXdata(b, 'ENGRAVING_STROKE');
      else if (!isClipped) {
        // A wire or pipe connection (FR-044): the wire keeps it, so Desk2D can restore it on open.
        const net = wireNetRoles(doc).wires.get(e.id);
        if (net) emitDesk2dXdata(b, WIRE_NET_XDATA_TAG, [], wireNetXdataStrings(net, e.vertices));
      }
      break;

    case 'circle':
      if (isClipped && !isDiskFullyInsidePolygons(e.center, e.radius, activeClips)) {
        const clipped = clipCircleToPolygons(e.center, e.radius, activeClips);
        if (!clipped.full) {
          for (const a of clipped.arcs) {
            const startDeg = ((a.startAngle * RAD2DEG) % 360 + 360) % 360;
            const endDeg = ((a.endAngle * RAD2DEG) % 360 + 360) % 360;
            b.pair(0, 'ARC');
            writeCommonProps(b, e, ownerHandle, inPaperSpace);
            b.pair(100, 'AcDbCircle');
            b.pair(10, e.center.x);
            b.pair(20, e.center.y);
            b.pair(30, 0);
            b.pair(40, e.radius);
            b.pair(100, 'AcDbArc');
            b.pair(50, startDeg);
            b.pair(51, endDeg);
          }
          break;
        }
      }
      b.pair(0, 'CIRCLE');
      writeCommonProps(b, e, ownerHandle, inPaperSpace);
      b.pair(100, 'AcDbCircle');
      b.pair(10, e.center.x);
      b.pair(20, e.center.y);
      b.pair(30, 0);
      b.pair(40, e.radius);
      break;

    case 'arc': {
      if (isClipped && !isArcFullyInsidePolygons(e, activeClips)) {
        for (const a of clipArcToPolygons(e, activeClips)) {
          const startDeg = ((a.startAngle * RAD2DEG) % 360 + 360) % 360;
          const endDeg = ((a.endAngle * RAD2DEG) % 360 + 360) % 360;
          b.pair(0, 'ARC');
          writeCommonProps(b, e, ownerHandle, inPaperSpace);
          b.pair(100, 'AcDbCircle');
          b.pair(10, e.center.x);
          b.pair(20, e.center.y);
          b.pair(30, 0);
          b.pair(40, e.radius);
          b.pair(100, 'AcDbArc');
          b.pair(50, startDeg);
          b.pair(51, endDeg);
        }
        break;
      }
      const startDeg = ((e.clockwise ? e.endAngle : e.startAngle) * RAD2DEG + 360) % 360;
      const endDeg = ((e.clockwise ? e.startAngle : e.endAngle) * RAD2DEG + 360) % 360;
      b.pair(0, 'ARC');
      writeCommonProps(b, e, ownerHandle, inPaperSpace);
      b.pair(100, 'AcDbCircle');
      b.pair(10, e.center.x);
      b.pair(20, e.center.y);
      b.pair(30, 0);
      b.pair(40, e.radius);
      b.pair(100, 'AcDbArc');
      b.pair(50, startDeg);
      b.pair(51, endDeg);
      break;
    }

    case 'ellipse': {
      if (isClipped) {
        const pts = sampleEllipse(e, 96);
        const closed = e.startAngle === undefined;
        if (!isPathFullyInsidePolygons(pts, closed, activeClips)) {
          emitClippedPath(b, e, pts, closed, activeClips, ownerHandle, inPaperSpace);
          break;
        }
      }
      const rx = Math.max(1e-4, e.rx);
      const ry = Math.max(1e-4, e.ry);
      const majorIsX = rx >= ry;
      const major = majorIsX ? rx : ry;
      const minor = majorIsX ? ry : rx;
      const rot = majorIsX ? e.rotation : e.rotation + Math.PI * 0.5;
      const isFull =
        e.startAngle === undefined ||
        e.endAngle === undefined ||
        // Counter-clockwise sweep (a wrapped 3.0 → 2.99 rad ellipse is a 359.4° arc, not a sliver;
        // a wrapped 2π − 5e-7 → 1e-7 one is a sliver, not a full ellipse).
        isFullEllipseSweep(e.startAngle, e.endAngle);
      let pStart = 0;
      let pEnd = Math.PI * 2;
      if (!isFull) {
        // When ry > rx we rotate the DXF major axis by +pi/2, so parametric angles shift by -pi/2!
        const shift = majorIsX ? 0 : -Math.PI * 0.5;
        const turn = Math.PI * 2;
        pStart = (e.startAngle! + shift) % turn;
        if (pStart < 0) pStart += turn;
        pEnd = pStart + ellipseArcSweep(e.startAngle!, e.endAngle!);
      }
      b.pair(0, 'ELLIPSE');
      writeCommonProps(b, e, ownerHandle, inPaperSpace);
      b.pair(100, 'AcDbEllipse');
      b.pair(10, e.center.x);
      b.pair(20, e.center.y);
      b.pair(30, 0);
      b.pair(11, major * Math.cos(rot));
      b.pair(21, major * Math.sin(rot));
      b.pair(31, 0);
      b.pair(40, minor / major);
      // Coordinate precision would round both ends of a very short arc to the same angle.
      b.pair(41, Number.isFinite(pStart) ? String(pStart) : '0');
      b.pair(42, Number.isFinite(pEnd) ? String(pEnd) : '0');
      break;
    }

    case 'spline': {
      if (isClipped) {
        const pts = sampleSplineEntity(e, 16);
        if (!isPathFullyInsidePolygons(pts, e.closed, activeClips)) {
          emitClippedPath(b, e, pts, e.closed, activeClips, ownerHandle, inPaperSpace);
          break;
        }
      }
      b.pair(0, 'SPLINE');
      writeCommonProps(b, e, ownerHandle, inPaperSpace);
      b.pair(100, 'AcDbSpline');
      if (e.mode === 'cv' && e.points.length >= 2) {
        let basePts = e.points;
        const hasExplicitKnots = Boolean(
          e.knots && e.knots.length >= basePts.length + Math.max(1, Math.min(Math.round(e.degree ?? 3), basePts.length - 1)) + 1,
        );
        if (e.closed && !hasExplicitKnots && basePts.length >= 3) {
          // Canonical AutoCAD periodic closed B-spline: wrap first `deg` CVs and emit uniform unclamped knots `0..m+deg`
          if (dist(basePts[0], basePts[basePts.length - 1]) < 1e-6) {
            basePts = basePts.slice(0, -1);
          }
          const deg = Math.max(1, Math.min(Math.round(e.degree ?? 3), basePts.length - 1));
          const wrapped = [...basePts, ...basePts.slice(0, deg)];
          const m = wrapped.length;
          const knots: number[] = [];
          for (let ki = 0; ki <= m + deg; ki++) knots.push(ki);
          const hasWeights = Boolean(
            e.weights && e.weights.length >= basePts.length && e.weights.some((w) => Math.abs(w - 1) > 1e-9),
          );
          const wrappedWeights =
            hasWeights && e.weights
              ? [...e.weights.slice(0, basePts.length), ...e.weights.slice(0, deg)]
              : undefined;
          b.pair(70, 1 | 2 | (hasWeights ? 4 : 0) | 8);
          b.pair(71, deg);
          b.pair(72, knots.length);
          b.pair(73, m);
          b.pair(74, 0);
          for (const kVal of knots) b.pair(40, kVal);
          for (let pi = 0; pi < wrapped.length; pi++) {
            const p = wrapped[pi];
            b.pair(10, p.x);
            b.pair(20, p.y);
            b.pair(30, 0);
            if (wrappedWeights) b.pair(41, wrappedWeights[pi]);
          }
        } else {
          const n = basePts.length;
          const deg = Math.max(1, Math.min(Math.round(e.degree ?? 3), n - 1));
          let knots: number[];
          if (e.knots && e.knots.length >= n + deg + 1) {
            knots = e.knots.slice(0, n + deg + 1);
          } else {
            knots = [];
            const interior = n - deg;
            for (let ki = 0; ki <= deg; ki++) knots.push(0);
            for (let ki = 1; ki < interior; ki++) knots.push(ki);
            for (let ki = 0; ki <= deg; ki++) knots.push(Math.max(1, interior));
          }
          const hasWeights = Boolean(e.weights && e.weights.length === n && e.weights.some((w) => Math.abs(w - 1) > 1e-9));
          b.pair(70, (e.closed ? 1 : 0) | (hasWeights ? 4 : 0) | 8);
          b.pair(71, deg);
          b.pair(72, knots.length);
          b.pair(73, n);
          b.pair(74, 0);
          for (const kVal of knots) b.pair(40, kVal);
          for (let pi = 0; pi < basePts.length; pi++) {
            const p = basePts[pi];
            b.pair(10, p.x);
            b.pair(20, p.y);
            b.pair(30, 0);
            if (hasWeights && e.weights) b.pair(41, e.weights[pi]);
          }
        }
      } else {
        b.pair(70, e.closed ? 1 : 8);
        b.pair(71, 3);
        b.pair(74, e.points.length);
        for (const p of e.points) {
          b.pair(11, p.x);
          b.pair(21, p.y);
          b.pair(31, 0);
        }
      }
      break;
    }

    case 'point':
      if (isClipped && !pointInsideAllPolygons(e.position, activeClips)) break;
      b.pair(0, 'POINT');
      writeCommonProps(b, e, ownerHandle, inPaperSpace);
      b.pair(100, 'AcDbPoint');
      b.pair(10, e.position.x);
      b.pair(20, e.position.y);
      b.pair(30, 0);
      if (e.angle !== undefined && Number.isFinite(e.angle) && Math.abs(e.angle) > 1e-9) {
        b.pair(50, e.angle * RAD2DEG);
      }
      break;

    case 'xline':
      if (isClipped) {
        emitDxfLine(
          b,
          e,
          { x: e.origin.x - e.dir.x * 5000, y: e.origin.y - e.dir.y * 5000 },
          { x: e.origin.x + e.dir.x * 5000, y: e.origin.y + e.dir.y * 5000 },
          activeClips,
          ownerHandle,
          inPaperSpace,
        );
        break;
      }
      b.pair(0, 'XLINE');
      writeCommonProps(b, e, ownerHandle, inPaperSpace);
      b.pair(100, 'AcDbXline');
      b.pair(10, e.origin.x);
      b.pair(20, e.origin.y);
      b.pair(30, 0);
      b.pair(11, e.dir.x);
      b.pair(21, e.dir.y);
      b.pair(31, 0);
      break;

    case 'ray':
      if (isClipped) {
        emitDxfLine(
          b,
          e,
          e.origin,
          { x: e.origin.x + e.dir.x * 5000, y: e.origin.y + e.dir.y * 5000 },
          activeClips,
          ownerHandle,
          inPaperSpace,
        );
        break;
      }
      b.pair(0, 'RAY');
      writeCommonProps(b, e, ownerHandle, inPaperSpace);
      b.pair(100, 'AcDbRay');
      b.pair(10, e.origin.x);
      b.pair(20, e.origin.y);
      b.pair(30, 0);
      b.pair(11, e.dir.x);
      b.pair(21, e.dir.y);
      b.pair(31, 0);
      break;

    case 'text': {
      const styleEntry = resolveEntityDxfStyle(styleTable, doc, e);
      if (e.attDef && !isClipped) {
        emitFreeAttDef(b, e, ownerHandle, inPaperSpace, styleEntry?.exportedName ?? null);
        break;
      }
      const resolved = evaluateFieldText(e.fieldExpr || e.text, doc, e, fieldCtx);
      const effH = effectiveTextHeight(doc, e, skipAnnotativeScale);
      const tStyle = styleEntry?.style;
      const effStyle = tStyle ?? styleTable?.standard;
      const forceWf = Boolean(effStyle && Math.abs(effStyle.widthFactor - 1) > 1e-9);
      const forceObl = Boolean(effStyle && Math.abs(effStyle.obliqueDeg) > 1e-4);
      emitDxfText(
        b,
        e,
        e.position,
        effH,
        resolved,
        e.rotation,
        activeClips,
        ownerHandle,
        e.align,
        inPaperSpace,
        e.widthFactor ?? tStyle?.widthFactor,
        e.obliqueDeg ?? tStyle?.obliqueDeg,
        styleEntry?.exportedName ?? null,
        forceWf,
        forceObl,
      );
      // The wire number of a connection (written only when emitDxfText wrote the TEXT whole).
      const labelOf = !isClipped && resolved ? wireNetRoles(doc).labels.get(e.id) : undefined;
      if (labelOf) emitDesk2dXdata(b, WIRE_LABEL_XDATA_TAG, [], [labelOf.id]);
      break;
    }

    case 'mtext': {
      const resolved = evaluateFieldText(e.fieldExpr || e.text, doc, e, fieldCtx);
      const effH = effectiveTextHeight(doc, e, skipAnnotativeScale);
      const effW = effectiveMTextWidth(doc, e, skipAnnotativeScale);
      const annoScale = skipAnnotativeScale ? 1 : getAnnotativeScaleFactor(doc, e);
      const styleEntry = resolveEntityDxfStyle(styleTable, doc, e);
      if (isClipped) {
        for (const line of mtextLineBaselines(e, resolved, effH)) {
          emitDxfText(
            b,
            e,
            line.pos,
            effH,
            line.text,
            e.rotation,
            activeClips,
            ownerHandle,
            'left',
            inPaperSpace,
            styleEntry?.style.widthFactor,
            styleEntry?.style.obliqueDeg,
            styleEntry?.exportedName ?? null,
          );
        }
        break;
      }
      const safeStyle = styleEntry?.exportedName ?? null;
      b.pair(0, 'MTEXT');
      writeCommonProps(b, e, ownerHandle, inPaperSpace);
      b.pair(100, 'AcDbMText');
      b.pair(10, e.position.x);
      b.pair(20, e.position.y);
      b.pair(30, 0);
      b.pair(40, effH);
      b.pair(41, effW);
      b.pair(71, 1);
      if (safeStyle) b.pair(7, safeStyle);
      b.pair(50, e.rotation * RAD2DEG);
      b.pair(73, 1);
      // Group 44 is the AutoCAD line spacing factor: 1.0 = single spacing (Desk2D 1.35, 5/3 × height between baselines).
      b.pair(44, Math.max(0.25, Math.min(4.0, lineSpacingToDxfFactor(e.lineSpacing))));
      const mtextChunks = splitMTextChunks(encodeDxfMText(scaleRichMTextAbsHeights(resolved, annoScale)), 250);
      for (let ci = 0; ci < mtextChunks.length - 1; ci++) {
        b.pair(3, mtextChunks[ci]);
      }
      b.pair(1, mtextChunks[mtextChunks.length - 1] ?? '');
      emitPaperHeight(b, e);
      break;
    }

    case 'insert': {
      const hasClip = Boolean(e.clipPolygon && e.clipPolygon.length >= 3);
      // blok-beskaering-01: in a drawing file a clipped copy stays a copy with its clip, as other programs write it.
      const clipFilter = b.clipFilters && !isClipped && !dxfWritesInsertAsGeometry(e, true) ? clipFilterToWrite(e, doc) : undefined;
      if (!clipFilter && (isClipped || dxfWritesInsertAsGeometry(e))) {
        const children = resolveDynamicInsertEntities(e, doc, { applyLayerVisibility: false });
        if (hasClip) activeClips.push(e.clipPolygon!);
        try {
          for (const ch of children) {
            if (ch.visible === false) continue;
            yield* writeEntity(b, ch, doc, ownerHandle, activeClips, anonDimBlocks, inPaperSpace, styleTable, depth + 1, fieldCtx, anonSpaceBlocks, skipAnnotativeScale);
          }
        } finally {
          if (hasClip) activeClips.pop();
        }
        break;
      }
      const blk = Object.prototype.hasOwnProperty.call(doc.blocks, e.blockName) ? doc.blocks[e.blockName] : undefined;
      let insertBlockName = b.names.block(e.blockName);
      if (!fieldCtx.preserveSpaceFields && blk && anonSpaceBlocks && blockHasSpaceDependentField(e.blockName, doc)) {
        const spaceKey = `${e.blockName}\u0000${fieldSpaceKey(fieldCtx)}`;
        let spec = anonSpaceBlocks.byKey.get(spaceKey);
        if (!spec) {
          let anonName = '';
          do anonName = `*U${anonSpaceBlocks.nextIdx++}`;
          while (anonSpaceBlocks.usedNames.has(anonName.toUpperCase()));
          anonSpaceBlocks.usedNames.add(anonName.toUpperCase());
          const recHandle = b.nextHandle();
          const ub = new DxfBuilder(anonSpaceBlocks.handleSeq);
          spec = { name: anonName, recHandle, builder: ub };
          anonSpaceBlocks.byKey.set(spaceKey, spec);
          const askedFields = blk.attDefs?.some((a) => !a.constant) ? 2 : 0;
          ub.pair(0, 'BLOCK');
          ub.pair(5, ub.nextHandle());
          ub.pair(330, recHandle);
          ub.pair(100, 'AcDbEntity');
          ub.pair(8, '0');
          ub.pair(100, 'AcDbBlockBegin');
          ub.pair(2, anonName);
          ub.pair(70, 1 | askedFields);
          ub.pair(10, blk.basePoint.x);
          ub.pair(20, blk.basePoint.y);
          ub.pair(30, 0);
          ub.pair(3, anonName);
          const blockClip = XREF_BLOCK_CLIPS.get(blk);
          for (const child of blk.entities) {
            yield* writeEntity(
              ub,
              child,
              doc,
              recHandle,
              blockClip ? [blockClip] : [],
              anonDimBlocks,
              false,
              styleTable,
              depth + 1,
              fieldCtx,
              anonSpaceBlocks,
              skipAnnotativeScale,
            );
          }
          for (const att of blk.attDefs ?? []) {
            emitBlockAttDef(ub, att, blk.basePoint, recHandle, doc, styleTable, fieldCtx);
          }
          ub.pair(0, 'ENDBLK');
          ub.pair(5, ub.nextHandle());
          ub.pair(330, recHandle);
          ub.pair(100, 'AcDbEntity');
          ub.pair(8, '0');
          ub.pair(100, 'AcDbBlockEnd');
          anonSpaceBlocks.list.push(spec);
        }
        insertBlockName = spec.name;
      }
      // Every attribute the copy carries, also one whose field is not (or no longer) in the block. A constant field
      // has no ATTRIB, and a field an opened copy had no value for gets none.
      const slots = blk ? insertAttributeSlots(e, blk).filter(s => !s.constant) : [];
      const attTexts = slots.length > 0 ? resolveBlockAttributeTexts(e, blk!, undefined, { includeExtraAttributes: true }) : [];
      const attById = new Map(attTexts.map(t => [t.id, t]));
      const hasAttribs = slots.some(s => attById.has(`${e.id}_att_${s.key}`));
      b.pair(0, 'INSERT');
      const clipDict = clipFilter ? b.nextHandle() : undefined;
      const insHandle = writeCommonProps(b, e, ownerHandle, inPaperSpace, clipDict);
      if (clipFilter && clipDict) b.clipFilters!.push({ insert: insHandle, xdict: clipDict, filter: clipFilter });
      b.pair(100, 'AcDbBlockReference');
      if (hasAttribs) b.pair(66, 1);
      b.pair(2, insertBlockName);
      b.pair(10, e.position.x);
      b.pair(20, e.position.y);
      b.pair(30, 0);
      b.pair(41, e.scaleX);
      b.pair(42, e.scaleY);
      b.pair(43, 1);
      b.pair(50, e.rotation * RAD2DEG);
      // An XREF written as a block (dxf-xref-tab-01): Desk2D's data, so Desk2D opens it again as an XREF.
      const xrefData = XREF_INSERT_XDATA.get(e);
      if (xrefData) {
        b.pair(1001, DESK2D_APPID);
        for (const c of xrefData) b.pair(1000, c);
      }
      if (hasAttribs) {
        for (const { key, tag, def } of slots) {
          // By id: a multi-line value draws several texts, so the n-th text is not the n-th field.
          const txt = attById.get(`${e.id}_att_${key}`);
          if (!txt) continue;
          // An ATTRIB holds one line: the other lines of a multi-line value follow on the same line (as in DWG).
          const lines = [txt.text];
          for (let li = 1; attById.has(`${txt.id}_L${li}`); li++) lines.push(attById.get(`${txt.id}_L${li}`)!.text);
          const value = evaluateFieldText(lines.join(' '), doc, txt, fieldCtx);
          const ov = e.attributeOverrides && Object.prototype.hasOwnProperty.call(e.attributeOverrides, key) ? e.attributeOverrides[key] : undefined;
          const isInvisible = ov?.invisible ?? def.invisible ?? false;
          const hAlign = txt.align === 'center' ? 1 : txt.align === 'right' ? 2 : 0;
          const attStyle = resolveExportedDxfStyle(styleTable, doc, txt.styleName);
          b.pair(0, 'ATTRIB');
          writeCommonProps(
            b,
            {
              ...e,
              layer: txt.layer || e.layer,
              color: txt.color ?? e.color,
              visible: true,
            },
            insHandle,
            inPaperSpace,
          );
          b.pair(100, 'AcDbText');
          b.pair(10, txt.position.x);
          b.pair(20, txt.position.y);
          b.pair(30, 0);
          b.pair(40, Math.max(1e-4, txt.height));
          b.pair(1, encodeDxfSpecialChars(value));
          b.pair(50, txt.rotation * RAD2DEG);
          if (txt.widthFactor !== undefined && txt.widthFactor > 0 && Math.abs(txt.widthFactor - 1) > 1e-9) {
            b.pair(41, txt.widthFactor);
          }
          if (txt.obliqueDeg !== undefined && Math.abs(txt.obliqueDeg) > 1e-4) {
            b.pair(51, txt.obliqueDeg);
          }
          if (attStyle) b.pair(7, attStyle.exportedName);
          if (hAlign !== 0) {
            b.pair(72, hAlign);
            b.pair(11, txt.position.x);
            b.pair(21, txt.position.y);
            b.pair(31, 0);
          }
          b.pair(100, 'AcDbAttribute');
          b.pair(2, encodeDxfSymbolName(tag));
          b.pair(70, isInvisible ? 1 : 0);
        }
        b.pair(0, 'SEQEND');
        b.pair(5, b.nextHandle());
        b.pair(330, insHandle);
        b.pair(100, 'AcDbEntity');
        if (inPaperSpace) b.pair(67, 1);
        b.pair(8, b.names.layer(e.layer || '0'));
      }
      break;
    }

    case 'hatch': {
      let loopsToWrite = e.loops;
      if (isClipped) {
        if (e.pattern === 'SOLID') {
          let clipped: Point2D[][] = e.loops.map((l) => l.map((p) => ({ x: p.x, y: p.y })));
          for (const clip of activeClips) {
            if (clipped.length === 0) break;
            clipped = booleanLoops2D(clipped, [clip.map((p) => ({ x: p.x, y: p.y }))], 'intersect');
          }
          if (clipped.length === 0) break;
          loopsToWrite = clipped;
        } else {
          const segs = generateHatchSegments(e.loops, e.pattern, e.angle, e.scale, 180);
          for (const s of segs) emitDxfLine(b, e, s.p1, s.p2, activeClips, ownerHandle, inPaperSpace);
          break;
        }
      }
      b.pair(0, 'HATCH');
      writeCommonProps(b, e, ownerHandle, inPaperSpace);
      b.pair(100, 'AcDbHatch');
      b.pair(10, 0);
      b.pair(20, 0);
      b.pair(30, 0);
      b.pair(210, 0);
      b.pair(220, 0);
      b.pair(230, 1);
      const custom = customPattern(doc, e);
      b.pair(2, custom?.name.toUpperCase() ?? e.pattern);
      b.pair(70, e.pattern === 'SOLID' ? 1 : 0);
      const refs = b.hatchLink(e)?.refs;
      b.pair(71, refs ? 1 : 0);
      b.pair(91, loopsToWrite.length);
      for (const [index, loop] of loopsToWrite.entries()) {
        b.pair(92, 2); // polyline loop
        b.pair(72, 0); // has bulge = false
        b.pair(73, 1); // closed = true
        b.pair(93, loop.length);
        for (const p of loop) {
          b.pair(10, p.x);
          b.pair(20, p.y);
        }
        b.pair(97, refs?.[index].length ?? 0);
        if (refs) for (const h of refs[index]) b.pair(330, h);
      }
      b.pair(75, e.islandMode === 'outer' ? 1 : e.islandMode === 'ignore' ? 2 : 0);
      b.pair(76, custom || isMaterial(e.pattern) ? 2 : 1);
      if (e.pattern !== 'SOLID') {
        const { angle, scale, lines } = patternRecord(e, custom);
        b.pair(52, angle);
        b.pair(41, scale);
        b.pair(77, 0);
        b.pair(78, lines.length);
        for (const line of lines) {
          b.pair(53, line.degrees);
          b.pair(43, line.x);
          b.pair(44, line.y);
          b.pair(45, line.dx);
          b.pair(46, line.dy);
          b.pair(79, line.dash.length);
          for (const dash of line.dash) b.pair(49, dash);
        }
      }
      b.pair(98, 0);
      if (e.pattern === 'SOLID' && ((e.solidOpacity ?? 1) < 1 || e.transparency)) {
        emitDesk2dXdata(b, 'SOLID_ALPHA', [e.solidOpacity ?? 1, e.transparency ?? 0]);
      }
      break;
    }

    case 'dimension': {
      const g = computeDimensionGeometry(e, doc);
      // AC1015 DXF has no native ARC_DIMENSION or LARGE_RADIAL_DIMENSION: explode arcLength/jogged
      // (and clipped dimensions) cleanly into exact primitives + ticks + offset label so values NEVER mutate!
      if (isClipped || e.dimType === 'arcLength' || e.dimType === 'jogged') {
        emitDimensionPrimitives(b, e, doc, activeClips, ownerHandle, inPaperSpace);
        break;
      }

      // Native AutoCAD AC1015 DXF DIMENSION record with anonymous *D geometry block (group 2 + flag bit 32)
      // plus AcDbDimension and specific subclass markers!
      let anonName: string | undefined;
      if (anonDimBlocks) {
        anonName = b.names.anonymousDimBlock();
        anonDimBlocks.push({ name: anonName, recHandle: b.nextHandle(), dim: e });
      }
      const blkBit = anonName ? 32 : 0;
      // A moved value: group 11 is where it was put, flag 128 says so (maal-tekst-udenfor-01).
      const userText = e.userTextPos && (e.dimType === 'linear' || e.dimType === 'aligned' || e.dimType === 'angular') ? e.userTextPos : undefined;
      const textAt = userText ?? g.textPoint;
      const movedBit = userText ? 128 : 0;
      const styleRef = b.names.dimStyle(e.styleName);
      const overrideEncoded = e.textOverride ? encodeDxfSpecialChars(e.textOverride) : undefined;
      b.pair(0, 'DIMENSION');
      writeCommonProps(b, e, ownerHandle, inPaperSpace);
      b.pair(100, 'AcDbDimension');
      if (anonName) b.pair(2, anonName);
      if (e.blockPaperSpace && e.dimType !== 'angular') b.pair(42, blockDimensionMeasurement(e, doc, g.value));
      if (e.dimType === 'diameter') {
        // AutoCAD DXF kind 3: group 10 and group 15 are OPPOSITE RIM POINTS
        b.pair(10, g.dimLineStart.x);
        b.pair(20, g.dimLineStart.y);
        b.pair(30, 0);
        b.pair(11, g.textPoint.x);
        b.pair(21, g.textPoint.y);
        b.pair(31, 0);
        b.pair(70, 3 | blkBit);
        if (overrideEncoded) b.pair(1, overrideEncoded);
        b.pair(3, styleRef);
        b.pair(100, 'AcDbDiametricDimension');
        b.pair(15, g.dimLineEnd.x);
        b.pair(25, g.dimLineEnd.y);
        b.pair(35, 0);
        if (e.diameterLeader) b.pair(40, Math.hypot(g.textPoint.x - g.dimLineEnd.x, g.textPoint.y - g.dimLineEnd.y));
      } else if (e.dimType === 'radius') {
        // AutoCAD DXF kind 4: group 10 = center, group 15 = rim point
        b.pair(10, e.p1.x);
        b.pair(20, e.p1.y);
        b.pair(30, 0);
        b.pair(11, g.textPoint.x);
        b.pair(21, g.textPoint.y);
        b.pair(31, 0);
        b.pair(70, 4 | blkBit);
        if (overrideEncoded) b.pair(1, overrideEncoded);
        b.pair(3, styleRef);
        b.pair(100, 'AcDbRadialDimension');
        b.pair(15, g.dimLineEnd.x);
        b.pair(25, g.dimLineEnd.y);
        b.pair(35, 0);
      } else if (e.dimType === 'angular' && e.p3) {
        // AutoCAD DXF kind 5 (3-point angular): 15 = vertex, 13 = ray1, 14 = ray2, 10 = arc point
        const midA = g.arc
          ? g.arc.startAngle + arcSweepCCW(g.arc.startAngle, g.arc.endAngle) * 0.5
          : 0;
        const arcPt = g.arc ? polarPoint(e.p1, g.arc.radius, midA) : e.textPos;
        b.pair(10, arcPt.x);
        b.pair(20, arcPt.y);
        b.pair(30, 0);
        b.pair(11, textAt.x);
        b.pair(21, textAt.y);
        b.pair(31, 0);
        b.pair(70, 5 | blkBit | movedBit);
        if (overrideEncoded) b.pair(1, overrideEncoded);
        b.pair(3, styleRef);
        b.pair(100, 'AcDb3PointAngularDimension');
        b.pair(13, e.p2.x);
        b.pair(23, e.p2.y);
        b.pair(33, 0);
        b.pair(14, e.p3.x);
        b.pair(24, e.p3.y);
        b.pair(34, 0);
        b.pair(15, e.p1.x);
        b.pair(25, e.p1.y);
        b.pair(35, 0);
      } else if (e.dimType === 'ordinate') {
        // AutoCAD DXF kind 6: flag bit 64 = X-type ordinate; 10 = origin, 13 = feature, 14 = leader end,
        // 51 = minus the UCS X axis angle in degrees (only when the axes are turned)
        const { isY } = ordinateMeasurement(e);
        b.pair(10, e.ordinateOrigin?.x ?? 0);
        b.pair(20, e.ordinateOrigin?.y ?? 0);
        b.pair(30, 0);
        b.pair(11, e.textPos.x);
        b.pair(21, e.textPos.y);
        b.pair(31, 0);
        b.pair(70, 6 | (isY ? 0 : 64) | blkBit);
        if (overrideEncoded) b.pair(1, overrideEncoded);
        if (e.ordinateRotation) b.pair(51, -e.ordinateRotation * RAD2DEG);
        b.pair(3, styleRef);
        b.pair(100, 'AcDbOrdinateDimension');
        b.pair(13, e.p1.x);
        b.pair(23, e.p1.y);
        b.pair(33, 0);
        b.pair(14, e.textPos.x);
        b.pair(24, e.textPos.y);
        b.pair(34, 0);
      } else {
        // Linear (kind 0, arbitrary rotation 50) or Aligned (kind 1)
        b.pair(10, g.dimLineEnd.x);
        b.pair(20, g.dimLineEnd.y);
        b.pair(30, 0);
        b.pair(11, textAt.x);
        b.pair(21, textAt.y);
        b.pair(31, 0);
        b.pair(70, (e.dimType === 'aligned' ? 1 : 0) | blkBit | movedBit);
        if (overrideEncoded) b.pair(1, overrideEncoded);
        b.pair(3, styleRef);
        b.pair(100, 'AcDbAlignedDimension');
        b.pair(13, e.p1.x);
        b.pair(23, e.p1.y);
        b.pair(33, 0);
        b.pair(14, e.p2.x);
        b.pair(24, e.p2.y);
        b.pair(34, 0);
        if (e.extensionAngle !== undefined) b.pair(52, e.extensionAngle * RAD2DEG);
        if (e.dimType === 'linear') {
          const rotDeg = (((effectiveLinearRotation(e) * RAD2DEG) % 360) + 360) % 360;
          b.pair(50, rotDeg);
          b.pair(100, 'AcDbRotatedDimension');
        }
      }
      writeDimensionDstyleXdata(b, e, doc);
      emitPaperHeight(b, e);
      break;
    }

    case 'leader': {
      const arrSz = e.arrowSize ?? doc.dimStyle.arrowSize;
      const branches = [e.points, ...(e.extraLeaders ?? [])];
      for (const branch of branches) {
        if (branch.length < 2) continue;
        if (isClipped) {
          emitClippedPath(b, e, branch, false, activeClips, ownerHandle, inPaperSpace);
        } else {
          b.pair(0, 'LWPOLYLINE');
          writeCommonProps(b, e, ownerHandle, inPaperSpace);
          b.pair(100, 'AcDbPolyline');
          b.pair(90, branch.length);
          b.pair(70, 0);
          for (const p of branch) {
            b.pair(10, p.x);
            b.pair(20, p.y);
          }
        }
        if (arrSz > 1e-4 && dist(branch[0], branch[1]) > 1e-4) {
          let loops: Point2D[][] = [makeArrowTriangle(branch[0], angleBetweenPoints(branch[0], branch[1]), arrSz)];
          if (isClipped) {
            for (const clip of activeClips) {
              if (loops.length === 0) break;
              loops = booleanLoops2D(loops, [clip.map((p) => ({ x: p.x, y: p.y }))], 'intersect');
            }
          }
          emitDxfSolidHatch(b, e, loops, ownerHandle, inPaperSpace);
        }
      }
      if (e.text && e.points.length > 0) {
        const effH = effectiveLeaderTextHeight(doc, e, inPaperSpace);
        const leaderText = leaderTextPlacement(e, effH)!;
        const styleEntry = resolveEntityDxfStyle(styleTable, doc, e);
        const tStyle = styleEntry?.style;
        const effStyle = tStyle ?? styleTable?.standard;
        const forceWf = Boolean(effStyle && Math.abs(effStyle.widthFactor - 1) > 1e-9);
        const forceObl = Boolean(effStyle && Math.abs(effStyle.obliqueDeg) > 1e-4);
        emitDxfText(
          b,
          e,
          leaderText.position,
          effH,
          evaluateFieldText(e.text, doc, e, fieldCtx),
          leaderText.rotation,
          activeClips,
          ownerHandle,
          leaderText.align,
          inPaperSpace,
          e.widthFactor ?? tStyle?.widthFactor,
          e.obliqueDeg ?? tStyle?.obliqueDeg,
          styleEntry?.exportedName ?? null,
          forceWf,
          forceObl,
        );
      }
      break;
    }

    case 'donut': {
      if (isClipped && !isDiskFullyInsidePolygons(e.center, e.outerRadius, activeClips)) {
        const outerLoop = sampleCircleWithClipIntersections(e.center, e.outerRadius, activeClips, 64, false);
        let loops: Point2D[][] = [outerLoop];
        if (e.innerRadius > 1e-4) {
          loops.push(sampleCircleWithClipIntersections(e.center, e.innerRadius, activeClips, 64, true));
        }
        for (const clip of activeClips) {
          if (loops.length === 0) break;
          loops = booleanLoops2D(loops, [clip.map((p) => ({ x: p.x, y: p.y }))], 'intersect');
        }
        emitDxfSolidHatch(b, e, loops, ownerHandle, inPaperSpace);
        break;
      }
      const midR = (e.innerRadius + e.outerRadius) * 0.5;
      const thick = Math.max(1e-4, e.outerRadius - e.innerRadius);
      if (midR > 1e-5) {
        // AutoCAD canonical DXF DONUT: closed 2-bulge LWPOLYLINE with constant width = outerR - innerR
        b.pair(0, 'LWPOLYLINE');
        writeCommonProps(b, e, ownerHandle, inPaperSpace);
        b.pair(100, 'AcDbPolyline');
        b.pair(90, 2);
        b.pair(70, 1);
        b.pair(43, thick);
        b.pair(10, e.center.x + midR);
        b.pair(20, e.center.y);
        b.pair(42, 1);
        b.pair(10, e.center.x - midR);
        b.pair(20, e.center.y);
        b.pair(42, 1);
      } else if (e.outerRadius > 1e-5) {
        const pts: Point2D[] = [];
        for (let i = 0; i < 48; i++) {
          const a = (i / 48) * Math.PI * 2;
          pts.push({ x: e.center.x + e.outerRadius * Math.cos(a), y: e.center.y + e.outerRadius * Math.sin(a) });
        }
        emitDxfSolidHatch(b, e, [pts], ownerHandle, inPaperSpace);
      }
      break;
    }

    case 'mline': {
      const wall = !isClipped && b.wallStyle && mlineRecord(e);
      if (wall && b.wallStyle) {
        b.pair(0, 'MLINE');
        writeCommonProps(b, e, ownerHandle, inPaperSpace);
        b.pair(100, 'AcDbMline');
        b.pair(2, 'Desk2D');
        b.pair(340, b.wallStyle);
        b.pair(40, wall.width);
        b.pair(70, wall.just);
        b.pair(71, wall.flags);
        b.pair(72, wall.vertices.length);
        b.pair(73, 2);
        b.pair(10, e.points[0].x); b.pair(20, e.points[0].y); b.pair(30, 0);
        b.pair(210, 0); b.pair(220, 0); b.pair(230, 1);
        for (const { point, dir, miter, offsets } of wall.vertices) {
          b.pair(11, point.x); b.pair(21, point.y); b.pair(31, 0);
          b.pair(12, dir.x); b.pair(22, dir.y); b.pair(32, 0);
          b.pair(13, miter.x); b.pair(23, miter.y); b.pair(33, 0);
          for (const offset of offsets) {
            b.pair(74, 2); b.pair(41, offset); b.pair(41, 0); b.pair(75, 0);
          }
        }
        break;
      }
      const { left, right } = computeMLineOutlines(e.points, e.width, e.justification, e.closed);
      if (e.joints?.length || e.openings?.length) {
        for (const [p1, p2] of wallSegments(e, doc)) {
          emitDxfLine(b, e, p1, p2, activeClips, ownerHandle, inPaperSpace);
        }
      } else {
        for (const pts of [left, right]) {
          if (pts.length < 2) continue;
          if (isClipped) {
            emitClippedPath(b, e, pts, e.closed, activeClips, ownerHandle, inPaperSpace);
          } else {
            b.pair(0, 'LWPOLYLINE');
            writeCommonProps(b, e, ownerHandle, inPaperSpace);
            b.pair(100, 'AcDbPolyline');
            b.pair(90, pts.length);
            b.pair(70, e.closed ? 1 : 0);
            for (const p of pts) {
              b.pair(10, p.x);
              b.pair(20, p.y);
            }
          }
        }
      }
      if (!e.joints?.length && !e.openings?.length && !e.closed && e.caps && left.length >= 2 && right.length >= 2) {
        emitDxfLine(b, e, left[0], right[0], activeClips, ownerHandle, inPaperSpace);
        emitDxfLine(b, e, left[left.length - 1], right[right.length - 1], activeClips, ownerHandle, inPaperSpace);
      }
      break;
    }

    case 'wipeout': {
      if (e.points.length >= 3) {
        let loops: Point2D[][] = [e.points.map((p) => ({ x: p.x, y: p.y }))];
        if (isClipped) {
          for (const clip of activeClips) {
            if (loops.length === 0) break;
            loops = booleanLoops2D(loops, [clip.map((p) => ({ x: p.x, y: p.y }))], 'intersect');
          }
        }
        for (const loop of loops) {
          const mask = wipeoutRecord(loop);
          if (!mask) continue;
          b.pair(0, 'WIPEOUT');
          writeCommonProps(b, e, ownerHandle, inPaperSpace);
          b.pair(100, 'AcDbWipeout');
          b.pair(90, 0);
          b.pair(10, mask.x); b.pair(20, mask.y); b.pair(30, 0);
          b.pair(11, mask.size); b.pair(21, 0); b.pair(31, 0);
          b.pair(12, 0); b.pair(22, mask.size); b.pair(32, 0);
          b.pair(13, 1); b.pair(23, 1);
          b.pair(340, '0'); b.pair(70, 7); b.pair(280, 1);
          b.pair(281, 50); b.pair(282, 50); b.pair(283, 0); b.pair(360, '0');
          b.pair(71, 2); b.pair(91, mask.clip.length);
          for (const p of mask.clip) { b.pair(14, p.x); b.pair(24, p.y); }
        }
      }
      break;
    }

    case 'table': {
      const totalW = e.colWidths.reduce((a, c) => a + c, 0);
      const titleH = e.title ? e.textHeight * TABLE_TITLE_ROW : 0;
      const totalH = titleH + e.rowHeights.reduce((a, c) => a + c, 0);
      let cy = e.position.y;
      const dxfLine = (x1: number, y1: number, x2: number, y2: number) => {
        emitDxfLine(b, e, { x: x1, y: y1 }, { x: x2, y: y2 }, activeClips, ownerHandle, inPaperSpace);
      };
      dxfLine(e.position.x, cy, e.position.x + totalW, cy);
      if (e.title) {
        const titleText = evaluateFieldText(e.title, doc, e, fieldCtx);
        const titleCap = e.textHeight * TABLE_TITLE_SCALE;
        const titleWf = tableTextWidthFactor(titleText, titleCap, totalW, true);
        emitDxfText(b, e, { x: e.position.x + totalW * 0.5, y: tableTextBaseline(cy, titleH, titleCap) }, titleCap, titleText, 0, activeClips, ownerHandle, 'center', inPaperSpace, titleWf);
        cy -= titleH;
        dxfLine(e.position.x, cy, e.position.x + totalW, cy);
      }
      for (let r = 0; r < e.rows; r++) {
        const rh = e.rowHeights[r] ?? e.textHeight * 2;
        let cx = e.position.x;
        for (let c = 0; c < e.cols; c++) {
          const cw = e.colWidths[c] ?? 60;
          const val = e.cells[r]?.[c] ?? '';
          if (val) {
            const cellText = evaluateFieldText(val, doc, e, fieldCtx);
            const cellWf = tableTextWidthFactor(cellText, e.textHeight, cw, r === 0);
            emitDxfText(b, e, { x: cx + tableCellInset(e.textHeight, cw), y: tableTextBaseline(cy, rh, e.textHeight) }, e.textHeight, cellText, 0, activeClips, ownerHandle, 'left', inPaperSpace, cellWf);
          }
          cx += cw;
        }
        cy -= rh;
        dxfLine(e.position.x, cy, e.position.x + totalW, cy);
      }
      let vx = e.position.x;
      for (let c = 0; c <= e.cols; c++) {
        dxfLine(vx, c === 0 || c === e.cols ? e.position.y : e.position.y - titleH, vx, e.position.y - totalH);
        if (c < e.cols) vx += e.colWidths[c] ?? 60;
      }
      break;
    }

    case 'image': {
      // billede-i-dxf-01: a picture is a real IMAGE that links to its picture file, never a frame among the user's own
      // lines. One that cannot be linked (no raster data of a known size) is left out; inspectDxfExport says so first.
      const link = b.imageLink(e);
      if (!link) break;
      // The picture's own clip is the IMAGE's clip. Inside a clipped block it is cut by that boundary too: each piece
      // left is an IMAGE of the same picture file.
      let clips: Array<Point2D[] | undefined> = [e.clipPolygon && e.clipPolygon.length >= 3 ? e.clipPolygon.map((p) => ({ x: p.x, y: p.y })) : undefined];
      if (isClipped) {
        const c = Math.cos(e.rotation || 0);
        const s = Math.sin(e.rotation || 0);
        const at = (x: number, y: number): Point2D => ({ x: e.position.x + x * c - y * s, y: e.position.y + x * s + y * c });
        let loops: Point2D[][] = [clips[0] ?? [at(0, 0), at(e.width, 0), at(e.width, e.height), at(0, e.height)]];
        for (const clip of activeClips) {
          if (loops.length === 0) break;
          loops = booleanLoops2D(loops, [clip.map((p) => ({ x: p.x, y: p.y }))], 'intersect');
        }
        clips = loops.filter((l) => l.length >= 3);
      }
      for (const clip of clips) {
        const rec = imageToFileRecord(e, clip, link.file);
        if (!rec) break;
        b.pair(0, 'IMAGE');
        const handle = writeCommonProps(b, e, ownerHandle, inPaperSpace);
        const reactor = b.nextHandle();
        link.addImage(handle, reactor);
        b.pair(100, 'AcDbRasterImage');
        b.pair(90, 0);
        b.pair(10, rec.position.x);
        b.pair(20, rec.position.y);
        b.pair(30, 0);
        b.pair(11, rec.u.x);
        b.pair(21, rec.u.y);
        b.pair(31, 0);
        b.pair(12, rec.v.x);
        b.pair(22, rec.v.y);
        b.pair(32, 0);
        b.pair(13, rec.pixels.w);
        b.pair(23, rec.pixels.h);
        b.pair(340, link.def);
        // Show the image (1), also when not aligned with the screen (2), and use the clip boundary (4).
        b.pair(70, rec.clip ? 7 : 3);
        b.pair(280, rec.clip ? 1 : 0);
        b.pair(281, 50);
        b.pair(282, 50);
        // Desk2D's opacity is the IMAGE's fade (0 = solid).
        b.pair(283, Math.max(0, Math.min(100, Math.round((1 - (e.opacity ?? 1)) * 100))));
        b.pair(360, reactor);
        if (rec.clip) {
          // A polygonal boundary is closed by repeating its first vertex.
          b.pair(71, 2);
          b.pair(91, rec.clip.length + 1);
          for (const p of [...rec.clip, rec.clip[0]]) {
            b.pair(14, p.x);
            b.pair(24, p.y);
          }
        } else {
          b.pair(71, 1);
          b.pair(91, 2);
          b.pair(14, -0.5);
          b.pair(24, -0.5);
          b.pair(14, rec.pixels.w - 0.5);
          b.pair(24, rec.pixels.h - 0.5);
        }
      }
      break;
    }

    case 'gradient':
    case 'region': {
      let loopsToWrite: Point2D[][] = e.loops;
      let curvesToWrite: RegionCurveSpan[] | undefined = e.type === 'region' ? e.curves : undefined;
      if (isClipped) {
        loopsToWrite = e.loops.map((l) => l.map((p) => ({ x: p.x, y: p.y })));
        if (e.type === 'region' && curvesToWrite && curvesToWrite.length > 0) {
          const sourceTable: RegionSourceCurve[] = [];
          let curEdgeCurves = expandOperandEdgeCurves(loopsToWrite, curvesToWrite, sourceTable);
          for (const clip of activeClips) {
            if (loopsToWrite.length === 0) break;
            const step = booleanLoopsWithCurves2D(
              loopsToWrite,
              curEdgeCurves,
              [clip.map((p) => ({ x: p.x, y: p.y }))],
              [undefined],
              'intersect',
            );
            loopsToWrite = step.loops;
            curEdgeCurves = step.edgeCurves;
          }
          curvesToWrite = reconstructRegionCurves(loopsToWrite, curEdgeCurves, sourceTable);
        } else {
          for (const clip of activeClips) {
            if (loopsToWrite.length === 0) break;
            loopsToWrite = booleanLoops2D(loopsToWrite, [clip.map((p) => ({ x: p.x, y: p.y }))], 'intersect');
          }
        }
      }
      const validLoops = loopsToWrite.filter((l) => l.length >= 3);
      if (e.type === 'gradient') {
        // Gradient HATCH (no extra outline: the boundary geometry is separate). Native gradient records
        // only for R2004+ output; AC1015 gets a solid fill in colour 1. XDATA keeps the exact settings.
        if (validLoops.length > 0) {
          const opacity = e.opacity ?? 1;
          const color1 = e.color1 || '#0ea5e9';
          const color2 = e.color2 || '#1e3a8a';
          const fillEnt: CadEntity = {
            ...e,
            color: color1,
            ...(opacity < 0.999 ? { transparency: Math.min(0.9, 1 - opacity) } : {}),
          };
          const native =
            b.version !== 'AC1015'
              ? { color1, color2, style: e.gradientStyle, angleDeg: e.angle ?? 0 }
              : undefined;
          emitDxfSolidHatch(b, fillEnt, validLoops, ownerHandle, inPaperSpace, native);
          emitDesk2dXdata(b, 'GRADIENT', [opacity, e.angle ?? 0], [e.gradientStyle || 'linear', color1, color2]);
        }
        break;
      }
      if (validLoops.length > 0) {
        // Region: translucent solid fill + outline, tagged so Desk2D reads it back as one region.
        const fillOpacity = e.fillOpacity ?? 0.18;
        const fillEnt: CadEntity = { ...e, transparency: Math.min(0.9, Math.max(0, 1 - fillOpacity)) };
        emitDxfSolidHatch(b, fillEnt, validLoops, ownerHandle, inPaperSpace);
        const regionFixedBytes =
          dxfXdataPairBytes(1001, DESK2D_APPID) +
          dxfXdataPairBytes(1000, 'REGION') +
          dxfXdataPairBytes(1040, fillOpacity);
        const curveBudget = Math.max(0, b.remainingXdataBytes() - regionFixedBytes);
        emitDesk2dXdata(b, 'REGION', [fillOpacity], encodeRegionCurvesXdata(curvesToWrite, curveBudget));
      }
      for (const loop of validLoops) {
        b.pair(0, 'LWPOLYLINE');
        writeCommonProps(b, e, ownerHandle, inPaperSpace);
        b.pair(100, 'AcDbPolyline');
        b.pair(90, loop.length);
        b.pair(70, 1);
        for (const p of loop) {
          b.pair(10, p.x);
          b.pair(20, p.y);
        }
        emitDesk2dXdata(b, 'REGION_EDGE');
      }
      break;
    }

    case 'tolerance': {
      const displayRows = getToleranceDisplayRows(e);
      const rot = e.rotation ?? 0;
      if (isClipped) {
        const sinR = Math.sin(rot);
        const cosR = Math.cos(rot);
        displayRows.forEach((rowCells, rIdx) => {
          const offset = rIdx * e.height * 2;
          const pos = { x: e.position.x + offset * sinR, y: e.position.y - offset * cosR };
          emitDxfText(b, e, pos, e.height, `[${rowCells.join('|')}]`, rot, activeClips, ownerHandle, 'left', inPaperSpace);
        });
        break;
      }
      // Native AutoCAD AC1015 TOLERANCE (`AcDbFcf`) feature control frame entity, the same text as in a DWG.
      const frameText = toleranceFrameText(e, encodeDxfSpecialChars, '^J');
      const dirX = Math.abs(Math.cos(rot)) < 1e-12 ? 0 : Math.cos(rot);
      const dirY = Math.abs(Math.sin(rot)) < 1e-12 ? 0 : Math.sin(rot);
      b.pair(0, 'TOLERANCE');
      writeCommonProps(b, e, ownerHandle, inPaperSpace);
      b.pair(100, 'AcDbFcf');
      // The dimension style the frame came with (the file's own), else the drawing's current one.
      b.pair(3, b.names.dimStyle(toleranceStyleName(e, doc)));
      b.pair(10, e.position.x);
      b.pair(20, e.position.y);
      b.pair(30, 0);
      b.pair(1, frameText);
      b.pair(11, dirX);
      b.pair(21, dirY);
      b.pair(31, 0);
      if (Number.isFinite(e.height) && e.height > 0) {
        // Standard AutoCAD per-entity DSTYLE override XDATA (`140` = DIMTXT, `40` = DIMSCALE=1) so frame height round-trips cleanly!
        b.pair(1001, 'ACAD');
        b.pair(1000, 'DSTYLE');
        b.pair(1002, '{');
        b.pair(1070, 140);
        b.pair(1040, e.height);
        b.pair(1070, 40);
        b.pair(1040, 1);
        b.pair(1002, '}');
      }
      break;
    }

    case 'arctext': {
      for (const glyph of arctextGlyphs(e, evaluateFieldText(e.text, doc, e, fieldCtx))) {
        emitDxfText(b, e, glyph.pos, e.height, glyph.char, glyph.rotation, activeClips, ownerHandle, 'center', inPaperSpace);
      }
      break;
    }

    case 'xref': {
      if (e.loaded) {
        const m = matBlockTransform(e.position, e.rotation, e.scaleX, e.scaleY, { x: 0, y: 0 });
        const hasClip = Boolean(e.clipPolygon && e.clipPolygon.length >= 3);
        if (hasClip) activeClips.push(e.clipPolygon!);
        try {
          let childIndex = 0;
          for (const ch of e.entities) {
            if (++childIndex % 256 === 0) yield;
            const styled = boundXrefChild(e, ch);
            if (styled) yield* writeEntity(b, transformEntityByMatrix(styled, m), doc, ownerHandle, activeClips, anonDimBlocks, inPaperSpace, styleTable, depth + 1, fieldCtx, anonSpaceBlocks, skipAnnotativeScale);
          }
        } finally {
          if (hasClip) activeClips.pop();
        }
      }
      break;
    }

    case 'pdfunderlay':
      // underlag-i-dxf-01: a PDF underlay is a reference, never loose lines among the user's own. Desk2D keeps no PDF
      // file to point a PDFUNDERLAY at, so the DXF leaves it out; inspectDxfExport names it before the save.
      break;
  }
  } finally {
    if (scopedGroup) b.endEntityGroup();
  }
}

export type DxfExportVersion = 'AC1015' | 'AC1024' | 'AC1032';

/** An INSERT the DXF writer explodes into its geometry: a clipped or dynamic (stretched, flipped, …) copy. */
/** Objects marked Annotative: DWG and DXF from Desk2D do not carry the setting (User Test, ledning-dwg-forbindelse-01). */
/** True when a model-space object is written as exactly one DXF record without other Desk2D XDATA. */
function writtenAsOneRecord(doc: CadDocument, e: CadEntity): boolean {
  const b = new DxfBuilder({
    version: 'AC1015',
    wallStyle: '1E',
    seqStart: 0x10,
    nextNum: 0x10,
    nextBig: 0n,
    maxCollisionNum: 0,
    maxIssuedNum: 0x10,
    maxIssuedBig: 0n,
    reserved: new Set(),
    used: new Set(),
  });
  for (const _ of writeEntity(b, e, doc, '1F', [], [], false)) { /* one object */ }
  return b.records === 1 && b.desk2dRecord < 0;
}

/** Which arrays a DXF of this drawing keeps (see `planArrayExchange`). Cached per drawing object. */
const dxfArrayPlans = new WeakMap<CadDocument, ArrayExchangePlan>();
function dxfArrayPlan(doc: CadDocument): ArrayExchangePlan {
  let plan = dxfArrayPlans.get(doc);
  if (!plan) {
    plan = planArrayExchange(doc, (e) => writtenAsOneRecord(doc, e));
    dxfArrayPlans.set(doc, plan);
  }
  return plan;
}

function dxfProductionPlan(doc: CadDocument) {
  const arrays = dxfArrayPlan(doc).tags;
  return planProductionExchange(doc, e => !arrays.has(e.id) && writtenAsOneRecord(doc, withoutStrokeTag(e)));
}

// The single DESK2D record carries the engraving flag together with the other production data.
function withoutStrokeTag(e: CadEntity): CadEntity {
  return e.type === 'polyline' && e.engravingStroke ? { ...e, engravingStroke: undefined } : e;
}

export function annotativeObjectCount(doc: CadDocument): number {
  let n = 0;
  for (const e of doc.entities) if (e.annotative) n++;
  for (const l of doc.layouts ?? []) for (const e of l.paperEntities ?? []) if (e.annotative) n++;
  return n;
}

function dxfWritesInsertAsGeometry(e: Extract<CadEntity, { type: 'insert' }>, keepsClip = false): boolean {
  if (!keepsClip && e.clipPolygon && e.clipPolygon.length >= 3) return true;
  const dyn = e.dynamicValues;
  return Boolean(
    dyn &&
      (dyn.visibilityState !== undefined ||
        Math.abs(dyn.stretchX ?? 0) > 1e-6 ||
        Math.abs(dyn.stretchY ?? 0) > 1e-6 ||
        dyn.flipX ||
        dyn.flipY ||
        Math.abs(dyn.extraRotation ?? 0) > 1e-6),
  );
}

/** One standalone model-space record, with handles allocated by the source file. */
export function writeSimpleDxfRecord(doc: CadDocument, entity: CadEntity, version: DxfExportVersion,
  owner: string, handle: string): string | undefined {
  if (!['line', 'circle', 'arc', 'polyline'].includes(entity.type) || entity.groupId || entity.arrayMeta ||
      entity.url || entity.importedZ || entity.paperHeightMm || entity.annotative || entity.nestCopy || entity.camKerf || entity.sectionStyleId ||
      entity.plotStyleName || entity.cutListMeta || (entity.type === 'polyline' && (entity.engravingStroke || entity.slotMeta)) ||
      // A wire carries DESK2D XDATA, which the source file may not have registered.
      (entity.type === 'polyline' && wireNetRoles(doc).wires.has(entity.id)) ||
      (entity.type === 'line' && entity.wallJamb) || (entity.type === 'arc' && entity.clockwise)) return;
  const b = new DxfBuilder({
    version,
    seqStart: 1,
    nextNum: 1,
    nextBig: 0n,
    maxCollisionNum: 0,
    maxIssuedNum: 0,
    maxIssuedBig: 0n,
    reserved: new Set(),
    used: new Set(),
  });
  for (const _ of writeEntity(b, {...entity, dxfHandle: handle}, doc, owner)) { /* one record */ }
  return b.toString();
}

/**
 * Serialize a `CadDocument` to clean AC1015/AC1024/AC1032 ASCII DXF (compatible with AutoCAD, GNU LibreDWG, LibreCAD, QCAD, Fusion, Inkscape).
 */
/**
 * `xrefsAsBlocks` (dxf-xref-tab-01): a drawing saved as DXF keeps its XREFs as blocks with Desk2D data, as DWG does.
 * Without it they are bound as loose objects, which files for machines (laser, CAM, nesting) need: a cutting program
 * may not draw what is inside a block.
 */
export interface DxfWriteOptions {
  version?: DxfExportVersion;
  xrefsAsBlocks?: boolean;
  /**
   * blok-beskaering-01: clipped block copies stay copies with their clip (SPATIAL_FILTER), as other programs write
   * them. Defaults to `xrefsAsBlocks` (a drawing file); a file for a machine gets only the visible part of each copy.
   */
  clipFilters?: boolean;
  /**
   * `imageFile` (billede-i-dxf-01): the file each picture's IMAGE links to, e.g. its path inside an eTransmit ZIP.
   * Default: the picture's own name, next to the DXF.
   */
  imageFile?: (e: ImageEntity) => string | null;
}

export function writeDxf(doc: CadDocument, options?: DxfWriteOptions): string {
  return buildDxfFile(doc, options).toString();
}

/**
 * Same file as `writeDxf`, as text parts for `new Blob(parts)`: saving a huge drawing then never builds
 * the whole DXF as one string.
 */
export function writeDxfParts(doc: CadDocument, options?: DxfWriteOptions): string[] {
  return buildDxfFile(doc, options).toParts();
}

/**
 * Same file as `writeDxf`, as a Blob. Every finished part moves into a Blob while writing, so the JS heap
 * never holds the whole DXF next to the drawing; `isMemoryExhausted` (checked between parts) stops a
 * write that would run out of memory with `SaveTooLargeError` instead of crashing the page.
 */
export function writeDxfBlob(
  doc: CadDocument,
  options?: DxfWriteOptions & { isMemoryExhausted?: () => boolean },
): Blob {
  return buildDxfFile(doc, options, { isMemoryExhausted: options?.isMemoryExhausted }).toBlob('application/dxf');
}

/** Let input and painting run between slices without copying the drawing to another heap. */
export async function writeDxfBlobAsync(
  doc: CadDocument,
  options?: DxfWriteOptions & { isMemoryExhausted?: () => boolean },
): Promise<Blob> {
  const steps = buildDxfSteps(doc, options, { isMemoryExhausted: options?.isMemoryExhausted });
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  let deadline = performance.now() + 12;
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value.toBlob('application/dxf');
    if (performance.now() < deadline) continue;
    if (scheduler?.yield) await scheduler.yield();
    else await new Promise<void>((resolve) => setTimeout(resolve, 0));
    deadline = performance.now() + 12;
  }
}

function buildDxfFile(
  doc: CadDocument,
  options?: DxfWriteOptions,
  spill?: HandleSeq['spill'],
): DxfBuilder {
  const steps = buildDxfSteps(doc, options, spill);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

function* buildDxfSteps(
  doc: CadDocument,
  options?: DxfWriteOptions,
  spill?: HandleSeq['spill'],
): Generator<void, DxfBuilder> {
  // Sheets showing Desk2D's title block get it as a block with attributes, so other programs show the fields.
  // A name twice in another letter case would be dropped by other programs: write the second under a free name.
  doc = sheetDrawingForExchange(withFileTitleBlocks(resolveTableNameCase(withModelSizes(doc)).doc));
  // A viewport frame that does not print sits on DEFPOINTS: make sure that layer is in the table.
  doc = withViewportBorderLayer(doc);
  // XREFs as blocks with Desk2D data (dxf-xref-tab-01), the same as in DWG. Their layers are made unique in any letter
  // case there, with the source name kept in the data, so the guard above stays true.
  if (options?.xrefsAsBlocks) doc = xrefsToBlocks(doc).doc;
  // Check the time once per batch in the async consumer. Synchronous callers drain immediately.
  let processed = 0;
  const cleanCustomProps = sanitizeCustomProperties(doc.customProperties);
  const customPropEntries = Object.entries(cleanCustomProps);
  // $CUSTOMPROPERTYTAG / $CUSTOMPROPERTY were introduced in DXF R2004 (AC1018+); auto-upgrade default AC1015 -> AC1024 when custom properties are present
  // $MSLTSCALE / $CANNOSCALE (linetypes scaled by the annotation scale) are R2007+ header variables, too.
  const modelLtScale = doc.settings.linetypeUnits === 'drawing' ? doc.settings.linetypeModelScale : undefined;
  const needsModelLtScale = modelLtScale !== undefined && Number.isFinite(modelLtScale) && modelLtScale > 0 && Math.abs(modelLtScale - 1) > 1e-9;
  const acadVer: DxfExportVersion = options?.version ?? (customPropEntries.length > 0 || needsModelLtScale ? 'AC1024' : 'AC1015');
  const reservedHandles = new Set<string>();
  let maxCollisionNum = 0;
  function* reserveList(list?: readonly CadEntity[]) {
    if (!list) return;
    for (const ent of list) {
      const h = normalizeValidDxfHandle(ent.dxfHandle);
      if (h) {
        reservedHandles.add(h);
        if (h.length <= 13) {
          const val = parseInt(h, 16);
          if (val > maxCollisionNum) maxCollisionNum = val;
        } else {
          const big = BigInt(`0x${h}`);
          if (big <= MAX_SAFE_HANDLE_BIG) {
            const val = Number(big);
            if (val > maxCollisionNum) maxCollisionNum = val;
          }
        }
      }
      if (++processed % 256 === 0) yield;
    }
  }
  yield* reserveList(doc.entities);
  for (const lay of doc.layouts ?? []) yield* reserveList(lay.paperEntities);
  for (const blk of Object.values(doc.blocks)) yield* reserveList(blk.entities);

  const handleSeq: HandleSeq = {
    version: acadVer,
    seqStart: 0x10,
    nextNum: 0x10,
    nextBig: 0n,
    maxCollisionNum,
    maxIssuedNum: 0x10,
    maxIssuedBig: 0n,
    reserved: reservedHandles,
    used: new Set<string>(),
    ...(spill ? { spill } : {}),
    names: new DxfNames(doc),
    settings: doc.settings,
    ...((options?.clipFilters ?? options?.xrefsAsBlocks) ? { clipFilters: [] } : {}),
  };
  const names = handleSeq.names!;
  const b = new DxfBuilder(handleSeq);
  const anonDimBlocks: AnonDimBlockSpec[] = [];
  const blockEntries = Object.entries(doc.blocks);
  const blockList: BlockDefinition[] = blockEntries.map(([, blk]) => blk);
  const modelOnlyBlocks = collectModelOnlyBlockNames(doc);
  const styleTable = buildDxfStyleExportTable(doc);

  // Pre-allocate BLOCK_RECORD, LAYER, & native AC1015 OBJECTS/LAYOUT handles so every entity, VIEWPORT, BLOCK, ENDBLK, and LAYOUT links 1-to-1!
  const modelSpaceRecHandle = b.nextHandle();
  const paperSpaceRecHandle = b.nextHandle();
  const userBlkRecHandles = blockList.map(() => b.nextHandle());
  const rootDictHandle = b.nextHandle();
  const groupDictHandle = b.nextHandle();
  const layoutDictHandle = b.nextHandle();
  const modelLayoutHandle = b.nextHandle();
  // maal-paa-valgt-lag-01: the layer chosen for new dimensions, as DIMLAYER in AcDbVariableDictionary.
  const dimLayerVar = dimLayerToWrite(doc);
  const varDict = dimLayerVar ? { dict: b.nextHandle(), dimLayer: b.nextHandle() } : null;
  // billede-i-dxf-01: pictures are IMAGEs that link to their picture file; the IMAGEDEFs live in ACAD_IMAGE_DICT.
  if (imagesInDrawing(doc).linkedCount) {
    handleSeq.images = { dict: b.nextHandle(), fileOf: options?.imageFile ?? imageLinkFile, defs: new Map(), reactors: [] };
  }
  const spaces = [doc.entities, ...blockList.map(block => block.entities), ...(doc.layouts ?? []).map(l => l.paperEntities ?? [])];
  const geometrySpaces = withLoadedReferences(spaces);
  const wallDict = geometrySpaces.some(space => space.some(e => e.type === 'mline')) ? b.nextHandle() : undefined;
  if (wallDict) handleSeq.wallStyle = b.nextHandle();
  const maskVars = geometrySpaces.some(space => space.some(e => e.type === 'wipeout')) ? b.nextHandle() : undefined;
  const frame = doc.settings.wipeoutFrame || geometrySpaces.some(space => space.some(e => e.type === 'wipeout' && e.showFrame));
  const layerHandleMap = new Map<string, string>();
  const layerHandles = doc.layers.map((l) => {
    const h = b.nextHandle();
    layerHandleMap.set(l.name.toUpperCase(), h);
    return h;
  });
  // Groups (GROUP objects in ACAD_GROUP): their handles are known before the objects that point back to them.
  const groupPlan: GroupToWrite[] = groupsToWrite(doc);
  handleSeq.groups = {
    handle: new Map(groupPlan.map((g) => [g.id, b.nextHandle()])),
    written: new Map(),
    spaces: new Set([modelSpaceRecHandle, paperSpaceRecHandle]),
  };
  // Associative dimensions (maal-kobling-dxf-dwg-01): DIMASSOC handles are known before the objects that point to them.
  const dimAssoc: DimAssocWriteState = { dims: new Map(), reactors: new Map(), written: new Map() };
  for (const space of [doc.entities, ...(doc.layouts ?? []).map((l) => l.paperEntities ?? [])]) {
    for (const [dimId, plan] of planDimensionAssociations(space, writtenAsFileDimension)) {
      const assoc = b.nextHandle();
      dimAssoc.dims.set(dimId, { assoc, dict: b.nextHandle(), plan });
      for (const id of new Set(plan.refs.map((r) => r.geometry))) dimAssoc.reactors.set(id, [...(dimAssoc.reactors.get(id) ?? []), assoc]);
    }
  }
  if (dimAssoc.dims.size) handleSeq.dimAssoc = dimAssoc;

  // The hatch often precedes its sources in draw order. Reserve both ends before emitting either.
  const clippedSpaces = new Set(blockList.filter(block => XREF_BLOCK_CLIPS.has(block)).map(block => block.entities));
  for (const space of spaces) {
    if (!space.some(e => e.type === 'hatch' && (e.associativeIds || e.associativeLoopGroups))) continue;
    if (clippedSpaces.has(space)) continue;
    const boundaries = new Map<string, CadEntity>();
    for (const e of space) {
      if (isHatchSource(e)) boundaries.set(e.id, e);
    }
    const link = (e: CadEntity) => {
      const links = handleSeq.hatchLinks ??= new Map();
      if (!links.has(e)) links.set(e, { handle: b.claimHandle(e.dxfHandle), reactors: new Set() });
      return links.get(e)!;
    };
    for (const e of space) {
      if (e.type !== 'hatch' || e.pattern === 'SOLID') continue;
      const groups = hatchSources(e);
      if (!groups || groups.some(g => g.some(id => !boundaries.has(id)))) continue;
      const hatch = link(e);
      hatch.refs = groups.map(group => group.map(id => {
        const boundary = link(boundaries.get(id)!);
        boundary.reactors.add(hatch.handle);
        return boundary.handle;
      }));
    }
  }

  // Pre-build user BLOCK bodies and ENTITIES body sharing `handleSeq` so every emitted native DIMENSION
  // (top-level, inside blocks, or inside unclipped XREFs/dynamic inserts) registers its `*Dk` geometry block!
  const anonSpaceBlocks: AnonSpaceBlockState = {
    list: [],
    byKey: new Map(),
    usedNames: new Set(blockList.flatMap((blk) => [blk.name.toUpperCase(), names.block(blk.name).toUpperCase()])),
    nextIdx: 1,
    handleSeq,
  };
  const userBlocksBuilder = new DxfBuilder(handleSeq);
  for (let bi = 0; bi < blockList.length; bi++) {
    if (bi && bi % 256 === 0) yield;
    const blk = blockList[bi];
    const blkRecHandle = userBlkRecHandles[bi];
    const encBlkName = names.block(blk.name);
    userBlocksBuilder.pair(0, 'BLOCK');
    userBlocksBuilder.pair(5, userBlocksBuilder.nextHandle());
    userBlocksBuilder.pair(330, blkRecHandle);
    userBlocksBuilder.pair(100, 'AcDbEntity');
    userBlocksBuilder.pair(8, '0');
    userBlocksBuilder.pair(100, 'AcDbBlockBegin');
    userBlocksBuilder.pair(2, encBlkName);
    // An external reference read from a DXF keeps its flag and path (gns-lag-blokke-01).
    const xref = !blk.name.startsWith('*') && blk.xref?.path ? blk.xref : undefined;
    // Flag 2: the block has fields to ask for, so INSERT in other CAD programs asks for their values.
    const askedFields = !xref && blk.attDefs?.some((a) => !a.constant) ? 2 : 0;
    userBlocksBuilder.pair(70, (blk.name.startsWith('*') ? 1 : xref ? 4 | (xref.overlay ? 8 : 0) : 0) | askedFields);
    userBlocksBuilder.pair(10, blk.basePoint.x);
    userBlocksBuilder.pair(20, blk.basePoint.y);
    userBlocksBuilder.pair(30, 0);
    userBlocksBuilder.pair(3, encBlkName);
    if (xref) userBlocksBuilder.pair(1, encodeDxfSymbolName(xref.path));
    // Mirrored on the BLOCK as AutoCAD writes it, so a DWG saved from this DXF in another program keeps the pins too.
    emitDesk2dBlockData(userBlocksBuilder, blk);
    // A clipped XREF copy's picture is written clipped, as it was when the XREF was bound (dxf-xref-tab-01).
    const blockClip = XREF_BLOCK_CLIPS.get(blk);
    const skipBlockAnnoScale = !modelOnlyBlocks.has(blockEntries[bi][0]);
    for (const child of blk.entities) {
      yield* writeEntity(userBlocksBuilder, child, doc, blkRecHandle, blockClip ? [blockClip] : [], anonDimBlocks, false, styleTable, 0, { preserveSpaceFields: true }, undefined, skipBlockAnnoScale);
      if (++processed % 256 === 0) yield;
    }
    if (blk.attDefs && blk.attDefs.length > 0) {
      for (const att of blk.attDefs) {
        emitBlockAttDef(userBlocksBuilder, att, blk.basePoint, blkRecHandle, doc, styleTable, { preserveSpaceFields: true });
      }
    }
    userBlocksBuilder.pair(0, 'ENDBLK');
    userBlocksBuilder.pair(5, userBlocksBuilder.nextHandle());
    userBlocksBuilder.pair(330, blkRecHandle);
    userBlocksBuilder.pair(100, 'AcDbEntity');
    userBlocksBuilder.pair(8, '0');
    userBlocksBuilder.pair(100, 'AcDbBlockEnd');
  }

  const entitiesBuilder = new DxfBuilder(handleSeq);
  // Associative arrays (dwg-moenster-advarsel-01): kept as XDATA on their own objects.
  const arrayTags = dxfArrayPlan(doc).tags;
  const production = dxfProductionPlan(doc).tags;
  const marks = railMarks(doc);
  for (const e of marks.length ? [...doc.entities, ...marks] : doc.entities) {
    const records = entitiesBuilder.records;
    const written = production.has(e.id) ? withoutStrokeTag(e) : e;
    const link = handleSeq.hatchLinks?.get(e);
    if (written !== e && link) handleSeq.hatchLinks!.set(written, link);
    yield* writeEntity(entitiesBuilder, written, doc, modelSpaceRecHandle, [], anonDimBlocks, false, styleTable, 0, { space: 'model' }, anonSpaceBlocks);
    const tag = railXdata(e) ?? arrayTags.get(e.id) ?? production.get(e.id);
    // The XDATA ends the object's own record: only for an object written as exactly one record without other Desk2D data.
    if (tag && entitiesBuilder.records === records + 1 && entitiesBuilder.desk2dRecord <= records) {
      entitiesBuilder.pair(1001, DESK2D_APPID);
      for (const t of tag) entitiesBuilder.pair(1000, t);
    }
    if (++processed % 256 === 0) yield;
  }

  // Emit Paper Space entities & native VIEWPORT records with 67=1 & 330=paperSpaceRecHandle, plus canonical `*Paper_Space0`, `*Paper_Space1`, ...
  // blocks & native AC1015 `OBJECTS/LAYOUT` records for EVERY layout sheet so external CAD apps & LibreDWG preserve all sheets & viewports!
  // The extents fit what the file holds: PDF underlays are left out (underlag-i-dxf-01).
  const extBb = documentBBox(withoutPdfUnderlays(doc));
  const layoutsList = doc.layouts ?? [];
  const primaryLayoutIdx = (() => {
    const activeIdx = doc.activeSpace !== 'model' ? layoutsList.findIndex((l) => l.id === doc.activeSpace) : -1;
    if (
      activeIdx >= 0 &&
      ((layoutsList[activeIdx]?.paperEntities?.length ?? 0) > 0 || (layoutsList[activeIdx]?.viewports?.length ?? 0) > 0)
    ) {
      return activeIdx;
    }
    const firstNonEmpty = layoutsList.findIndex(
      (l) => (l.paperEntities?.length ?? 0) > 0 || (l.viewports?.length ?? 0) > 0,
    );
    if (firstNonEmpty >= 0) return firstNonEmpty;
    return activeIdx >= 0 ? activeIdx : 0;
  })();
  if (layoutsList.length > 0) {
    emitPaperSpaceViewports(entitiesBuilder, layoutsList[primaryLayoutIdx], doc, paperSpaceRecHandle, layerHandleMap, extBb);
  }
  const primaryLayout = layoutsList[primaryLayoutIdx];
  const primaryPaperEnts = primaryLayout?.paperEntities ?? [];
  for (const pe of primaryPaperEnts) {
    yield* writeEntity(entitiesBuilder, pe, doc, paperSpaceRecHandle, [], anonDimBlocks, true, styleTable, 0, { space: primaryLayout ?? 'model' }, anonSpaceBlocks);
    if (++processed % 256 === 0) yield;
  }

  interface LayoutExportSpec {
    layoutIdx: number;
    blockName: string;
    recHandle: string;
    layoutHandle: string;
    builder?: DxfBuilder;
  }
  const layoutSpecs: LayoutExportSpec[] = [];
  const extraPaperBlocks: LayoutExportSpec[] = [];
  let extraCounter = 0;
  for (let li = 0; li < layoutsList.length; li++) {
    const layoutHandle = b.nextHandle();
    if (li === primaryLayoutIdx) {
      layoutSpecs.push({
        layoutIdx: li,
        blockName: '*Paper_Space',
        recHandle: paperSpaceRecHandle,
        layoutHandle,
      });
      continue;
    }
    const pRecH = b.nextHandle();
    handleSeq.groups.spaces.add(pRecH);
    const pBlkName = `*Paper_Space${extraCounter++}`;
    const pb = new DxfBuilder(handleSeq);
    pb.pair(0, 'BLOCK');
    pb.pair(5, pb.nextHandle());
    pb.pair(330, pRecH);
    pb.pair(100, 'AcDbEntity');
    pb.pair(67, 1);
    pb.pair(8, '0');
    pb.pair(100, 'AcDbBlockBegin');
    pb.pair(2, pBlkName);
    pb.pair(70, 0);
    pb.pair(10, 0);
    pb.pair(20, 0);
    pb.pair(30, 0);
    pb.pair(3, pBlkName);
    emitPaperSpaceViewports(pb, layoutsList[li], doc, pRecH, layerHandleMap, extBb);
    for (const pe of layoutsList[li]?.paperEntities ?? []) {
      yield* writeEntity(pb, pe, doc, pRecH, [], anonDimBlocks, true, styleTable, 0, { space: layoutsList[li] }, anonSpaceBlocks);
      if (++processed % 256 === 0) yield;
    }
    pb.pair(0, 'ENDBLK');
    pb.pair(5, pb.nextHandle());
    pb.pair(330, pRecH);
    pb.pair(100, 'AcDbEntity');
    pb.pair(67, 1);
    pb.pair(8, '0');
    pb.pair(100, 'AcDbBlockEnd');
    const spec: LayoutExportSpec = {
      layoutIdx: li,
      blockName: pBlkName,
      recHandle: pRecH,
      layoutHandle,
      builder: pb,
    };
    layoutSpecs.push(spec);
    extraPaperBlocks.push(spec);
  }
  const primaryLayoutHandle = layoutSpecs.find((s) => s.layoutIdx === primaryLayoutIdx)?.layoutHandle;

  // Every name a DIMENSION refers to (group 3) is in the table: AutoCAD discards the whole file otherwise. A style
  // the drawing lacks is written with the current style's values, which is how Desk2D shows that dimension.
  const activeDsName = doc.dimStyle.name || 'ISO-25';
  const allDimStyles = names.dimStyleRecords();

  // INSERTs of blocks the drawing lacks: an empty block of that name (nothing is shown, as in Desk2D).
  const missingBlocksBuilder = new DxfBuilder(handleSeq);
  for (const raw of names.takeMissingBlocks()) {
    const recHandle = b.nextHandle();
    const written = names.block(raw);
    blockList.push({ name: raw, basePoint: { x: 0, y: 0 }, entities: [] });
    userBlkRecHandles.push(recHandle);
    for (const [kind, sub] of [['BLOCK', 'AcDbBlockBegin'], ['ENDBLK', 'AcDbBlockEnd']] as const) {
      missingBlocksBuilder.pair(0, kind);
      missingBlocksBuilder.pair(5, missingBlocksBuilder.nextHandle());
      missingBlocksBuilder.pair(330, recHandle);
      missingBlocksBuilder.pair(100, 'AcDbEntity');
      missingBlocksBuilder.pair(8, '0');
      missingBlocksBuilder.pair(100, sub);
      if (kind === 'BLOCK') {
        missingBlocksBuilder.pair(2, written);
        missingBlocksBuilder.pair(70, written.startsWith('*') ? 1 : 0);
        missingBlocksBuilder.pair(10, 0);
        missingBlocksBuilder.pair(20, 0);
        missingBlocksBuilder.pair(30, 0);
        missingBlocksBuilder.pair(3, written);
      }
    }
  }

  // Standard DXF group-999 base64 comment carrying custom Free2dCad layout title-block/viewport metadata
  // (pure ASCII base64 so titles containing `\U+0041`, `%%c`, or quotes never break JSON!)
  if (layoutsList.length > 0) {
    const layoutMeta = {
      primaryLayoutIdx,
      paperBlockNames: layoutSpecs.map((s) => s.blockName),
      layouts: layoutsList.map(({ paperEntities: _pe, autoTitle: _at, ...rest }) => ({
        ...rest,
        ...(_at === '' ? { autoTitle: '' } : {}),
        title:
          rest.title === 'UNTITLED DRAWING' || isStoredUserSheetTitle(rest.title, _at)
            ? rest.title
            : '',
      })),
    };
    b.pair(999, `DESK2D_LAYOUTS_B64:${encodeBase64Utf8(JSON.stringify(layoutMeta))}`);
  }

  // HEADER
  b.pair(0, 'SECTION');
  b.pair(2, 'HEADER');
  b.pair(9, '$ACADVER');
  b.pair(1, acadVer);
  b.pair(9, '$DWGCODEPAGE');
  // R2007+ (AC1021/AC1024/AC1032) UTF-8 DXFs still declare ANSI_1252 per DXF spec (R2000-compatible entity body).
  b.pair(3, 'ANSI_1252');
  b.reserveHandseed();
  b.pair(9, '$INSUNITS');
  // A drawing imported with units Desk2D cannot represent keeps its original code (never relabelled).
  const unitCode =
    doc.settings.unsupportedSourceUnitsCode ??
    (doc.settings.units === 'in'
      ? 1
      : doc.settings.units === 'ft'
        ? 2
        : doc.settings.units === 'cm'
          ? 5
          : doc.settings.units === 'm'
            ? 6
            : 4);
  b.pair(70, unitCode);
  b.pair(9, '$MEASUREMENT');
  b.pair(70, doc.settings.units === 'in' || doc.settings.units === 'ft' ? 0 : 1);
  const validExt = isBBoxValid(extBb) ? extBb : { minX: 0, minY: 0, maxX: 420, maxY: 297 };
  b.pair(9, '$EXTMIN');
  b.pair(10, validExt.minX);
  b.pair(20, validExt.minY);
  b.pair(30, 0);
  b.pair(9, '$EXTMAX');
  b.pair(10, validExt.maxX);
  b.pair(20, validExt.maxY);
  b.pair(30, 0);
  b.pair(9, '$CLAYER');
  b.pair(8, names.layer(doc.currentLayer || '0'));
  if (doc.settings.lengthFormat !== undefined) {
    b.pair(9, '$LUNITS');
    b.pair(70, doc.settings.lengthFormat);
  }
  b.pair(9, '$LUPREC');
  b.pair(70, doc.settings.precision);
  b.pair(9, '$TEXTSIZE');
  b.pair(40, doc.settings.textHeight);
  const activeTextStyleEntry = resolveExportedDxfStyle(styleTable, doc, doc.currentTextStyle);
  b.pair(9, '$TEXTSTYLE');
  b.pair(7, activeTextStyleEntry?.exportedName ?? 'Standard');
  b.pair(9, '$FILLETRAD');
  b.pair(40, doc.settings.filletRadius);
  b.pair(9, '$CHAMFERA');
  b.pair(40, doc.settings.chamferDist1);
  b.pair(9, '$CHAMFERB');
  b.pair(40, doc.settings.chamferDist2);
  b.pair(9, '$PDMODE');
  b.pair(70, doc.settings.pdmode);
  b.pair(9, '$PDSIZE');
  b.pair(40, doc.settings.pdsize);
  // tekst-i-drejet-ucs-01: a rotated or moved UCS is saved; the world UCS writes nothing, as before.
  const fileUcs = ucsFileAxes(doc.ucs);
  if (fileUcs) {
    b.pair(9, '$UCSORG');
    b.pair(10, fileUcs.origin.x);
    b.pair(20, fileUcs.origin.y);
    b.pair(30, 0);
    b.pair(9, '$UCSXDIR');
    b.pair(10, fileUcs.xDir.x);
    b.pair(20, fileUcs.xDir.y);
    b.pair(30, 0);
    b.pair(9, '$UCSYDIR');
    b.pair(10, fileUcs.yDir.x);
    b.pair(20, fileUcs.yDir.y);
    b.pair(30, 0);
  }
  // linjetype-skala-02: the LTSCALE that shows other programs the pattern Desk2D draws (a Desk2D drawing's pattern
  // follows the print scale; written at its reference scale). PSLTSCALE as read, else on (the file default).
  b.pair(9, '$LTSCALE');
  b.pair(40, exchangeLtscale(doc));
  b.pair(9, '$PSLTSCALE');
  b.pair(70, doc.settings.linetypeUnits === 'drawing' && doc.settings.psltscale === false ? 0 : 1);
  if (needsModelLtScale && acadVer !== 'AC1015') {
    b.pair(9, '$MSLTSCALE');
    b.pair(70, 1);
    b.pair(9, '$CANNOSCALE');
    b.pair(1, `1:${Number(modelLtScale!.toPrecision(12))}`);
  }
  b.pair(9, '$DIMSTYLE');
  b.pair(2, names.dimStyle(activeDsName));
  b.pair(9, '$DIMTXT');
  b.pair(40, doc.dimStyle.textHeight);
  b.pair(9, '$DIMASZ');
  b.pair(40, doc.dimStyle.arrowSize);
  b.pair(9, '$DIMSCALE');
  b.pair(40, doc.dimStyle.scale);
  b.pair(9, '$DIMDEC');
  b.pair(70, doc.dimStyle.precision);
  b.pair(9, '$DIMEXO');
  b.pair(40, doc.dimStyle.extOffset);
  b.pair(9, '$DIMEXE');
  b.pair(40, doc.dimStyle.extExtend);
  // Baseline spacing: the value read from the file, unchanged, or the spacing Desk2D stacks with
  b.pair(9, '$DIMDLI');
  b.pair(40, doc.dimStyle.lineIncrement ?? effectiveDimLineIncrement(doc.dimStyle));
  b.pair(9, '$DIMLFAC');
  b.pair(40, doc.dimStyle.linearFactor ?? 1);
  b.pair(9, '$DIMRND');
  b.pair(40, doc.dimStyle.roundOff ?? 0);
  b.pair(9, '$DIMFRAC');
  b.pair(70, doc.dimStyle.fractionFormat ?? 0);
  b.pair(9, '$DIMLUNIT');
  b.pair(70, doc.dimStyle.unitFormat ?? 2);
  b.pair(9, '$DIMZIN');
  b.pair(70, doc.dimStyle.zeroSuppression ?? 0);
  b.pair(9, '$DIMDSEP');
  b.pair(70, dimDecimalSeparatorCode(doc.dimStyle.decimalSeparator));
  b.pair(9, '$DIMTOFL');
  b.pair(70, doc.dimStyle.lineInside === false ? 0 : 1);
  if (doc.dimStyle.textInside !== undefined) { b.pair(9, '$DIMTIX'); b.pair(70, doc.dimStyle.textInside ? 1 : 0); }
  if (doc.dimStyle.textMove !== undefined) { b.pair(9, '$DIMTMOVE'); b.pair(70, doc.dimStyle.textMove); }
  if (doc.dimStyle.fit !== undefined) { b.pair(9, '$DIMATFIT'); b.pair(70, doc.dimStyle.fit); }
  b.pair(9, '$DIMTSZ');
  b.pair(40, doc.dimStyle.tickStyle === 'archtick' ? doc.dimStyle.arrowSize * 0.5 : 0);
  b.pair(9, '$DIMBLK');
  b.pair(1, doc.dimStyle.tickStyle === 'dot' ? '_DOT' : doc.dimStyle.tickStyle === 'archtick' ? '_ARCHTICK' : '');
  if (doc.dimStyle.dimPost !== undefined) {
    b.pair(9, '$DIMPOST');
    b.pair(1, encodeDxfSpecialChars(doc.dimStyle.dimPost));
  } else if (doc.dimStyle.unitSuffix) {
    b.pair(9, '$DIMPOST');
    b.pair(1, `<> ${encodeDxfSpecialChars(doc.dimStyle.unitSuffix)}`);
  }
  const hasTol = doc.dimStyle.toleranceMode === 'symmetrical' || doc.dimStyle.toleranceMode === 'deviation';
  const hasLim = doc.dimStyle.toleranceMode === 'limits';
  b.pair(9, '$DIMTOL');
  b.pair(70, hasTol ? 1 : 0);
  b.pair(9, '$DIMLIM');
  b.pair(70, hasLim ? 1 : 0);
  b.pair(9, '$DIMTP');
  b.pair(40, doc.dimStyle.toleranceUpper ?? 0);
  b.pair(9, '$DIMTM');
  b.pair(40, dimToleranceMinus(doc.dimStyle));
  b.pair(9, '$DIMTDEC');
  b.pair(70, doc.dimStyle.tolerancePrecision ?? doc.dimStyle.precision);
  b.pair(9, '$DIMALT');
  b.pair(70, doc.dimStyle.altUnits ? 1 : 0);
  b.pair(9, '$DIMALTF');
  b.pair(40, doc.dimStyle.altScale ?? (1 / 25.4));
  if (doc.dimStyle.altPrecision !== undefined) {
    b.pair(9, '$DIMALTD');
    b.pair(70, doc.dimStyle.altPrecision);
  }
  if (doc.dimStyle.altPost !== undefined) {
    b.pair(9, '$DIMAPOST');
    b.pair(1, encodeDxfSpecialChars(doc.dimStyle.altPost));
  } else if (doc.dimStyle.altSuffix) {
    b.pair(9, '$DIMAPOST');
    b.pair(1, ` ${encodeDxfSpecialChars(doc.dimStyle.altSuffix)}`);
  }
  if (doc.dimStyle.angularUnitFormat !== undefined && doc.dimStyle.angularUnitFormat !== 0) {
    b.pair(9, '$DIMAUNIT');
    b.pair(70, doc.dimStyle.angularUnitFormat);
  }
  b.pair(9, '$DIMADEC');
  b.pair(70, doc.dimStyle.angularPrecision ?? Math.min(doc.dimStyle.precision, 2));
  if (doc.dimStyle.angularZeroSuppression) {
    b.pair(9, '$DIMAZIN');
    b.pair(70, doc.dimStyle.angularZeroSuppression);
  }
  if (customPropEntries.length > 0 && acadVer !== 'AC1015') {
    const encodeHeaderProp = (raw: string): string =>
      raw
        .replace(/\r\n?/g, '\n')
        .replace(/\\(?=[uUmM]\+[0-9A-Fa-f]{4})/g, '\\U+005C')
        .replace(/\n/g, '\\U+000A')
        .replace(/\t/g, '\\U+0009')
        .replace(/[^\x20-\x7e]/g, (ch) => {
          const code = ch.charCodeAt(0);
          return code >= 0x80 && code <= 0xffff
            ? `\\U+${code.toString(16).toUpperCase().padStart(4, '0')}`
            : ' ';
        });
    for (const [key, val] of customPropEntries) {
      b.pair(9, '$CUSTOMPROPERTYTAG');
      b.pair(1, encodeHeaderProp(key));
      b.pair(9, '$CUSTOMPROPERTY');
      b.pair(1, encodeHeaderProp(val));
    }
  }
  b.pair(0, 'ENDSEC');

  // Non-built-in entities require their class definitions before the tables.
  if (handleSeq.images || maskVars) {
    b.pair(0, 'SECTION');
    b.pair(2, 'CLASSES');
    const classes: [string, string, string, number, number][] = [];
    if (handleSeq.images) classes.push(['IMAGE', 'AcDbRasterImage', 'ISM', 127, 1],
      ['IMAGEDEF', 'AcDbRasterImageDef', 'ISM', 0, 0], ['IMAGEDEF_REACTOR', 'AcDbRasterImageDefReactor', 'ISM', 1, 0]);
    if (maskVars) classes.push(['WIPEOUT', 'AcDbWipeout', 'WipeOut', 2175, 1],
      ['WIPEOUTVARIABLES', 'AcDbWipeoutVariables', 'WipeOut', 0, 0]);
    for (const [name, cpp, app, flags, isEntity] of classes) {
      b.pair(0, 'CLASS');
      b.pair(1, name);
      b.pair(2, cpp);
      b.pair(3, app);
      b.pair(90, flags);
      // R2004 and later classes also give their instance count (0: counted by the reader).
      if (b.version !== 'AC1015') b.pair(91, 0);
      b.pair(280, 0);
      b.pair(281, isEntity);
    }
    b.pair(0, 'ENDSEC');
  }

  // TABLES
  b.pair(0, 'SECTION');
  b.pair(2, 'TABLES');

  // VPORT Table (*Active model viewport)
  const vportCenter = bboxCenter(validExt);
  const vportSz = bboxSize(validExt);
  b.pair(0, 'TABLE');
  b.pair(2, 'VPORT');
  b.pair(5, b.nextHandle());
  b.pair(100, 'AcDbSymbolTable');
  b.pair(70, 1);
  b.pair(0, 'VPORT');
  b.pair(5, b.nextHandle());
  b.pair(100, 'AcDbSymbolTableRecord');
  b.pair(100, 'AcDbViewportTableRecord');
  b.pair(2, '*Active');
  b.pair(70, 0);
  b.pair(10, 0);
  b.pair(20, 0);
  b.pair(11, 1);
  b.pair(21, 1);
  b.pair(12, vportCenter.x);
  b.pair(22, vportCenter.y);
  b.pair(13, 0);
  b.pair(23, 0);
  b.pair(14, doc.settings.snapSpacing || 10);
  b.pair(24, doc.settings.snapSpacing || 10);
  b.pair(15, doc.settings.gridSpacing || 10);
  b.pair(25, doc.settings.gridSpacing || 10);
  b.pair(16, 0);
  b.pair(26, 0);
  b.pair(36, 1);
  b.pair(17, 0);
  b.pair(27, 0);
  b.pair(37, 0);
  b.pair(40, Math.max(10, vportSz.height * 1.15));
  b.pair(41, 1.6);
  b.pair(42, 50);
  b.pair(43, 0);
  b.pair(44, 0);
  b.pair(50, 0);
  b.pair(51, 0);
  b.pair(71, 0);
  b.pair(72, 100);
  b.pair(73, 1);
  b.pair(74, 3);
  b.pair(75, doc.settings.snapEnabled ? 1 : 0);
  b.pair(76, doc.settings.gridVisible ? 1 : 0);
  b.pair(77, 0);
  b.pair(78, 0);
  if (fileUcs) {
    // The viewport's own UCS, which the program shows when the file opens (UCSVP on).
    b.pair(65, 1);
    b.pair(110, fileUcs.origin.x);
    b.pair(120, fileUcs.origin.y);
    b.pair(130, 0);
    b.pair(111, fileUcs.xDir.x);
    b.pair(121, fileUcs.xDir.y);
    b.pair(131, 0);
    b.pair(112, fileUcs.yDir.x);
    b.pair(122, fileUcs.yDir.y);
    b.pair(132, 0);
    b.pair(79, 0);
    b.pair(146, 0);
  }
  b.pair(0, 'ENDTAB');

  // LTYPE Table
  b.pair(0, 'TABLE');
  b.pair(2, 'LTYPE');
  b.pair(5, b.nextHandle());
  b.pair(100, 'AcDbSymbolTable');
  // linjetype-skala-03: built-in linetypes with the drawing's own lengths, then the file's other dashed linetypes.
  const extraLinetypes = extraLinetypeNames(doc.settings);
  b.pair(70, ALL_LINETYPES.length + 2 + extraLinetypes.length);
  for (const builtinLt of ['BYBLOCK', 'BYLAYER']) {
    b.pair(0, 'LTYPE');
    b.pair(5, b.nextHandle());
    b.pair(100, 'AcDbSymbolTableRecord');
    b.pair(100, 'AcDbLinetypeTableRecord');
    b.pair(2, builtinLt);
    b.pair(70, 0);
    b.pair(3, '');
    b.pair(72, 65);
    b.pair(73, 0);
    b.pair(40, 0);
  }
  const linetypeHandles = new Map<string, string>();
  // linjetyper-bevares-01: a kept linetype with text or shapes points to STYLE records, which come after this table.
  const complexStyles = planComplexLinetypeStyles(doc.settings, extraLinetypes, styleTable, () => b.nextHandle());
  for (const lt of [...ALL_LINETYPES, ...extraLinetypes]) {
    // Positive = dash, negative = gap, 0 = dot (signed, as the file had it).
    const def = linetypeDefinitionOf(doc.settings, lt);
    const complexPairs = complexStyles.pairs.get(lt);
    const elements = lt === 'CONTINUOUS' || complexPairs ? [] : exchangeLinetypePattern(doc.settings, lt);
    b.pair(0, 'LTYPE');
    const ltHandle = b.nextHandle();
    linetypeHandles.set(lt, ltHandle);
    b.pair(5, ltHandle);
    b.pair(100, 'AcDbSymbolTableRecord');
    b.pair(100, 'AcDbLinetypeTableRecord');
    // linjetyper-bevares-01: the file's spelling and description of its own linetypes.
    b.pair(2, def?.name ?? lt);
    b.pair(70, 0);
    b.pair(3, def?.description ?? lt);
    if (complexPairs) {
      // The elements as the file wrote them, with their style pointers moved to this file's STYLE handles.
      for (const [code, value] of complexPairs) b.pair(code, value);
      continue;
    }
    b.pair(72, 65);
    b.pair(73, elements.length);
    b.pair(40, elements.reduce((acc, v) => acc + Math.abs(v), 0));
    for (const v of elements) {
      b.pair(49, v);
      b.pair(74, 0); // Simple dash or gap, required even for non-complex linetypes.
    }
  }
  b.pair(0, 'ENDTAB');

  // LAYER Table. Layer states go in its extension dictionary (ACAD_LAYERSTATES), as other CAD programs keep them.
  const layerTableHandle = b.nextHandle();
  const layerStatesOut = (doc.layerStates ?? []).flatMap((state) => {
    const rec = layerStateToRecord(doc, state, (name) => layerHandleMap.get(name.toUpperCase()),
      (lt) => linetypeHandles.get(lt) ?? linetypeHandles.get('CONTINUOUS') ?? '0');
    return rec ? [{ state, rec, handle: '' }] : [];
  });
  const layerXdict = layerStatesOut.length ? { dict: b.nextHandle(), states: b.nextHandle() } : null;
  for (const out of layerStatesOut) out.handle = b.nextHandle();
  b.pair(0, 'TABLE');
  b.pair(2, 'LAYER');
  b.pair(5, layerTableHandle);
  if (layerXdict) {
    b.pair(102, '{ACAD_XDICTIONARY');
    b.pair(360, layerXdict.dict);
    b.pair(102, '}');
  }
  b.pair(100, 'AcDbSymbolTable');
  b.pair(70, doc.layers.length);
  for (let li = 0; li < doc.layers.length; li++) {
    const l = doc.layers[li];
    b.pair(0, 'LAYER');
    b.pair(5, layerHandles[li]);
    b.pair(100, 'AcDbSymbolTableRecord');
    b.pair(100, 'AcDbLayerTableRecord');
    b.pair(2, names.layer(l.name));
    const flags = (l.frozen ? 1 : 0) | (l.locked ? 4 : 0);
    b.pair(70, flags);
    const aci = layerColorAci(l);
    b.pair(62, l.visible ? aci : -aci);
    b.pair(420, hexToDxfTrueColor(l.color));
    const safeLayerLt = (ALL_LINETYPES as readonly string[]).includes(l.linetype) ? l.linetype : 'CONTINUOUS';
    b.pair(6, exchangeLinetypeName(doc.settings, safeLayerLt, l.linetypeName));
    // AutoCAD rejects the entire file if this reserved layer is plottable.
    b.pair(290, l.printable && l.name.toUpperCase() !== 'DEFPOINTS' ? 1 : 0);
    // A layer read as Default (and not changed since) is written as Default, as the file had it.
    b.pair(370, l.lineweightDefault && Math.abs(l.lineweight - 0.25) < 1e-9 ? -3 : snapDxfLineweight370(l.lineweight >= 0 ? l.lineweight : 0.25));
    b.pair(390, 0); // Required plot style reference, no named plot style.
  }
  b.pair(0, 'ENDTAB');

  // STYLE Table (emit Standard + collision-free custom TextStyles with real font filenames & TrueType bold/italic XDATA!)
  b.pair(0, 'TABLE');
  b.pair(2, 'STYLE');
  b.pair(5, b.nextHandle());
  b.pair(100, 'AcDbSymbolTable');
  b.pair(70, 1 + styleTable.customEntries.length + complexStyles.extra.length);
  const emitStyleRecord = (exportedName: string, ts: TextStyle): string => {
    const fontInfo = textStyleToDxfFont(ts);
    const handle = complexStyles.handles.get(exportedName) ?? b.nextHandle();
    b.pair(0, 'STYLE');
    b.pair(5, handle);
    b.pair(100, 'AcDbSymbolTableRecord');
    b.pair(100, 'AcDbTextStyleTableRecord');
    b.pair(2, exportedName);
    b.pair(70, 0);
    b.pair(40, ts.height > 0 ? ts.height : 0);
    b.pair(41, ts.widthFactor > 0 ? ts.widthFactor : 1);
    b.pair(50, ts.obliqueDeg ?? 0);
    b.pair(71, 0);
    b.pair(42, ts.height > 0 ? ts.height : 2.5);
    b.pair(3, encodeDxfSymbolName(fontInfo.file));
    b.pair(4, '');
    // SHX stroke fonts carry no TrueType XDATA (AutoCAD would otherwise treat the style as TrueType).
    if (fontInfo.family) {
      b.pair(1001, 'ACAD');
      b.pair(1000, encodeDxfSymbolName(fontInfo.family));
      b.pair(1071, fontInfo.ttFlags);
    }
    return handle;
  };
  const standardTextStyleHandle = emitStyleRecord('Standard', styleTable.standard);
  for (const entry of styleTable.customEntries) {
    emitStyleRecord(entry.exportedName, entry.style);
  }
  for (const extra of complexStyles.extra) emitRawStyleRecord(b, extra.handle, extra.style);
  b.pair(0, 'ENDTAB');

  // VIEW Table (standard AC1015 table)
  b.pair(0, 'TABLE');
  b.pair(2, 'VIEW');
  b.pair(5, b.nextHandle());
  b.pair(100, 'AcDbSymbolTable');
  b.pair(70, 0);
  b.pair(0, 'ENDTAB');

  // UCS Table (standard AC1015 table)
  b.pair(0, 'TABLE');
  b.pair(2, 'UCS');
  b.pair(5, b.nextHandle());
  b.pair(100, 'AcDbSymbolTable');
  b.pair(70, 0);
  b.pair(0, 'ENDTAB');

  // APPID Table (required by AutoCAD for XDATA 1001/ACAD DSTYLE overrides)
  b.pair(0, 'TABLE');
  b.pair(2, 'APPID');
  b.pair(5, b.nextHandle());
  b.pair(100, 'AcDbSymbolTable');
  const apps = ['ACAD', DESK2D_APPID, DESK2D_TEXT_CAP_APPID];
  if (hasPaperHeight(doc)) apps.push(PAPER_HEIGHT_APP);
  b.pair(70, apps.length);
  for (const app of apps) {
    b.pair(0, 'APPID');
    b.pair(5, b.nextHandle());
    b.pair(100, 'AcDbSymbolTableRecord');
    b.pair(100, 'AcDbRegAppTableRecord');
    b.pair(2, app);
    b.pair(70, 0);
  }
  b.pair(0, 'ENDTAB');

  // DIMSTYLE Table
  b.pair(0, 'TABLE');
  b.pair(2, 'DIMSTYLE');
  b.pair(5, b.nextHandle());
  b.pair(100, 'AcDbSymbolTable');
  b.pair(70, allDimStyles.length);
  b.pair(100, 'AcDbDimStyleTable');
  b.pair(71, allDimStyles.length);
  for (const { written, style: ds } of allDimStyles) {
    const dsTol = ds.toleranceMode === 'symmetrical' || ds.toleranceMode === 'deviation';
    const dsLim = ds.toleranceMode === 'limits';
    b.pair(0, 'DIMSTYLE');
    b.pair(105, b.nextHandle());
    b.pair(100, 'AcDbSymbolTableRecord');
    b.pair(100, 'AcDbDimStyleTableRecord');
    b.pair(2, written);
    b.pair(70, 0);
    if (ds.dimPost !== undefined) b.pair(3, encodeDxfSpecialChars(ds.dimPost));
    else if (ds.unitSuffix) b.pair(3, `<> ${encodeDxfSpecialChars(ds.unitSuffix)}`);
    if (ds.altPost !== undefined) b.pair(4, encodeDxfSpecialChars(ds.altPost));
    else if (ds.altSuffix) b.pair(4, ` ${encodeDxfSpecialChars(ds.altSuffix)}`);
    b.pair(5, ds.tickStyle === 'dot' ? '_DOT' : ds.tickStyle === 'archtick' ? '_ARCHTICK' : '');
    b.pair(40, ds.scale);
    b.pair(41, ds.arrowSize);
    b.pair(42, ds.extOffset);
    b.pair(43, ds.lineIncrement ?? effectiveDimLineIncrement(ds)); // DIMDLI
    b.pair(44, ds.extExtend);
    if (ds.roundOff && ds.roundOff > 0) b.pair(45, ds.roundOff);
    b.pair(47, ds.toleranceUpper ?? 0);
    b.pair(48, dimToleranceMinus(ds));
    b.pair(71, dsTol ? 1 : 0);
    b.pair(72, dsLim ? 1 : 0);
    if (ds.suppressExt1) b.pair(75, 1); // DIMSE1
    if (ds.suppressExt2) b.pair(76, 1); // DIMSE2
    b.pair(78, ds.zeroSuppression ?? 0);
    if (ds.angularZeroSuppression) b.pair(79, ds.angularZeroSuppression);
    b.pair(140, ds.textHeight);
    // Without room: DIMTOFL as Desk2D draws it (missing = a line between the extension lines), DIMTIX, DIMTMOVE
    // and DIMATFIT when set (maal-tekst-udenfor-01).
    b.pair(172, ds.lineInside === false ? 0 : 1);
    if (ds.textInside !== undefined) b.pair(174, ds.textInside ? 1 : 0);
    b.pair(179, ds.angularPrecision ?? Math.min(ds.precision, 2));
    if (ds.textMove !== undefined) b.pair(279, ds.textMove);
    if (ds.fit !== undefined) b.pair(289, ds.fit);
    b.pair(142, ds.tickStyle === 'archtick' ? ds.arrowSize * 0.5 : 0);
    b.pair(143, ds.altScale ?? (1 / 25.4));
    b.pair(144, ds.linearFactor ?? 1);
    b.pair(170, ds.altUnits ? 1 : 0);
    if (ds.altPrecision !== undefined) b.pair(171, ds.altPrecision);
    b.pair(271, ds.precision);
    b.pair(272, ds.tolerancePrecision ?? ds.precision);
    if (ds.angularUnitFormat !== undefined && ds.angularUnitFormat !== 0) b.pair(275, ds.angularUnitFormat);
    b.pair(276, ds.fractionFormat ?? 0);
    b.pair(277, ds.unitFormat ?? 2);
    if (ds.decimalSeparator === ',') b.pair(278, dimDecimalSeparatorCode(ds.decimalSeparator)); // DIMDSEP ('.' is the DXF default)
    b.pair(340, standardTextStyleHandle); // DIMTXSTY so non-active styles also regenerate text in other CAD programs
  }
  b.pair(0, 'ENDTAB');

  // BLOCK_RECORD Table
  const blkRecTblHandle = b.nextHandle();
  b.pair(0, 'TABLE');
  b.pair(2, 'BLOCK_RECORD');
  b.pair(5, blkRecTblHandle);
  b.pair(100, 'AcDbSymbolTable');
  b.pair(70, blockList.length + anonDimBlocks.length + anonSpaceBlocks.list.length + extraPaperBlocks.length + 2);
  for (const [specialBlk, recH, lytH] of [
    ['*Model_Space', modelSpaceRecHandle, modelLayoutHandle],
    ['*Paper_Space', paperSpaceRecHandle, primaryLayoutHandle],
  ] as const) {
    b.pair(0, 'BLOCK_RECORD');
    b.pair(5, recH);
    b.pair(330, blkRecTblHandle);
    b.pair(100, 'AcDbSymbolTableRecord');
    b.pair(100, 'AcDbBlockTableRecord');
    b.pair(2, specialBlk);
    if (lytH) b.pair(340, lytH);
  }
  for (const ep of extraPaperBlocks) {
    b.pair(0, 'BLOCK_RECORD');
    b.pair(5, ep.recHandle);
    b.pair(330, blkRecTblHandle);
    b.pair(100, 'AcDbSymbolTableRecord');
    b.pair(100, 'AcDbBlockTableRecord');
    b.pair(2, ep.blockName);
    b.pair(340, ep.layoutHandle);
  }
  for (let bi = 0; bi < blockList.length; bi++) {
    b.pair(0, 'BLOCK_RECORD');
    b.pair(5, userBlkRecHandles[bi]);
    b.pair(330, blkRecTblHandle);
    b.pair(100, 'AcDbSymbolTableRecord');
    b.pair(100, 'AcDbBlockTableRecord');
    b.pair(2, names.block(blockList[bi].name));
    // Connection pins of a symbol (FR-044), so its wires and pipes can be connected again after opening.
    emitDesk2dBlockData(b, blockList[bi]);
  }
  for (const ad of anonDimBlocks) {
    b.pair(0, 'BLOCK_RECORD');
    b.pair(5, ad.recHandle);
    b.pair(330, blkRecTblHandle);
    b.pair(100, 'AcDbSymbolTableRecord');
    b.pair(100, 'AcDbBlockTableRecord');
    b.pair(2, ad.name);
  }
  for (const asb of anonSpaceBlocks.list) {
    b.pair(0, 'BLOCK_RECORD');
    b.pair(5, asb.recHandle);
    b.pair(330, blkRecTblHandle);
    b.pair(100, 'AcDbSymbolTableRecord');
    b.pair(100, 'AcDbBlockTableRecord');
    b.pair(2, asb.name);
  }
  b.pair(0, 'ENDTAB');
  b.pair(0, 'ENDSEC');

  // BLOCKS
  b.pair(0, 'SECTION');
  b.pair(2, 'BLOCKS');
  for (const [specialBlk, recH] of [
    ['*Model_Space', modelSpaceRecHandle],
    ['*Paper_Space', paperSpaceRecHandle],
  ] as const) {
    b.pair(0, 'BLOCK');
    b.pair(5, b.nextHandle());
    b.pair(330, recH);
    b.pair(100, 'AcDbEntity');
    if (specialBlk === '*Paper_Space') b.pair(67, 1);
    b.pair(8, '0');
    b.pair(100, 'AcDbBlockBegin');
    b.pair(2, specialBlk);
    b.pair(70, 0);
    b.pair(10, 0);
    b.pair(20, 0);
    b.pair(30, 0);
    b.pair(3, specialBlk);
    b.pair(0, 'ENDBLK');
    b.pair(5, b.nextHandle());
    b.pair(330, recH);
    b.pair(100, 'AcDbEntity');
    if (specialBlk === '*Paper_Space') b.pair(67, 1);
    b.pair(8, '0');
    b.pair(100, 'AcDbBlockEnd');
  }
  for (const ep of extraPaperBlocks) {
    if (ep.builder) b.appendBuilder(ep.builder);
  }
  b.appendBuilder(userBlocksBuilder);
  b.appendBuilder(missingBlocksBuilder);
  for (const asb of anonSpaceBlocks.list) {
    b.appendBuilder(asb.builder);
  }
  // Anonymous `*D1..*Dn` dimension geometry blocks required by AutoCAD & external DXF viewers
  for (const ad of anonDimBlocks) {
    const dimLayer = names.layer(ad.dim.layer || '0');
    b.pair(0, 'BLOCK');
    b.pair(5, b.nextHandle());
    b.pair(330, ad.recHandle);
    b.pair(100, 'AcDbEntity');
    b.pair(8, dimLayer);
    b.pair(100, 'AcDbBlockBegin');
    b.pair(2, ad.name);
    b.pair(70, 1); // anonymous block
    b.pair(10, 0);
    b.pair(20, 0);
    b.pair(30, 0);
    b.pair(3, ad.name);
    emitDimensionPrimitives(b, ad.dim, doc, [], ad.recHandle);
    b.pair(0, 'ENDBLK');
    b.pair(5, b.nextHandle());
    b.pair(330, ad.recHandle);
    b.pair(100, 'AcDbEntity');
    b.pair(8, dimLayer);
    b.pair(100, 'AcDbBlockEnd');
  }
  b.pair(0, 'ENDSEC');

  // ENTITIES
  b.pair(0, 'SECTION');
  b.pair(2, 'ENTITIES');
  b.appendBuilder(entitiesBuilder);
  b.pair(0, 'ENDSEC');

  // OBJECTS (Root DICTIONARY -> ACAD_GROUP + ACAD_LAYOUT DICTIONARY -> Native AutoCAD LAYOUT objects for Model + every sheet!)
  b.pair(0, 'SECTION');
  b.pair(2, 'OBJECTS');
  b.pair(0, 'DICTIONARY');
  b.pair(5, rootDictHandle);
  b.pair(330, '0');
  b.pair(100, 'AcDbDictionary');
  b.pair(281, 1);
  b.pair(3, 'ACAD_GROUP');
  b.pair(350, groupDictHandle);
  b.pair(3, 'ACAD_LAYOUT');
  b.pair(350, layoutDictHandle);
  if (varDict) {
    b.pair(3, VARIABLE_DICTIONARY);
    b.pair(350, varDict.dict);
  }
  const images = handleSeq.images;
  if (images) {
    b.pair(3, 'ACAD_IMAGE_DICT');
    b.pair(350, images.dict);
  }

  if (wallDict) { b.pair(3, 'ACAD_MLINESTYLE'); b.pair(350, wallDict); }
  if (maskVars) { b.pair(3, 'ACAD_WIPEOUT_VARS'); b.pair(350, maskVars); }
  if (wallDict && handleSeq.wallStyle) {
    b.pair(0, 'DICTIONARY'); b.pair(5, wallDict); b.pair(330, rootDictHandle);
    b.pair(100, 'AcDbDictionary'); b.pair(281, 1);
    b.pair(3, 'Desk2D'); b.pair(350, handleSeq.wallStyle);
    b.pair(0, 'MLINESTYLE'); b.pair(5, handleSeq.wallStyle);
    b.pair(102, '{ACAD_REACTORS'); b.pair(330, wallDict); b.pair(102, '}');
    b.pair(330, wallDict); b.pair(100, 'AcDbMlineStyle');
    b.pair(2, 'Desk2D'); b.pair(70, 16 | 256); b.pair(3, ''); b.pair(62, 256);
    b.pair(51, 90); b.pair(52, 90); b.pair(71, 2);
    for (const offset of [0.5, -0.5]) {
      b.pair(49, offset); b.pair(62, 256); b.pair(6, 'BYLAYER');
    }
  }
  if (maskVars) {
    b.pair(0, 'WIPEOUTVARIABLES'); b.pair(5, maskVars);
    b.pair(102, '{ACAD_REACTORS'); b.pair(330, rootDictHandle); b.pair(102, '}');
    b.pair(330, rootDictHandle); b.pair(100, 'AcDbWipeoutVariables'); b.pair(70, frame ? 1 : 0);
  }

  if (varDict && dimLayerVar) {
    b.pair(0, 'DICTIONARY');
    b.pair(5, varDict.dict);
    b.pair(102, '{ACAD_REACTORS');
    b.pair(330, rootDictHandle);
    b.pair(102, '}');
    b.pair(330, rootDictHandle);
    b.pair(100, 'AcDbDictionary');
    b.pair(281, 1);
    b.pair(3, DIM_LAYER_VARIABLE);
    b.pair(350, varDict.dimLayer);
    b.pair(0, 'DICTIONARYVAR');
    b.pair(5, varDict.dimLayer);
    b.pair(102, '{ACAD_REACTORS');
    b.pair(330, varDict.dict);
    b.pair(102, '}');
    b.pair(330, varDict.dict);
    b.pair(100, 'DictionaryVariables');
    b.pair(280, 0);
    b.pair(1, dimLayerVar === '.' ? '.' : names.layer(dimLayerVar));
  }

  // billede-i-dxf-01: the picture files the IMAGEs link to. The path is relative to the DXF (or the ZIP), never a folder.
  if (images) {
    const names = new Set<string>();
    const entryName = (file: string) => {
      const stem = (file.split('/').pop() ?? file).replace(/\.[a-z0-9]{1,5}$/i, '') || 'image';
      let name = stem;
      for (let n = 2; names.has(name.toUpperCase()); n++) name = stem + '_' + n;
      names.add(name.toUpperCase());
      return name;
    };
    b.pair(0, 'DICTIONARY');
    b.pair(5, images.dict);
    b.pair(330, rootDictHandle);
    b.pair(100, 'AcDbDictionary');
    b.pair(281, 1);
    for (const [file, def] of images.defs) {
      b.pair(3, encodeDxfSymbolName(entryName(file)));
      b.pair(350, def.handle);
    }
    for (const [file, def] of images.defs) {
      b.pair(0, 'IMAGEDEF');
      b.pair(5, def.handle);
      b.pair(102, '{ACAD_REACTORS');
      b.pair(330, images.dict);
      for (const r of def.reactors) b.pair(330, r);
      b.pair(102, '}');
      b.pair(330, images.dict);
      b.pair(100, 'AcDbRasterImageDef');
      b.pair(90, 0);
      b.pair(1, encodeDxfSymbolName(file));
      b.pair(10, def.pixels.w);
      b.pair(20, def.pixels.h);
      b.pair(11, 1);
      b.pair(21, 1);
      b.pair(280, 1);
      b.pair(281, 0);
    }
    for (const { image, reactor } of images.reactors) {
      b.pair(0, 'IMAGEDEF_REACTOR');
      b.pair(5, reactor);
      b.pair(330, image);
      b.pair(100, 'AcDbRasterImageDefReactor');
      b.pair(90, 2);
      b.pair(330, image);
    }
  }

  b.pair(0, 'DICTIONARY');
  b.pair(5, groupDictHandle);
  b.pair(330, rootDictHandle);
  b.pair(100, 'AcDbDictionary');
  b.pair(281, 1);
  const writtenGroups = groupPlan.flatMap((g) => {
    const written = handleSeq.groups!.written.get(g.id);
    return written?.length ? [{ g, handle: handleSeq.groups!.handle.get(g.id)!, members: orderGroupHandles(g, written) }] : [];
  });
  for (const { g, handle } of writtenGroups) {
    b.pair(3, encodeDxfSymbolName(g.name));
    b.pair(350, handle);
  }
  for (const { g, handle, members } of writtenGroups) {
    b.pair(0, 'GROUP');
    b.pair(5, handle);
    b.pair(102, '{ACAD_REACTORS');
    b.pair(330, groupDictHandle);
    b.pair(102, '}');
    b.pair(330, groupDictHandle);
    b.pair(100, 'AcDbGroup');
    b.pair(300, encodeDxfSpecialChars(g.description));
    b.pair(70, g.unnamed ? 1 : 0);
    b.pair(71, g.selectable ? 1 : 0);
    for (const m of members) b.pair(340, m);
  }
  writeDimAssocObjects(b, dimAssoc);
  writeClipFilterObjects(b, handleSeq.clipFilters ?? []);
  if (layerXdict) {
    b.pair(0, 'DICTIONARY');
    b.pair(5, layerXdict.dict);
    b.pair(330, layerTableHandle);
    b.pair(100, 'AcDbDictionary');
    b.pair(280, 1);
    b.pair(281, 1);
    b.pair(3, 'ACAD_LAYERSTATES');
    b.pair(360, layerXdict.states);
    b.pair(0, 'DICTIONARY');
    b.pair(5, layerXdict.states);
    b.pair(102, '{ACAD_REACTORS');
    b.pair(330, layerXdict.dict);
    b.pair(102, '}');
    b.pair(330, layerXdict.dict);
    b.pair(100, 'AcDbDictionary');
    b.pair(281, 1);
    const usedStateNames = new Set<string>();
    for (const out of layerStatesOut) {
      const base = out.state.name.replace(/[<>/\\":;?*|,=`]/g, '_').trim() || 'Layer state';
      let key = encodeDxfSymbolName(base);
      for (let n = 2; usedStateNames.has(key.toUpperCase()); n++) key = encodeDxfSymbolName(base + ' (' + n + ')');
      usedStateNames.add(key.toUpperCase());
      b.pair(3, key);
      b.pair(350, out.handle);
    }
    for (const out of layerStatesOut) {
      b.pair(0, 'XRECORD');
      b.pair(5, out.handle);
      b.pair(102, '{ACAD_REACTORS');
      b.pair(330, layerXdict.states);
      b.pair(102, '}');
      b.pair(330, layerXdict.states);
      b.pair(100, 'AcDbXrecord');
      for (const [code, value] of layerStateXrecordPairs({ ...out.rec, currentLayer: names.layer(out.rec.currentLayer),
        description: encodeDxfSpecialChars(out.rec.description) })) {
        b.pair(code, value);
      }
    }
  }

  // Deduplicate, sanitize illegal AutoCAD symbol chars, and protect reserved "Model" dictionary keys AFTER both encoding
  // and Unicode decoding so neither case-only duplicates, "Ø" vs "\U+00D8", nor "\U+004Dodel" can collide with "Model"!
  const usedEncodedKeys = new Set<string>(['MODEL']);
  const usedDecodedKeys = new Set<string>(['MODEL']);
  const nativeLayoutNames = layoutsList.map((lyt, index) => {
    const rawName = (lyt?.name || `Layout ${index + 1}`).trim() || `Layout ${index + 1}`;
    // Replace AutoCAD-disallowed symbol characters while preserving exact names in the layout metadata.
    const safeBase = rawName.replace(/[<>/"`:;?*|=,]/g, '_').replace(/\\(?![uU]\+[0-9A-Fa-f]{4})/g, '_');
    const decodedBase = decodeDxfUnicodeInSymbol(safeBase);
    let candidate =
      safeBase.toUpperCase() === 'MODEL' || decodedBase.toUpperCase() === 'MODEL'
        ? `${safeBase} (Sheet)`
        : safeBase;
    let encoded = encodeDxfSymbolName(candidate);
    let decodedUpper = decodeDxfUnicodeInSymbol(encoded).toUpperCase();
    let suffix = 2;
    while (usedEncodedKeys.has(encoded.toUpperCase()) || usedDecodedKeys.has(decodedUpper)) {
      candidate = `${safeBase} (${suffix++})`;
      encoded = encodeDxfSymbolName(candidate);
      decodedUpper = decodeDxfUnicodeInSymbol(encoded).toUpperCase();
    }
    usedEncodedKeys.add(encoded.toUpperCase());
    usedDecodedKeys.add(decodedUpper);
    return encoded;
  });

  b.pair(0, 'DICTIONARY');
  b.pair(5, layoutDictHandle);
  b.pair(330, rootDictHandle);
  b.pair(100, 'AcDbDictionary');
  b.pair(281, 1);
  b.pair(3, 'Model');
  b.pair(350, modelLayoutHandle);
  for (let si = 0; si < layoutSpecs.length; si++) {
    b.pair(3, nativeLayoutNames[si]);
    b.pair(350, layoutSpecs[si].layoutHandle);
  }

  // Model LAYOUT object
  b.pair(0, 'LAYOUT');
  b.pair(5, modelLayoutHandle);
  b.pair(330, layoutDictHandle);
  b.pair(100, 'AcDbPlotSettings');
  b.pair(100, 'AcDbLayout');
  b.pair(1, 'Model');
  b.pair(70, 1);
  b.pair(71, 0);
  b.pair(10, 0);
  b.pair(20, 0);
  b.pair(11, 0);
  b.pair(21, 0);
  b.pair(330, modelSpaceRecHandle);

  // Paper Space LAYOUT objects (1-to-1 with *Paper_Space, *Paper_Space0, *Paper_Space1, ...)
  for (let si = 0; si < layoutSpecs.length; si++) {
    const ls = layoutSpecs[si];
    const lyt = layoutsList[ls.layoutIdx];
    const encName = nativeLayoutNames[si];
    const baseSz = PAPER_SIZES_MM[lyt?.paperSize ?? 'A3'] ?? PAPER_SIZES_MM.A3;
    const isLand = (lyt?.orientation ?? 'landscape') === 'landscape';
    const pw = isLand ? Math.max(baseSz.width, baseSz.height) : Math.min(baseSz.width, baseSz.height);
    const ph = isLand ? Math.min(baseSz.width, baseSz.height) : Math.max(baseSz.width, baseSz.height);
    b.pair(0, 'LAYOUT');
    b.pair(5, ls.layoutHandle);
    b.pair(330, layoutDictHandle);
    b.pair(100, 'AcDbPlotSettings');
    const media = lyt?.paperSize?.startsWith('ANSI ') ? lyt.paperSize.replace(' ', '_') : `ISO_${lyt?.paperSize ?? 'A3'}`;
    b.pair(4, `${media}_(${pw.toFixed(2)}_x_${ph.toFixed(2)}_MM)`);
    b.pair(44, pw);
    b.pair(45, ph);
    b.pair(72, 1); // 1 = millimeters
    b.pair(73, 0); // 0 = 0° plot rotation (44/45 already express oriented paper width x height!)
    b.pair(100, 'AcDbLayout');
    b.pair(1, encName);
    b.pair(70, 1);
    b.pair(71, ls.layoutIdx + 1);
    b.pair(10, 0);
    b.pair(20, 0);
    b.pair(11, pw);
    b.pair(21, ph);
    b.pair(330, ls.recHandle);
  }
  b.pair(0, 'ENDSEC');

  b.pair(0, 'EOF');
  return b;
}

/**
 * Summarize any v3 entities that are exported as AC1015-compatible primitives in DXFOUT
 * so the command log is transparent whenever simplifications occur.
 */
export function summarizeDxfExportSimplifications(doc: CadDocument, lang: AppLanguage = 'en'): string[] {
  return inspectDxfExport(doc, lang).notes;
}

/**
 * What a DXF of this drawing cannot keep for Desk2D or shows differently in other programs, asked before saving
 * (dxf-xref-tab-01): XREFs (written as blocks), constraints and variables. Arrays, wires, annotative objects and
 * dimension links keep their own question (`inspectDxfExport().arrayNotice`).
 */
export function dxfLosses(doc: CadDocument): { xrefs: number; constraints: number; variables: number } {
  let xrefs = 0;
  const scan = (list: readonly CadEntity[] | undefined) => { for (const e of list ?? []) if (e.type === 'xref') xrefs++; };
  scan(doc.entities);
  for (const block of Object.values(doc.blocks)) scan(block?.entities);
  for (const layout of doc.layouts ?? []) scan(layout.paperEntities);
  return { xrefs, constraints: doc.constraints?.length ?? 0, variables: doc.parameters?.length ?? 0 };
}

/** Keep the decision to warn independent of the translated wording. */
export function inspectDxfExport(doc: CadDocument, lang: AppLanguage = 'en', version?: DxfExportVersion) {
  const notes: string[] = [];
  const info: string[] = [];
  // Large drawings need just one scan and a bounded set of kinds, not a second flat entity list.
  const kinds = new Set<CadEntity['type']>();
  let loaded = 0, unloaded = 0;
  let wallOpenings = false;
  let fixedWalls = false;
  let primitiveDimensions = false;
  let multilineAttributes = false;
  const scan = (entities: readonly CadEntity[]) => {
    for (const e of entities) {
      kinds.add(e.type);
      if (e.type === 'insert' && !multilineAttributes) {
        const blk = Object.prototype.hasOwnProperty.call(doc.blocks, e.blockName) ? doc.blocks[e.blockName] : undefined;
        multilineAttributes = hasMultilineAttributeValue(e, blk);
      }
      if (e.type === 'xref') { if (e.loaded) loaded++; else unloaded++; }
      if (e.type === 'mline') {
        if (e.openings?.length) wallOpenings = true;
        else if (!fixedWalls && !mlineRecord(e)) fixedWalls = true;
      }
      if (e.type === 'dimension' && (e.dimType === 'arcLength' || e.dimType === 'jogged')) primitiveDimensions = true;
    }
  };
  scan(doc.entities);
  for (const block of Object.values(doc.blocks)) scan(block.entities);
  for (const layout of doc.layouts ?? []) if (layout.paperEntities) scan(layout.paperEntities);
  if (kinds.has('leader')) notes.push('leaders exported as polyline + solid arrowhead + text');
  if (kinds.has('table')) notes.push('tables exported as grid lines + text');
  if (fixedWalls) notes.push('MLINEs exported as parallel lines');
  if (wallOpenings) notes.push('MLINE wall openings kept as fixed geometry');
  // GRADIENT and REGION round-trip intact in Desk2D via DESK2D XDATA; only other programs see a simpler fill.
  const effectiveVersion: DxfExportVersion = version ?? (
    Object.keys(sanitizeCustomProperties(doc.customProperties)).length > 0 ||
    (doc.settings.linetypeUnits === 'drawing' &&
      doc.settings.linetypeModelScale !== undefined &&
      Number.isFinite(doc.settings.linetypeModelScale) &&
      doc.settings.linetypeModelScale > 0 &&
      Math.abs(doc.settings.linetypeModelScale - 1) > 1e-9)
      ? 'AC1024'
      : 'AC1015'
  );
  if (kinds.has('gradient') && effectiveVersion === 'AC1015') {
    info.push('Gradients are kept in Desk2D; other programs show a solid fill');
  }
  if (kinds.has('region')) {
    info.push('Regions are kept in Desk2D; other programs show a solid fill and outline');
  }
  if (kinds.has('arctext')) notes.push('ARCTEXT exploded to per-glyph TEXT');
  if (multilineAttributes) notes.push(trBi('Multi-line attribute values saved on one line', 'Attributværdier med flere linjer er gemt på én linje', lang));
  for (const issue of titleFieldIssues(doc)) notes.push(describeTitleFieldIssue(issue, lang));
  if (primitiveDimensions) {
    notes.push('arc-length/jogged dimensions exported as primitives');
  }
  // XREFs are kept as blocks with Desk2D data, also unloaded ones (dxf-xref-tab-01).
  if (loaded + unloaded) notes.push(xrefBlocksNote(loaded + unloaded));
  if (doc.constraints?.length || doc.parameters?.length) {
    notes.push(trBi("DXF contains the solved geometry. Constraints and variables are saved in .f2d", "DXF indeholder den beregnede geometri. Bindinger og variabler gemmes i .f2d", lang));
  }
  // Arrays the DXF keeps open as arrays again in Desk2D; only those it cannot keep are named (dwg-moenster-advarsel-01).
  const lostArrays = dxfArrayPlan(withFileTitleBlocks(doc)).lost;
  const arrayText = lostArrays
    ? formatUi(tUi(lostArrays === 1 ? 'arrayExchange.dxf.one' : 'arrayExchange.dxf.many', lang), { n: lostArrays }) : undefined;
  // Wire and pipe connections the DXF cannot bring back (ledning-dwg-forbindelse-01) stop a plain Save the same way.
  const lostWires = wireConnectionsLostOnSave(doc, dxfWritesInsertAsGeometry);
  const wireText = lostWires
    ? formatUi(tUi(lostWires === 1 ? 'wireExchange.dxf.one' : 'wireExchange.dxf.many', lang), { n: lostWires }) : undefined;
  const annotative = annotativeObjectCount(doc);
  const annotativeText = annotative
    ? formatUi(tUi(annotative === 1 ? 'annotativeLoss.dxf.one' : 'annotativeLoss.dxf.many', lang), { n: annotative }) : undefined;
  // Associative dimensions the DXF can only keep as fixed dimensions (maal-kobling-dxf-dwg-01).
  const lostLinks = dimensionAssociationsLostOnSave(doc, writtenAsFileDimension);
  const linkText = lostLinks
    ? formatUi(tUi(lostLinks === 1 ? 'dimLinkLoss.dxf.one' : 'dimLinkLoss.dxf.many', lang), { n: lostLinks }) : undefined;
  // PDF underlays the DXF leaves out (underlag-i-dxf-01): the same question before the save, with the way to get lines.
  const underlays = pdfUnderlaysInDrawing(doc);
  const underlayText = underlays.count
    ? formatUi(tUi(underlays.count === 1 ? 'pdfUnderlayLoss.dxf.one' : 'pdfUnderlayLoss.dxf.many', lang),
      { n: underlays.count, names: underlays.names.join(', ') }) : undefined;
  // Block clips the opened file had but Desk2D could not read (blok-beskaering-01): the copies are saved whole.
  const lostClips = unreadableClipBlocks(doc);
  const clipText = lostClips.length ? blockClipLossSentence(lostClips, lang) : undefined;
  // Pictures (billede-i-dxf-01): an IMAGE links to its picture file, which never is inside a DXF. The file must go
  // with it; eTransmit packs both. One without picture data of a known size is left out.
  const images = imagesInDrawing(doc);
  const imageText = [
    images.linkedCount ? formatUi(tUi(images.linked.length === 1 ? 'imageLink.dxf.one' : 'imageLink.dxf.many', lang),
      { n: images.linked.length, names: images.linked.join(', ') }) : '',
    images.lostCount ? formatUi(tUi(images.lostCount === 1 ? 'imageLink.dxfLost.one' : 'imageLink.dxfLost.many', lang),
      { n: images.lostCount, names: images.lost.join(', ') }) : '',
  ].filter(Boolean).join(' ') || undefined;
  const productionText = dxfProductionPlan(sheetDrawingForExchange(withFileTitleBlocks(doc))).lost ? tUi('productionExchange.save', lang) : undefined;
  const losses = [...exchangeLosses(doc).map(key => tUi(key, lang)), productionText, underlayText, imageText, clipText, arrayText, wireText, annotativeText, linkText];
  const arrayNotice = losses.filter(Boolean).join(' ') || undefined;
  // The log wraps each list in a sentence. Keep the dialog's final period out of that list.
  for (const text of losses) if (text) notes.push(text.replace(/[.。]$/, ''));
  return { notes, info, arrayNotice, hasLinkedImages: images.linkedCount > 0, version: effectiveVersion };
}
