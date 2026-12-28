import { CUT_LIST_LAYER } from '@core/cutLayerNames';
import { withoutSurfaceMarks } from '@core/cutAnnotations';
import { withoutPdfUnderlays } from '@core/pdfUnderlayExchange';
import { withoutIsoIllustrations } from '@core/cutGeometry';
import { withoutImages } from '@core/imageExchange';
import {
  bboxCenter,
  bboxFromPoints,
  bboxSize,
  distPointToSegment,
  isBBoxValid,
  Point2D,
  pointInPolygon,
  pointInsideOrOnPolygon,
  polygonArea,
  sampleArc,
  sampleEllipse,
  sampleEllipticalArc,
  samplePolyline,
  segmentIntersectsRect,
  type BBox,
} from '@geom/index';
import {
  attributeDefKeys,
  attributeKeyTag,
  CadDocument,
  CadEntity,
  CadUnit,
  cloneEntity,
  createBlankDocument,
  CUSTOM_PROPERTY_MAX_COUNT,
  CUSTOM_PROPERTY_MAX_KEY_LEN,
  CUSTOM_PROPERTY_MAX_VALUE_LEN,
  entityBBox,
  explodeEntity,
  isEntityLocked,
  isEntityVisible,
  PAPER_SIZES_MM,
  parseRichMText,
  sampleSplineEntity,
  sanitizeCustomProperties,
  translateEntity,
  type PreferenceStorageLike,
} from '@core/index';
import { extractNestableParts } from '@cam/index';
import { classifyCadName, isStrongTitleBlockName } from '../laser/layerRoles';
import { classifyEntityForSplit, detectLaserDrawingFrame } from '../laser/laserCleanup';
import {
  deduplicateBatchFileNames,
  sanitizeDrawingBaseName,
  serializeDrawingForFormat,
  type BatchExportResult,
  type SerializedDrawingFile,
} from './batchFileOps';
import { createZipArchive } from './zipPackager';
import { findOpenOutlines, type OutlineGap } from './openOutlineGaps';

// ============================================================================
// Public Types
// ============================================================================

export type SplitDetectionMode =
  | 'contours-and-proximity'
  | 'proximity-clusters'
  | 'by-block'
  | 'by-layer';

export type SplitTextAssociationDirection =
  | 'any'
  | 'inside'
  | 'below'
  | 'above'
  | 'right'
  | 'left';

export type SplitTextParseMode = 'smart-auto' | 'delimiter' | 'custom-regex';

export type SplitTextAction =
  | 'move-to-property'
  | 'delete-only'
  | 'move-to-layer'
  | 'keep';

export type SplitOriginMode =
  | 'origin-bottom-left'
  | 'origin-center'
  | 'keep-world';

export type SplitExportFormat = 'dxf' | 'dwg' | 'f2d' | 'svg';

export type SplitSlotField =
  | 'partName'
  | 'material'
  | 'thickness'
  | 'quantity'
  | 'freeField'
  | 'ignore';

export interface SplitExtraProperty {
  key: string;
  value: string;
}

export interface SplitCustomRegexRules {
  partName: string;
  material: string;
  thickness: string;
  quantity: string;
}

export interface SplitCustomerProfile {
  id: string;
  name: string;
  description: string;
  builtIn?: boolean;
  // Grouping / detection
  detectionMode: SplitDetectionMode;
  /** Proximity clustering gap in document units; <= 0 means auto unit-aware default. */
  proximityGap: number;
  groupHoles: boolean;
  autoChainOpenContours: boolean;
  resolveBlocks: boolean;
  ignoreEnclosingFrames: boolean;
  /** Layers excluded from geometric part detection AND candidate text matching (case-insensitive). */
  excludedLayers: string[];
  // Text association
  /** Max search distance in document units, or 'auto'. */
  textSearchDistance: number | 'auto';
  textDirection: SplitTextAssociationDirection;
  includeBlockAttributes: boolean;
  includeDimensionsAsText: boolean;
  /** When splitting a canvas selection, restrict text search strictly to selected texts (default false: scans nearby visible texts). */
  onlySelectedTexts?: boolean;
  /** Optionally preserve DIMENSION entities overlapping/belonging to each part in exported files. */
  keepDimensions?: boolean;
  // Metadata parsing
  parseMode: SplitTextParseMode;
  delimiter: '\n' | '/' | ';' | ',' | '|' | '-';
  delimiterSlots: SplitSlotField[];
  customRegex: SplitCustomRegexRules;
  // Text disposition & custom property fields
  textAction: SplitTextAction;
  targetTextLayer: string;
  /** User-configurable free property field name (e.g. "PartInfo", "Notes", "Provenu", "MaterialQty"). */
  freeFieldName: string;
  /** Template rendered into `freeFieldName`, supporting {raw}, {part}, {material}, {thickness}, {qty}, {remainder}, {width}, {height}, {source}, {index}. */
  freeFieldTemplate: string;
  /** Also write structured custom properties (`PartName`, `Material`, `Thickness`, `Quantity`). */
  writeStructuredProperties: boolean;
  /** Extra static custom properties added to every split file (e.g. Customer, OrderNo). */
  extraProperties: SplitExtraProperty[];
  // Export & naming
  exportFormat: SplitExportFormat;
  originMode: SplitOriginMode;
  fileNameTemplate: string;
  includeBomCsv: boolean;
  csvDelimiter?: ',' | ';';
  includeManifestJson: boolean;
}

export interface SplitManualOverrides {
  /** Groups of detected part IDs merged together by the user: each inner array has >= 2 part IDs. */
  mergedGroups?: string[][];
  /** Text ID -> target part ID, or `null` to explicitly unassign (global/ignore). */
  textAssignments?: Record<string, string | null>;
  /** Frame candidate ID -> boolean (true = ignore frame, false = keep as part). */
  frameIgnoreOverrides?: Record<string, boolean>;
}

export interface SplitPartUserEdit {
  enabled?: boolean;
  partName?: string;
  material?: string;
  thickness?: string;
  quantity?: number;
  /** Raw draft string for quantity input while typing (allows empty/intermediate typing). */
  quantityDraft?: string;
  freeFieldValue?: string;
  /** Frozen raw combined text preserved after in-place active drawing cleanup so {raw} templates stay intact. */
  rawCombinedOverride?: string;
  /** Frozen remainder text preserved after in-place active drawing cleanup so {remainder} templates stay intact. */
  remainderOverride?: string;
  textActionOverride?: SplitTextAction | 'default';
}

export interface SplitMetadataAmbiguityOption {
  label: string;
  partName?: string;
  quantity?: number;
  material?: string;
  thickness?: string;
}

export interface SplitMetadataAmbiguity {
  field: 'quantity' | 'partName' | 'material' | 'thickness';
  rawText: string;
  options: SplitMetadataAmbiguityOption[];
}

export interface ParsedPartMetadata {
  partName: string;
  material: string;
  thickness: string;
  quantity: number;
  quantityMatched: boolean;
  remainder: string;
  rawCombined: string;
  warnings: string[];
  ambiguities?: SplitMetadataAmbiguity[];
}

export interface DetectedTextItem {
  id: string;
  sourceEntityId: string;
  /** Non-null when this text came from inside an exploded INSERT block. */
  sourceInsertId?: string | null;
  kind: 'text' | 'mtext' | 'leader' | 'attrib' | 'dimension';
  layer: string;
  rawText: string;
  cleanText: string;
  bbox: BBox;
  lineHeight?: number;
  anchor: Point2D;
  /** Exact CAD insertion point (for text/mtext) or leader arrow tip, unaffected by long text string overflow. */
  origin?: Point2D;
  /** Actual entity when exploded from a block (for keep/move-to-layer export). */
  entity?: CadEntity;
  assignedPartId: string | null;
  distanceToPart: number | null;
  matchReason: 'inside' | 'leader' | 'nearest' | 'attrib' | 'stacked' | 'manual' | 'unassigned';
}

export interface DetectedFrameCandidate {
  id: string;
  entityIds: string[];
  bbox: BBox;
  enclosedPartCount: number;
  ignored: boolean;
  /** True when the candidate is ambiguous (e.g. labelled cutouts) and requires explicit user opt-in to ignore. */
  autoSuggested?: boolean;
  reasonCode: 'border-layer' | 'title-block' | 'parts-list' | 'sheet-with-title-block' | 'nested-parts' | 'labelled-parts' | 'sparse-layout' | 'double-border' | 'manual';
  reason: string;
}

export interface DetectedSplitPart {
  id: string;
  index: number;
  entityIds: string[];
  /** Exact CAD entities to export (preserving true curves & exploded block children). */
  entities: CadEntity[];
  textIds: string[];
  bbox: BBox;
  width: number;
  height: number;
  area: number;
  holeCount: number;
  layers: string[];
  previewPolylines: Point2D[][];
  parsed: ParsedPartMetadata;
  isFrameContour?: boolean;
  contourKey?: string;
  contourShape?: string;
  restoredContourKey?: string;
  mergedFromIds?: string[];
  /**
   * Set when drawn lines of this part stop small gaps short of closing an outline: holes inside it may then be exported
   * as separate parts. Nothing is closed on its own; `closeOutlineGaps` draws the closing lines once the user confirms.
   */
  openOutline?: SplitOpenOutline;
}

export interface SplitOpenOutline {
  gaps: OutlineGap[];
  /** The open contours lie inside the part's own closed outline (a slot or cutout drawn with a gap). */
  insideClosedOutline: boolean;
  /** Parts lying inside the outline the gaps would close (holes exported as separate parts while it is open). */
  enclosedPartIds: string[];
}

export interface SplitLayerStat {
  name: string;
  entityCount: number;
  textCount: number;
  excluded: boolean;
}

export type SplitFilteredCategory =
  | 'frame'
  | 'titleblock'
  | 'dimension'
  | 'bend'
  | 'centerline'
  | 'hatch'
  | 'construction'
  | 'hidden';

export interface SplitFilteredOutItem {
  category: SplitFilteredCategory;
  entityCount: number;
  layers: string[];
}

export interface SplitSheetDefaults {
  material: string;
  thickness: string;
  sourceTextIds: string[];
  sourceTexts: string[];
}

export interface SplitAnalysisResult {
  parts: DetectedSplitPart[];
  texts: DetectedTextItem[];
  frames: DetectedFrameCandidate[];
  /** Non-part items sorted out by Laser Clean classification / frame detection so real geometry never vanishes silently. */
  filteredOut: SplitFilteredOutItem[];
  /** Sheet-wide material & thickness defaults discovered from sheet notes (per-part values always win). */
  sheetDefaults?: SplitSheetDefaults;
  unassignedTextIds: string[];
  layerStats: SplitLayerStat[];
  worldBBox: BBox;
  regexWarnings: string[];
  effectiveSearchDistance: number;
  effectiveProximityGap: number;
  /** Non-block geometric entities skipped when detectionMode === 'by-block'. */
  skippedLooseGeoCount: number;
  /** True when analysis was scoped to a subset of entities (selection mode). */
  scopedSelection?: boolean;
  /** A drawing-wide property cannot identify one of several parts of the same size. */
  hasUnselectedGeometry?: boolean;
}

export interface ResolvedSplitPartForExport {
  part: DetectedSplitPart;
  enabled: boolean;
  partName: string;
  material: string;
  thickness: string;
  quantity: number;
  freeFieldName: string;
  freeFieldValue: string;
  textAction: SplitTextAction;
  customProperties: Record<string, string>;
  /** Set when raw un-sanitized properties exceeded count/key/value limits before truncation. */
  propertyLimitViolation?: 'count' | 'length';
  baseFileName: string;
  fileName: string;
  matchedTexts: DetectedTextItem[];
}

export interface SplitExportArtifact {
  partId: string;
  partIndex: number;
  partName: string;
  material: string;
  thickness: string;
  quantity: number;
  freeFieldName: string;
  freeFieldValue: string;
  customProperties: Record<string, string>;
  doc: CadDocument;
  serialized: SerializedDrawingFile;
}

export interface SplitBatchExportOutput {
  artifacts: SplitExportArtifact[];
  bomCsv?: { fileName: string; content: string };
  manifestJson?: { fileName: string; content: string };
  zip?: BatchExportResult;
}

// ============================================================================
// Constants & Built-in Customer Profiles
// ============================================================================

export const SPLIT_PROFILES_STORAGE_KEY = 'desk2d_split_parts_profiles_v1';

const UNIT_TO_MM: Record<CadUnit, number> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  ft: 304.8,
};

const DEFAULT_EXCLUDED_LAYERS = ['DEFPOINTS', 'VIEWPORTS', 'TITLEBLOCK', 'GRID'];
const FRAME_LAYER_RE = /^(BORDER|FRAME|TITLEBLOCK|SHEET|DRAWINGFRAME|FORMAT|RAMME|TEGNINGSHOVED|A[0-4])$/i;
/** Shared with Laser Clean (`classifyCadName`): recognizes TITLE, TITEL, TEGNINGSHOVED, SCHRIFTFELD, A3_RAMME, etc. */
const isFrameOrTitleLayer = (layer: string): boolean =>
  classifyCadName(layer, false) === 'titleblock' || FRAME_LAYER_RE.test(layer);
const TITLE_FIELD_RE = /^(?:kunde|customer|client|tegn\.?\s*nr\.?|drawing\s*(?:no\.?|number)|skala|scale|målestok|maßstab|dato|date|rev\.?|revision|revisionstand|sheet\s*no\.?|drawn\s+by|designed\s+by|checked\s+by|approved\s+by|tegnet\s+af|kontrolleret\s+af|godkendt\s+af|vægt|weight)\s*(?=[:#]|\d|\s|$)/i;
const TITLE_DRAWING_FIELD_RE = /^(?:tegning|drawing|dwg\.?)\s*(?=[:#]|\d|$)/i;
const TITLE_PROCESS_FIELD_RE = /^(?:finish|surface(?:\s+(?:treatment|finish))?|overflade(?:behandling)?|oberfl(?:ä|ae)che)\s*[:=]/i;
const LABELLED_PRODUCTION_FIELD_RE = /^(?:mat(?:eriale?)?|werkstoff|tykkelse|thickness|thk\.?|antal|qty|quantity|menge)\s*[:=]/i;
const TITLE_PART_NUMBER_RE = /^(?:(?:part|item)\s+(?:no\.?|number)|pos\.?\s*nr\.?)(?=\s*[:#]|\s+\S|\d|$)/i;
const TITLE_LAYER_RE = /^(TITLEBLOCK|TEGNINGSHOVED)$/i;
const PLATE_POSITION_RE = /^(?:pos|item|part|emne|del)\b/i;
const DOUBLE_BORDER_AREA_RATIO = 0.70;
const PART_LIST_COLUMNS = [
  /\b(?:pos|part\s*no|item)\b/i,
  /\b(?:betegnelse|beskrivelse|description|designation|benennung)\b/i,
  /\b(?:materiale|material|werkstoff)\b/i,
  /\b(?:antal|quantity|qty|menge|anzahl)\b/i,
];
const SHEET_NOTE_RE = /^(?:(?:alle|all|alla|toutes\s+les|todas\s+(?:las|as)|tutte\s+le|wszystkie|tüm|所有|全部)\s*(?:emner|dele|deler|delar|detaljer|parts|items|teile|pi[èe]ces|piezas|parti|pezzi|onderdelen|cz[ęe][śs]ci|pe[çc]as|parçalar|零件)(?=$|[\s:：,;·-])|(?:arknote|sheet\s+note|general\s+note|allgemeine\s+hinweise|note\s+g[ée]n[ée]rale|nota\s+general[e]?)\s*[:：])/iu;
const ORDER_SHEET_HEADER_RE = /^(?:orderblad|ordreblad|order\s*sheet|bestellblatt|auftrag(?:sblatt)?|feuille\s+de\s+commande|bon\s+de\s+commande|hoja\s+de\s+pedido|foglio\s+(?:d['’])?ordine|bestelbon|arkusz(?:\s+zlecenia)?|folha\s+de\s+pedido|sipari[şs](?:\s+sayfas[ıi])?|订单|工单)(?=$|[\s:：,;·#0-9-])/iu;
const EDGE_NOTE_RE = /^(?:alle|all)\s+(?:kanter|edges|kanten)\b/i;
const LOCAL_NOTE_RE = /^(?:note|bemærk|hinweis)\s*:/i;
const MATERIAL_HEADING_RE = /^(?:mat(?:eriale?|erial|ériau|eriau|eriaal|eriał)?|werkstoff|malzeme|材料|材质)(?=$|[\s:：,;·])/iu;
const HOLE_CALLOUT_RE = /^(?:(?:\d+\s*[x×]\s*)?(?:[Øø⌀]\s*\d|M\d+(?:\s*[x×]\s*\d)?|R\s*\d|C\s*\d|DIA\.?\s*\d))/i;
const TEXT_ENTITY_TYPES = new Set<CadEntity['type']>(['text', 'mtext', 'leader']);
const NON_GEO_TYPES = new Set<CadEntity['type']>([
  'text',
  'mtext',
  'leader',
  'arctext',
  'dimension',
  'tolerance',
  'table',
  'wipeout',
  'image',
  'pdfunderlay',
  'xline',
  'ray',
]);

const WINDOWS_RESERVED_NAME_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;

export function getDefaultProximityGapForUnits(units: CadUnit): number {
  const mmVal = 1.5;
  const raw = mmVal / (UNIT_TO_MM[units] ?? 1);
  return Number(raw.toFixed(units === 'm' || units === 'ft' ? 4 : units === 'in' ? 3 : 2));
}

export const BUILTIN_SPLIT_PROFILES: readonly SplitCustomerProfile[] = [
  {
    id: 'builtin-smart-auto',
    name: 'Auto Smart (DK / EN / DE)',
    description: 'Auto-detects parts + holes, parses material/thickness/qty, deletes text from cutting geometry and moves it to custom properties.',
    builtIn: true,
    detectionMode: 'contours-and-proximity',
    proximityGap: 0,
    groupHoles: true,
    autoChainOpenContours: true,
    resolveBlocks: true,
    ignoreEnclosingFrames: true,
    excludedLayers: [...DEFAULT_EXCLUDED_LAYERS],
    textSearchDistance: 'auto',
    textDirection: 'any',
    includeBlockAttributes: true,
    includeDimensionsAsText: false,
    onlySelectedTexts: false,
    keepDimensions: false,
    parseMode: 'smart-auto',
    delimiter: '\n',
    delimiterSlots: ['partName', 'material', 'thickness', 'quantity'],
    customRegex: { partName: '', material: '', thickness: '', quantity: '' },
    textAction: 'move-to-property',
    targetTextLayer: 'ETCH',
    freeFieldName: 'PartInfo',
    freeFieldTemplate: '{raw}',
    writeStructuredProperties: true,
    extraProperties: [],
    exportFormat: 'dxf',
    originMode: 'origin-bottom-left',
    fileNameTemplate: '{part}_{material}_{thickness}_{qty}x',
    includeBomCsv: true,
    csvDelimiter: ';',
    includeManifestJson: true,
  },
  {
    id: 'builtin-free-field-only',
    name: 'Move Text to Free Property Field',
    description: 'Deletes nearby text from geometry and moves the full raw label into one free property field (without extra structured keys).',
    builtIn: true,
    detectionMode: 'contours-and-proximity',
    proximityGap: 0,
    groupHoles: true,
    autoChainOpenContours: true,
    resolveBlocks: true,
    ignoreEnclosingFrames: true,
    excludedLayers: [...DEFAULT_EXCLUDED_LAYERS],
    textSearchDistance: 'auto',
    textDirection: 'any',
    includeBlockAttributes: true,
    includeDimensionsAsText: false,
    onlySelectedTexts: false,
    keepDimensions: false,
    parseMode: 'smart-auto',
    delimiter: '\n',
    delimiterSlots: ['freeField', 'ignore', 'ignore', 'ignore'],
    customRegex: { partName: '', material: '', thickness: '', quantity: '' },
    textAction: 'move-to-property',
    targetTextLayer: 'ETCH',
    freeFieldName: 'PartInfo',
    freeFieldTemplate: '{raw}',
    writeStructuredProperties: false,
    extraProperties: [],
    exportFormat: 'dxf',
    originMode: 'origin-bottom-left',
    fileNameTemplate: '{part}_{qty}x',
    includeBomCsv: true,
    csvDelimiter: ';',
    includeManifestJson: false,
  },
  {
    id: 'builtin-clean-delete',
    name: 'Clean Laser Cut (Delete Text)',
    description: 'Strips all nearby material & quantity text completely for clean laser/plasma/waterjet cutting files.',
    builtIn: true,
    detectionMode: 'contours-and-proximity',
    proximityGap: 0,
    groupHoles: true,
    autoChainOpenContours: true,
    resolveBlocks: true,
    ignoreEnclosingFrames: true,
    excludedLayers: [...DEFAULT_EXCLUDED_LAYERS, 'DIMENSIONS', 'CENTER'],
    textSearchDistance: 'auto',
    textDirection: 'any',
    includeBlockAttributes: true,
    includeDimensionsAsText: false,
    onlySelectedTexts: false,
    keepDimensions: false,
    parseMode: 'smart-auto',
    delimiter: '\n',
    delimiterSlots: ['partName', 'material', 'thickness', 'quantity'],
    customRegex: { partName: '', material: '', thickness: '', quantity: '' },
    textAction: 'delete-only',
    targetTextLayer: 'ETCH',
    freeFieldName: 'PartInfo',
    freeFieldTemplate: '{raw}',
    writeStructuredProperties: false,
    extraProperties: [],
    exportFormat: 'dxf',
    originMode: 'origin-bottom-left',
    fileNameTemplate: '{part}_{material}_{thickness}_{qty}x',
    includeBomCsv: true,
    csvDelimiter: ';',
    includeManifestJson: false,
  },
  {
    id: 'builtin-block-parts',
    name: 'Block Parts (INSERT + Attributes)',
    description: 'Splits one file per Block INSERT and extracts material/quantity from Block Attributes and adjacent callouts.',
    builtIn: true,
    detectionMode: 'by-block',
    proximityGap: 0,
    groupHoles: true,
    autoChainOpenContours: false,
    resolveBlocks: false,
    ignoreEnclosingFrames: true,
    excludedLayers: [...DEFAULT_EXCLUDED_LAYERS],
    textSearchDistance: 'auto',
    textDirection: 'any',
    includeBlockAttributes: true,
    includeDimensionsAsText: false,
    onlySelectedTexts: false,
    keepDimensions: false,
    parseMode: 'smart-auto',
    delimiter: '\n',
    delimiterSlots: ['partName', 'material', 'thickness', 'quantity'],
    customRegex: { partName: '', material: '', thickness: '', quantity: '' },
    textAction: 'move-to-property',
    targetTextLayer: 'ETCH',
    freeFieldName: 'PartInfo',
    freeFieldTemplate: '{raw}',
    writeStructuredProperties: true,
    extraProperties: [],
    exportFormat: 'dxf',
    originMode: 'origin-bottom-left',
    fileNameTemplate: '{part}_{material}_{qty}x',
    includeBomCsv: true,
    csvDelimiter: ';',
    includeManifestJson: true,
  },
  {
    id: 'builtin-proximity-open',
    name: 'Open Profiles & Bend Lines',
    description: 'Uses spatial proximity clustering for drawings with open contours, etching marks, or bend lines next to profiles.',
    builtIn: true,
    detectionMode: 'proximity-clusters',
    proximityGap: 5,
    groupHoles: true,
    autoChainOpenContours: true,
    resolveBlocks: true,
    ignoreEnclosingFrames: true,
    excludedLayers: [...DEFAULT_EXCLUDED_LAYERS],
    textSearchDistance: 'auto',
    textDirection: 'any',
    includeBlockAttributes: true,
    includeDimensionsAsText: false,
    onlySelectedTexts: false,
    keepDimensions: false,
    parseMode: 'smart-auto',
    delimiter: '\n',
    delimiterSlots: ['partName', 'material', 'thickness', 'quantity'],
    customRegex: { partName: '', material: '', thickness: '', quantity: '' },
    textAction: 'move-to-property',
    targetTextLayer: 'ETCH',
    freeFieldName: 'PartInfo',
    freeFieldTemplate: '{raw}',
    writeStructuredProperties: true,
    extraProperties: [],
    exportFormat: 'dxf',
    originMode: 'origin-bottom-left',
    fileNameTemplate: '{part}_{material}_{thickness}_{qty}x',
    includeBomCsv: true,
    csvDelimiter: ';',
    includeManifestJson: true,
  },
];

export function createDefaultSplitProfile(csvDelimiter: ',' | ';' = ';'): SplitCustomerProfile {
  const base = cloneProfile(BUILTIN_SPLIT_PROFILES[0]);
  base.csvDelimiter = csvDelimiter;
  return base;
}

export function cloneProfile(p: SplitCustomerProfile): SplitCustomerProfile {
  return {
    ...p,
    excludedLayers: [...p.excludedLayers],
    delimiterSlots: [...p.delimiterSlots],
    customRegex: { ...p.customRegex },
    extraProperties: p.extraProperties.map((e) => ({ ...e })),
  };
}

/** The profile fields that affect geometry detection, text association or text parsing (see getSplitAnalysisProfileKey). */
export const SPLIT_ANALYSIS_PROFILE_FIELDS = [
  'detectionMode', 'proximityGap', 'groupHoles', 'autoChainOpenContours', 'resolveBlocks', 'ignoreEnclosingFrames',
  'excludedLayers', 'textSearchDistance', 'textDirection', 'includeBlockAttributes', 'includeDimensionsAsText',
  'onlySelectedTexts', 'keepDimensions', 'parseMode', 'delimiter', 'delimiterSlots', 'customRegex',
] as const satisfies readonly (keyof SplitCustomerProfile)[];

/** Just the detection and text-reading settings of a profile (SPLIT_ANALYSIS_PROFILE_FIELDS). */
export function splitAnalysisSettingsOf(p: SplitCustomerProfile): Partial<SplitCustomerProfile> {
  const settings: Partial<Record<keyof SplitCustomerProfile, unknown>> = {};
  for (const field of SPLIT_ANALYSIS_PROFILE_FIELDS) settings[field] = p[field];
  return settings as Partial<SplitCustomerProfile>;
}

/** Stable JSON signature of ONLY the profile fields that affect geometry detection, text association, or text parsing. */
export function getSplitAnalysisProfileKey(p: SplitCustomerProfile): string {
  return JSON.stringify({
    detectionMode: p.detectionMode,
    proximityGap: p.proximityGap,
    groupHoles: p.groupHoles,
    autoChainOpenContours: p.autoChainOpenContours,
    resolveBlocks: p.resolveBlocks,
    ignoreEnclosingFrames: p.ignoreEnclosingFrames,
    excludedLayers: p.excludedLayers,
    textSearchDistance: p.textSearchDistance,
    textDirection: p.textDirection,
    includeBlockAttributes: p.includeBlockAttributes,
    includeDimensionsAsText: p.includeDimensionsAsText,
    onlySelectedTexts: Boolean(p.onlySelectedTexts),
    keepDimensions: Boolean(p.keepDimensions),
    parseMode: p.parseMode,
    delimiter: p.delimiter,
    delimiterSlots: p.delimiterSlots,
    customRegex: p.customRegex,
  });
}

// ============================================================================
// Profile Persistence (localStorage + JSON Import/Export)
// ============================================================================

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

export function validateSplitProfile(raw: unknown): SplitCustomerProfile | null {
  if (!isPlainObj(raw)) return null;
  const base = createDefaultSplitProfile();
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 80) : `custom-${Date.now()}`;
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 80) : 'Custom Profile';
  const description = typeof raw.description === 'string' ? raw.description.slice(0, 240) : '';

  const detModes: SplitDetectionMode[] = ['contours-and-proximity', 'proximity-clusters', 'by-block', 'by-layer'];
  const dirs: SplitTextAssociationDirection[] = ['any', 'inside', 'below', 'above', 'right', 'left'];
  const parseModes: SplitTextParseMode[] = ['smart-auto', 'delimiter', 'custom-regex'];
  const actions: SplitTextAction[] = ['move-to-property', 'delete-only', 'move-to-layer', 'keep'];
  const origins: SplitOriginMode[] = ['origin-bottom-left', 'origin-center', 'keep-world'];
  const formats: SplitExportFormat[] = ['dxf', 'dwg', 'f2d', 'svg'];
  const delims: Array<SplitCustomerProfile['delimiter']> = ['\n', '/', ';', ',', '|', '-'];
  const slots: SplitSlotField[] = ['partName', 'material', 'thickness', 'quantity', 'freeField', 'ignore'];

  const customRegexRaw = isPlainObj(raw.customRegex) ? raw.customRegex : {};
  const extraPropsRaw = Array.isArray(raw.extraProperties) ? raw.extraProperties : [];
  const extraProperties: SplitExtraProperty[] = [];
  for (const item of extraPropsRaw.slice(0, 32)) {
    if (isPlainObj(item) && typeof item.key === 'string' && typeof item.value === 'string') {
      extraProperties.push({ key: item.key.slice(0, 64), value: item.value.slice(0, 256) });
    }
  }

  return {
    ...base,
    id,
    name,
    description,
    builtIn: false,
    detectionMode: detModes.includes(raw.detectionMode as SplitDetectionMode)
      ? (raw.detectionMode as SplitDetectionMode)
      : base.detectionMode,
    proximityGap:
      typeof raw.proximityGap === 'number' && Number.isFinite(raw.proximityGap) && raw.proximityGap >= 0
        ? Math.min(1e6, raw.proximityGap)
        : base.proximityGap,
    groupHoles: typeof raw.groupHoles === 'boolean' ? raw.groupHoles : base.groupHoles,
    autoChainOpenContours:
      typeof raw.autoChainOpenContours === 'boolean' ? raw.autoChainOpenContours : base.autoChainOpenContours,
    resolveBlocks: typeof raw.resolveBlocks === 'boolean' ? raw.resolveBlocks : base.resolveBlocks,
    ignoreEnclosingFrames:
      typeof raw.ignoreEnclosingFrames === 'boolean' ? raw.ignoreEnclosingFrames : base.ignoreEnclosingFrames,
    excludedLayers: Array.isArray(raw.excludedLayers)
      ? raw.excludedLayers.filter((l): l is string => typeof l === 'string' && l.trim().length > 0).slice(0, 64)
      : base.excludedLayers,
    textSearchDistance:
      raw.textSearchDistance === 'auto'
        ? 'auto'
        : typeof raw.textSearchDistance === 'number' && Number.isFinite(raw.textSearchDistance) && raw.textSearchDistance >= 0
          ? Math.min(1e6, raw.textSearchDistance)
          : base.textSearchDistance,
    textDirection: dirs.includes(raw.textDirection as SplitTextAssociationDirection)
      ? (raw.textDirection as SplitTextAssociationDirection)
      : base.textDirection,
    includeBlockAttributes:
      typeof raw.includeBlockAttributes === 'boolean' ? raw.includeBlockAttributes : base.includeBlockAttributes,
    includeDimensionsAsText:
      typeof raw.includeDimensionsAsText === 'boolean' ? raw.includeDimensionsAsText : base.includeDimensionsAsText,
    onlySelectedTexts:
      typeof raw.onlySelectedTexts === 'boolean' ? raw.onlySelectedTexts : base.onlySelectedTexts,
    keepDimensions:
      typeof raw.keepDimensions === 'boolean' ? raw.keepDimensions : base.keepDimensions,
    parseMode: parseModes.includes(raw.parseMode as SplitTextParseMode)
      ? (raw.parseMode as SplitTextParseMode)
      : base.parseMode,
    delimiter: delims.includes(raw.delimiter as SplitCustomerProfile['delimiter'])
      ? (raw.delimiter as SplitCustomerProfile['delimiter'])
      : base.delimiter,
    delimiterSlots: Array.isArray(raw.delimiterSlots) && raw.delimiterSlots.length > 0
      ? raw.delimiterSlots
          .slice(0, 8)
          .map((s) => (slots.includes(s as SplitSlotField) ? (s as SplitSlotField) : 'ignore'))
      : base.delimiterSlots,
    customRegex: {
      partName: typeof customRegexRaw.partName === 'string' ? customRegexRaw.partName.slice(0, 256) : '',
      material: typeof customRegexRaw.material === 'string' ? customRegexRaw.material.slice(0, 256) : '',
      thickness: typeof customRegexRaw.thickness === 'string' ? customRegexRaw.thickness.slice(0, 256) : '',
      quantity: typeof customRegexRaw.quantity === 'string' ? customRegexRaw.quantity.slice(0, 256) : '',
    },
    textAction: actions.includes(raw.textAction as SplitTextAction) ? (raw.textAction as SplitTextAction) : base.textAction,
    targetTextLayer:
      typeof raw.targetTextLayer === 'string' && raw.targetTextLayer.trim()
        ? raw.targetTextLayer.trim().slice(0, 64)
        : base.targetTextLayer,
    freeFieldName:
      typeof raw.freeFieldName === 'string' && raw.freeFieldName.trim()
        ? raw.freeFieldName.trim().slice(0, 64)
        : base.freeFieldName,
    freeFieldTemplate:
      typeof raw.freeFieldTemplate === 'string' ? raw.freeFieldTemplate.slice(0, 256) : base.freeFieldTemplate,
    writeStructuredProperties:
      typeof raw.writeStructuredProperties === 'boolean'
        ? raw.writeStructuredProperties
        : base.writeStructuredProperties,
    extraProperties,
    exportFormat: formats.includes(raw.exportFormat as SplitExportFormat)
      ? (raw.exportFormat as SplitExportFormat)
      : base.exportFormat,
    originMode: origins.includes(raw.originMode as SplitOriginMode) ? (raw.originMode as SplitOriginMode) : base.originMode,
    fileNameTemplate:
      typeof raw.fileNameTemplate === 'string' && raw.fileNameTemplate.trim()
        ? raw.fileNameTemplate.trim().slice(0, 160)
        : base.fileNameTemplate,
    includeBomCsv: typeof raw.includeBomCsv === 'boolean' ? raw.includeBomCsv : base.includeBomCsv,
    csvDelimiter: raw.csvDelimiter === ',' ? ',' : ';',
    includeManifestJson: typeof raw.includeManifestJson === 'boolean' ? raw.includeManifestJson : base.includeManifestJson,
  };
}

export function readCustomSplitProfiles(storage?: PreferenceStorageLike | null): SplitCustomerProfile[] {
  try {
    const store = storage === undefined ? (typeof window !== 'undefined' ? window.localStorage : null) : storage;
    if (!store) return [];
    const raw = store.getItem(SPLIT_PROFILES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: SplitCustomerProfile[] = [];
    for (const item of parsed.slice(0, 64)) {
      const valid = validateSplitProfile(item);
      if (valid) out.push(valid);
    }
    return out;
  } catch {
    return [];
  }
}

export function writeCustomSplitProfiles(
  profiles: readonly SplitCustomerProfile[],
  storage?: PreferenceStorageLike | null,
): void {
  try {
    const store = storage === undefined ? (typeof window !== 'undefined' ? window.localStorage : null) : storage;
    if (!store) return;
    const customOnly = profiles.filter((p) => !p.builtIn).slice(0, 64);
    store.setItem(SPLIT_PROFILES_STORAGE_KEY, JSON.stringify(customOnly));
  } catch {
    // ignore storage quota errors
  }
}

// ============================================================================
// Geometry & BBox Utilities
// ============================================================================

function emptyBBox(): BBox {
  return { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
}

function mergeBBox(target: BBox, src: BBox): void {
  if (!isBBoxValid(src)) return;
  if (src.minX < target.minX) target.minX = src.minX;
  if (src.minY < target.minY) target.minY = src.minY;
  if (src.maxX > target.maxX) target.maxX = src.maxX;
  if (src.maxY > target.maxY) target.maxY = src.maxY;
}

function bboxesOverlapWithGap(a: BBox, b: BBox, gap: number): boolean {
  return !(
    a.maxX + gap < b.minX ||
    b.maxX + gap < a.minX ||
    a.maxY + gap < b.minY ||
    b.maxY + gap < a.minY
  );
}

function bboxOverlapArea(a: BBox, b: BBox): number {
  const ox = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const oy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

function bboxDistance(a: BBox, b: BBox): number {
  const dx = a.maxX < b.minX ? b.minX - a.maxX : b.maxX < a.minX ? a.minX - b.maxX : 0;
  const dy = a.maxY < b.minY ? b.minY - a.maxY : b.maxY < a.minY ? a.minY - b.maxY : 0;
  return Math.hypot(dx, dy);
}

function pointToBBoxDistance(p: Point2D, b: BBox): number {
  const dx = p.x < b.minX ? b.minX - p.x : p.x > b.maxX ? p.x - b.maxX : 0;
  const dy = p.y < b.minY ? b.minY - p.y : p.y > b.maxY ? p.y - b.maxY : 0;
  return Math.hypot(dx, dy);
}

function distanceToContour(point: Point2D, outline: readonly Point2D[]): number {
  return outline.reduce((distance, vertex, index) => Math.min(distance,
    distPointToSegment(point, vertex, outline[(index + 1) % outline.length])), Infinity);
}

/** A LINE / bulge-free open POLYLINE shortened to the span kept after cutting off a drafting overshoot. */
function withTrimmedOvershoot(entity: CadEntity, kept: readonly Point2D[] | undefined): CadEntity {
  if (!kept || kept.length < 2) return entity;
  if (entity.type === 'line') return { ...entity, p1: { ...kept[0] }, p2: { ...kept[kept.length - 1] } };
  if (entity.type === 'polyline' && !entity.closed && entity.vertices.every((v) => !v.bulge)) {
    return { ...entity, vertices: kept.map((q) => ({ x: q.x, y: q.y })) };
  }
  return entity;
}

function labelTouchesContour(text: DetectedTextItem, bbox: BBox, outline: readonly Point2D[]): boolean {
  const anchor = text.origin ?? text.anchor;
  const margin = 4 * (text.lineHeight ?? 0);
  if (text.kind === 'leader' || pointInPolygon(anchor, outline)) {
    return pointToBBoxDistance(anchor, bbox) <= margin && outline.some((point, index) =>
      distPointToSegment(anchor, point, outline[(index + 1) % outline.length]) <= margin);
  }
  // Exterior captions face different directions. Check the visible text box
  // against the outline rather than always using the insertion corner.
  const bounds = text.bbox;
  return bboxDistance(bounds, bbox) <= margin && outline.some((point, index) =>
    segmentIntersectsRect(point, outline[(index + 1) % outline.length], bounds.minX - margin,
      bounds.minY - margin, bounds.maxX + margin, bounds.maxY + margin));
}

function pointInBBox(p: Point2D, b: BBox, pad = 0): boolean {
  return p.x >= b.minX - pad && p.x <= b.maxX + pad && p.y >= b.minY - pad && p.y <= b.maxY + pad;
}

function bboxContainsBBox(outer: BBox, inner: BBox, tol = 1e-4): boolean {
  return (
    inner.minX >= outer.minX - tol &&
    inner.maxX <= outer.maxX + tol &&
    inner.minY >= outer.minY - tol &&
    inner.maxY <= outer.maxY + tol
  );
}

type SheetSegment = { layer: string; fixed: number; start: number; end: number; entityIds: string[] };
type OpenTitleCorner = { layer: string; bbox: BBox; entityIds: string[] };
const SHEET_EDGE_TOLERANCE = 1e-3;

function joinSheetSegments(segments: SheetSegment[]): SheetSegment[] {
  segments.sort((a, b) => a.layer.localeCompare(b.layer) || a.fixed - b.fixed);
  const joined: SheetSegment[] = [];
  let first = 0;
  while (first < segments.length) {
    const { layer, fixed } = segments[first];
    let last = first + 1;
    while (last < segments.length && segments[last].layer === layer &&
      segments[last].fixed - fixed <= SHEET_EDGE_TOLERANCE) last++;
    const collinear = segments.slice(first, last).sort((a, b) => a.start - b.start);
    let current = { ...collinear[0], fixed, entityIds: [...collinear[0].entityIds] };
    for (const segment of collinear.slice(1)) {
      if (segment.start <= current.end + SHEET_EDGE_TOLERANCE) {
        current.end = Math.max(current.end, segment.end);
        current.entityIds.push(...segment.entityIds);
      } else {
        joined.push(current);
        current = { ...segment, fixed, entityIds: [...segment.entityIds] };
      }
    }
    joined.push(current);
    first = last;
  }
  return joined;
}

function connectedTableStrokeIds(
  horizontal: readonly SheetSegment[],
  vertical: readonly SheetSegment[],
  seedIds: ReadonlySet<string>,
): Set<string> {
  const remaining = [new Set(horizontal), new Set(vertical)];
  const queue: { segment: SheetSegment; axis: number }[] = [];
  for (const [axis, segments] of remaining.entries()) {
    for (const segment of segments) {
      if (!segment.entityIds.some((id) => seedIds.has(id))) continue;
      segments.delete(segment);
      queue.push({ segment, axis });
    }
  }
  // Collinear runs are already joined. Follow intersections between rows and columns.
  const tolerance = SHEET_EDGE_TOLERANCE;
  for (let index = 0; index < queue.length; index++) {
    const { segment, axis } = queue[index];
    const oppositeAxis = 1 - axis;
    for (const other of remaining[oppositeAxis]) {
      if (other.fixed < segment.start - tolerance || other.fixed > segment.end + tolerance ||
          segment.fixed < other.start - tolerance || segment.fixed > other.end + tolerance) continue;
      remaining[oppositeAxis].delete(other);
      queue.push({ segment: other, axis: oppositeAxis });
    }
  }
  return new Set(queue.flatMap(({ segment }) => segment.entityIds));
}

function findOpenCornerBoxes(
  sheet: BBox,
  horizontal: readonly SheetSegment[],
  vertical: readonly SheetSegment[],
): OpenTitleCorner[] {
  const tolerance = SHEET_EDGE_TOLERANCE;
  const near = (a: number, b: number) => Math.abs(a - b) <= tolerance;
  const boxes: OpenTitleCorner[] = [];
  for (const { layer, fixed: y, start: minX, end: maxX, entityIds: horizontalIds } of horizontal) {
    if (!bboxContainsBBox(sheet, { minX, maxX, minY: y, maxY: y }, tolerance)) continue;
    const touchesLeft = near(minX, sheet.minX);
    const touchesRight = near(maxX, sheet.maxX);
    if (touchesLeft === touchesRight) continue;
    const sideX = touchesLeft ? minX : maxX;
    const freeX = touchesLeft ? maxX : minX;
    for (const { layer: verticalLayer, fixed: x, start: minY, end: maxY, entityIds: verticalIds } of vertical) {
      if (layer !== verticalLayer || near(x, sideX) || x < minX - tolerance || x > maxX + tolerance) continue;
      const touchesBottom = near(minY, sheet.minY);
      const touchesTop = near(maxY, sheet.maxY);
      if (touchesBottom === touchesTop) continue;
      const sideY = touchesBottom ? minY : maxY;
      const freeY = touchesBottom ? maxY : minY;
      if (near(y, sideY) || y < minY - tolerance || y > maxY + tolerance) continue;
      // One leg can run past the junction. At least one must end there to
      // distinguish the corner from two grid lines crossing each other.
      if (!near(x, freeX) && !near(y, freeY)) continue;
      boxes.push({
        layer,
        bbox: { minX: Math.min(sideX, x), maxX: Math.max(sideX, x), minY: Math.min(sideY, y), maxY: Math.max(sideY, y) },
        entityIds: [...horizontalIds, ...verticalIds],
      });
    }
  }
  return boxes;
}

function computeExactEntitiesBBox(entities: readonly CadEntity[], doc: CadDocument): BBox {
  const bb = emptyBBox();
  for (const e of entities) {
    mergeBBox(bb, entityBBox(e, doc));
  }
  return bb;
}

function entityToPreviewPolylines(ent: CadEntity, doc: CadDocument): Point2D[][] {
  switch (ent.type) {
    case 'line':
      return [[ent.p1, ent.p2]];
    case 'polyline': {
      const pts = samplePolyline(ent.vertices, ent.closed);
      if (pts.length < 2) return [];
      return [ent.closed ? [...pts, pts[0]] : pts];
    }
    case 'circle': {
      const pts: Point2D[] = [];
      const segs = 32;
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        pts.push({ x: ent.center.x + Math.cos(a) * ent.radius, y: ent.center.y + Math.sin(a) * ent.radius });
      }
      return [pts];
    }
    case 'arc': {
      const pts = sampleArc(ent, undefined, 20);
      return pts.length >= 2 ? [pts] : [];
    }
    case 'ellipse': {
      const isArc =
        ent.startAngle !== undefined &&
        ent.endAngle !== undefined &&
        Math.abs(ent.endAngle - ent.startAngle) < Math.PI * 2 - 1e-4;
      const pts = isArc ? sampleEllipticalArc(ent, 28) : sampleEllipse(ent, 32);
      if (pts.length < 2) return [];
      return [isArc ? pts : [...pts, pts[0]]];
    }
    case 'spline': {
      const pts = sampleSplineEntity(ent, 24);
      if (pts.length < 2) return [];
      return [ent.closed ? [...pts, pts[0]] : pts];
    }
    case 'donut': {
      const out: Point2D[][] = [];
      const ring = (r: number) => {
        const pts: Point2D[] = [];
        for (let i = 0; i <= 28; i++) {
          const a = (i / 28) * Math.PI * 2;
          pts.push({ x: ent.center.x + Math.cos(a) * r, y: ent.center.y + Math.sin(a) * r });
        }
        return pts;
      };
      if (ent.outerRadius > 0) out.push(ring(ent.outerRadius));
      if (ent.innerRadius > 0) out.push(ring(ent.innerRadius));
      return out;
    }
    case 'insert': {
      const exploded = explodeEntity(ent, doc);
      if (!exploded) return [];
      const out: Point2D[][] = [];
      for (const child of exploded) {
        if (NON_GEO_TYPES.has(child.type)) continue;
        for (const pl of entityToPreviewPolylines(child, doc)) out.push(pl);
      }
      return out;
    }
    case 'hatch':
      return ent.loops.filter((lp) => lp.length >= 3).map((lp) => [...lp, lp[0]]);
    default: {
      const bb = entityBBox(ent, doc);
      if (!isBBoxValid(bb)) return [];
      return [[
        { x: bb.minX, y: bb.minY },
        { x: bb.maxX, y: bb.minY },
        { x: bb.maxX, y: bb.maxY },
        { x: bb.minX, y: bb.maxY },
        { x: bb.minX, y: bb.minY },
      ]];
    }
  }
}

// ============================================================================
// Text Normalization & Multi-Customer Metadata Parser
// ============================================================================

/** Strip CAD MTEXT control sequences & %% special codes into clean human-readable lines. */
export function cleanCadAnnotationText(raw: string, preserveBlankLines = false): string {
  if (!raw) return '';
  let text = raw;
  text = text
    .replace(/\\P/g, '\n')
    .replace(/\\N/g, '\n')
    .replace(/\\~/g, ' ')
    .replace(/%%[cC]/g, 'Ø')
    .replace(/%%[dD]/g, '°')
    .replace(/%%[pP]/g, '±')
    .replace(/%%[uUoO]/g, '');

  if (/\\[fFHWCQATSp]|[{]/.test(text)) {
    try {
      const lines = parseRichMText(raw);
      const joined = lines
        .map((line) => line.spans.map((r) => r.text).join(''))
        .join('\n');
      if (joined.trim().length > 0) {
        text = joined
          .replace(/%%[cC]/g, 'Ø')
          .replace(/%%[dD]/g, '°')
          .replace(/%%[pP]/g, '±');
      }
    } catch {
      text = text.replace(/\\[A-Za-z][^;]*;/g, '').replace(/[{}]/g, '');
    }
  }

  const normalizedLines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim());

  if (preserveBlankLines) {
    // Trim only leading/trailing blank lines while preserving interior blank lines for positional line-order parsing
    let start = 0;
    let end = normalizedLines.length;
    while (start < end && normalizedLines[start].length === 0) start++;
    while (end > start && normalizedLines[end - 1].length === 0) end--;
    return normalizedLines.slice(start, end).join('\n');
  }

  return normalizedLines.filter((line) => line.length > 0).join('\n');
}

const MAX_SAFE_REGEX_LEN = 256;
const MAX_REGEX_INPUT_LEN = 128;
const MAX_REGEX_BOUND_REPEAT = 64;

type RegexAtomKind = 'space' | 'digit' | 'word' | 'any';

function classifyRegexAtom(atom: string): RegexAtomKind {
  if (atom === '\\s') return 'space';
  if (atom === '\\d' || atom === '[0-9]') return 'digit';
  if (atom === '\\w') return 'word';
  return 'any';
}

function areRegexAtomsDisjoint(a: RegexAtomKind, b: RegexAtomKind): boolean {
  // Space + digit/word are disjoint; two consecutive `\s*` separated by optional punctuation (e.g. `Pos\s*[:=]?\s*(\w+)`)
  // are bounded to O(n^2) on 128 chars (< 0.2ms) and common in customer labels!
  return (
    (a === 'space' && b === 'space') ||
    (a === 'space' && (b === 'digit' || b === 'word')) ||
    (b === 'space' && (a === 'digit' || a === 'word'))
  );
}

/**
 * Compile user-supplied regex safely using a strict paren-depth scanner that guarantees <= O(n^2) matching:
 * - Rejects any repeating quantifier (`+`, `*`, `{m,n}`) applied to a group containing a quantifier or alternation
 * - Rejects backreferences (`\1`..`\9`), lookbehinds (`(?<=`, `(?<!`), and `{m,n}` repeat counts above 64
 * - Caps non-space repeating quantifiers at 2 (mathematically eliminating ALL cubic O(n^3) backtracking patterns!),
 *   space repeating quantifiers (`\s*`/`\s+`) at 2, optional (`?`) quantifiers at 8, and wildcard quantifiers at 2
 * - Rejects adjacent overlapping non-space repeating quantifiers
 */
export function compileSafeUserRegex(pattern: string): { regex: RegExp | null; error: string | null } {
  const trimmed = pattern.trim();
  if (!trimmed) return { regex: null, error: null };
  if (trimmed.length > MAX_SAFE_REGEX_LEN) {
    return { regex: null, error: `Regex exceeds ${MAX_SAFE_REGEX_LEN} characters.` };
  }

  let inClass = false;
  let classStart = -1;
  let lastAtom = '';
  let prevRepeatAtom: RegexAtomKind | null = null;
  let hadLiteralSinceRepeat = false;
  let nonSpaceRepeats = 0;
  let spaceRepeats = 0;
  let optionalQuantifiers = 0;
  let wildcardQuantifiers = 0;
  const groupStack: Array<{ hasQuantifier: boolean; hasAlternation: boolean }> = [];

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\') {
      const next = trimmed[i + 1];
      if (!next) break;
      if (!inClass && next >= '1' && next <= '9') {
        return { regex: null, error: 'Backreferences (\\1..\\9) are disabled for regex safety.' };
      }
      if (!inClass) {
        lastAtom = `\\${next}`;
        const afterNext = trimmed[i + 2];
        const nextIsRepeat = afterNext === '+' || afterNext === '*' || afterNext === '{';
        if (!nextIsRepeat && afterNext !== '?') hadLiteralSinceRepeat = true;
      }
      i++;
      continue;
    }
    if (ch === '[' && !inClass) {
      inClass = true;
      classStart = i;
      continue;
    }
    if (ch === ']' && inClass) {
      inClass = false;
      lastAtom = trimmed.slice(classStart, i + 1);
      const afterClass = trimmed[i + 1];
      const nextIsRepeat = afterClass === '+' || afterClass === '*' || afterClass === '{';
      if (!nextIsRepeat && afterClass !== '?') hadLiteralSinceRepeat = true;
      continue;
    }
    if (inClass) continue;

    if (ch === '(') {
      if (trimmed.slice(i, i + 4) === '(?<=' || trimmed.slice(i, i + 4) === '(?<!') {
        return { regex: null, error: 'Lookbehind assertions are disabled for regex safety.' };
      }
      groupStack.push({ hasQuantifier: false, hasAlternation: false });
      lastAtom = '(';
      if (trimmed[i + 1] === '?' && (trimmed[i + 2] === ':' || trimmed[i + 2] === '=' || trimmed[i + 2] === '!')) {
        i += 2;
      }
      continue;
    }
    if (ch === '|') {
      if (groupStack.length > 0) groupStack[groupStack.length - 1].hasAlternation = true;
      prevRepeatAtom = null;
      hadLiteralSinceRepeat = false;
      lastAtom = '|';
      continue;
    }
    if (ch === ')') {
      const closed = groupStack.pop();
      const next = trimmed[i + 1];
      // Only repeating group quantifiers (+, *, {n,m}) can cause exponential backtracking; optional (? ) is safe
      const repeatingQuant = next === '+' || next === '*' || next === '{';
      if (closed && repeatingQuant && (closed.hasQuantifier || closed.hasAlternation)) {
        return {
          regex: null,
          error: 'Quantified group containing nested quantifiers or alternation is blocked to prevent backtracking stalls.',
        };
      }
      if (closed && groupStack.length > 0) {
        const parent = groupStack[groupStack.length - 1];
        if (closed.hasQuantifier || repeatingQuant || next === '?') parent.hasQuantifier = true;
        if (closed.hasAlternation) parent.hasAlternation = true;
      }
      lastAtom = ')';
      continue;
    }

    // Skip lazy modifier `?` immediately after `+`, `*`, `}`
    const isLazyModifierQ = ch === '?' && i > 0 && (trimmed[i - 1] === '+' || trimmed[i - 1] === '*' || trimmed[i - 1] === '}');
    if (isLazyModifierQ) continue;

    const braceMatch = ch === '{' ? /^\{(\d+)(?:,(\d*))?\}/.exec(trimmed.slice(i)) : null;
    const isQuant = ch === '+' || ch === '*' || ch === '?' || Boolean(braceMatch);
    if (isQuant) {
      if (ch === '?') {
        optionalQuantifiers++;
        if (optionalQuantifiers > 8) {
          return { regex: null, error: 'Too many optional (?) quantifiers (max 8) in custom regex.' };
        }
      } else {
        if (braceMatch) {
          const minRep = parseInt(braceMatch[1], 10);
          const maxRep = braceMatch[2] ? parseInt(braceMatch[2], 10) : minRep;
          if (minRep > MAX_REGEX_BOUND_REPEAT || maxRep > MAX_REGEX_BOUND_REPEAT) {
            return {
              regex: null,
              error: `Bounded quantifier exceeds maximum repeat count (${MAX_REGEX_BOUND_REPEAT}) in custom regex.`,
            };
          }
          i += braceMatch[0].length - 1;
        }
        const curAtomKind = classifyRegexAtom(lastAtom);
        if (curAtomKind === 'space') {
          spaceRepeats++;
          if (spaceRepeats > 2) {
            return { regex: null, error: 'Too many whitespace repeating quantifiers (max 2) in custom regex.' };
          }
        } else {
          nonSpaceRepeats++;
          if (nonSpaceRepeats > 2) {
            return { regex: null, error: 'Too many repeating quantifiers (max 2 non-whitespace) in custom regex.' };
          }
        }
        if (prevRepeatAtom !== null && !hadLiteralSinceRepeat && !areRegexAtomsDisjoint(prevRepeatAtom, curAtomKind)) {
          return {
            regex: null,
            error: 'Adjacent overlapping repeating quantifiers are blocked to prevent backtracking stalls.',
          };
        }
        prevRepeatAtom = curAtomKind;
        hadLiteralSinceRepeat = false;

        if (lastAtom === '.' && (ch === '*' || ch === '+' || Boolean(braceMatch))) {
          wildcardQuantifiers++;
          if (wildcardQuantifiers > 2) {
            return { regex: null, error: 'Too many wildcard quantifiers (.* / .+ / .{m,n}, max 2) in custom regex.' };
          }
        }
      }
      for (const g of groupStack) g.hasQuantifier = true;
      continue;
    }

    // Ordinary character atom (bare wildcard `.` does NOT count as a fixed literal separator!)
    lastAtom = ch;
    const nextCh = trimmed[i + 1];
    const nextIsRepeat = nextCh === '+' || nextCh === '*' || nextCh === '{';
    if (ch !== '.' && !nextIsRepeat && nextCh !== '?') {
      hadLiteralSinceRepeat = true;
    }
  }

  try {
    return { regex: new RegExp(trimmed, 'i'), error: null };
  } catch (err) {
    return { regex: null, error: err instanceof Error ? err.message : 'Invalid regex' };
  }
}

// Dimension-chain patterns (e.g. "100 x 200", "100mm x 200mm", "5 x 100 x 200 mm", "100 x 50 x 5 mm")
const DIMENSION_CHAIN_RE =
  /(?:^|[\s,;:|/(\[])(\d+(?:[.,]\d+)?)\s*(mm|cm|in|")?\s*[x×]\s*(\d+(?:[.,]\d+)?)\s*(mm|cm|in|")?(?:\s*[x×]\s*(\d+(?:[.,]\d+)?)\s*(mm|cm|in|")?)?(?=$|[\s,;:|/)\]])/i;

// Built-in smart matchers covering all 13 app languages (EN, DA, DE, ES, FR, IT, NL, NO, PL, PT, SV, TR, ZH) & ISO sheet-metal/CNC/wood conventions
const QTY_PATTERNS: readonly RegExp[] = [
  // Explicit labelled quantity (single-letter `n` strictly requires `:` or `=` so N101 / S355J2 N never match; bare `st` excluded as prefix so St 37 / St. 52 steel grades never match)
  /(?<=^|[\s,;:|/(\[（·])(?:(?:antal|antall|aantal|qty|quantity|menge|anzahl|cantidad|cant\.?|quantit[éèe]|qt[éèe]\.?|quantit[àa]|qt[àa]\.?|ilo[śs][ćc]|quantidade|qtde?\.?|adet|miktar|数量|數量|st[ck]\.?|pcs\.?|count|num)\s*[:=#：]?\s*|n\s*[:=：]\s*)(\d{1,5})(?:\s*(?:stk\.?|st\.?|pcs\.?|pc\.?|ea\.?|stck\.?|stück|stueck|stuks?|uds?\.?|pzas?\.?|piezas?|pi[èe]ces?|pces?\.?|pzi?\.?|pezzi?|szt\.?|sztuk[ai]?|pçs?\.?|peças?|pecas?|unid\.?|adet|ad\.?|件|个|個|片|块|塊|套|张|張|x|×|off))?(?=$|[\s,;:|/)\]）·])/iu,
  // Suffix unit quantity ("4 stk", "2 st", "12 pcs", "2 pièces", "2 uds", "2 pz", "2 stuks", "2 szt.", "2 pçs", "2 adet", "2件", "6 off")
  /(?<=^|[\s,;:|/(\[（·])(\d{1,5})\s*(?:stk\.?|st\.?|pcs\.?|pc\.?|pieces?|piece|ea\.?|each|stck\.?|stück|stueck|stuks?|stykker?|stycken?|styck|uds?\.?|unidades?|unidad|pzas?\.?|piezas?|pieza|pi[èe]ces?|pces?\.?|pce\.?|pzi?\.?|pezzi|pezzo|szt\.?|sztuk[ai]?|sztuka|pçs?\.?|pç\.?|peças?|peça|pecas?|peca|unid\.?|adet|ad\.?|parça|parca|off|件|个|個|片|块|塊|套|张|張)(?=$|[\s,;:|/)\]）·])/iu,
  // Compact "4x" / "4 x" NOT followed by another digit or hole callout (never matches "100 x 200" or "4x Ø8")
  /(?<=^|[\s,;:|/(\[（·])(\d{1,5})\s*[x×](?!\s*(?:\d|[Øø⌀]|M\d|R\d))(?=$|[\s,;:|/)\]）·])/iu,
  // Compact "x4" / "x 4" NOT preceded by a digit (never matches "100 x 200")
  /(?<=^|[\s,;:|/(\[（·])[x×]\s*(\d{1,5})(?=$|[\s,;:|/)\]）·])/iu,
];

const THICKNESS_PATTERNS: readonly RegExp[] = [
  // Explicit labelled thickness (`t=`/`s=` require separator; keywords across 13 languages accept space/separator)
  /(?<=^|[\s,;:|/(\[（·])(?:(?:t|s)\s*[:=：]\s*|(?:thk\.?|thickness|tykkelse|gods(?:tykkelse)?|pl\.?|dicke|st[äa]rke|[ée]paisseur|espesor|spessore|dikte|grubo[śs][ćc]|espessura|tjocklek|kal[ıi]nl[ıi]k|厚度)\s*[:=：]?\s*)(\d+(?:[.,]\d+)?)\s*(mm|cm|in|")?(?=$|[\s,;:|/)\]）·])/iu,
  // Compact t5mm / s3mm (unit required so steel grades S235/S355 and tempers T6 never match)
  /(?<=^|[\s,;:|/(\[（·])(?:t|s)(\d+(?:[.,]\d+)?)\s*(mm|cm|in|")(?=$|[\s,;:|/)\]）·])/iu,
  // Fractional inch thickness FIRST so "3/16\"" matches "3/16in" instead of "16in"!
  /(?<=^|[\s,;:|/(\[（·])(\d+\/\d+)\s*(in|")(?=$|[\s,;:|/)\]）·])/iu,
  // Direct numeric thickness with unit (e.g. 5mm, 3.0 mm, 2,5mm, 0.25")
  /(?<=^|[\s,;:|/(\[（·])(\d+(?:[.,]\d+)?)\s*(mm|cm|in|")(?=$|[\s,;:|/)\]）·])/iu,
];

const MATERIAL_PATTERNS: readonly RegExp[] = [
  // Explicit labelled material across 13 languages: "Mat: S235", "Materiale: Rustfrit stål", "Matériau : Acier", "材料：不锈钢"
  /(?<=^|[\s,;:|/·])(?:mat(?:eriale?|erial|[ée]riau|eriaal|eria[łl])?|werkstoff|malzeme|材料|材质)\s*[:=：]\s*([^\n,;:|/·]+)/iu,
  // Compound family + grade (e.g. "Rustfri 1.4301", "Rustfrit stål AISI 304L", "Stål S235JR", "Acier S355", "Alu EN AW-5754")
  /(?<![\p{L}\p{N}])(?:rustfrit?\s*stål|rustfri|rostfritt?\s*stål|rostfritt?|syrefast(?:\s*stål)?|stainless(?:\s*steel)?|edelstahl|acier\s+inoxydable|acier|acero\s+inoxidable|acero|acciaio\s+inox(?:idabile)?|acciaio|roestvrij\s*staal|stal\s+nierdzewna|a[çc]o\s+inox(?:id[áa]vel)?|paslanmaz\s+[çc]elik|sort\s*stål|galv(?:aniseret)?(?:\s*stål)?|stål|steel|stahl|staal|stal|a[çc]o|[çc]elik)\s+(?:(?:EN\s*)?1\.\d{4}|(?:AISI\s*)?(?:304L?|316L?|316Ti|321|430)|S(?:235|275|355|420|460|500|690|700)[A-Z0-9+]*|St\.?\s*(?:37|52)|DC0[1-6]|DD1[1-4]|DX5[1-4]D(?:\+Z\d*)?|Hardox\s*\d*|Domex\s*\d*|Corten(?:\s*[AB])?)(?![\p{L}\p{N}])/iu,
  // EN/DIN numeric stainless & alloy steels (e.g. 1.4301, 1.4404, EN 1.4301)
  /\b(?:EN\s*)?1\.\d{4}\b/i,
  // Structural / sheet steels
  /\b(?:S(?:235|275|355|420|460|500|690|700)[A-Z0-9+]*|St\.?\s*(?:37|52)|DC0[1-6]|DD1[1-4]|DX5[1-4]D(?:\+Z\d*)?|Hardox\s*\d*|Domex\s*\d*|Corten(?:\s*[AB])?)\b/i,
  // Stainless steel (13 languages)
  /(?<![\p{L}\p{N}])(?:(?:AISI\s*)?(?:304L?|316L?|316Ti|321|430)|rustfrit?\s*stål|rustfri|rostfritt?\s*stål|rostfritt?|syrefast(?:\s*stål)?|stainless(?:\s*steel)?|edelstahl|rostfrei|acier\s+inoxydable|acero\s+inoxidable|acciaio\s+inox(?:idabile)?|a[çc]o\s+inox(?:id[áa]vel)?|inox(?:ydable|id[áa]vel|idable)?|roestvrij\s*staal|rvs|stal\s+nierdzewna|nierdzewka|paslanmaz(?:\s+[çc]elik)?|V2A|V4A)(?![\p{L}\p{N}])/iu,
  // Aluminum alloys (keeps optional space/dash temper suffixes like H111, T6, T651, O attached to alloy)
  /(?<![\p{L}\p{N}])(?:EN\s*AW[-\s]?\d{4}(?:\s*[-]?\s*(?:[HTF]\d{1,3}|O)\b)?[A-Z0-9-]*|Alu(?:minium|minum|minio|m[íi]nio)?(?:\s*(?:EN\s*)?(?:AW[-\s]?)?\d{4}(?:\s*[-]?\s*(?:[HTF]\d{1,3}|O)\b)?[A-Z0-9-]*)?|Alluminio|Al[üu]minyum|AlMg\d(?:\.\d)?(?:\s*[-]?\s*(?:[HTF]\d{1,3}|O)\b)?|AlSi\d[A-Za-z0-9]*|(?:5754|5083|6060|6061|6082|1050|7075)(?:\s*[-]?\s*(?:[HTF]\d{1,3}|O)\b)?)(?![\p{L}\p{N}])/iu,
  // Common metals & trade names (13 languages)
  /(?<![\p{L}\p{N}])(?:sort\s*stål|galv(?:aniseret)?(?:\s*stål)?|galvanized(?:\s*steel)?|galvanis[ée](?:\s*acier)?|galvanizado|verzinkt(?:er\s+stahl)?|zincato|ocynk(?:owana)?|galvaniz(?:li)?|mild\s*steel|carbon\s*steel|stål|steel|stahl|acier|acero|acciaio|staal|stal|a[çc]o|[çc]elik|kobber|copper|kupfer|cuivre|cobre|rame|koper|mied[źz]|bak[ıi]r|messing|brass|laiton|lat[óo]n|ottone|mosi[ąa]dz|lat[ãa]o|pirin[çc]|bronze)(?![\p{L}\p{N}])/iu,
  // CJK metals (no word boundary needed around Han characters)
  /(?:不锈钢|碳钢|镀锌钢?|铝合金|铝|黄铜|红铜|铜|钢)/u,
  // Plastics & wood (`PC` guarded against part codes like `PC-01`)
  /\b(?:POM(?:-C)?|PEHD|HDPE|PTFE|PE1000|PVC|PP|ABS|PMMA|acryl(?:ic)?|akryl|plexiglas|polycarbonat(?:e)?|PC(?!\s*[-#]?\d)|MDF|HDF|krydsfiner|plywood|birk(?:efin[eé]r)?|birch|eg|oak|fyr|pine|spånplade|melamin)\b/i,
];

// Word-bounded explicit part-name keywords with Nordic/European character support
const PART_NAME_PATTERNS: readonly RegExp[] = [
  /(?<=^|[\s,;:|/·])(?:(?:part|item)\s+(?:no|number)|pos\.?\s*nr|pos|item|part|emne|del|nr|no|id|dwg|tegning)\b(?:\.?\s*[:=#：]\s*|\.\s*|\s+)([\p{L}\p{N}][\p{L}\p{N}._-]{0,36})/iu,
];
const PART_METADATA_PATTERNS = [...MATERIAL_PATTERNS, ...THICKNESS_PATTERNS, ...QTY_PATTERNS];

// Process/finish/material keywords that must NEVER be auto-promoted to fallback partName
const NON_PARTNAME_WORD_RE =
  /^(?:galvaniseret|elgalv(?:aniseret)?|varmgalv(?:aniseret)?|galvanized|bukket|buk|bent|bend|malet|pulverlakeret|lakeret|painted|coated|anodiseret|anodized|laserskåret|laser|plasma|vandskåret|deburr|afgrat(?:et)?|svejset|welded|rustfri|rustfrit|rostfri|rostfritt|syrefast|stål|steel|stahl|acier|acero|acciaio|staal|stal|aço|çelik|alu|aluminium|aluminum|materiale?|werkstoff|matériau|malzeme|finish|note|bemærk|obs|rev\.?\s*[a-z0-9]*)$/iu;
const PART_PROCESS_RE = /^(?:bukkes|afgrates|afrundes|bores|sænkbores|skæres|svejses|deburr|entgraten|lasersk(?:æ|ae)res|laser[ -]cut|skal\s+(?:bukkes|afgrates|svejses)|bemærk|note)\b/i;
const POSITION_RANGE_RE = /^(?:pos|item|part|emne|del)\.?\s*[:=#]?\s*\d+(?:\s*(?:[-–—/,&]|(?:til|to|og|and)\b)\s*\d+)+(?=$|[\s:;,])/i;

function isPositionProcessNote(line: string, match: RegExpExecArray): boolean {
  const range = POSITION_RANGE_RE.exec(line);
  const end = range?.[0].length ?? match.index + match[0].length;
  const suffix = line.slice(end).trim().replace(/^[-–—:;,]\s*/, '');
  return PART_PROCESS_RE.test(suffix) && (Boolean(range) || !PART_METADATA_PATTERNS.some((pattern) => pattern.test(suffix)));
}

function isPositionRangeNote(line: string): boolean {
  const range = POSITION_RANGE_RE.exec(line);
  return Boolean(range && PART_PROCESS_RE.test(line.slice(range[0].length).trim().replace(/^[-–—:;,]\s*/, '')));
}

function splitPartSize(width: number, height: number, units: CadUnit): string {
  return `${Number(width.toFixed(2))} x ${Number(height.toFixed(2))} ${units}`;
}

function hasStoredPartSize(doc: CadDocument, width: number, height: number): boolean {
  const properties = doc.customProperties;
  return Boolean(properties?.PartName && properties.SourceDrawing &&
    properties.PartSize === splitPartSize(width, height, doc.settings.units));
}

const SPLIT_ARCHIVE_MARKER = '\n[Split Parts] ';

interface ArchivedSplitPart {
  contour: string;
  shape?: string;
  name: string;
  material: string;
  thickness: string;
  quantity: number;
  freeField: string;
  info: string;
}

function splitArchiveContour(layer: string, bbox: BBox, area: number, units: CadUnit): string {
  const { width, height } = bboxSize(bbox);
  const occupiedArea = width > 0 && height > 0 ? area / (width * height) : 0;
  return [units, layer.toUpperCase(), ...[bbox.minX, bbox.minY, bbox.maxX, bbox.maxY, occupiedArea]
    .map((value) => Number(value.toFixed(4)))].join('/');
}

function splitArchiveShape(layer: string, bbox: BBox, points: readonly Point2D[], units: CadUnit): string {
  const { width, height } = bboxSize(bbox);
  const vertices = points.map(({ x, y }) =>
    `${Number((x - bbox.minX).toFixed(4))},${Number((y - bbox.minY).toFixed(4))}`);
  const edges = new Set<string>();
  for (let index = 0; index < vertices.length; index++) {
    const from = vertices[index];
    const to = vertices[(index + 1) % vertices.length];
    if (from !== to) edges.add(from < to ? `${from}:${to}` : `${to}:${from}`);
  }
  const geometry = [...edges].sort().join(';');
  let hash = 2166136261;
  for (let index = 0; index < geometry.length; index++) hash = Math.imul(hash ^ geometry.charCodeAt(index), 16777619);
  return [units, layer.toUpperCase(), Number(width.toFixed(4)), Number(height.toFixed(4)), edges.size, hash >>> 0].join('/');
}

function readSplitArchives(doc: CadDocument): Map<string, ArchivedSplitPart> {
  const archives = new Map<string, ArchivedSplitPart>();
  const entries = Object.entries(doc.customProperties ?? {}).filter(([key, value]) =>
    /^SplitPart_\d+$/.test(key) && value.includes(SPLIT_ARCHIVE_MARKER));
  // Later cleanup passes use larger indices. Use the most recent data for the same contour.
  entries.sort(([left], [right]) => Number(left.slice(10)) - Number(right.slice(10)));
  for (const [, value] of entries) {
    try {
      const archive = JSON.parse(value.slice(value.lastIndexOf(SPLIT_ARCHIVE_MARKER) + SPLIT_ARCHIVE_MARKER.length));
      if (archive && typeof archive.contour === 'string' && typeof archive.name === 'string' &&
        typeof archive.material === 'string' && typeof archive.thickness === 'string' &&
        Number.isSafeInteger(archive.quantity) && archive.quantity >= 1 &&
        typeof archive.freeField === 'string' && typeof archive.info === 'string') {
        archives.set(archive.contour, archive);
      }
    } catch {
      // Older drawings and manually edited custom properties can contain plain text.
    }
  }
  return archives;
}

function matchesPaperSize(width: number, height: number, unit: CadUnit): boolean {
  const mmPerUnit = UNIT_TO_MM[unit] ?? 1;
  return Object.values(PAPER_SIZES_MM).some((size) => [1, 2, 5, 10, 20].some((scale) =>
    Math.abs(Math.min(width, height) * mmPerUnit - Math.min(size.width, size.height) * scale) <= 1 &&
    Math.abs(Math.max(width, height) * mmPerUnit - Math.max(size.width, size.height) * scale) <= 1));
}

function contourLeaderTolerance(text: DetectedTextItem, unit: CadUnit): number {
  return Math.max((text.lineHeight ?? 0) / 2, 2 / (UNIT_TO_MM[unit] ?? 1)) + SHEET_EDGE_TOLERANCE;
}

interface CompiledCustomRegexSet {
  partName: RegExp | null;
  material: RegExp | null;
  thickness: RegExp | null;
  quantity: RegExp | null;
  warnings: string[];
}

function compileProfileCustomRegexes(rules: SplitCustomRegexRules): CompiledCustomRegexSet {
  const warnings: string[] = [];
  const compileOne = (pat: string, label: string): RegExp | null => {
    const res = compileSafeUserRegex(pat);
    if (res.error) warnings.push(`${label} regex: ${res.error}`);
    return res.regex;
  };
  return {
    partName: compileOne(rules.partName, 'Part Name'),
    material: compileOne(rules.material, 'Material'),
    thickness: compileOne(rules.thickness, 'Thickness'),
    quantity: compileOne(rules.quantity, 'Quantity'),
    warnings,
  };
}

function stripMatchedSpan(source: string, match: RegExpExecArray): string {
  const start = match.index;
  const end = start + match[0].length;
  return `${source.slice(0, start)} ${source.slice(end)}`.replace(/\s+/g, ' ').trim();
}

function stripEmptyBrackets(text: string): string {
  let prev = text;
  for (let i = 0; i < 3; i++) {
    const next = prev
      .replace(/\(\s*[-–—:,;|/·]*\s*\)/g, ' ')
      .replace(/\[\s*[-–—:,;|/·]*\s*\]/g, ' ')
      .replace(/（\s*[-–—:,;|/·]*\s*）/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (next === prev) break;
    prev = next;
  }
  return prev;
}

export function parsePartMetadataFromTexts(
  texts: readonly Pick<DetectedTextItem, 'cleanText' | 'rawText'>[],
  profile: SplitCustomerProfile,
  partIndex: number,
  defaultPrefix = 'Part',
  precompiledRegex?: CompiledCustomRegexSet,
): ParsedPartMetadata {
  const defaultName = `${defaultPrefix}_${String(partIndex).padStart(2, '0')}`;
  const rawCombined = texts
    .map((t) => t.cleanText)
    .filter((s) => s.length > 0)
    .join('\n')
    .trim();

  if (!rawCombined) {
    return {
      partName: defaultName,
      material: '',
      thickness: '',
      quantity: 1,
      quantityMatched: false,
      remainder: '',
      rawCombined: '',
      warnings: [],
    };
  }

  // 1. Delimiter mode (preserves empty slots for BOTH newline and non-newline delimiters like "P01\n\n5mm\n3" or "P01;;5mm;3")
  if (profile.parseMode === 'delimiter') {
    const rawForDelim =
      profile.delimiter === '\n'
        ? texts
            .map((t) => cleanCadAnnotationText(t.rawText, true))
            .filter((s) => s.length > 0)
            .join('\n')
        : rawCombined;
    const tokens =
      profile.delimiter === '\n'
        ? rawForDelim.split('\n').map((s) => s.trim())
        : rawCombined
            .replace(/\n/g, profile.delimiter)
            .split(profile.delimiter)
            .map((s) => s.trim());

    let partName = '';
    let material = '';
    let thickness = '';
    let quantity = 1;
    let quantityMatched = false;
    const freeParts: string[] = [];

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!tok) continue; // Keep positional index `i` aligned with `delimiterSlots[i]`!
      const slot = profile.delimiterSlots[i] ?? 'freeField';
      if (slot === 'partName' && !partName) partName = tok;
      else if (slot === 'material' && !material) material = tok;
      else if (slot === 'thickness' && !thickness) thickness = tok;
      else if (slot === 'quantity') {
        const numMatch = /(\d{1,5})/.exec(tok);
        if (numMatch) {
          const q = parseInt(numMatch[1], 10);
          if (Number.isFinite(q) && q > 0) {
            quantity = q;
            quantityMatched = true;
          }
        }
      } else if (slot === 'freeField') {
        freeParts.push(tok);
      }
    }

    return {
      partName: partName || defaultName,
      material,
      thickness,
      quantity,
      quantityMatched,
      remainder: freeParts.join(' | '),
      rawCombined,
      warnings: [],
    };
  }

  // 2. Custom Regex mode (uses precompiled safe regexes + bounded per-line matching to prevent UI stalls)
  if (profile.parseMode === 'custom-regex') {
    const compiled = precompiledRegex ?? compileProfileCustomRegexes(profile.customRegex);
    const boundedLines = rawCombined
      .split('\n')
      .slice(0, 16)
      .map((l) => l.slice(0, MAX_REGEX_INPUT_LEN));
    const boundedCombined = rawCombined.slice(0, MAX_REGEX_INPUT_LEN);
    const runRule = (re: RegExp | null): string => {
      if (!re) return '';
      for (const line of boundedLines) {
        const m = re.exec(line);
        if (m) return (m[1] ?? m[0] ?? '').trim();
      }
      const mAll = re.exec(boundedCombined);
      if (!mAll) return '';
      return (mAll[1] ?? mAll[0] ?? '').trim();
    };

    const partName = runRule(compiled.partName) || defaultName;
    const material = runRule(compiled.material);
    const thickness = runRule(compiled.thickness);
    const qtyStr = runRule(compiled.quantity);
    let quantity = 1;
    let quantityMatched = false;
    if (qtyStr) {
      const qm = /(\d{1,5})/.exec(qtyStr);
      if (qm) {
        const parsedQ = parseInt(qm[1], 10);
        if (Number.isFinite(parsedQ) && parsedQ > 0) {
          quantity = parsedQ;
          quantityMatched = true;
        }
      }
    }

    return {
      partName,
      material,
      thickness,
      quantity,
      quantityMatched,
      remainder: rawCombined,
      rawCombined,
      warnings: [...compiled.warnings],
    };
  }

  // 3. Smart Auto mode (DK / EN / DE / ISO)
  const noteLines: string[] = [];
  const labelLines = rawCombined.split('\n').filter((line) => {
    if (!LOCAL_NOTE_RE.test(line.trim())) return true;
    noteLines.push(line.trim());
    return false;
  });
  const firstLineRaw = labelLines[0]?.trim() ?? '';
  let work = labelLines.join(' | ');
  let partName = '';
  let material = '';
  let thickness = '';
  let quantity = 1;
  let quantityMatched = false;

  // 3a. Guard dimension chains (e.g. "100 x 200", "100mm x 200mm", "5 x 100 x 200 mm", "100 x 50 x 5 mm")
  // For 3D plate dimensions (L x W x T or T x W x L), pick the SMALLEST dimension as fallback thickness!
  let dimFallbackThickness = '';
  for (let guard = 0; guard < 4; guard++) {
    const dm = DIMENSION_CHAIN_RE.exec(work);
    if (!dm) break;
    if (dm[5] && !dimFallbackThickness) {
      const nums = [dm[1], dm[3], dm[5]]
        .map((s) => ({ raw: s.replace(',', '.'), val: parseFloat(s.replace(',', '.')) }))
        .filter((x) => Number.isFinite(x.val) && x.val > 0);
      if (nums.length === 3) {
        nums.sort((a, b) => a.val - b.val);
        const rawUnit = dm[6] ?? dm[4] ?? dm[2] ?? 'mm';
        const unit = rawUnit === '"' ? 'in' : rawUnit;
        dimFallbackThickness = `${nums[0].raw}${unit}`;
      }
    }
    work = stripMatchedSpan(work, dm);
  }

  // 3b. Extract explicit part/pos tag first so numbers like "Pos 101" don't confuse quantity
  for (const re of PART_NAME_PATTERNS) {
    const m = re.exec(work);
    if (m && m[1]) {
      partName = m[1].trim();
      const end = m.index + m[0].length;
      const tail = work.slice(end);
      // Take the segment immediately after the position. Read it before stripping metadata:
      // stripping S355 8mm from "Pos 101 S355 8mm Bukkes" makes Bukkes look like the name.
      const separator = /^\s*(?:[-–—:]\s*)?/.exec(tail)![0];
      const suffix = tail.slice(separator.length);
      const descriptionEnd = /\s+[-–—:/]\s+|[|;,]/.exec(suffix)?.index ?? suffix.length;
      // Recognize metadata before cutting at delimiters, including the comma in 2,5mm.
      const metadataStart = PART_METADATA_PATTERNS
        .reduce((first, pattern) => Math.min(first, pattern.exec(suffix)?.index ?? suffix.length), descriptionEnd);
      const description = suffix.slice(0, metadataStart).trimEnd();
      const useDescription = /^[\p{L}][\p{L}\p{N} ._-]{0,59}$/u.test(description) &&
        !NON_PARTNAME_WORD_RE.test(description) && !PART_PROCESS_RE.test(description);
      if (useDescription) partName += ` ${description}`;
      work = `${work.slice(0, m.index)} ${tail.slice(useDescription ? separator.length + description.length : 0)}`;
      break;
    }
  }

  // 3c. Extract quantity (scan all matches to detect conflicting quantities instead of silently guessing)
  const ambiguities: SplitMetadataAmbiguity[] = [];
  const matchedQuantities: number[] = [];
  for (let pass = 0; pass < 4; pass++) {
    let foundThisPass = false;
    for (const re of QTY_PATTERNS) {
      const m = re.exec(work);
      if (m && m[1]) {
        const q = parseInt(m[1], 10);
        if (Number.isFinite(q) && q >= 1 && q <= 99999) {
          if (!quantityMatched) {
            quantity = q;
            quantityMatched = true;
          }
          if (!matchedQuantities.includes(q)) matchedQuantities.push(q);
          work = stripEmptyBrackets(stripMatchedSpan(work, m));
          foundThisPass = true;
          break;
        }
      }
    }
    if (!foundThisPass) break;
  }
  if (matchedQuantities.length >= 2) {
    ambiguities.push({
      field: 'quantity',
      rawText: rawCombined,
      options: matchedQuantities.map((q) => ({ label: `${q}x`, quantity: q })),
    });
  }

  // 3d. Extract thickness (scan all matches to detect conflicting thicknesses)
  const matchedThicknesses: string[] = [];
  for (let pass = 0; pass < 4; pass++) {
    let foundThisPass = false;
    for (const re of THICKNESS_PATTERNS) {
      const m = re.exec(work);
      if (m && m[1]) {
        const rawNum = m[1].replace(',', '.');
        const unit = m[2] ? m[2] : 'mm';
        const val = `${rawNum}${unit === '"' ? 'in' : unit}`;
        if (!thickness) thickness = val;
        if (!matchedThicknesses.some((t) => t.toLowerCase() === val.toLowerCase())) {
          matchedThicknesses.push(val);
        }
        work = stripEmptyBrackets(stripMatchedSpan(work, m));
        foundThisPass = true;
        break;
      }
    }
    if (!foundThisPass) break;
  }
  if (!thickness && dimFallbackThickness) {
    thickness = dimFallbackThickness;
  }
  if (matchedThicknesses.length >= 2) {
    ambiguities.push({
      field: 'thickness',
      rawText: rawCombined,
      options: matchedThicknesses.map((t) => ({ label: t, thickness: t })),
    });
  }

  // 3e. Extract material (compound patterns first so "Rustfri 1.4301" stays together; scan all to detect conflicts)
  const matchedMaterials: string[] = [];
  for (let pass = 0; pass < 4; pass++) {
    let foundThisPass = false;
    for (const re of MATERIAL_PATTERNS) {
      const m = re.exec(work);
      if (m) {
        const val = (m[1] ?? m[0] ?? '').trim();
        if (val) {
          const cleanedMat = val
            .replace(/\b(?:antal|antall|aantal|qty|quantity|menge|cantidad|quantit[éèe]|quantit[àa]|ilo[śs][ćc]|quantidade|adet|miktar)\s*[:=#：]?\s*\d+.*$/iu, '')
            .replace(/\s+\d+(?:[.,]\d+)?\s*(?:mm|cm|in|")\b/i, '')
            .replace(/[,;:\s]+$/g, '')
            .trim();
          if (cleanedMat) {
            if (!material) material = cleanedMat;
            if (!matchedMaterials.some((x) => x.toLowerCase() === cleanedMat.toLowerCase())) {
              matchedMaterials.push(cleanedMat);
            }
          }
          work = stripEmptyBrackets(stripMatchedSpan(work, m));
          foundThisPass = true;
          break;
        }
      }
    }
    if (!foundThisPass) break;
  }
  if (matchedMaterials.length >= 2) {
    ambiguities.push({
      field: 'material',
      rawText: rawCombined,
      options: matchedMaterials.map((mat) => ({ label: mat, material: mat })),
    });
  }

  // Clean leftover separators and empty brackets
  work = stripEmptyBrackets(work);
  const remainderPieces = work
    .split(/[|;,\n·]+/)
    .map((s) => s.replace(/^[-–—:/\s]+|[-–—:/\s]+$/g, '').trim())
    .filter((s) => s.length > 0 && !HOLE_CALLOUT_RE.test(s));

  // 3e-2. Check for ambiguous bare parenthesized number without unit: e.g. "D-104 (2)" (is "(2)" quantity 2 or part of the name?)
  if (!partName && !quantityMatched && remainderPieces.length > 0) {
    const bareParenRe = /^([\p{L}\p{N}][\p{L}\p{N}._\s-]{0,30}?)\s*[(（]\s*(\d{1,4})\s*[)）]$/u;
    const bpIdx = remainderPieces.findIndex((p) => bareParenRe.test(p));
    if (bpIdx >= 0) {
      const fullPiece = remainderPieces[bpIdx];
      const bpm = bareParenRe.exec(fullPiece)!;
      const baseName = bpm[1].trim();
      const num = parseInt(bpm[2], 10);
      if (baseName && !NON_PARTNAME_WORD_RE.test(baseName) && !PART_PROCESS_RE.test(baseName) && Number.isFinite(num) && num >= 1 && num <= 9999) {
        partName = fullPiece;
        remainderPieces.splice(bpIdx, 1);
        ambiguities.push({
          field: 'quantity',
          rawText: fullPiece,
          options: [
            { label: `${baseName} · ${num}x`, partName: baseName, quantity: num },
            { label: `${fullPiece} · 1x`, partName: fullPiece, quantity: 1 },
          ],
        });
      }
    }
  }

  // 3f. Promote fallback part name if it is a clean identifier (from first line, or first line that had non-metadata content)
  if (!partName && remainderPieces.length > 0) {
    // Find the first label line that actually contributes a non-metadata, non-callout remainder piece
    const first = remainderPieces[0];
    const onFirstLine = firstLineRaw.toLowerCase().includes(first.toLowerCase());
    const firstLineWasMetadataOnly =
      !onFirstLine &&
      (HOLE_CALLOUT_RE.test(firstLineRaw) ||
        PART_METADATA_PATTERNS.some((p) => p.test(firstLineRaw)));
    if (
      (onFirstLine || firstLineWasMetadataOnly) &&
      first.length <= 36 &&
      !NON_PARTNAME_WORD_RE.test(first) &&
      !PART_PROCESS_RE.test(first) &&
      !HOLE_CALLOUT_RE.test(first) &&
      /^[\p{L}\p{N}][\p{L}\p{N}._\s-]*$/u.test(first)
    ) {
      // Standalone bare integer (e.g. "4" with no Pos/Part prefix and no qty unit): ambiguous between qty and name
      if (!quantityMatched && /^\d{1,4}$/.test(first) && parseInt(first, 10) >= 2 && labelLines.length === 1) {
        const num = parseInt(first, 10);
        ambiguities.push({
          field: 'quantity',
          rawText: first,
          options: [
            { label: `${defaultName} · ${num}x`, partName: defaultName, quantity: num },
            { label: `${first} · 1x`, partName: first, quantity: 1 },
          ],
        });
      }
      partName = first;
      remainderPieces.shift();
    }
  }

  return {
    partName: partName || defaultName,
    material,
    thickness,
    quantity,
    quantityMatched,
    remainder: [...remainderPieces, ...noteLines].join(' | '),
    rawCombined,
    warnings: [],
    ...(ambiguities.length > 0 ? { ambiguities } : {}),
  };
}

// ============================================================================
// Template Rendering & Filename Formatting
// ============================================================================

export interface TemplateContext {
  part: string;
  index: number;
  material: string;
  thickness: string;
  qty: number;
  raw: string;
  remainder: string;
  source: string;
  width: number;
  height: number;
  free?: string;
}

export function renderSplitTemplate(template: string, ctx: TemplateContext): string {
  const tokenMap: Record<string, string> = {
    part: ctx.part,
    index: String(ctx.index),
    index02: String(ctx.index).padStart(2, '0'),
    index03: String(ctx.index).padStart(3, '0'),
    material: ctx.material,
    thickness: ctx.thickness,
    qty: String(ctx.qty),
    raw: ctx.raw,
    remainder: ctx.remainder,
    source: ctx.source,
    width: String(Number(ctx.width.toFixed(1))),
    height: String(Number(ctx.height.toFixed(1))),
    free: ctx.free ?? '',
  };

  return template.replace(/\{([a-z0-9_]+)\}/gi, (_, key: string) => {
    const lower = key.toLowerCase();
    return Object.prototype.hasOwnProperty.call(tokenMap, lower) ? tokenMap[lower] : '';
  });
}

const MAX_FILENAME_STEM_LEN = 120;

/** Render a safe, clean filename stem from a template, collapsing empty segments and guarding Windows device names. */
export function renderSplitFileNameStem(template: string, ctx: TemplateContext): string {
  const raw = renderSplitTemplate(template || '{part}', ctx);
  const collapsed = raw
    .replace(/\r?\n/g, '_')
    .replace(/\s+/g, '_')
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
    .replace(/([_-])\1+/g, '$1')
    .replace(/^[_.-]+|[_.-]+$/g, '')
    .slice(0, MAX_FILENAME_STEM_LEN)
    .replace(/[_.-]+$/g, '');
  let safe = sanitizeDrawingBaseName(collapsed, `Part_${String(ctx.index).padStart(2, '0')}`);
  if (WINDOWS_RESERVED_NAME_RE.test(safe)) {
    safe = `_${safe}`;
  }
  return safe;
}

// ============================================================================
// Core Part Detection & Text Association Engine
// ============================================================================

interface DisjointSet {
  parent: number[];
  find(x: number): number;
  union(a: number, b: number): void;
}

function createDisjointSet(n: number): DisjointSet {
  const parent = new Array<number>(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x: number): number => {
    let cur = x;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]];
      cur = parent[cur];
    }
    return cur;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  return { parent, find, union };
}

function makeTextItemFromEntity(
  ent: CadEntity,
  doc: CadDocument,
  idOverride?: string,
  sourceInsertId?: string | null,
): DetectedTextItem | null {
  if (ent.type === 'text' || ent.type === 'mtext') {
    const rawText = ent.text ?? '';
    const cleanText = cleanCadAnnotationText(rawText);
    if (!cleanText) return null;
    const bb = entityBBox(ent, doc);
    const safeBb = isBBoxValid(bb)
      ? bb
      : { minX: ent.position.x, minY: ent.position.y, maxX: ent.position.x, maxY: ent.position.y };
    return {
      id: idOverride ?? ent.id,
      sourceEntityId: ent.id,
      sourceInsertId: sourceInsertId ?? null,
      kind: ent.type,
      layer: ent.layer,
      rawText,
      cleanText,
      bbox: safeBb,
      lineHeight: ent.height,
      anchor: bboxCenter(safeBb),
      origin: ent.position,
      entity: sourceInsertId ? ent : undefined,
      assignedPartId: null,
      distanceToPart: null,
      matchReason: 'unassigned',
    };
  }
  if (ent.type === 'leader') {
    const rawText = ent.text ?? '';
    const cleanText = cleanCadAnnotationText(rawText);
    if (!cleanText) return null;
    const bb = entityBBox(ent, doc);
    const tip = ent.points[0] ?? { x: 0, y: 0 };
    const safeBb = isBBoxValid(bb) ? bb : { minX: tip.x, minY: tip.y, maxX: tip.x, maxY: tip.y };
    return {
      id: idOverride ?? ent.id,
      sourceEntityId: ent.id,
      sourceInsertId: sourceInsertId ?? null,
      kind: 'leader',
      layer: ent.layer,
      rawText,
      cleanText,
      bbox: safeBb,
      lineHeight: ent.textHeight,
      anchor: tip,
      origin: tip,
      entity: sourceInsertId ? ent : undefined,
      assignedPartId: null,
      distanceToPart: null,
      matchReason: 'unassigned',
    };
  }
  return null;
}

function collectCandidateTexts(
  doc: CadDocument,
  scopeIds: Set<string> | null,
  excludedSet: Set<string>,
  profile: SplitCustomerProfile,
  explodedBlockTexts: readonly DetectedTextItem[],
): DetectedTextItem[] {
  const out: DetectedTextItem[] = [];
  const restrictToScope = Boolean(scopeIds && profile.onlySelectedTexts);

  for (const ent of doc.entities) {
    if (restrictToScope && scopeIds && !scopeIds.has(ent.id)) continue;
    if (!isEntityVisible(ent, doc)) continue;
    if (excludedSet.has(ent.layer.toUpperCase())) continue;

    if (ent.type === 'text' || ent.type === 'mtext' || ent.type === 'leader') {
      const item = makeTextItemFromEntity(ent, doc);
      if (item) out.push(item);
    } else if (ent.type === 'dimension' && profile.includeDimensionsAsText) {
      const rawText = ent.textOverride ?? '';
      const cleanText = cleanCadAnnotationText(rawText);
      if (!cleanText) continue;
      const bb = entityBBox(ent, doc);
      if (!isBBoxValid(bb)) continue;
      out.push({
        id: ent.id,
        sourceEntityId: ent.id,
        kind: 'dimension',
        layer: ent.layer,
        rawText,
        cleanText,
        bbox: bb,
        anchor: bboxCenter(bb),
        assignedPartId: null,
        distanceToPart: null,
        matchReason: 'unassigned',
      });
    } else if (ent.type === 'insert' && profile.includeBlockAttributes) {
      if (scopeIds && !scopeIds.has(ent.id)) continue;
      // Collect attributes from this INSERT, non-overridden attDefs defaults, and nested INSERTs (once, zero duplication!)
      const collectedAttrs: Array<[string, string]> = [];
      const visitInsertAttrs = (ins: typeof ent, visitedBlocks: Set<string>) => {
        if (ins.attributes) {
          for (const [k, v] of Object.entries(ins.attributes)) {
            // The field name, also for a repeated tag (its key is not a name).
            const tag = Object.prototype.hasOwnProperty.call(ins.attributeTags ?? {}, k) ? ins.attributeTags![k] : attributeKeyTag(k);
            if (typeof v === 'string' && v.trim().length > 0) {
              collectedAttrs.push([tag, v.trim()]);
            }
          }
        }
        const bDef = doc.blocks[ins.blockName];
        if (!bDef || visitedBlocks.has(ins.blockName)) return;
        const nextVisited = new Set(visitedBlocks);
        nextVisited.add(ins.blockName);
        if (bDef.attDefs) {
          // The default of each field the copy holds no value for, by key: the n-th field with a repeated tag has its own.
          for (const { key, def: ad } of attributeDefKeys(bDef.attDefs)) {
            if (ad.invisible) continue;
            if (ins.attributes && Object.prototype.hasOwnProperty.call(ins.attributes, key)) continue;
            if (ad.layer && excludedSet.has(ad.layer.toUpperCase())) continue;
            if (typeof ad.defaultValue === 'string' && ad.defaultValue.trim().length > 0) {
              collectedAttrs.push([ad.tag, ad.defaultValue.trim()]);
            }
          }
        }
        for (const child of bDef.entities) {
          if (child.type === 'insert' && isEntityVisible(child, doc) && !excludedSet.has(child.layer.toUpperCase())) {
            visitInsertAttrs(child, nextVisited);
          }
        }
      };
      visitInsertAttrs(ent, new Set());
      if (collectedAttrs.length > 0) {
        const combined = collectedAttrs.map(([k, v]) => `${k}: ${v}`).join('\n');
        const bb = entityBBox(ent, doc);
        const safeBb = isBBoxValid(bb)
          ? bb
          : { minX: ent.position.x, minY: ent.position.y, maxX: ent.position.x, maxY: ent.position.y };
        out.push({
          id: `${ent.id}::attrib`,
          sourceEntityId: ent.id,
          sourceInsertId: ent.id,
          kind: 'attrib',
          layer: ent.layer,
          rawText: combined,
          cleanText: cleanCadAnnotationText(combined),
          bbox: safeBb,
          anchor: bboxCenter(safeBb),
          assignedPartId: null,
          distanceToPart: null,
          matchReason: 'attrib',
        });
      }
    }
  }

  for (const bt of explodedBlockTexts) {
    if (!excludedSet.has(bt.layer.toUpperCase())) {
      out.push(bt);
    }
  }

  return out;
}

interface WorkingPartCluster {
  stockName?: string;
  id: string;
  entityIds: string[];
  entities: CadEntity[];
  /** Original INSERT IDs contributing entities to this cluster (for O(1) ATTRIB ownership). */
  sourceInsertIds: Set<string>;
  bbox: BBox;
  area: number;
  holeCount: number;
  outerPolygon?: Point2D[];
  isFrameContour?: boolean;
  contourKey?: string;
  contourShape?: string;
  restoredContourKey?: string;
  /** Hole polygons strictly inside outerPolygon (used so text inside a cutout is NOT treated as inside the outer part). */
  holePolygons?: Point2D[][];
  mergedFromIds?: string[];
  /** Gaps keeping drawn lines of this cluster from closing an outline (see `findOpenOutlines`). */
  outlineGaps?: OutlineGap[];
  /** Clusters inside the outline those gaps would close. */
  enclosedClusterIds?: string[];
  /** Every open outline of the cluster lies inside its own closed outer contour. */
  outlinesInsideOwnOutline?: boolean;
}

/**
 * Whether merging makes `inner` a hole of `outer`: `inner` is a closed contour (open geometry such as a bend or etch
 * line is never a hole) lying wholly inside or on `outer`'s outline and outside its holes, checked along every edge
 * (so a contour passing out through a concave notch does not count). Without an outline polygon on `outer` (open or
 * proximity geometry) its bounding box decides.
 */
function clusterEnclosesCluster(outer: WorkingPartCluster, inner: WorkingPartCluster): boolean {
  const ring = inner.outerPolygon;
  if (!ring || ring.length < 3) return false;
  if (!bboxContainsBBox(outer.bbox, inner.bbox)) return false;
  const ob = outer.bbox;
  const ib = inner.bbox;
  if ((ib.maxX - ib.minX) * (ib.maxY - ib.minY) >= (ob.maxX - ob.minX) * (ob.maxY - ob.minY)) return false;
  const outline = outer.outerPolygon;
  if (!outline) return true;
  const holes = outer.holePolygons ?? [];
  return ring.every((p1, index) => edgeStaysInside(p1, ring[(index + 1) % ring.length], outline, holes));
}

/**
 * Whether the segment p1–p2 stays inside or on `outline` and out of every hole: the segment is cut at every point
 * where it meets a boundary (crossings, boundary vertices, collinear overlaps), and each piece in between is
 * classified by its midpoint, so a segment passing out through a notch is caught wherever the boundary has vertices.
 */
function edgeStaysInside(p1: Point2D, p2: Point2D, outline: readonly Point2D[], holes: readonly Point2D[][]): boolean {
  const rx = p2.x - p1.x;
  const ry = p2.y - p1.y;
  const rr = rx * rx + ry * ry;
  const ts = [0, 1];
  if (rr > 0) {
    const eps = 1e-9;
    const minX = Math.min(p1.x, p2.x), maxX = Math.max(p1.x, p2.x);
    const minY = Math.min(p1.y, p2.y), maxY = Math.max(p1.y, p2.y);
    for (const boundary of [outline, ...holes]) {
      for (let j = 0; j < boundary.length; j++) {
        const q1 = boundary[j];
        const q2 = boundary[(j + 1) % boundary.length];
        if (Math.max(q1.x, q2.x) < minX || Math.min(q1.x, q2.x) > maxX ||
          Math.max(q1.y, q2.y) < minY || Math.min(q1.y, q2.y) > maxY) continue;
        const sx = q2.x - q1.x;
        const sy = q2.y - q1.y;
        const wx = q1.x - p1.x;
        const wy = q1.y - p1.y;
        const denom = rx * sy - ry * sx;
        const scale = Math.sqrt(rr * (sx * sx + sy * sy));
        if (Math.abs(denom) <= eps * scale) {
          // Parallel: collinear overlaps add the boundary edge's end points as cuts.
          if (Math.abs(wx * ry - wy * rx) > eps * rr) continue;
          for (const q of [q1, q2]) {
            const t = ((q.x - p1.x) * rx + (q.y - p1.y) * ry) / rr;
            if (t > 0 && t < 1) ts.push(t);
          }
          continue;
        }
        const t = (wx * sy - wy * sx) / denom;
        const u = (wx * ry - wy * rx) / denom;
        if (t > 0 && t < 1 && u >= -eps && u <= 1 + eps) ts.push(t);
      }
    }
  }
  ts.sort((a, b) => a - b);
  for (let k = 1; k < ts.length; k++) {
    if (ts[k] - ts[k - 1] <= 1e-12) continue;
    const t = (ts[k] + ts[k - 1]) / 2;
    const m = { x: p1.x + rx * t, y: p1.y + ry * t };
    if (!pointInsideOrOnPolygon(m, outline) || holes.some((hole) => pointInPolygon(m, hole))) return false;
  }
  return pointInsideOrOnPolygon(p1, outline) && !holes.some((hole) => pointInPolygon(p1, hole));
}

/** O(N log N) sweep-and-prune proximity clustering along X with Y overlap check. */
function buildProximityClusters(
  doc: CadDocument,
  entities: readonly CadEntity[],
  gap: number,
  idPrefix: string,
  insertOriginByEntityId?: ReadonlyMap<string, string>,
): WorkingPartCluster[] {
  if (entities.length === 0) return [];
  const validEntries: Array<{ idx: number; ent: CadEntity; bb: BBox }> = [];
  for (let i = 0; i < entities.length; i++) {
    const bb = entityBBox(entities[i], doc);
    if (isBBoxValid(bb)) validEntries.push({ idx: validEntries.length, ent: entities[i], bb });
  }
  const n = validEntries.length;
  if (n === 0) return [];

  // Sort by minX for sweep-and-prune
  const order = validEntries.map((_, i) => i).sort((a, b) => validEntries[a].bb.minX - validEntries[b].bb.minX);
  const dsu = createDisjointSet(n);

  for (let oi = 0; oi < n; oi++) {
    const i = order[oi];
    const bi = validEntries[i].bb;
    const maxReachX = bi.maxX + gap;
    for (let oj = oi + 1; oj < n; oj++) {
      const j = order[oj];
      const bj = validEntries[j].bb;
      if (bj.minX > maxReachX) break; // All subsequent bboxes start even further right!
      if (!(bi.maxY + gap < bj.minY || bj.maxY + gap < bi.minY)) {
        dsu.union(i, j);
      }
    }
  }

  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const root = dsu.find(i);
    const list = groups.get(root);
    if (list) list.push(i);
    else groups.set(root, [i]);
  }

  const clusters: WorkingPartCluster[] = [];
  for (const [, idxs] of groups.entries()) {
    const bb = emptyBBox();
    const ents: CadEntity[] = [];
    const ids: string[] = [];
    const insertIds = new Set<string>();
    for (const idx of idxs) {
      const ent = validEntries[idx].ent;
      ents.push(ent);
      ids.push(ent.id);
      const srcIns = insertOriginByEntityId?.get(ent.id);
      if (srcIns) insertIds.add(srcIns);
      mergeBBox(bb, validEntries[idx].bb);
    }
    if (!isBBoxValid(bb)) continue;
    const sz = bboxSize(bb);
    clusters.push({
      id: `${idPrefix}-${ids[0]}`,
      entityIds: ids,
      entities: ents,
      sourceInsertIds: insertIds,
      bbox: bb,
      area: Math.max(0, sz.width * sz.height),
      holeCount: 0,
    });
  }
  return clusters;
}

/**
 * Helper to remap manual text assignments & user part edits when parts are merged
 * so manual links never detach upon merging.
 */
export function remapOverridesAfterMerge(
  overrides: SplitManualOverrides,
  memberIds: readonly string[],
  newMergedId: string,
): SplitManualOverrides {
  const memberSet = new Set(memberIds);
  const nextTextAssignments: Record<string, string | null> = {};
  for (const [tid, pid] of Object.entries(overrides.textAssignments ?? {})) {
    nextTextAssignments[tid] = pid && memberSet.has(pid) ? newMergedId : pid;
  }
  return {
    ...overrides,
    textAssignments: nextTextAssignments,
  };
}

/** A detected part as its id, the drawing entities it holds and its extent (for following parts across a re-detection). */
export interface SplitPartEntities {
  id: string;
  entityIds: readonly string[];
  /** The part's bounding box: of the pieces a plate comes apart into, the outline's box holds the others. */
  bbox?: BBox;
}

/**
 * After the drawing changed under Split Parts (closing lines drawn across outline gaps, or taken out again), parts get
 * new ids: an open plate becomes a closed contour and its holes join it, or comes apart into outline and holes again.
 * Moves the user's merges, text assignments and part edits to the parts now holding the same entities. `before` /
 * `after` are the unmerged parts.
 * - A part that comes apart into an outline and the pieces inside it follows the outline (the piece whose box holds
 *   the others), never a hole drawn with more lines; otherwise it follows the piece holding most of its entities. Only
 *   pieces made mostly of this part's entities count as its outline: a neighbour that lent a stray line to a plate
 *   (even one lying in the plate's notch) stays with its own piece.
 * - Where several parts become one, only the edits of the part spanning the most (the plate, not a hole in it) carry
 *   over, and replace older ones kept for that id (the newest edits win). The others keep theirs, for when the parts
 *   come apart again: a hole switched off never switches the plate off.
 * - Merges that come to share a part are joined into one merge.
 */
export function remapSplitStateToRedetectedParts(
  before: readonly SplitPartEntities[],
  after: readonly SplitPartEntities[],
  overrides: SplitManualOverrides,
  partEdits: Readonly<Record<string, SplitPartUserEdit>>,
): { overrides: SplitManualOverrides; partEdits: Record<string, SplitPartUserEdit>; partIdMap: Map<string, string> } {
  /** Box area first, entity count on a tie. */
  type Size = [number, number];
  const larger = (a: Size, b: Size) => a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);
  const areaOf = (b: BBox | undefined) => (b ? (b.maxX - b.minX) * (b.maxY - b.minY) : 0);
  const holds = (outer: BBox | undefined, inner: BBox | undefined) => {
    if (!outer || !inner) return false;
    const eps = 1e-9 * Math.max(1, outer.maxX - outer.minX, outer.maxY - outer.minY);
    return outer.minX <= inner.minX + eps && outer.minY <= inner.minY + eps && outer.maxX >= inner.maxX - eps && outer.maxY >= inner.maxY - eps;
  };
  const afterByEntity = new Map<string, string>();
  const afterBox = new Map<string, BBox | undefined>();
  const afterCount = new Map<string, number>();
  for (const part of after) {
    afterBox.set(part.id, part.bbox);
    afterCount.set(part.id, part.entityIds.length);
    for (const id of part.entityIds) afterByEntity.set(id, part.id);
  }
  const partIdMap = new Map<string, string>();
  const size = new Map<string, Size>();
  for (const part of before) {
    const votes = new Map<string, number>();
    for (const id of part.entityIds) {
      const target = afterByEntity.get(id);
      if (target) votes.set(target, (votes.get(target) ?? 0) + 1);
    }
    const targets = [...votes.keys()];
    // Pieces made mostly of this part's entities; one of them whose box holds the other such pieces is its outline (a
    // neighbour's piece that took a few of its lines neither counts as nor blocks the outline)
    const own = (t: string) => votes.get(t)! * 2 > (afterCount.get(t) ?? 0);
    const outer = targets.filter((t) => own(t) && targets.every((o) => o === t || !own(o) || holds(afterBox.get(t), afterBox.get(o))));
    let best: string | undefined;
    for (const target of outer.length > 0 ? outer : targets) {
      const mine: Size = outer.length > 0 ? [areaOf(afterBox.get(target)), votes.get(target)!] : [votes.get(target)!, areaOf(afterBox.get(target))];
      const theirs: Size | null = best === undefined ? null
        : outer.length > 0 ? [areaOf(afterBox.get(best)), votes.get(best)!] : [votes.get(best)!, areaOf(afterBox.get(best))];
      if (!theirs || larger(mine, theirs)) best = target;
    }
    if (best) {
      partIdMap.set(part.id, best);
      size.set(part.id, [areaOf(part.bbox), part.entityIds.length]);
    }
  }

  // Merges: move the members, then join merges that now share a part (a part is merged at most once)
  const root = new Map<string, string>();
  const find = (id: string): string => {
    let r = id;
    while (root.get(r) !== r) r = root.get(r)!;
    root.set(id, r);
    return r;
  };
  const moved = (overrides.mergedGroups ?? []).map((group) => ({
    oldId: `merged-${group.join('+')}`,
    group,
    members: [...new Set(group.map((id) => partIdMap.get(id) ?? id))],
  }));
  const seen: string[] = [];
  for (const { members } of moved) {
    for (const id of members) {
      if (root.has(id)) continue;
      root.set(id, id);
      seen.push(id);
    }
    for (let i = 1; i < members.length; i++) root.set(find(members[i]), find(members[0]));
  }
  const joined = new Map<string, string[]>();
  for (const id of seen) {
    const list = joined.get(find(id));
    if (list) list.push(id);
    else joined.set(find(id), [id]);
  }
  const mergedGroups = [...joined.values()].filter((members) => members.length >= 2);
  // A part that changed (closed into a plate, or come apart) and now lies in a merge maps to that merged part
  const finalMergeOf = new Map<string, string>();
  for (const group of mergedGroups) for (const id of group) finalMergeOf.set(id, `merged-${group.join('+')}`);
  for (const [oldId, newId] of partIdMap) {
    const merged = newId !== oldId ? finalMergeOf.get(newId) : undefined;
    if (merged) partIdMap.set(oldId, merged);
  }
  // `members` are the raw re-detected ids (taken before the rewrite above): an old merge goes to the joined merge
  // holding them, else to its single part
  for (const { oldId, group, members } of moved) {
    if (members.length === 0) continue;
    const all = joined.get(find(members[0]))!;
    partIdMap.set(oldId, all.length >= 2 ? `merged-${all.join('+')}` : all[0]);
    size.set(oldId, group.reduce<Size>((sum, id) => {
      const s = size.get(id) ?? [0, 0];
      return [sum[0] + s[0], sum[1] + s[1]];
    }, [0, 0]));
  }

  const textAssignments: Record<string, string | null> = {};
  for (const [textId, partId] of Object.entries(overrides.textAssignments ?? {})) {
    textAssignments[textId] = partId === null ? null : (partIdMap.get(partId) ?? partId);
  }
  // Per new part, the edits of the largest part that became it
  const heir = new Map<string, string>();
  for (const [oldId, newId] of partIdMap) {
    if (newId === oldId) continue;
    const prior = heir.get(newId);
    if (!prior || larger(size.get(oldId) ?? [0, 0], size.get(prior) ?? [0, 0])) heir.set(newId, oldId);
  }
  const nextEdits: Record<string, SplitPartUserEdit> = { ...partEdits };
  for (const [newId, oldId] of heir) {
    const edit = partEdits[oldId];
    if (!edit) continue;
    delete nextEdits[oldId];
    nextEdits[newId] = edit;
  }
  return {
    overrides: {
      ...overrides,
      mergedGroups: overrides.mergedGroups ? mergedGroups : undefined,
      textAssignments: overrides.textAssignments ? textAssignments : undefined,
    },
    partEdits: nextEdits,
    partIdMap,
  };
}

/**
 * The Split Parts state a "Close gaps" can be undone back to: the user's merges, text assignments and settings
 * (`overrides`), their per-part edits (names, quantities, parts switched off), and the profile's detection and
 * text-reading settings (`splitAnalysisSettingsOf`: they make the part ids the rest is keyed by; export settings such as
 * file name templates are not part of it).
 */
export interface SplitGapDialogState {
  overrides: SplitManualOverrides;
  partEdits: Readonly<Record<string, SplitPartUserEdit>>;
  analysisSettings?: Partial<SplitCustomerProfile>;
}

/** One "Close gaps": the closing lines it drew, the state just before it, and the state it left (null until re-detected). */
export interface SplitGapCloseStep {
  lineIds: readonly string[];
  before: SplitGapDialogState;
  after: SplitGapDialogState | null;
}

/** A value with `undefined`, empty arrays and empty objects left out, keys sorted (for comparing states). */
function canonicalState(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  if (Array.isArray(value)) return `[${value.map(canonicalState).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).filter((key) => {
    const v = record[key];
    if (v === undefined) return false;
    if (Array.isArray(v)) return v.length > 0;
    return !(v !== null && typeof v === 'object' && Object.keys(v).length === 0);
  });
  return `{${keys.sort().map((key) => `${JSON.stringify(key)}:${canonicalState(record[key])}`).join(',')}}`;
}

/** The same merges, text assignments, settings, part edits and detection settings (empty and missing count as the same). */
export function sameSplitGapDialogState(a: SplitGapDialogState, b: SplitGapDialogState): boolean {
  return canonicalState(a.overrides) === canonicalState(b.overrides) && canonicalState(a.partEdits) === canonicalState(b.partEdits) &&
    canonicalState(a.analysisSettings ?? null) === canonicalState(b.analysisSettings ?? null);
}

/**
 * Undo of the last "Close gaps": takes out its closing lines and puts back exactly the state from just before it,
 * detection settings included (the drawing and the detection are then as they were, so every part id in that state
 * exists again; nothing is guessed back from the closed plate). Like any step-by-step Undo it also reverts what was changed after that Close; `revertsLaterChanges` says so
 * up front, so the dialog can tell the user before they click.
 */
export function splitGapUndoOf(
  steps: readonly SplitGapCloseStep[],
  current: SplitGapDialogState,
): { lineIds: readonly string[]; restore: SplitGapDialogState; revertsLaterChanges: boolean } | null {
  const step = steps[steps.length - 1];
  if (!step) return null;
  return {
    lineIds: step.lineIds,
    restore: step.before,
    // A step whose re-detection never came in cannot tell what changed since: it says Undo may revert changes
    revertsLaterChanges: step.after === null || !sameSplitGapDialogState(step.after, current),
  };
}

/**
 * Whether detection has run on the drawing with these closing lines in it: a line lies in a part, or in a frame (a
 * closed outline can be an enclosing frame that is ignored, so its lines are in no part).
 */
export function splitGapLinesDetected(
  analysis: { parts: readonly { entityIds: readonly string[] }[]; frames: readonly { entityIds: readonly string[] }[] },
  lineIds: ReadonlySet<string>,
): boolean {
  return [...analysis.parts, ...analysis.frames].some((item) => item.entityIds.some((id) => lineIds.has(id)));
}

/**
 * After an Undo of "Close gaps" put back `restored`: where each part id from before the Undo is now (for the selection,
 * the open card and the parts to show). A merge at the Undo click comes apart into its members, each member follows its
 * entities to the re-opened parts, and a part that lies in a restored merge maps to that merge. `before` / `after` are
 * the unmerged parts.
 */
export function splitGapUndoPartIds(
  before: readonly SplitPartEntities[],
  after: readonly SplitPartEntities[],
  overridesAtUndo: SplitManualOverrides,
  restored: SplitManualOverrides,
): (id: string) => string[] {
  const { partIdMap } = remapSplitStateToRedetectedParts(before, after, {}, {});
  const groupsAtUndo = new Map<string, readonly string[]>((overridesAtUndo.mergedGroups ?? []).map((group) => [`merged-${group.join('+')}`, group]));
  const restoredMergeOf = new Map<string, string>();
  for (const group of restored.mergedGroups ?? []) for (const id of group) restoredMergeOf.set(id, `merged-${group.join('+')}`);
  return (id) => [...new Set((groupsAtUndo.get(id) ?? [id]).map((member) => {
    const reopened = partIdMap.get(member) ?? member;
    return restoredMergeOf.get(reopened) ?? reopened;
  }))];
}

/**
 * Analyze a CadDocument and detect individual parts, enclosing sheet frames,
 * and associated material/quantity/label text entities according to the customer profile.
 */
export function analyzeSplitParts(
  sourceDoc: CadDocument,
  profile: SplitCustomerProfile,
  options?: {
    entityIds?: readonly string[];
    overrides?: SplitManualOverrides;
  },
): SplitAnalysisResult {
  // A PDF underlay or a picture is never a part (underlag-i-dxf-01, billede-i-dxf-01), also inside an XREF or block.
  // Exclude illustrations before proximity clustering. Filtering only closed contours
  // would still let nearby view strokes change the part's bounds and DXF.
  const doc = withoutSurfaceMarks(withoutIsoIllustrations(withoutImages(withoutPdfUnderlays(sourceDoc))));
  const scopeIds = options?.entityIds && options.entityIds.length > 0 ? new Set(options.entityIds) : null;
  const overrides = options?.overrides ?? {};
  // A user merge says "these parts are one" — it must not re-decide which labels belong to which part. Texts keep
  // the part they had before the merge (a member's texts move to the merged part, every other part keeps its own),
  // so the larger merged outline or the changed auto search distance can never pull a neighbour's label (or one
  // line of its stacked label) away. Manual text assignments still win.
  const textsBeforeMerge =
    overrides.mergedGroups && overrides.mergedGroups.length > 0
      ? new Map(
          analyzeSplitParts(doc, profile, { ...options, overrides: { ...overrides, mergedGroups: undefined } }).texts.map(
            (t) => [t.id, { partId: t.assignedPartId, matchReason: t.matchReason }] as const,
          ),
        )
      : null;
  const mergedIdByMemberId = new Map<string, string>();
  const excludedSet = new Set(profile.excludedLayers.map((l) => l.trim().toUpperCase()));
  excludedSet.add(CUT_LIST_LAYER); // A reopened DXF stores the table as ordinary lines and text.
  const effectiveGap =
    profile.proximityGap > 0 ? profile.proximityGap : getDefaultProximityGapForUnits(doc.settings.units);

  // Layer stats across scoped entities
  const layerMap = new Map<string, { entityCount: number; textCount: number }>();
  for (const l of doc.layers) {
    layerMap.set(l.name, { entityCount: 0, textCount: 0 });
  }
  for (const ent of doc.entities) {
    if (scopeIds && !scopeIds.has(ent.id)) continue;
    const entry = layerMap.get(ent.layer) ?? { entityCount: 0, textCount: 0 };
    if (TEXT_ENTITY_TYPES.has(ent.type)) entry.textCount += 1;
    else entry.entityCount += 1;
    layerMap.set(ent.layer, entry);
  }
  const layerStats: SplitLayerStat[] = Array.from(layerMap.entries())
    .filter(([, s]) => s.entityCount > 0 || s.textCount > 0)
    .map(([name, s]) => ({
      name,
      entityCount: s.entityCount,
      textCount: s.textCount,
      excluded: excludedSet.has(name.toUpperCase()),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  // Pre-explode INSERT blocks ONCE up-front when resolveBlocks is active (not in by-block mode)
  // so every internal contour, hole, bend line, AND internal text gets exact 1:1 identity!
  const shouldPreExplodeBlocks =
    profile.resolveBlocks && profile.detectionMode !== 'by-block';

  const geoEntities: CadEntity[] = [];
  const bendGeoEntityIds = new Set<string>();
  const explodedBlockTexts: DetectedTextItem[] = [];
  const insertOriginByEntityId = new Map<string, string>();
  const workingEntById = new Map<string, CadEntity>();
  const frames: DetectedFrameCandidate[] = [];
  const ignoredTitleBlockBBoxes: BBox[] = [];
  const filteredBuckets = new Map<SplitFilteredCategory, { count: number; layers: Set<string> }>();
  const noteFiltered = (cat: SplitFilteredCategory, layer: string, count = 1) => {
    if (count <= 0) return;
    let b = filteredBuckets.get(cat);
    if (!b) filteredBuckets.set(cat, (b = { count: 0, layers: new Set() }));
    b.count += count;
    if (layer) b.layers.add(layer);
  };

  // Shallow document with block attDefs stripped AND hidden/excluded block children marked `visible: false` IN PLACE
  // (preserving array indices so dynamic block `visibilityStates` indices NEVER shift or select the wrong variant!).
  const filteredBlocksForExplode: CadDocument['blocks'] = {};
  for (const [bKey, bDef] of Object.entries(doc.blocks)) {
    const maskedEnts = bDef.entities.map((child) =>
      isEntityVisible(child, doc) && !excludedSet.has(child.layer.toUpperCase())
        ? child
        : { ...child, visible: false },
    );
    filteredBlocksForExplode[bKey] = {
      ...bDef,
      attDefs: [],
      suppressAttributes: true,
      entities: maskedEnts,
    };
  }
  const explodeDoc: CadDocument =
    Object.keys(doc.blocks).length > 0 ? { ...doc, blocks: filteredBlocksForExplode } : doc;

  const pushWorkingGeo = (ent: CadEntity, originInsertId?: string) => {
    // Reuse Laser Clean's layer/linetype classification so loose dimension lines, construction/centre/hatch/hidden
    // layers never become phantom parts, and bend lines never split closed contours in two (opdel-emner-ramme-03).
    const laserCat = classifyEntityForSplit(ent, doc);
    if (
      laserCat === 'dimension' ||
      laserCat === 'construction' ||
      laserCat === 'centerline' ||
      laserCat === 'hatch' ||
      laserCat === 'hidden'
    ) {
      noteFiltered(laserCat, ent.layer);
      return;
    }
    if (laserCat === 'bend') {
      bendGeoEntityIds.add(ent.id);
    }
    geoEntities.push(ent);
    workingEntById.set(ent.id, ent);
    if (originInsertId) insertOriginByEntityId.set(ent.id, originInsertId);
  };

  // In selection-scoped mode, collect unselected neighbour geometry so adjacent unselected labels
  // belonging to neighbouring parts (or enclosing plates!) are NEVER stolen or deleted by the scoped selection,
  // while open-LINE sheet borders chain cleanly into enclosing loops just like closed polylines!
  const outOfScopeGeoEntities: CadEntity[] = [];

  for (const ent of doc.entities) {
    if (!isEntityVisible(ent, doc)) continue;
    if (excludedSet.has(ent.layer.toUpperCase())) continue;

    if (scopeIds && !scopeIds.has(ent.id)) {
      if (!NON_GEO_TYPES.has(ent.type) && !TEXT_ENTITY_TYPES.has(ent.type) && !isFrameOrTitleLayer(ent.layer)) {
        outOfScopeGeoEntities.push(ent);
      }
      continue;
    }

    // Unmistakable title-block INSERT (TEGNINGSHOVED, TITLEBLOCK, SCHRIFTFELD, …) — same check as Laser Clean.
    if (ent.type === 'insert' && profile.ignoreEnclosingFrames && isStrongTitleBlockName(ent.blockName)) {
      const blkBb = entityBBox(ent, doc);
      const frameId = `frame-blk-${ent.id}`;
      const ignored = overrides.frameIgnoreOverrides?.[frameId] ?? true;
      if (isBBoxValid(blkBb)) {
        frames.push({
          id: frameId,
          entityIds: [ent.id],
          bbox: blkBb,
          enclosedPartCount: 0,
          ignored,
          reasonCode: 'title-block',
          reason: `Title block (${ent.blockName})`,
        });
      }
      if (ignored) {
        noteFiltered('titleblock', ent.layer);
        if (isBBoxValid(blkBb)) ignoredTitleBlockBBoxes.push(blkBb);
        continue;
      }
    }

    if (ent.type === 'insert' && shouldPreExplodeBlocks) {
      const exploded = explodeEntity(ent, explodeDoc);
      if (exploded !== null) {
        let childIdx = 0;
        for (const child of exploded) {
          childIdx++;
          const syntheticId = `${ent.id}::blk::${childIdx}`;
          const childWithId: CadEntity = { ...child, id: syntheticId };
          if (!isEntityVisible(childWithId, doc)) continue;
          if (excludedSet.has(childWithId.layer.toUpperCase())) continue;
          if (TEXT_ENTITY_TYPES.has(childWithId.type)) {
            const txtItem = makeTextItemFromEntity(childWithId, doc, syntheticId, ent.id);
            if (txtItem) explodedBlockTexts.push(txtItem);
          } else if (childWithId.type === 'dimension' && !profile.keepDimensions) {
            noteFiltered('dimension', childWithId.layer);
          } else if (childWithId.type === 'xline' || childWithId.type === 'ray') {
            noteFiltered('construction', childWithId.layer);
          } else if (childWithId.type === 'hatch' || childWithId.type === 'gradient') {
            noteFiltered('hatch', childWithId.layer);
          } else if (!NON_GEO_TYPES.has(childWithId.type)) {
            pushWorkingGeo(childWithId, ent.id);
          }
        }
        continue;
      }
    }

    if (ent.type === 'insert' && profile.detectionMode === 'by-block') {
      // Collect visible real internal text inside block definition for metadata extraction in by-block mode
      const exploded = explodeEntity(ent, explodeDoc);
      if (exploded) {
        let childIdx = 0;
        for (const child of exploded) {
          childIdx++;
          if (!isEntityVisible(child, doc)) continue;
          if (TEXT_ENTITY_TYPES.has(child.type) && !excludedSet.has(child.layer.toUpperCase())) {
            const syntheticId = `${ent.id}::blktxt::${childIdx}`;
            const txtItem = makeTextItemFromEntity({ ...child, id: syntheticId }, doc, syntheticId, ent.id);
            if (txtItem) explodedBlockTexts.push(txtItem);
          }
        }
      }
    }

    if (ent.type === 'dimension' && !profile.keepDimensions) {
      noteFiltered('dimension', ent.layer);
    } else if (ent.type === 'xline' || ent.type === 'ray') {
      noteFiltered('construction', ent.layer);
    } else if (ent.type === 'hatch' || ent.type === 'gradient') {
      noteFiltered('hatch', ent.layer);
    }
    if (NON_GEO_TYPES.has(ent.type)) continue;
    pushWorkingGeo(ent);
  }

  // Collect candidate texts (respecting excludedLayers, noun-first geometry selection, and block-internal texts)
  let texts = collectCandidateTexts(doc, scopeIds, excludedSet, profile, explodedBlockTexts);
  if (ignoredTitleBlockBBoxes.length > 0) {
    texts = texts.filter((t) => !ignoredTitleBlockBBoxes.some((bb) => pointInBBox(t.origin ?? t.anchor, bb, 0)));
  }

  // Build flat working document for contour extraction when blocks were exploded
  const workingDoc: CadDocument = shouldPreExplodeBlocks
    ? { ...doc, entities: geoEntities }
    : doc;
  const outOfScopeContours = outOfScopeGeoEntities.length === 0 ? [] : extractNestableParts(
    { ...explodeDoc, entities: outOfScopeGeoEntities },
    undefined,
    {
      groupHoles: false,
      autoChainOpenContours: profile.autoChainOpenContours,
      resolveBlocks: profile.resolveBlocks,
      excludeNonCuttingLayers: false,
    },
  ).parts;

  let workingClusters: WorkingPartCluster[] = [];
  const hiddenSheetTextBounds: BBox[] = [];
  const splitArchives = readSplitArchives(doc);
  const hasUnselectedGeometry = outOfScopeGeoEntities.length > 0;
  const storedFreeField = hasUnselectedGeometry ? undefined : doc.customProperties?.[profile.freeFieldName.trim()];
  const freeFieldCaption = storedFreeField?.split('\n').some((line) => {
    const trimmed = line.trim();
    return PLATE_POSITION_RE.test(trimmed) && PART_NAME_PATTERNS[0].test(trimmed);
  }) ? storedFreeField : undefined;
  let skippedLooseGeoCount = 0;

  if (profile.detectionMode === 'by-block') {
    const remaining: CadEntity[] = [];
    for (const ent of geoEntities) {
      if (ent.type === 'insert') {
        // Prefer geometry-only bounds inside the block (respecting excluded layers) so far-away labels don't inflate part size
        let bb = emptyBBox();
        const exploded = explodeEntity(ent, explodeDoc);
        if (exploded) {
          for (const child of exploded) {
            if (!isEntityVisible(child, doc)) continue;
            if (TEXT_ENTITY_TYPES.has(child.type) || NON_GEO_TYPES.has(child.type)) continue;
            if (excludedSet.has(child.layer.toUpperCase())) continue;
            mergeBBox(bb, entityBBox(child, doc));
          }
          // Skip blocks that have zero remaining visible, non-excluded cutting geometry
          if (!isBBoxValid(bb)) continue;
        } else {
          bb = entityBBox(ent, doc);
        }
        if (!isBBoxValid(bb)) continue;
        const sz = bboxSize(bb);
        workingClusters.push({
          id: `blk-${ent.id}`,
          entityIds: [ent.id],
          entities: [ent],
          sourceInsertIds: new Set([ent.id]),
          bbox: bb,
          area: Math.max(0, sz.width * sz.height),
          holeCount: 0,
        });
      } else {
        remaining.push(ent);
      }
    }
    if (workingClusters.length === 0 && remaining.length > 0) {
      workingClusters.push(...buildProximityClusters(doc, remaining, effectiveGap, 'prox'));
    } else {
      skippedLooseGeoCount = remaining.length;
    }
  } else if (profile.detectionMode === 'by-layer') {
    const byLayer = new Map<string, CadEntity[]>();
    for (const ent of geoEntities) {
      const list = byLayer.get(ent.layer);
      if (list) list.push(ent);
      else byLayer.set(ent.layer, [ent]);
    }
    for (const [layerName, list] of byLayer.entries()) {
      const bb = computeExactEntitiesBBox(list, workingDoc);
      if (!isBBoxValid(bb)) continue;
      const sz = bboxSize(bb);
      const insertIds = new Set<string>();
      for (const e of list) {
        const ins = insertOriginByEntityId.get(e.id);
        if (ins) insertIds.add(ins);
      }
      workingClusters.push({
        id: `layer-${layerName}`,
        entityIds: list.map((e) => e.id),
        entities: list,
        sourceInsertIds: insertIds,
        bbox: bb,
        area: Math.max(0, sz.width * sz.height),
        holeCount: 0,
      });
    }
  } else if (profile.detectionMode === 'proximity-clusters') {
    workingClusters = buildProximityClusters(
      workingDoc,
      geoEntities,
      effectiveGap,
      'prox',
      insertOriginByEntityId,
    );
  } else {
    // Smart Default: 'contours-and-proximity'
    // Withhold bend lines from contour chaining so a bend line spanning edge-to-edge can NEVER split a part into two!
    const contourEntities = geoEntities.filter((e) => !bendGeoEntityIds.has(e.id));
    const extraction = extractNestableParts(
      workingDoc,
      contourEntities.map((e) => e.id),
      {
        groupHoles: false,
        autoChainOpenContours: profile.autoChainOpenContours,
        resolveBlocks: false, // Already exploded up-front with exact child IDs!
        excludeNonCuttingLayers: false,
      },
    );

    // Reuse Laser Clean's geometric frame + title-grid detector (`detectFrame`) for unnamed/mixed-layer sheets
    const frameTextEntities: CadEntity[] = [
      ...doc.entities.filter((e) => (e.type === 'text' || e.type === 'mtext') && isEntityVisible(e, doc)),
      ...explodedBlockTexts
        .map((t) => t.entity)
        .filter((e): e is CadEntity => Boolean(e && (e.type === 'text' || e.type === 'mtext'))),
    ];
    const laserFrame = profile.ignoreEnclosingFrames
      ? detectLaserDrawingFrame(workingDoc, contourEntities, frameTextEntities)
      : {
          outerIds: new Set<string>(),
          titleIds: new Set<string>(),
          allIds: new Set<string>(),
          outerBBox: null,
          titleBBox: null,
        };

    const loops = extraction.parts.map((p) => {
      const bb = bboxFromPoints(p.outerPolygon);
      return {
        loop: p,
        bbox: bb,
        area: Math.abs(polygonArea(p.outerPolygon)),
        parentIdx: -1,
        children: [] as number[],
      };
    });

    // Sort largest area first to build exact containment tree
    loops.sort((a, b) => b.area - a.area);

    for (let i = 0; i < loops.length; i++) {
      const inner = loops[i];
      for (let j = i - 1; j >= 0; j--) {
        const outer = loops[j];
        if (outer.area <= inner.area * 1.001) continue;
        if (!bboxContainsBBox(outer.bbox, inner.bbox, 1e-3)) continue;
        // A title block can share the side and bottom edges of the sheet.
        // Classify the contour independently of the first vertex recorded in the file.
        const innerPolygon = inner.loop.outerPolygon;
        const outerPolygon = outer.loop.outerPolygon;
        if (innerPolygon.every((point, index) => {
          const next = innerPolygon[(index + 1) % innerPolygon.length];
          return pointInsideOrOnPolygon(point, outerPolygon) &&
            pointInsideOrOnPolygon({ x: (point.x + next.x) / 2, y: (point.y + next.y) / 2 }, outerPolygon);
        })) {
          inner.parentIdx = j;
          outer.children.push(i);
          break;
        }
      }
    }

    // Identify enclosing drawing border frames (including concentric double-line borders!)
    // while NEVER misclassifying real mechanical plates with bolt holes, countersinks, or cutouts as frames!
    const ignoredFrameLoopIdxs = new Set<number>();

    /** True when `childIdx` is a small hole or concentric countersink/counterbore/tapped-hole pair (NOT a large ring cutout holding a nested part!). */
    const isConcentricHoleFeature = (childIdx: number, outerSpan: number): boolean => {
      const ch = loops[childIdx];
      const chSpan = Math.max(ch.bbox.maxX - ch.bbox.minX, ch.bbox.maxY - ch.bbox.minY);
      if (ch.loop.sourceKind !== 'circle' && !ch.loop.exactCircle) {
        return ch.children.length === 0 && chSpan < outerSpan * 0.22;
      }
      if (ch.children.length === 0) return true;
      // A true countersink/counterbore/tapped hole is small relative to the plate (< 28% span);
      // a large circular cutout (>= 28% span) holding a concentric circle is a nested part inside a ring!
      if (chSpan >= outerSpan * 0.28) return false;
      const chCenter = bboxCenter(ch.bbox);
      return ch.children.every((gIdx) => {
        const g = loops[gIdx];
        if (g.children.length > 0) return false;
        if (g.loop.sourceKind !== 'circle' && !g.loop.exactCircle) return false;
        const gCenter = bboxCenter(g.bbox);
        return Math.hypot(gCenter.x - chCenter.x, gCenter.y - chCenter.y) <= Math.max(chSpan * 0.2, 1e-3);
      });
    };

    const evaluateFrameCandidate = (
      loopIdx: number,
      allowDoubleWrapper = true,
    ): {
      isFrame: boolean;
      autoSuggested?: boolean;
      reasonCode: DetectedFrameCandidate['reasonCode'];
      reason: string;
      enclosedCount?: number;
      childWrapperIdx?: number;
    } => {
      const node = loops[loopIdx];
      const isFrameLayer = isFrameOrTitleLayer(node.loop.layer);
      const outer = node.loop.outerPolygon;
      const { width, height } = bboxSize(node.bbox);
      const parent = loops[node.parentIdx];
      if (isFrameLayer && (findContourArchive(node) ||
        (!parent && !hasUnselectedGeometry && hasStoredPartSize(doc, width, height)))) {
        return { isFrame: false, reasonCode: 'border-layer', reason: '' };
      }

      // Handle concentric double-line CAD sheet borders: single large child (>=70% area) that is itself a frame.
      // Block double-border pairing ONLY when an explicit border layer wraps a non-border layer (so `BORDER` around a `CUT`
      // plate peels only `BORDER` and leaves the plate intact); allow `BORDER`/`BORDER`, `0`/`BORDER`, and `0`/`0`!
      if (allowDoubleWrapper && node.children.length === 1) {
        const onlyChild = node.children[0];
        const innerNode = loops[onlyChild];
        const innerIsFrameLayer = isFrameOrTitleLayer(innerNode.loop.layer);
        const ratio = node.area > 1e-9 ? innerNode.area / node.area : 0;
        if (ratio >= DOUBLE_BORDER_AREA_RATIO && !(isFrameLayer && !innerIsFrameLayer)) {
          const innerEval = evaluateFrameCandidate(onlyChild, true);
          if (innerEval.isFrame) {
            const unambiguousDouble =
              isFrameLayer ||
              innerEval.reasonCode === 'border-layer' ||
              !innerEval.autoSuggested;
            return {
              isFrame: true,
              autoSuggested: !unambiguousDouble,
              reasonCode: 'double-border',
              reason: `Outer sheet border wrapping ${innerNode.children.length} part(s)`,
              enclosedCount: innerNode.children.length,
              childWrapperIdx: onlyChild,
            };
          }
        }
      }

      const isInnerMargin = (sheet: BBox, sheetArea: number) => node.area >= DOUBLE_BORDER_AREA_RATIO * sheetArea &&
        node.area * 1.001 < sheetArea && bboxContainsBBox(sheet, node.bbox);
      const isMarginOutline = isFrameLayer && isRectangular(node) && (
        (parent && isRectangular(parent) && isInnerMargin(parent.bbox, parent.area)) ||
        contextualSheetBounds.some((sheet) => {
          const size = bboxSize(sheet);
          return isInnerMargin(sheet, size.width * size.height);
        })
      );
      const isPaperOutline = isFrameLayer && isRectangular(node) && matchesPaperSize(width, height, doc.settings.units);
      if (isFrameLayer) {
        const outerSpan = Math.max(width, height);
        const shapeRatio = Math.min(width, height) / outerSpan;
        const paperProportions = Object.values(PAPER_SIZES_MM).some((size) =>
          Math.abs(shapeRatio - Math.min(size.width, size.height) / Math.max(size.width, size.height)) <= 0.02);
        const nearbyPositions = positionEvidence.filter(({ text }) => {
          const anchor = text.origin ?? text.anchor;
          return pointInPolygon(anchor, outer) || labelTouchesContour(text, node.bbox, outer);
        });
        const platePositions = new Set(nearbyPositions.map(({ position }) => position));
        const ownsLeader = nearbyPositions.some(({ text }) => isContourLeader(text, outer));
        const childrenOnContourLayer = node.children.every((idx) =>
          loops[idx].loop.layer.toUpperCase() === node.loop.layer.toUpperCase());
        const isCompactHole = (idx: number) => {
          const child = loops[idx];
          const size = bboxSize(child.bbox);
          return Math.max(size.width, size.height) <= outerSpan * 0.12;
        };
        const onlyCompactHoles = node.children.length > 0 && node.children.every(isCompactHole);
        const hasContourProduction = nearbyPositions.some(({ text }) =>
          pointInPolygon(text.origin ?? text.anchor, outer) &&
          QTY_PATTERNS.some((pattern) => pattern.test(text.cleanText)) &&
          MATERIAL_PATTERNS.some((pattern) => pattern.test(text.cleanText)) &&
          THICKNESS_PATTERNS.some((pattern) => pattern.test(text.cleanText)));
        const hasLabelledChild = node.children.some((idx) => {
          const child = loops[idx];
          const childOutline = child.loop.outerPolygon;
          const size = bboxSize(child.bbox);
          const span = Math.max(size.width, size.height);
          const separateLayer = child.loop.layer.toUpperCase() !== node.loop.layer.toUpperCase();
          return positionEvidence.some(({ text, position }) => {
            const anchor = text.origin ?? text.anchor;
            if (pointInsideOrOnPolygon(anchor, childOutline)) return true;
            if (!platePositions.has(position)) return labelTouchesContour(text, child.bbox, childOutline);
            const lineHeight = text.lineHeight ?? 0;
            const distanceToOuter = distanceToContour(anchor, outer);
            if (text.kind === 'leader') {
              const distance = distanceToContour(anchor, childOutline);
              return distance <= Math.min(contourLeaderTolerance(text, doc.settings.units), span / 4) &&
                distance < distanceToOuter;
            }
            if (!pointInPolygon(anchor, outer)) return false;
            // A close label on the face of a small mechanical outline often names
            // that plate. Paper proportions or sheet context support the competing
            // interpretation of an independently labelled small contour.
            if (!separateLayer && !paperProportions && !isMarginOutline &&
              span <= outerSpan * 0.2 && distanceToOuter > 4 * lineHeight) return false;
            const distance = separateLayer ? bboxDistance(text.bbox, child.bbox) : pointToBBoxDistance(anchor, child.bbox);
            const reach = separateLayer ? 6 * lineHeight : Math.min(5 * lineHeight, span / 3);
            return distance <= reach && distance + (separateLayer ? 0 : lineHeight) < distanceToOuter;
          });
        });
        const hasCutoutGeometry = node.children.every((idx) => isConcentricHoleFeature(idx, outerSpan));
        const noLargePaperCut = !paperProportions || node.children.every((idx) => {
          const size = bboxSize(loops[idx].bbox);
          return Math.max(size.width, size.height) <= outerSpan * 0.28;
        });
        const ownCaption = !isPaperOutline && noLargePaperCut && platePositions.size === 1 &&
          (!isMarginOutline || (onlyCompactHoles && hasContourProduction)) &&
          (childrenOnContourLayer ||
            nearbyPositions.some(({ text }) => text.kind !== 'leader' &&
              !pointInPolygon(text.origin ?? text.anchor, outer)));
        const singleFreeFieldCut = !parent && freeFieldCaption && texts.length === 0 &&
          noLargePaperCut && childrenOnContourLayer && loops.filter(({ parentIdx }) => parentIdx === -1).length === 1;
        if (hasCutoutGeometry && !hasLabelledChild &&
          (ownCaption || (ownsLeader && childrenOnContourLayer) || singleFreeFieldCut)) {
          return { isFrame: false, reasonCode: 'border-layer', reason: '' };
        }
      }
      const enclosesRangeNote = isFrameLayer && isRectangular(node) && rangeNotes.some((text) =>
        pointInBBox(text.origin ?? text.anchor, node.bbox));
      if (isFrameLayer && (node.children.length >= 1 || isPaperOutline || isMarginOutline || enclosesRangeNote)) {
        return {
          isFrame: true,
          reasonCode: 'border-layer',
          reason: `Border layer (${node.loop.layer})`,
          enclosedCount: node.children.length,
        };
      }

      if (node.children.length < 2) {
        return { isFrame: false, reasonCode: 'border-layer', reason: '' };
      }

      const outerSpan = Math.max(
        1e-6,
        node.bbox.maxX - node.bbox.minX,
        node.bbox.maxY - node.bbox.minY,
      );
      const childrenTotalArea = node.children.reduce((acc, ci) => acc + loops[ci].area, 0);
      const sparseRatio = node.area > 1e-9 ? childrenTotalArea / node.area : 1;

      // Separate real multi-contour part children from simple holes & concentric countersinks/tapped holes
      const nonHoleChildren = node.children.filter((ci) => !isConcentricHoleFeature(ci, outerSpan));
      const nestedPartCount = nonHoleChildren.filter((ci) => loops[ci].children.length > 0).length;

      // Check whether this rectangular outline clearly frames multiple individually labelled parts
      // (order sheet / multi-part drawing) vs a single plate with cutouts/holes + feature callouts (e.g. VENT A / Ø10).
      const labelCandidates = nonHoleChildren.length >= 2 ? nonHoleChildren : node.children;
      if (labelCandidates.length >= 2 && sparseRatio < 0.75) {
        const distinctLabelledChildren = new Set<number>();
        const distinctPartLabelledChildren = new Set<number>();
        const distinctPartNameKeys = new Set<string>();
        let productionLabelCount = 0;
        let hasSheetNoteInside = false;

        for (const t of texts) {
          if (!pointInPolygon(t.anchor, node.loop.outerPolygon)) continue;
          const cleanTrimmed = t.cleanText.trim();
          if (SHEET_NOTE_RE.test(cleanTrimmed) || ORDER_SHEET_HEADER_RE.test(cleanTrimmed)) {
            hasSheetNoteInside = true;
            continue;
          }
          if (EDGE_NOTE_RE.test(cleanTrimmed) || HOLE_CALLOUT_RE.test(cleanTrimmed)) continue;

          let matchedChild = -1;
          let bestDist = Infinity;
          for (const ci of labelCandidates) {
            const ch = loops[ci];
            if (pointInPolygon(t.anchor, ch.loop.outerPolygon)) {
              matchedChild = ci;
              bestDist = 0;
              break;
            }
            const d = bboxDistance(t.bbox, ch.bbox);
            const chSpan = Math.max(ch.bbox.maxX - ch.bbox.minX, ch.bbox.maxY - ch.bbox.minY);
            if (d < Math.max(chSpan * 0.9, 1e-3) && d < bestDist) {
              bestDist = d;
              matchedChild = ci;
            }
          }
          if (matchedChild >= 0) {
            distinctLabelledChildren.add(matchedChild);
            const parsed = parsePartMetadataFromTexts([t], profile, 1, '\u0000');
            const hasExplicitPos = PART_NAME_PATTERNS.some((re) => re.test(cleanTrimmed));
            const hasQty = parsed.quantityMatched;
            const hasMatThk = Boolean(parsed.material && parsed.thickness);
            const hasCleanName = !parsed.partName.startsWith('\u0000');
            const hasProduction = hasQty || hasMatThk || hasExplicitPos;
            const isPartIdentity =
              hasProduction ||
              (hasCleanName && /\d/.test(parsed.partName) && !NON_PARTNAME_WORD_RE.test(parsed.partName));
            if (isPartIdentity) {
              distinctPartLabelledChildren.add(matchedChild);
              distinctPartNameKeys.add(hasCleanName ? parsed.partName.toLowerCase() : `__qty_${t.id}`);
              if (hasProduction) productionLabelCount += 1;
            }
          }
        }

        // Unambiguous multi-part order sheet: rectangular border enclosing >= 2 distinct part-labelled shapes
        // with production metadata (qty/material+thickness/Pos), nested holes, or an order-sheet note -> hold out by default!
        if (
          isRectangular(node) &&
          distinctPartLabelledChildren.size >= 2 &&
          distinctPartNameKeys.size >= 2 &&
          (productionLabelCount >= 1 || nestedPartCount >= 1 || hasSheetNoteInside)
        ) {
          return {
            isFrame: true,
            autoSuggested: false,
            reasonCode: 'labelled-parts',
            reason: `Sheet border enclosing ${labelCandidates.length} labelled parts`,
            enclosedCount: labelCandidates.length,
          };
        }

        // Ambiguous non-production labels (e.g. a plate with cutouts labelled "VENT A" / "VENT B"):
        // keep as plate by default and surface an optional toggle!
        if (distinctLabelledChildren.size >= 2 && nestedPartCount === 0) {
          return {
            isFrame: true,
            autoSuggested: true,
            reasonCode: 'labelled-parts',
            reason: `Possible frame enclosing ${labelCandidates.length} labelled shapes`,
            enclosedCount: labelCandidates.length,
          };
        }
      }

      // Single-line unlabelled geometry-only frame candidates on non-border layers stay opt-in (`autoSuggested: true`)
      // because the exact same geometry can be either a sheet border OR a real plate with cutouts holding nested blanks!
      if (nestedPartCount >= 1 && nonHoleChildren.length >= 2) {
        return {
          isFrame: true,
          autoSuggested: true,
          reasonCode: 'nested-parts',
          reason: `Possible frame enclosing ${nonHoleChildren.length} shapes (${nestedPartCount} nested)`,
          enclosedCount: nonHoleChildren.length,
        };
      }

      // Sparse unlabelled sheet fallback: also check non-circle children so an A3 frame around small plain blanks (e.g. 45x45)
      // still surfaces an opt-in suggestion chip (while plates with simple circular bolt holes remain untouched!)
      const nonCircleChildren = node.children.filter(
        (ci) => loops[ci].loop.sourceKind !== 'circle' && !loops[ci].loop.exactCircle,
      );
      if (sparseRatio < 0.45 && (nonHoleChildren.length >= 2 || nonCircleChildren.length >= 2)) {
        const count = Math.max(nonHoleChildren.length, nonCircleChildren.length);
        return {
          isFrame: true,
          autoSuggested: true,
          reasonCode: 'sparse-layout',
          reason: `Possible sheet border enclosing ${count} shapes`,
          enclosedCount: count,
        };
      }

      return { isFrame: false, reasonCode: 'labelled-parts', reason: '' };

    };

    const ignoredTitleBlocks: BBox[] = [...ignoredTitleBlockBBoxes];
    const ignoredOpenPartsLists: { bbox: BBox; layer: string; gridIds: Set<string> }[] = [];
    const ignoredPartsListDividers = new Set<string>();
    const ignoredTitleDividers = new Set<string>();
    const ignoreOpenTitleCorners = (corners: readonly OpenTitleCorner[]) => {
      for (const { bbox, entityIds } of corners) {
        ignoredTitleBlocks.push(bbox);
        for (const id of entityIds) ignoredTitleDividers.add(id);
      }
    };
    const hiddenFrameEntityIds: string[] = [];
    const hiddenAnnotationEntityIds: string[] = [];
    const titleEvidence = [...texts];
    const horizontalTitleLines: SheetSegment[] = [];
    const verticalTitleLines: SheetSegment[] = [];
    const orthogonalSheetStrokes = new Set<string>();
    for (const entity of doc.entities) {
      // Open dividers can share two edges with the sheet. Include their segments
      // even when a layer or selection hides the geometry from export.
      const points = entity.type === 'line' ? [entity.p1, entity.p2] :
        entity.type === 'polyline' && !entity.closed &&
          entity.vertices.every((vertex) => !vertex.bulge) ? entity.vertices : [];
      const layer = entity.layer.toUpperCase();
      let orthogonal = points.length > 1;
      for (let i = 1; i < points.length; i++) {
        const bbox = bboxFromPoints([points[i - 1], points[i]]);
        const { width, height } = bboxSize(bbox);
        if (!isBBoxValid(bbox)) {
          orthogonal = false;
          continue;
        }
        if (width > SHEET_EDGE_TOLERANCE && height > SHEET_EDGE_TOLERANCE) orthogonal = false;
        if (width > SHEET_EDGE_TOLERANCE && height <= SHEET_EDGE_TOLERANCE) {
          horizontalTitleLines.push({ layer, fixed: bbox.minY, start: bbox.minX, end: bbox.maxX, entityIds: [entity.id] });
        }
        if (height > SHEET_EDGE_TOLERANCE && width <= SHEET_EDGE_TOLERANCE) {
          verticalTitleLines.push({ layer, fixed: bbox.minX, start: bbox.minY, end: bbox.maxY, entityIds: [entity.id] });
        }
      }
      if (orthogonal) orthogonalSheetStrokes.add(entity.id);
      const excluded = excludedSet.has(layer);
      const outsideSelection = scopeIds !== null && !scopeIds.has(entity.id);
      const invisible = !isEntityVisible(entity, doc);
      if (!excluded && !outsideSelection && !invisible) continue;
      if (TEXT_ENTITY_TYPES.has(entity.type)) {
        // Hidden text can identify a title block without becoming part text.
        if (excluded || invisible || profile.onlySelectedTexts) {
          const item = makeTextItemFromEntity(entity, doc);
          if (item) titleEvidence.push(item);
        }
      } else if (isFrameOrTitleLayer(entity.layer) && !NON_GEO_TYPES.has(entity.type)) {
        hiddenFrameEntityIds.push(entity.id);
      } else if ((excluded || invisible) && (entity.type === 'line' || entity.type === 'polyline')) {
        hiddenAnnotationEntityIds.push(entity.id);
      }
    }
    const extractHiddenContours = (entityIds: string[]) => entityIds.length === 0 ? [] : extractNestableParts(doc, entityIds, {
      groupHoles: false,
      autoChainOpenContours: profile.autoChainOpenContours,
      resolveBlocks: profile.resolveBlocks,
      excludeNonCuttingLayers: false,
    }).parts.map((loop) => ({
      loop,
      bbox: bboxFromPoints(loop.outerPolygon),
      area: Math.abs(polygonArea(loop.outerPolygon)),
    }));
    const hiddenContours = extractHiddenContours(hiddenFrameEntityIds);
    const hiddenAnnotationContours = [...hiddenContours, ...extractHiddenContours(hiddenAnnotationEntityIds)];
    const isRectangular = ({ area, bbox }: { area: number; bbox: BBox }) => {
      const size = bboxSize(bbox);
      return area >= size.width * size.height * 0.98;
    };
    const contextualSheetBounds = [...hiddenContours, ...outOfScopeContours.map((loop) => ({
      bbox: bboxFromPoints(loop.outerPolygon), area: Math.abs(polygonArea(loop.outerPolygon)),
    }))].filter(isRectangular).map(({ bbox }) => bbox);
    const archivedByShape = new Map<string, ArchivedSplitPart | null>();
    for (const archive of splitArchives.values()) {
      if (typeof archive.shape !== 'string') continue;
      archivedByShape.set(archive.shape, archivedByShape.has(archive.shape) ? null : archive);
    }
    const currentShapeCounts = new Map<string, number>();
    const contourShapes = new Map<BBox, string>();
    if (archivedByShape.size > 0) {
      for (const contour of [...loops, ...hiddenContours]) {
        const shape = splitArchiveShape(contour.loop.layer, contour.bbox, contour.loop.outerPolygon, doc.settings.units);
        contourShapes.set(contour.bbox, shape);
        currentShapeCounts.set(shape, (currentShapeCounts.get(shape) ?? 0) + 1);
      }
    }
    function findContourArchive({ loop, bbox, area }: (typeof loops)[number]): ArchivedSplitPart | undefined {
      const shape = contourShapes.get(bbox);
      const atPosition = splitArchives.get(splitArchiveContour(loop.layer, bbox, area, doc.settings.units));
      if (atPosition && (!atPosition.shape || atPosition.shape === shape)) return atPosition;
      // Reuse a translated contour only when both the archived shape and its current
      // occurrence are unique. Identical copies must not inherit another part's data.
      if (!hasUnselectedGeometry && shape && currentShapeCounts.get(shape) === 1) return archivedByShape.get(shape) ?? undefined;
      return undefined;
    }
    const productionCaptions = titleEvidence.filter((text) =>
      (text.kind === 'text' || text.kind === 'mtext') &&
      !PART_NAME_PATTERNS.some((pattern) => pattern.test(text.cleanText)) &&
      (QTY_PATTERNS.some((pattern) => pattern.test(text.cleanText)) ||
        (MATERIAL_PATTERNS.some((pattern) => pattern.test(text.cleanText)) &&
          THICKNESS_PATTERNS.some((pattern) => pattern.test(text.cleanText)))));
    const hasStackedProduction = (text: DetectedTextItem, requireQuantity = false) => productionCaptions.some((caption) => {
      if (text.layer !== caption.layer) return false;
      if (requireQuantity && !QTY_PATTERNS.some((pattern) => pattern.test(caption.cleanText))) return false;
      const anchor = text.origin ?? text.anchor;
      const other = caption.origin ?? caption.anchor;
      const height = Math.max(text.lineHeight ?? 0, caption.lineHeight ?? 0);
      return Math.abs(anchor.x - other.x) <= height * 2 &&
        bboxDistance(text.bbox, caption.bbox) <= height * 3 + SHEET_EDGE_TOLERANCE;
    });
    const positionEvidence = texts.flatMap((text) => {
      for (const rawLine of text.cleanText.split('\n')) {
        const line = rawLine.trim();
        if (!PLATE_POSITION_RE.test(line)) continue;
        for (const pattern of PART_NAME_PATTERNS) {
          const match = pattern.exec(line);
          if (!match || isPositionProcessNote(line, match)) continue;
          if (TITLE_PART_NUMBER_RE.test(line) && match.index + match[0].length === line.length &&
            !PART_METADATA_PATTERNS.some((metadata) => metadata.test(text.cleanText)) &&
            !hasStackedProduction(text)) continue;
          return [{ text, position: match[1].toUpperCase() }];
        }
      }
      return [];
    });
    const isContourLeader = (text: DetectedTextItem, outline: readonly Point2D[]) =>
      text.kind === 'leader' && distanceToContour(text.origin ?? text.anchor, outline) <=
      contourLeaderTolerance(text, doc.settings.units);
    const rangeNotes = texts.filter((text) => text.cleanText.split('\n').some((line) => isPositionRangeNote(line.trim())));
    const horizontalDividers = joinSheetSegments(horizontalTitleLines);
    const verticalDividers = joinSheetSegments(verticalTitleLines);
    const isSmallSheetRectangle = (bbox: BBox, area: number, sheetBounds: BBox) => {
      const sheetSize = bboxSize(sheetBounds);
      return area <= sheetSize.width * sheetSize.height * 0.22 &&
        bboxContainsBBox(sheetBounds, bbox, SHEET_EDGE_TOLERANCE) && isRectangular({ bbox, area });
    };
    const titleTextEvidence = new Map<BBox, ReturnType<typeof inspectTitleText>>();
    function inspectTitleText(bbox: BBox) {
      const titleFields = new Set<string>();
      const partNumberFields = new Set<string>();
      const columns = new Set<RegExp>();
      let hasPartLabel = false;
      let hasProductionMetadata = false;
      let hasProductionQuantity = false;
      let hasNumberDescription = false;
      let hasNumberWithStackedProduction = false;
      let hasTitleProcessField = false;
      let labelledProductionFields = 0;
      for (const t of titleEvidence) {
        const anchor = t.origin ?? t.anchor;
        if (!pointInBBox(anchor, bbox)) continue;
        for (const rawLine of t.cleanText.split('\n')) {
          const line = rawLine.trim();
          const field = (TITLE_FIELD_RE.exec(line) ?? TITLE_DRAWING_FIELD_RE.exec(line))?.[0].trim().toLowerCase();
          const partNumber = TITLE_PART_NUMBER_RE.exec(line)?.[0].trim().toLowerCase();
          if (TITLE_PROCESS_FIELD_RE.test(line)) hasTitleProcessField = true;
          if (LABELLED_PRODUCTION_FIELD_RE.test(line)) labelledProductionFields++;
          if (field) titleFields.add(field);
          else if (partNumber) {
            partNumberFields.add(partNumber);
            const match = PART_NAME_PATTERNS[0].exec(line);
            const suffix = match && line.slice(match.index + match[0].length).trim();
            if (suffix && /^\p{L}/u.test(suffix) && !PART_METADATA_PATTERNS.some((pattern) =>
              pattern.exec(suffix)?.index === 0)) hasNumberDescription = true;
            if (match && !suffix && hasStackedProduction(t, true)) hasNumberWithStackedProduction = true;
          } else if (PART_NAME_PATTERNS.some((re) => re.test(line))) hasPartLabel = true;
          if (!field) {
            if (PART_METADATA_PATTERNS.some((pattern) => pattern.test(line))) hasProductionMetadata = true;
            if (QTY_PATTERNS.some((pattern) => pattern.test(line))) hasProductionQuantity = true;
          }
          if (!/\d/.test(line)) {
            for (const column of PART_LIST_COLUMNS) if (column.test(line)) columns.add(column);
          }
        }
      }
      if (partNumberFields.size > 0) {
        // A numbered title panel can carry a complete fabrication specification,
        // including quantity. A labelled finish beside those fields is title evidence.
        if (hasTitleProcessField && labelledProductionFields >= 2 && !hasNumberDescription) titleFields.add('finish');
        if (titleFields.size === 0 && columns.size < 3 &&
          (hasProductionQuantity || hasNumberWithStackedProduction ||
            (hasNumberDescription && hasProductionMetadata))) hasPartLabel = true;
        else for (const numberField of partNumberFields) titleFields.add(numberField);
      }
      return { titleFieldCount: titleFields.size, columnCount: columns.size, hasPartLabel };
    }
    const getTitleTextEvidence = (bbox: BBox) => {
      const cached = titleTextEvidence.get(bbox);
      if (cached) return cached;
      const evidence = inspectTitleText(bbox);
      titleTextEvidence.set(bbox, evidence);
      return evidence;
    };
    const isTitleBlock = (bbox: BBox, layer: string, sheet: BBox, openCorner: boolean) => {
      const { titleFieldCount, hasPartLabel } = getTitleTextEvidence(bbox);
      if (titleFieldCount >= 2) return true;
      const isNamedTitle = TITLE_LAYER_RE.test(layer) || (/^TITLE$/i.test(layer) && titleFieldCount > 0);
      if (!isNamedTitle && !isFrameOrTitleLayer(layer)) return false;
      const size = bboxSize(bbox);
      const { width, height } = bboxSize(sheet);
      const nearHorizontalEdge = Math.min(bbox.minY - sheet.minY, sheet.maxY - bbox.maxY) <= height * 0.15;
      const nearVerticalEdge = Math.min(bbox.minX - sheet.minX, sheet.maxX - bbox.maxX) <= width * 0.15;
      if (openCorner) return size.width >= 1.35 * size.height;
      // A frame layer can also carry real parts. A closed corner rectangle needs
      // a title field or a title-specific layer, and no competing part label.
      return nearHorizontalEdge && nearVerticalEdge && size.width >= 1.35 * size.height &&
        (isNamedTitle || (!hasPartLabel && titleFieldCount > 0));
    };
    const partsListBounds = new Set<BBox>();
    const tableRowAnchors = titleEvidence.flatMap((text) => {
      const line = text.cleanText.split('\n')[0].trim();
      const position = PLATE_POSITION_RE.test(line) && PART_NAME_PATTERNS[0].exec(line);
      return text.kind !== 'leader' && (position || /^\d+$/.test(line)) ? [text.origin ?? text.anchor] : [];
    });
    const hasTableRows = (bbox: BBox) => {
      const firstRow = tableRowAnchors.find((anchor) => pointInBBox(anchor, bbox));
      return firstRow !== undefined && tableRowAnchors.some((anchor) =>
        Math.abs(firstRow.y - anchor.y) > SHEET_EDGE_TOLERANCE && pointInBBox(anchor, bbox));
    };
    const tableHeaders = titleEvidence.flatMap((text) => {
      const headerLines = text.cleanText.split('\n').filter((line) => !/\d/.test(line));
      const columns = PART_LIST_COLUMNS.filter((column) => headerLines.some((line) => column.test(line)));
      return columns.length > 0 ? [{ point: text.origin ?? text.anchor, bbox: text.bbox, columns }] : [];
    });
    const registerOpenPartsLists = (sheet: BBox, closed: readonly { bbox: BBox }[], ignoreByDefault: boolean) => {
      const sorted = horizontalDividers.filter((divider) =>
        divider.fixed > sheet.minY && divider.fixed < sheet.maxY && divider.start >= sheet.minX - SHEET_EDGE_TOLERANCE &&
        divider.end <= sheet.maxX + SHEET_EDGE_TOLERANCE && divider.end - divider.start < (sheet.maxX - sheet.minX) * 0.8)
        .sort((a, b) => a.layer.localeCompare(b.layer) || a.start - b.start);
      const bySpan: SheetSegment[][] = [];
      for (const divider of sorted) {
        let group: SheetSegment[] | undefined;
        for (let index = bySpan.length - 1; index >= 0; index--) {
          const anchor = bySpan[index][0];
          if (anchor.layer !== divider.layer || divider.start - anchor.start > SHEET_EDGE_TOLERANCE) break;
          if (Math.abs(divider.end - anchor.end) <= SHEET_EDGE_TOLERANCE) {
            group = bySpan[index];
            break;
          }
        }
        if (group) group.push(divider);
        else bySpan.push([divider]);
      }
      for (const dividers of bySpan) {
        if (dividers.length < 2) continue;
        const minX = dividers[0].start;
        const maxX = dividers.reduce((edge, divider) => Math.max(edge, divider.end), -Infinity);
        dividers.sort((a, b) => a.fixed - b.fixed);
        const first = dividers[0];
        const last = dividers[dividers.length - 1];
        const lowPitch = dividers[1].fixed - first.fixed;
        const highPitch = last.fixed - dividers[dividers.length - 2].fixed;
        const tableColumns = verticalDividers.filter((line) => line.layer === first.layer &&
          line.fixed >= minX - SHEET_EDGE_TOLERANCE && line.fixed <= maxX + SHEET_EDGE_TOLERANCE);
        const alignedBoxes = closed.map(({ bbox }) => bbox).filter((bbox) =>
          Math.abs(bbox.minX - minX) <= SHEET_EDGE_TOLERANCE && Math.abs(bbox.maxX - maxX) <= SHEET_EDGE_TOLERANCE);
        const maxHeaderHeight = (sheet.maxY - sheet.minY) * 0.1;
        const below = alignedBoxes.filter(({ maxY }) => maxY <= first.fixed && first.fixed - maxY <= maxHeaderHeight)
          .sort((a, b) => b.maxY - a.maxY)[0];
        const above = alignedBoxes.filter(({ minY }) => minY >= last.fixed && minY - last.fixed <= maxHeaderHeight)
          .sort((a, b) => a.minY - b.minY)[0];
        const levels = [Math.max(sheet.minY, first.fixed - lowPitch), ...dividers.map(({ fixed }) => fixed),
          Math.min(sheet.maxY, last.fixed + highPitch)];
        const bands = levels.slice(1).map((maxY, index) => {
          const bbox = { minX, maxX, minY: levels[index], maxY };
          // Unruled header cells can be taller than a body row.
          const headerBounds = index === 0 ? { ...bbox, minY: below?.maxY ?? Math.max(sheet.minY, first.fixed - 2 * lowPitch) } :
            index === dividers.length ? { ...bbox, maxY: above?.minY ?? Math.min(sheet.maxY, last.fixed + 2 * highPitch) } : bbox;
          return {
            bbox,
            headers: tableHeaders.filter(({ point }) => pointInBBox(point, headerBounds)),
            rows: tableRowAnchors.filter((point) => pointInBBox(point, bbox)),
          };
        });
        const headerIndices = new Set<number>();
        bands.forEach(({ headers }, index) => {
          if (new Set(headers.flatMap(({ columns }) => columns)).size >= 3) headerIndices.add(index);
        });
        const bandPitch = (index: number) => bands[index].bbox.maxY - bands[index].bbox.minY;
        const isBlankRuledBand = (index: number, neighboringIndex: number) => {
          if (index <= 0 || index >= bands.length - 1 || bands[index].rows.length > 0 || headerIndices.has(index)) return false;
          const pitch = bandPitch(index);
          const neighboringPitch = bandPitch(neighboringIndex);
          if (pitch <= 1.5 * neighboringPitch && neighboringPitch <= 1.5 * pitch) return true;
          // A pair of columns crossing both rows also bounds a blank cell of a different height.
          const low = Math.min(bands[index].bbox.minY, bands[neighboringIndex].bbox.minY);
          const high = Math.max(bands[index].bbox.maxY, bands[neighboringIndex].bbox.maxY);
          let firstColumnX: number | undefined;
          for (const column of tableColumns) {
            if (column.start > low + SHEET_EDGE_TOLERANCE || column.end < high - SHEET_EDGE_TOLERANCE) continue;
            if (firstColumnX === undefined) firstColumnX = column.fixed;
            else if (Math.abs(column.fixed - firstColumnX) > SHEET_EDGE_TOLERANCE) return true;
          }
          return false;
        };
        for (const headerIndex of headerIndices) {
          const header = bands[headerIndex];
          for (const step of [-1, 1]) {
            const rows: Point2D[] = [];
            let endIndex = headerIndex;
            for (let index = headerIndex + step; index >= 0 && index < bands.length; index += step) {
              const band = bands[index];
              if (headerIndices.has(index)) break;
              const isOuterBand = index === 0 || index === bands.length - 1;
              if (band.rows.length === 0) {
                // Continue through a blank ruled row at the established pitch.
                if (!isBlankRuledBand(index, index - step)) break;
                endIndex = index;
                continue;
              }
              // An open end can have one last row beyond the divider.
              if (isOuterBand && rows.length > 0 &&
                  !band.rows.some((row) => rows.some((inner) => Math.abs(row.x - inner.x) <= bandPitch(index) * 0.25))) break;
              rows.push(...band.rows);
              endIndex = index;
            }
            if (!rows.some(({ y }) => Math.abs(y - rows[0].y) > SHEET_EDGE_TOLERANCE)) continue;
            let headerEdgeIndex = headerIndex;
            while (isBlankRuledBand(headerEdgeIndex - step, headerEdgeIndex)) headerEdgeIndex -= step;
            const lowIndex = Math.min(headerEdgeIndex, endIndex);
            const highIndex = Math.max(headerEdgeIndex, endIndex);
            const horizontal = dividers.slice(Math.max(0, lowIndex - 1), highIndex + 1);
            if (horizontal.length < 2) continue;
            const bottom = horizontal[0].fixed;
            const top = horizontal[horizontal.length - 1].fixed;
            const bbox = {
              minX,
              maxX,
              minY: Math.max(sheet.minY, Math.min(bottom, ...rows.map(({ y }) => y), ...header.headers.map(({ bbox }) => bbox.minY))),
              maxY: Math.min(sheet.maxY, Math.max(top, ...rows.map(({ y }) => y), ...header.headers.map(({ bbox }) => bbox.maxY))),
            };
            const { width, height } = bboxSize(bbox);
            if (!isSmallSheetRectangle(bbox, width * height, sheet) ||
                closed.some((region) => bboxContainsBBox(region.bbox, bbox, SHEET_EDGE_TOLERANCE))) continue;
            const crossingColumns = tableColumns.filter((line) =>
              line.start <= bottom + SHEET_EDGE_TOLERANCE && line.end >= top - SHEET_EDGE_TOLERANCE);
            // Columns can continue together into adjacent rows or the title block.
            const columnMinY = Math.min(bottom - 2 * lowPitch, below?.minY ?? bottom);
            const columnMaxY = Math.max(top + 2 * highPitch, above?.maxY ?? top);
            const vertical = crossingColumns.filter((line) =>
              (line.start >= columnMinY && line.end <= columnMaxY) ||
              crossingColumns.some((other) => other !== line && Math.abs(other.start - line.start) <= SHEET_EDGE_TOLERANCE &&
                Math.abs(other.end - line.end) <= SHEET_EDGE_TOLERANCE));
            const entityIds = [...new Set([...horizontal, ...vertical].flatMap((line) => line.entityIds))].sort();
            const id = `frame-table-${entityIds.join('|')}`;
            if (frames.some((frame) => frame.id === id)) continue;
            const ignored = overrides.frameIgnoreOverrides?.[id] ?? ignoreByDefault;
            if (entityIds.some((entityId) => workingEntById.has(entityId))) {
              frames.push({ id, entityIds, bbox, enclosedPartCount: 0, ignored, reasonCode: 'parts-list', reason: 'Parts list' });
            }
            if (ignored) {
              const gridSegments = (segments: readonly SheetSegment[], horizontalAxis: boolean) => {
                const minFixed = horizontalAxis ? bbox.minY : bbox.minX;
                const maxFixed = horizontalAxis ? bbox.maxY : bbox.maxX;
                const minSpan = horizontalAxis ? bbox.minX : bbox.minY;
                const maxSpan = horizontalAxis ? bbox.maxX : bbox.maxY;
                // Keep only the orthogonal strokes in this table before joining.
                // A collinear title divider or diagonal contour can share an axis.
                return joinSheetSegments(segments.filter(({ layer, entityIds: ids, fixed, start, end }) =>
                  layer === first.layer && ids.every((id) => orthogonalSheetStrokes.has(id)) &&
                  fixed >= minFixed - SHEET_EDGE_TOLERANCE && fixed <= maxFixed + SHEET_EDGE_TOLERANCE &&
                  Math.min(end, maxSpan) - Math.max(start, minSpan) > SHEET_EDGE_TOLERANCE));
              };
              const gridIds = connectedTableStrokeIds(
                gridSegments(horizontalTitleLines, true), gridSegments(verticalTitleLines, false), new Set(entityIds));
              ignoredOpenPartsLists.push({ bbox, layer: first.layer, gridIds });
              for (const entityId of entityIds) ignoredPartsListDividers.add(entityId);
            }
          }
        }
      }
    };
    const findSheetTitleRegions = <T extends { bbox: BBox; area: number; loop: { layer: string; sourceEntityIds?: readonly string[] } }>(
      sheet: BBox, contours: readonly T[],
    ) => {
      const open = findOpenCornerBoxes(sheet, horizontalDividers, verticalDividers)
        .filter(({ bbox, layer }) => {
          const { width, height } = bboxSize(bbox);
          return isSmallSheetRectangle(bbox, width * height, sheet) && isTitleBlock(bbox, layer, sheet, true);
        });
      const candidates = contours.filter(({ bbox, area }) => isSmallSheetRectangle(bbox, area, sheet));
      const closed = candidates.filter(({ bbox, loop }) =>
        isTitleBlock(bbox, loop.layer, sheet, false) ||
        (laserFrame.titleIds.size > 0 &&
          (loop.sourceEntityIds?.length ?? 0) > 0 &&
          (loop.sourceEntityIds ?? []).every((id) => laserFrame.titleIds.has(id))),
      );
      // Group adjoining title-block cells (e.g. a cell with only "A3" or blank next to the main title box)
      // so individual cells in a subdivided title block never become phantom parts.
      let expanded = true;
      while (expanded) {
        expanded = false;
        for (const candidate of candidates) {
          if (closed.includes(candidate)) continue;
          const { bbox, loop } = candidate;
          if (!isFrameOrTitleLayer(loop.layer) && !(laserFrame.titleBBox && bboxContainsBBox(laserFrame.titleBBox, bbox, SHEET_EDGE_TOLERANCE))) {
            continue;
          }
          if (getTitleTextEvidence(bbox).hasPartLabel) continue;
          const touchesTitle = closed.some((tb) =>
            bbox.minX <= tb.bbox.maxX + SHEET_EDGE_TOLERANCE &&
            tb.bbox.minX <= bbox.maxX + SHEET_EDGE_TOLERANCE &&
            bbox.minY <= tb.bbox.maxY + SHEET_EDGE_TOLERANCE &&
            tb.bbox.minY <= bbox.maxY + SHEET_EDGE_TOLERANCE,
          );
          if (touchesTitle) {
            closed.push(candidate);
            expanded = true;
          }
        }
      }
      const titleBounds = [...open.map(({ bbox }) => bbox), ...closed.map(({ bbox }) => bbox)];
      const { width, height } = bboxSize(sheet);
      for (const candidate of candidates) {
        const { bbox } = candidate;
        const columns = getTitleTextEvidence(bbox).columnCount;
        if (columns >= 3 && hasTableRows(bbox)) {
          if (!closed.includes(candidate)) closed.push(candidate);
          partsListBounds.add(bbox);
          continue;
        }
        if (titleBounds.includes(bbox)) continue;
        const adjoinsTitle = titleBounds.some((title) => {
          const verticalGap = Math.max(bbox.minY - title.maxY, title.minY - bbox.maxY);
          return verticalGap >= -SHEET_EDGE_TOLERANCE && verticalGap <= 0.03 * height &&
            Math.abs(bbox.minX - title.minX) <= 0.02 * width && Math.abs(bbox.maxX - title.maxX) <= 0.02 * width;
        });
        if (adjoinsTitle && columns >= 2) {
          closed.push(candidate);
          partsListBounds.add(bbox);
        }
      }
      return { open, closed };
    };

    const contextualTitleBounds = new Set<BBox>();
    const rootLoops = loops.filter(({ parentIdx }) => parentIdx === -1);
    for (const sheet of contextualSheetBounds) {
      const regions = findSheetTitleRegions(sheet, [...rootLoops, ...hiddenAnnotationContours]);
      if (profile.ignoreEnclosingFrames) ignoreOpenTitleCorners(regions.open);
      for (const { bbox } of regions.closed) contextualTitleBounds.add(bbox);
      registerOpenPartsLists(sheet, regions.closed, profile.ignoreEnclosingFrames);
    }

    const recordedFrameLoops = new Set<number>();
    const registerTitleBlock = (idx: number, ignoreByDefault: boolean) => {
      const title = loops[idx];
      const id = `frame-${title.loop.id}`;
      const ignored = overrides.frameIgnoreOverrides?.[id] ?? ignoreByDefault;
      const isPartsList = partsListBounds.has(title.bbox);
      recordedFrameLoops.add(idx);
      frames.push({
        id,
        entityIds: [...title.loop.sourceEntityIds],
        bbox: title.bbox,
        enclosedPartCount: 0,
        ignored,
        reasonCode: isPartsList ? 'parts-list' : 'title-block',
        reason: isPartsList ? 'Parts list' : 'Title block',
      });
      if (!ignored) return;
      ignoredTitleBlocks.push(title.bbox);
      const pending = [idx];
      while (pending.length > 0) {
        const next = pending.pop()!;
        ignoredFrameLoopIdxs.add(next);
        for (const childIdx of loops[next].children) pending.push(childIdx);
      }
    };
    const registerFrame = (loopIdx: number, inheritedAutoIgnore = false) => {
      if (recordedFrameLoops.has(loopIdx)) return;
      const node = loops[loopIdx];
      const frameId = `frame-${node.loop.id}`;
      const manualIgnore = overrides.frameIgnoreOverrides?.[frameId];
      if (contextualTitleBounds.has(node.bbox)) {
        registerTitleBlock(loopIdx, profile.ignoreEnclosingFrames);
        return;
      }
      const childLoops = node.children.map((idx) => loops[idx]);
      const annotations = isRectangular(node)
        ? findSheetTitleRegions(node.bbox, [...childLoops, ...hiddenAnnotationContours]) : { open: [], closed: [] };
      const titleBlocks = node.children.filter((idx) => annotations.closed.includes(loops[idx]));
      const ev = evaluateFrameCandidate(loopIdx, true);
      const isLaserOuterFrame =
        laserFrame.outerIds.size > 0 &&
        node.loop.sourceEntityIds.length > 0 &&
        node.loop.sourceEntityIds.every((id) => laserFrame.outerIds.has(id));
      // On an unlabelled layer, a title block with distinct drawing fields (or Laser Clean's detectFrame) identifies a sheet.
      // Geometry alone still requires the user's opt-in before peeling a possible plate.
      if (((annotations.closed.length > 0 || annotations.open.length > 0) && node.children.length > titleBlocks.length) || isLaserOuterFrame) {
        ev.isFrame = true;
        ev.autoSuggested = false;
        if (ev.reasonCode !== 'border-layer' || !ev.reason) {
          ev.reasonCode = 'sheet-with-title-block';
          ev.reason = 'Sheet border with title block';
        }
      }

      // Honor explicit user opt-in (`frameIgnoreOverrides[frameId] === true`) even after texts are cleaned
      // from the active drawing and `labelled-parts` heuristics no longer fire!
      if (!ev.isFrame) {
        if (manualIgnore === true && node.children.length >= 1) {
          recordedFrameLoops.add(loopIdx);
          frames.push({
            id: frameId,
            entityIds: [...node.loop.sourceEntityIds],
            bbox: node.bbox,
            enclosedPartCount: node.children.length,
            ignored: true,
            autoSuggested: false,
            reasonCode: 'manual',
            reason: 'Ignored by user',
          });
          ignoredFrameLoopIdxs.add(loopIdx);
          if (node.children.length === 1) {
            registerFrame(node.children[0], false);
          }
        }
        return;
      }

      recordedFrameLoops.add(loopIdx);
      // Ambiguous `autoSuggested` candidates stay KEPT (`ignored: false`) until user explicitly checks them;
      // when cascaded directly from an ignored outer `double-border` wrapper (`inheritedAutoIgnore === true`),
      // peel the inner margin border too (even if `profile.ignoreEnclosingFrames` is off) unless user explicitly unchecked it!
      const defaultIgnored = inheritedAutoIgnore
        ? true
        : ev.autoSuggested
          ? false
          : profile.ignoreEnclosingFrames;
      const ignored = manualIgnore !== undefined ? manualIgnore : defaultIgnored;
      frames.push({
        id: frameId,
        entityIds: [...node.loop.sourceEntityIds],
        bbox: node.bbox,
        enclosedPartCount: ev.enclosedCount ?? node.children.length,
        ignored,
        autoSuggested: Boolean(ev.autoSuggested && !inheritedAutoIgnore),
        reasonCode: ev.reasonCode,
        reason: ev.reason,
      });
      if (isRectangular(node)) registerOpenPartsLists(node.bbox, annotations.closed, ignored);
      if (ignored) {
        ignoredFrameLoopIdxs.add(loopIdx);
        ignoreOpenTitleCorners(annotations.open);
        ignoredTitleBlocks.push(...annotations.closed
          .filter((region) => !('parentIdx' in region)).map(({ bbox }) => bbox));
        if (isLaserOuterFrame && laserFrame.titleBBox) ignoredTitleBlocks.push(laserFrame.titleBBox);
        for (const titleIdx of titleBlocks) registerTitleBlock(titleIdx, true);
        if (ev.childWrapperIdx !== undefined) {
          // Peeling an outer double-border (whether auto-ignored on a border layer OR explicitly opted-in by user)
          // also peels its concentric inner margin rectangle in 1 click!
          registerFrame(ev.childWrapperIdx, ev.reasonCode === 'double-border');
        } else if (node.children.length === 1) {
          // When a `BORDER` layer wraps a single layer-0 inner loop (either a second border OR a `CUT` plate),
          // evaluate that inner loop on its own WITHOUT inherited ignore so an inner border gets an opt-in chip
          // while a `CUT` plate stays kept by default!
          registerFrame(node.children[0], false);
        }
      }
    };

    for (let i = 0; i < loops.length; i++) {
      if (loops[i].parentIdx === -1) {
        registerFrame(i);
      }
    }
    if (ignoredPartsListDividers.size > 0) {
      for (const [index, { loop }] of loops.entries()) {
        const ids = loop.sourceEntityIds;
        if (ids.length > 0 && ids.every((id) => ignoredPartsListDividers.has(id))) {
          ignoredFrameLoopIdxs.add(index);
        }
      }
      for (const list of ignoredOpenPartsLists) {
        const independentContourIds = new Set<string>();
        const mixedLoops: { index: number; outsideGrid: string[] }[] = [];
        for (const [index, { loop, bbox }] of loops.entries()) {
          if (ignoredFrameLoopIdxs.has(index) || loop.layer.toUpperCase() !== list.layer ||
              !bboxContainsBBox(list.bbox, bbox, SHEET_EDGE_TOLERANCE)) continue;
          const ids = loop.sourceEntityIds;
          if (ids.length === 0) continue;
          const outsideGrid = ids.filter((id) => !orthogonalSheetStrokes.has(id) || !list.gridIds.has(id));
          if (outsideGrid.length === 0) {
            ignoredFrameLoopIdxs.add(index);
          } else if (outsideGrid.length === ids.length) {
            for (const id of outsideGrid) independentContourIds.add(id);
          } else {
            mixedLoops.push({ index, outsideGrid });
          }
        }
        // Contour chaining tolerates small gaps. Remove a mixed grid loop only
        // when its non-grid strokes already form independent contours.
        for (const mixed of mixedLoops) {
          if (mixed.outsideGrid.every((id) => independentContourIds.has(id))) ignoredFrameLoopIdxs.add(mixed.index);
        }
      }
    }
    if (profile.ignoreEnclosingFrames) {
      for (const { bbox } of hiddenAnnotationContours) {
        if (contextualTitleBounds.has(bbox)) ignoredTitleBlocks.push(bbox);
      }
      for (const contour of hiddenContours) {
        const { bbox } = contour;
        const { width, height } = bboxSize(bbox);
        if (!isRectangular(contour)) continue;
        const enclosed = loops.filter((node, index) =>
          !ignoredFrameLoopIdxs.has(index) && node.area < contour.area * DOUBLE_BORDER_AREA_RATIO &&
          bboxContainsBBox(bbox, node.bbox, SHEET_EDGE_TOLERANCE));
        const enclosesIndependentLayer = enclosed.some(({ loop }) =>
          loop.layer.toUpperCase() !== contour.loop.layer.toUpperCase());
        const ownsLeader = positionEvidence.some(({ text }) => isContourLeader(text, contour.loop.outerPolygon));
        if (enclosesIndependentLayer || (!ownsLeader && (enclosed.some(({ area }) => area <= contour.area * 0.22) ||
          matchesPaperSize(width, height, doc.settings.units)))) hiddenSheetTextBounds.push(bbox);
      }
    }
    if (ignoredTitleBlocks.length > 0 || ignoredOpenPartsLists.length > 0) {
      const ignoredTextBounds = [...ignoredTitleBlocks, ...ignoredOpenPartsLists.map(({ bbox }) => bbox)];
      texts = texts.filter((t) => !ignoredTextBounds.some((bb) => pointInBBox(t.origin ?? t.anchor, bb, 0)));
    }

    // Collect top-level parts from the containment tree (keeping concentric countersink inner circles attached to their parent plate!)
    const consumedWorkingEntityIds = new Set<string>();
    const collectSubtree = (rootIdx: number): number[] => {
      if (!profile.groupHoles) return [rootIdx];
      const outerSpan = Math.max(
        1e-6,
        loops[rootIdx].bbox.maxX - loops[rootIdx].bbox.minX,
        loops[rootIdx].bbox.maxY - loops[rootIdx].bbox.minY,
      );
      const result = [rootIdx];
      for (const ch of loops[rootIdx].children) {
        if (ignoredFrameLoopIdxs.has(ch)) continue;
        result.push(ch);
        // Keep concentric inner circles of countersinks / counterbores / tapped holes with the plate!
        if (loops[ch].children.length > 0 && isConcentricHoleFeature(ch, outerSpan)) {
          for (const gIdx of loops[ch].children) {
            if (!ignoredFrameLoopIdxs.has(gIdx)) result.push(gIdx);
          }
        }
      }
      return result;
    };

    const assignedLoopIdxs = new Set<number>();
    const rootOrder: number[] = [];
    const rootOrderSet = new Set<number>();
    for (let i = 0; i < loops.length; i++) {
      if (ignoredFrameLoopIdxs.has(i)) {
        for (const sid of loops[i].loop.sourceEntityIds) consumedWorkingEntityIds.add(sid);
        continue;
      }
      const pIdx = loops[i].parentIdx;
      const isRoot = pIdx === -1 || ignoredFrameLoopIdxs.has(pIdx);
      if (isRoot) {
        rootOrder.push(i);
        rootOrderSet.add(i);
      }
    }

    // Also promote non-concentric loops nested inside large cutouts (part-in-hole nesting!) as independent parts
    const ownedByRoot = new Set<number>();
    for (const rIdx of rootOrder) {
      for (const mIdx of collectSubtree(rIdx)) ownedByRoot.add(mIdx);
    }
    for (let i = 0; i < loops.length; i++) {
      if (ignoredFrameLoopIdxs.has(i)) continue;
      if (!rootOrderSet.has(i) && !ownedByRoot.has(i)) {
        rootOrder.push(i);
        rootOrderSet.add(i);
      }
    }

    for (const rIdx of rootOrder) {
      if (assignedLoopIdxs.has(rIdx)) continue;
      const memberIdxs = collectSubtree(rIdx).filter((idx) => !assignedLoopIdxs.has(idx));
      if (memberIdxs.length === 0) continue;

      const partEntityIds: string[] = [];
      const partEntities: CadEntity[] = [];
      const insertIds = new Set<string>();
      const seenOrigin = new Set<string>();
      const holePolygons: Point2D[][] = [];

      for (const idx of memberIdxs) {
        assignedLoopIdxs.add(idx);
        const lp = loops[idx].loop;
        if (idx !== rIdx) {
          holePolygons.push(lp.outerPolygon);
        }
        for (const sid of lp.sourceEntityIds) {
          consumedWorkingEntityIds.add(sid);
          if (seenOrigin.has(sid)) continue;
          seenOrigin.add(sid);
          const orig = workingEntById.get(sid);
          if (orig) {
            partEntityIds.push(orig.id);
            // A drafting overshoot cut off to close the outline is left out of the part, as in Nesting.
            partEntities.push(withTrimmedOvershoot(orig, lp.trimmedSourceGeometry?.[sid]));
            const srcIns = insertOriginByEntityId.get(orig.id);
            if (srcIns) insertIds.add(srcIns);
          }
        }
        if (lp.sourceEntityIds.length === 0) {
          for (const e of lp.outerEntities) {
            partEntities.push(e);
            partEntityIds.push(e.id);
          }
        }
      }

      if (partEntities.length === 0) continue;
      const exactBb = computeExactEntitiesBBox(partEntities, workingDoc);
      if (!isBBoxValid(exactBb)) continue;
      const outer = loops[rIdx];
      // Any cut layer can lose its labels during cleanup. The part index alone
      // cannot identify the same plate after a selection or a new analysis.
      workingClusters.push({
        id: `part-${outer.loop.id}`,
        entityIds: partEntityIds,
        entities: partEntities,
        sourceInsertIds: insertIds,
        bbox: exactBb,
        area: outer.area,
        holeCount: Math.max(0, memberIdxs.length - 1),
        stockName: outer.loop.sourceEntityIds.length === 1
          ? workingEntById.get(outer.loop.sourceEntityIds[0])?.cutListMeta?.partName?.trim() : undefined,
        outerPolygon: outer.loop.outerPolygon,
        isFrameContour: isFrameOrTitleLayer(outer.loop.layer),
        contourKey: splitArchiveContour(outer.loop.layer, outer.bbox, outer.area, doc.settings.units),
        contourShape: contourShapes.get(outer.bbox) ??
          splitArchiveShape(outer.loop.layer, outer.bbox, outer.loop.outerPolygon, doc.settings.units),
        restoredContourKey: splitArchives.size ? findContourArchive(outer)?.contour : undefined,
        holePolygons,
      });
    }

    // Attach remaining unconsumed geometric entities (bend lines, etch marks, centerlines, hatches)
    // Prefer exact polygon containment, then highest overlap fraction (never attaching giant frame lines to tiny parts!)
    const ignoredLaserIds = new Set<string>();
    if (laserFrame.allIds.size > 0 && frames.some((fr) => fr.ignored && fr.entityIds.some((id) => laserFrame.outerIds.has(id)))) {
      for (const id of laserFrame.allIds) ignoredLaserIds.add(id);
    }
    const leftover: CadEntity[] = [];
    for (const ent of geoEntities) {
      if (consumedWorkingEntityIds.has(ent.id)) continue;
      if (ignoredLaserIds.has(ent.id)) continue;
      const bb = entityBBox(ent, workingDoc);
      if (!isBBoxValid(bb)) continue;
      if (ignoredTitleBlocks.some((title) => bboxContainsBBox(title, bb, 1e-3))) continue;
      if (ignoredPartsListDividers.has(ent.id)) continue;
      if (ignoredOpenPartsLists.some(({ bbox, layer }) =>
        ent.layer.toUpperCase() === layer && bboxContainsBBox(bbox, bb, SHEET_EDGE_TOLERANCE))) continue;
      const center = bboxCenter(bb);
      if (ignoredTitleDividers.has(ent.id) && !workingClusters.some((cluster) =>
        bboxContainsBBox(cluster.bbox, bb) && cluster.outerPolygon && pointInPolygon(center, cluster.outerPolygon))) continue;
      const entSz = bboxSize(bb);
      const entArea = Math.max(1e-9, entSz.width * entSz.height);

      let bestClusterIdx = -1;
      let bestScore = -Infinity;

      for (let ci = 0; ci < workingClusters.length; ci++) {
        const cl = workingClusters[ci];
        const clSz = bboxSize(cl.bbox);
        // Never let a giant stray line/border (much larger than a part) attach to a small part
        if (
          entSz.width > Math.max(clSz.width * 1.5, clSz.width + effectiveGap * 4) ||
          entSz.height > Math.max(clSz.height * 1.5, clSz.height + effectiveGap * 4)
        ) {
          continue;
        }
        const insidePoly = cl.outerPolygon ? pointInPolygon(center, cl.outerPolygon) : false;
        const nearBBox = bboxesOverlapWithGap(cl.bbox, bb, effectiveGap);
        if (!insidePoly && !nearBBox) continue;

        const overlapFrac = bboxOverlapArea(cl.bbox, bb) / entArea;
        // Strongly prefer polygon containment + higher overlap fraction; break ties by smaller area
        const score = (insidePoly ? 1000 : 0) + overlapFrac * 100 - Math.log10(Math.max(1, cl.area));
        if (score > bestScore) {
          bestScore = score;
          bestClusterIdx = ci;
        }
      }

      if (bestClusterIdx >= 0) {
        const cl = workingClusters[bestClusterIdx];
        cl.entityIds.push(ent.id);
        cl.entities.push(ent);
        const srcIns = insertOriginByEntityId.get(ent.id);
        if (srcIns) cl.sourceInsertIds.add(srcIns);
        mergeBBox(cl.bbox, bb);
      } else if (bendGeoEntityIds.has(ent.id)) {
        // A stray bend line outside any part never becomes a phantom part (opdel-emner-ramme-03).
        noteFiltered('bend', ent.layer);
      } else {
        leftover.push(ent);
      }
    }

    if (leftover.length > 0) {
      workingClusters.push(
        ...buildProximityClusters(workingDoc, leftover, effectiveGap, 'open', insertOriginByEntityId),
      );
    }

    // Outlines a few small gaps keep from closing: reported on the part holding their lines, with the parts (holes) that
    // lie inside, so the user can close them explicitly. Geometry is never changed here. Lines inside blocks are left
    // out: a closing line cannot be drawn into the block from here.
    if (profile.autoChainOpenContours) {
      const outlines = findOpenOutlines(geoEntities.filter((e) => !insertOriginByEntityId.has(e.id)), workingDoc);
      if (outlines.length > 0) {
        const clusterByEntity = new Map<string, WorkingPartCluster>();
        for (const cl of workingClusters) for (const id of cl.entityIds) clusterByEntity.set(id, cl);
        for (const outline of outlines) {
          const votes = new Map<WorkingPartCluster, number>();
          for (const id of outline.entityIds) {
            const cl = clusterByEntity.get(id);
            if (cl) votes.set(cl, (votes.get(cl) ?? 0) + 1);
          }
          let owner: WorkingPartCluster | undefined;
          for (const [cl, n] of votes) if (!owner || n > (votes.get(owner) ?? 0)) owner = cl;
          if (!owner) continue;
          const outlineArea = Math.abs(polygonArea(outline.closedPolygon));
          const enclosed = workingClusters.filter((cl) => cl !== owner && !votes.has(cl) && cl.outerPolygon &&
            cl.area < outlineArea && bboxContainsBBox(outline.bbox, cl.bbox, effectiveGap) &&
            cl.outerPolygon.every((pt) => pointInsideOrOnPolygon(pt, outline.closedPolygon)));
          const insideOwn = Boolean(owner.outerPolygon) && outlineArea < owner.area &&
            outline.closedPolygon.every((pt) => pointInsideOrOnPolygon(pt, owner!.outerPolygon!));
          owner.outlinesInsideOwnOutline = (owner.outlinesInsideOwnOutline ?? true) && insideOwn;
          owner.outlineGaps = [...(owner.outlineGaps ?? []), ...outline.gaps];
          owner.enclosedClusterIds = [...new Set([...(owner.enclosedClusterIds ?? []), ...enclosed.map((cl) => cl.id)])];
        }
      }
    }
  }

  // Optionally attach overlapping DIMENSION entities to their owning part when keepDimensions is enabled
  if (profile.keepDimensions && workingClusters.length > 0) {
    for (const ent of doc.entities) {
      if (ent.type !== 'dimension') continue;
      if (scopeIds && !scopeIds.has(ent.id)) continue;
      if (!isEntityVisible(ent, doc) || excludedSet.has(ent.layer.toUpperCase())) continue;
      const dbb = entityBBox(ent, doc);
      if (!isBBoxValid(dbb)) continue;
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let ci = 0; ci < workingClusters.length; ci++) {
        const d = bboxDistance(dbb, workingClusters[ci].bbox);
        const clSpan = Math.max(
          workingClusters[ci].bbox.maxX - workingClusters[ci].bbox.minX,
          workingClusters[ci].bbox.maxY - workingClusters[ci].bbox.minY,
        );
        if (d <= Math.max(clSpan * 0.6, effectiveGap * 4) && d < bestDist) {
          bestDist = d;
          bestIdx = ci;
        }
      }
      if (bestIdx >= 0) {
        workingClusters[bestIdx].entityIds.push(ent.id);
        workingClusters[bestIdx].entities.push(ent);
      }
    }
  }

  // Deterministic, boundary-stable reading-order sort: greedy top-to-bottom row clustering, left-to-right per row
  if (workingClusters.length > 1) {
    const heights = workingClusters.map((c) => Math.max(1e-6, c.bbox.maxY - c.bbox.minY)).sort((a, b) => a - b);
    const rowBand = Math.max(1, heights[Math.floor(heights.length / 2)] * 0.55);
    workingClusters.sort((a, b) => b.bbox.maxY - a.bbox.maxY || a.bbox.minX - b.bbox.minX);
    const rows: WorkingPartCluster[][] = [];
    for (const cl of workingClusters) {
      const lastRow = rows[rows.length - 1];
      if (lastRow && lastRow[0].bbox.maxY - cl.bbox.maxY <= rowBand) {
        lastRow.push(cl);
      } else {
        rows.push([cl]);
      }
    }
    const ordered: WorkingPartCluster[] = [];
    for (const row of rows) {
      row.sort((a, b) => a.bbox.minX - b.bbox.minX || b.bbox.maxY - a.bbox.maxY);
      ordered.push(...row);
    }
    workingClusters = ordered;
  }

  // Apply user manual part merges (storing mergedFromIds explicitly so `+` in layer names never breaks!)
  if (overrides.mergedGroups && overrides.mergedGroups.length > 0) {
    const byId = new Map<string, WorkingPartCluster>();
    for (const cl of workingClusters) byId.set(cl.id, cl);
    const consumed = new Set<string>();
    const nextClusters: WorkingPartCluster[] = [];

    for (let gIdx = 0; gIdx < overrides.mergedGroups.length; gIdx++) {
      const group = overrides.mergedGroups[gIdx];
      const validMembers = group
        .map((id) => byId.get(id))
        .filter((c): c is WorkingPartCluster => Boolean(c && !consumed.has(c.id)));
      if (validMembers.length < 2) continue;
      const bb = emptyBBox();
      const entityIds: string[] = [];
      const entities: CadEntity[] = [];
      const sourceInsertIds = new Set<string>();
      const seenE = new Set<string>();
      let area = 0;
      let holeCount = 0;
      const outlineGaps: OutlineGap[] = [];
      const enclosedClusterIds = new Set<string>();
      let outlinesInsideOwnOutline = true;
      for (const m of validMembers) {
        outlineGaps.push(...(m.outlineGaps ?? []));
        if (m.outlineGaps && m.outlineGaps.length > 0 && !m.outlinesInsideOwnOutline) outlinesInsideOwnOutline = false;
        for (const id of m.enclosedClusterIds ?? []) enclosedClusterIds.add(id);
        consumed.add(m.id);
        mergeBBox(bb, m.bbox);
        area += m.area;
        for (const insId of m.sourceInsertIds) sourceInsertIds.add(insId);
        for (let i = 0; i < m.entities.length; i++) {
          const eid = m.entityIds[i] ?? m.entities[i].id;
          if (seenE.has(eid)) continue;
          seenE.add(eid);
          entityIds.push(eid);
          entities.push(m.entities[i]);
        }
      }
      // A member lying inside another member's outline lies within its (gross) area already. Inside an odd number of
      // members it is cut as a hole of the merged part, and its own holes become islands; inside an even number it is
      // an island within such a hole and keeps its holes.
      for (const inner of validMembers) {
        let depth = 0;
        for (const outer of validMembers) if (outer !== inner && clusterEnclosesCluster(outer, inner)) depth++;
        if (depth > 0) area -= inner.area;
        holeCount += depth % 2 === 1 ? 1 : inner.holeCount;
      }
      const memberIds = validMembers.map((m) => m.id);
      for (const mid of memberIds) mergedIdByMemberId.set(mid, `merged-${memberIds.join('+')}`);
      nextClusters.push({
        id: `merged-${memberIds.join('+')}`,
        entityIds,
        entities,
        sourceInsertIds,
        bbox: bb,
        area,
        holeCount,
        mergedFromIds: memberIds,
        outlineGaps: outlineGaps.length > 0 ? outlineGaps : undefined,
        enclosedClusterIds: outlineGaps.length > 0 ? [...enclosedClusterIds].filter((id) => !memberIds.includes(id)) : undefined,
        outlinesInsideOwnOutline: outlineGaps.length > 0 ? outlinesInsideOwnOutline : undefined,
      });
    }

    for (const cl of workingClusters) {
      if (!consumed.has(cl.id)) nextClusters.push(cl);
    }
    workingClusters = nextClusters;
  }

  // Compute effective auto text search distance from median part dimension
  let effectiveSearchDistance: number;
  if (profile.textSearchDistance === 'auto') {
    if (workingClusters.length === 0) {
      effectiveSearchDistance = 50 / (UNIT_TO_MM[doc.settings.units] ?? 1);
    } else {
      const spans = workingClusters
        .map((c) => {
          const sz = bboxSize(c.bbox);
          return Math.max(sz.width, sz.height);
        })
        .sort((a, b) => a - b);
      const med = spans[Math.floor(spans.length / 2)] || 100;
      effectiveSearchDistance = Math.max(med * 0.85, 25 / (UNIT_TO_MM[doc.settings.units] ?? 1));
    }
  } else {
    effectiveSearchDistance = profile.textSearchDistance;
  }

  // Build O(1) lookup maps for parts and block INSERT ownership
  const partClusterById = new Map<string, WorkingPartCluster>();
  const clusterByInsertId = new Map<string, WorkingPartCluster[]>();
  /** A part merged into another: the merged part it is exported in. */
  const mergedPartOfMember = new Map<string, string>();
  for (const cl of workingClusters) {
    partClusterById.set(cl.id, cl);
    for (const memberId of cl.mergedFromIds ?? []) mergedPartOfMember.set(memberId, cl.id);
    for (const insId of cl.sourceInsertIds) {
      const list = clusterByInsertId.get(insId);
      if (list) list.push(cl);
      else clusterByInsertId.set(insId, [cl]);
    }
  }

  const partTextMap = new Map<string, DetectedTextItem[]>();
  for (const cl of workingClusters) partTextMap.set(cl.id, []);

  // Build chained closed loops (with exact polygons) + remaining open bboxes for unselected out-of-scope geometry so:
  // 1) 4 separate LINEs of a sheet border chain into ONE enclosing loop (never stealing adjacent labels!)
  // 2) An unselected rectangular OR circular/non-rectangular cutout enclosing a selected nested part acts as a strict barrier against outer-plate labels!
  const outOfScopeGeoShapes: Array<{ bbox: BBox; polygon?: Point2D[] }> = [];
  if (outOfScopeGeoEntities.length > 0) {
    const outConsumedIds = new Set<string>();
    for (const lp of outOfScopeContours) {
      const lbb = bboxFromPoints(lp.outerPolygon);
      if (isBBoxValid(lbb)) {
        outOfScopeGeoShapes.push({
          bbox: lbb,
          polygon: lp.outerPolygon.length >= 3 ? lp.outerPolygon : undefined,
        });
      }
      for (const sid of lp.sourceEntityIds) outConsumedIds.add(sid);
    }
    for (const ent of outOfScopeGeoEntities) {
      if (outConsumedIds.has(ent.id)) continue;
      const obb = entityBBox(ent, explodeDoc);
      if (isBBoxValid(obb)) outOfScopeGeoShapes.push({ bbox: obb });
    }
  }

  // Helper: returns true if an unselected text belongs to an unselected neighbour or outer enclosing plate!
  const isCloserToUnselectedNeighbour = (
    textItem: DetectedTextItem,
    targetCluster: WorkingPartCluster,
    distToTarget: number,
  ): boolean => {
    if (!scopeIds || outOfScopeGeoShapes.length === 0) return false;
    // A window can catch a neighbour's label without its part. Only an INSERT owns its text directly.
    if (textItem.sourceInsertId && scopeIds.has(textItem.sourceInsertId)) return false;
    const targetCenter = bboxCenter(targetCluster.bbox);
    const targetSamplePt = targetCluster.outerPolygon?.[0];
    const originPt = textItem.origin ?? textItem.anchor;
    // Nudge at most 1e-4 mm from CAD insertion origin toward bbox center so text anchored right on a cutout edge resolves cleanly,
    // while labels just 0.1 mm outside a circular cutout (e.g. (89.9, 99)) NEVER drift across the arc!
    const dxO = textItem.anchor.x - originPt.x;
    const dyO = textItem.anchor.y - originPt.y;
    const lenO = Math.hypot(dxO, dyO);
    const epsNudge = lenO > 1e-6 ? Math.min(1e-4, lenO * 0.01) / lenO : 0;
    const textOriginSample: Point2D = {
      x: originPt.x + dxO * epsNudge,
      y: originPt.y + dyO * epsNudge,
    };
    const targetAnchorDist = pointToBBoxDistance(textItem.anchor, targetCluster.bbox);
    let minOutDist = Infinity;
    let minOutAnchorDist = Infinity;
    for (const shape of outOfScopeGeoShapes) {
      const obb = shape.bbox;
      const bboxWrapsTarget = bboxContainsBBox(obb, targetCluster.bbox, 1e-3);
      const wrapsTarget =
        bboxWrapsTarget &&
        (!shape.polygon ||
          pointInPolygon(targetCenter, shape.polygon) ||
          (targetSamplePt !== undefined && pointInPolygon(targetSamplePt, shape.polygon)));
      if (wrapsTarget) {
        // If an unselected enclosing loop (e.g. a rectangular OR circular plate cutout!) wraps the selected nested part,
        // a label placed OUTSIDE that exact loop polygon belongs to the outer plate — NEVER let it cross the cutout barrier!
        const originInside =
          pointInBBox(textOriginSample, obb, 1e-3) &&
          (!shape.polygon || pointInPolygon(textOriginSample, shape.polygon));
        if (!originInside) {
          return true;
        }
        // If the label's insertion origin sits inside the enclosing wrapper (sheet border or cutout around the part + its label),
        // don't let the wrapper compete against the part's own label!
        continue;
      }
      const d =
        textItem.kind === 'leader'
          ? pointToBBoxDistance(textItem.anchor, obb)
          : bboxDistance(textItem.bbox, obb);
      const ad = pointToBBoxDistance(textItem.anchor, obb);
      if (d < minOutDist) minOutDist = d;
      if (ad < minOutAnchorDist) minOutAnchorDist = ad;
    }
    return (
      minOutDist < distToTarget - 1e-6 ||
      (minOutDist <= distToTarget + 1e-6 && minOutAnchorDist < targetAnchorDist - 1e-6)
    );
  };

  const ignoredSheetBounds = [...hiddenSheetTextBounds, ...frames.filter((frame) => frame.ignored &&
    frame.reasonCode !== 'title-block' && frame.reasonCode !== 'parts-list').map(({ bbox }) => bbox)];
  const isOnPart = (point: Point2D) => workingClusters.some((cluster) =>
    cluster.outerPolygon && pointInsideOrOnPolygon(point, cluster.outerPolygon));
  const maxStackDist = effectiveSearchDistance * 1.35;
  const rowSpacingFloor = 25 / (UNIT_TO_MM[doc.settings.units] ?? 1);
  const edgePositionRows = texts.flatMap((text) => {
    if (text.kind !== 'text' && text.kind !== 'mtext') return [];
    if (!PLATE_POSITION_RE.test(text.cleanText) || !PART_NAME_PATTERNS[0].test(text.cleanText)) return [];
    const point = text.origin ?? text.anchor;
    const height = text.lineHeight ?? 0;
    const sheet = ignoredSheetBounds.find((bbox) => pointInBBox(point, bbox) &&
      Math.min(point.x - bbox.minX, bbox.maxX - point.x, Math.abs(bbox.maxX - text.bbox.maxX)) <=
      Math.max(4 * height, (bbox.maxX - bbox.minX) * 0.1));
    if (!sheet || isOnPart(point)) return [];
    let nearest: WorkingPartCluster | undefined;
    let nearestDistance = maxStackDist + Math.max(8 * height, rowSpacingFloor);
    let nearestOriginDistance = Infinity;
    for (const cluster of workingClusters) {
      const distance = bboxDistance(text.bbox, cluster.bbox);
      const originDistance = pointToBBoxDistance(point, cluster.bbox);
      if (distance < nearestDistance || (distance === nearestDistance && originDistance < nearestOriginDistance)) {
        nearest = cluster;
        nearestDistance = distance;
        nearestOriginDistance = originDistance;
      }
    }
    if (!nearest || isCloserToUnselectedNeighbour(text, nearest, nearestDistance)) return [];
    return [{ text, point, height, sheet, nearest, nearestDistance }];
  });
  const stackedSheetRows = new Set<string>();
  for (let index = 0; index < edgePositionRows.length; index++) {
    const row = edgePositionRows[index];
    for (let next = index + 1; next < edgePositionRows.length; next++) {
      const other = edgePositionRows[next];
      if (row.sheet !== other.sheet || row.text.layer !== other.text.layer || row.nearest !== other.nearest) continue;
      if (row.nearestDistance > maxStackDist && other.nearestDistance > maxStackDist) continue;
      const height = Math.max(row.height, other.height);
      const spacing = Math.abs(row.point.y - other.point.y);
      if (Math.abs(row.point.x - other.point.x) > height || spacing <= height ||
          spacing > Math.max(8 * height, rowSpacingFloor)) continue;
      // Separate parts can have their own aligned labels. Stacked rows competing for
      // the same contour at the margin are a sheet table rather than two part labels.
      stackedSheetRows.add(row.text.id);
      stackedSheetRows.add(other.text.id);
    }
  }
  const sheetNoteIds = new Set(texts.filter((t) => {
    if (t.kind !== 'text' && t.kind !== 'mtext' && t.kind !== 'leader') return false;
    if (SHEET_NOTE_RE.test(t.cleanText) || stackedSheetRows.has(t.id)) return true;
    const lines = t.cleanText.split('\n').map((line) => line.trim());
    if (lines.some(isPositionRangeNote)) return true;
    const hasDrawingField = lines.some((line) => TITLE_FIELD_RE.test(line) || TITLE_DRAWING_FIELD_RE.test(line));
    const anchor = t.origin ?? t.anchor;
    if (isOnPart(anchor)) return false;
    if (
      (t.kind === 'text' || t.kind === 'mtext') &&
      ORDER_SHEET_HEADER_RE.test(t.cleanText.trim()) &&
      !QTY_PATTERNS.some((re) => re.test(t.cleanText))
    ) {
      return true;
    }
    if (hasDrawingField && profile.ignoreEnclosingFrames && isFrameOrTitleLayer(t.layer)) return true;
    const positionLine = lines.find((line) => PLATE_POSITION_RE.test(line));
    const position = positionLine ? PART_NAME_PATTERNS[0].exec(positionLine) : null;
    const isProcess = Boolean(positionLine && position && isPositionProcessNote(positionLine, position));
    const height = t.lineHeight ?? 0;
    const edgeMargin = t.kind === 'leader' ? contourLeaderTolerance(t, doc.settings.units) : (isProcess ? 6 : 4) * height;
    const edgeSheet = ignoredSheetBounds.find((bbox) => pointInBBox(anchor, bbox, edgeMargin) &&
      Math.min(Math.abs(anchor.x - bbox.minX), Math.abs(bbox.maxX - anchor.x),
        Math.abs(anchor.y - bbox.minY), Math.abs(bbox.maxY - anchor.y)) <= edgeMargin);
    if (!edgeSheet) return false;
    if (t.kind === 'leader') return !workingClusters.some((cluster) =>
      cluster.outerPolygon && distanceToContour(anchor, cluster.outerPolygon) <= edgeMargin);
    if (hasDrawingField || isProcess) return true;
    const numberField = lines.find((line) => TITLE_PART_NUMBER_RE.test(line));
    if (numberField) {
      const match = PART_NAME_PATTERNS[0].exec(numberField);
      const hasDescription = match && numberField.slice(match.index + match[0].length).trim();
      const production = hasDescription ? PART_METADATA_PATTERNS : [...QTY_PATTERNS, ...THICKNESS_PATTERNS];
      if (!lines.some((line) => production.some((pattern) => pattern.test(line)))) return true;
    }
    if (!position) return false;
    const bbox = edgeSheet;
    const horizontalEdge = Math.min(anchor.y - bbox.minY, bbox.maxY - anchor.y);
    const verticalEdge = Math.min(anchor.x - bbox.minX, bbox.maxX - anchor.x);
    // A row running along the sheet margin needs a nearby part in the same
    // column. A fitting caption can start slightly outside its part's edge.
    const nearHorizontalEdge = horizontalEdge <= verticalEdge || horizontalEdge <= 6 * height;
    return nearHorizontalEdge && !workingClusters.some(({ bbox: partBounds }) => {
      if (pointToBBoxDistance(anchor, partBounds) <= horizontalEdge) return true;
      // Captions can extend into the part's column at a sheet corner.
      const overlapX = Math.min(t.bbox.maxX, partBounds.maxX) - Math.max(t.bbox.minX, partBounds.minX);
      const gapY = Math.max(partBounds.minY - anchor.y, anchor.y - partBounds.maxY, 0);
      if (overlapX > 0 && overlapX >= height && horizontalEdge > edgeMargin && gapY <= horizontalEdge) return true;
      if (bboxDistance(t.bbox, partBounds) > edgeMargin) return false;
      if (gapY === 0) return true;
      if (anchor.x >= partBounds.minX && anchor.x <= partBounds.maxX) return true;
      const center = (partBounds.minX + partBounds.maxX) / 2;
      return t.bbox.minX <= center && center <= t.bbox.maxX &&
        t.bbox.maxX - t.bbox.minX <= partBounds.maxX - partBounds.minX;
    });
  }).map((t) => t.id));
  const noStackTextIds = new Set<string>();
  const detachedHeadings: Array<{ text: DetectedTextItem; partId: string; distance: number }> = [];

  // Associate texts to parts
  for (const textItem of texts) {
    // 1. Explicit manual override takes highest precedence
    if (overrides.textAssignments && Object.prototype.hasOwnProperty.call(overrides.textAssignments, textItem.id)) {
      const targetId = overrides.textAssignments[textItem.id];
      if (targetId && partClusterById.has(targetId)) {
        textItem.assignedPartId = targetId;
        textItem.distanceToPart = bboxDistance(textItem.bbox, partClusterById.get(targetId)!.bbox);
        textItem.matchReason = 'manual';
        partTextMap.get(targetId)!.push(textItem);
      } else {
        textItem.assignedPartId = null;
        textItem.distanceToPart = null;
        textItem.matchReason = 'unassigned';
      }
      continue;
    }

    if (sheetNoteIds.has(textItem.id)) continue;

    // 2. Block attribute or internal block text (in by-block mode) belongs directly to its INSERT's part
    if (textItem.kind === 'attrib') {
      const owners = clusterByInsertId.get(textItem.sourceEntityId);
      if (owners && owners.length === 1) {
        const ownerCluster = owners[0];
        textItem.assignedPartId = ownerCluster.id;
        textItem.distanceToPart = 0;
        textItem.matchReason = 'attrib';
        partTextMap.get(ownerCluster.id)!.push(textItem);
        continue;
      }
    }
    if (profile.detectionMode === 'by-block' && textItem.sourceInsertId) {
      const owners = clusterByInsertId.get(textItem.sourceInsertId);
      if (owners && owners.length === 1) {
        const ownerCluster = owners[0];
        textItem.assignedPartId = ownerCluster.id;
        textItem.distanceToPart = bboxDistance(textItem.bbox, ownerCluster.bbox);
        textItem.matchReason = 'nearest';
        partTextMap.get(ownerCluster.id)!.push(textItem);
        continue;
      }
    }

    // 3. Spatial + directional matching
    let bestPartId: string | null = null;
    let bestScore = Infinity;
    let bestOriginAnchorDist = Infinity;
    let bestArea = Infinity;
    let bestRawDist = Infinity;
    let bestReason: DetectedTextItem['matchReason'] = 'unassigned';
    let bestContainingHolePoly: Point2D[] | undefined;
    const matchOriginPt = textItem.origin ?? textItem.anchor;
    const isLeader = textItem.kind === 'leader';

    for (const cl of workingClusters) {
      const rawDist = isLeader ? pointToBBoxDistance(textItem.anchor, cl.bbox) : bboxDistance(textItem.bbox, cl.bbox);
      const containsAnchor = isLeader ? pointInsideOrOnPolygon : pointInPolygon;
      const inOuter = cl.outerPolygon ? containsAnchor(textItem.anchor, cl.outerPolygon) : pointInBBox(textItem.anchor, cl.bbox);
      // A text inside a cutout/hole of a ring part is NOT inside the outer ring's solid body (protects part-in-hole nesting!)
      const containingHolePoly =
        inOuter && cl.holePolygons && cl.holePolygons.length > 0
          ? cl.holePolygons.find(
              (hp) =>
                pointInPolygon(textItem.anchor, hp) ||
                (textItem.origin !== undefined && pointInPolygon(textItem.origin, hp)),
            )
          : undefined;
      const inHole = Boolean(containingHolePoly);
      const isInside = inOuter && (!inHole || isLeader);

      if (profile.textDirection === 'inside' && !isInside) continue;
      if (!isInside && rawDist > effectiveSearchDistance) continue;

      const partCenter = bboxCenter(cl.bbox);
      const dx = textItem.anchor.x - partCenter.x;
      const dy = textItem.anchor.y - partCenter.y;
      const xOverlap = Math.max(0, Math.min(textItem.bbox.maxX, cl.bbox.maxX) - Math.max(textItem.bbox.minX, cl.bbox.minX));
      const yOverlap = Math.max(0, Math.min(textItem.bbox.maxY, cl.bbox.maxY) - Math.max(textItem.bbox.minY, cl.bbox.minY));

      let dirPenalty = 1.0;
      if (!isInside && profile.textDirection === 'below') {
        if (textItem.anchor.y > cl.bbox.minY + (cl.bbox.maxY - cl.bbox.minY) * 0.25) continue;
        dirPenalty = xOverlap > 0 ? 0.55 : dy <= 0 ? 0.85 : 2.5;
      } else if (!isInside && profile.textDirection === 'above') {
        if (textItem.anchor.y < cl.bbox.maxY - (cl.bbox.maxY - cl.bbox.minY) * 0.25) continue;
        dirPenalty = xOverlap > 0 ? 0.55 : dy >= 0 ? 0.85 : 2.5;
      } else if (!isInside && profile.textDirection === 'right') {
        if (textItem.anchor.x < cl.bbox.maxX - (cl.bbox.maxX - cl.bbox.minX) * 0.25) continue;
        dirPenalty = yOverlap > 0 ? 0.55 : dx >= 0 ? 0.85 : 2.5;
      } else if (!isInside && profile.textDirection === 'left') {
        if (textItem.anchor.x > cl.bbox.minX + (cl.bbox.maxX - cl.bbox.minX) * 0.25) continue;
        dirPenalty = yOverlap > 0 ? 0.55 : dx <= 0 ? 0.85 : 2.5;
      }

      let score = rawDist * dirPenalty + (inHole ? 1e-2 : 0);
      let reason: DetectedTextItem['matchReason'] = 'nearest';
      if (isLeader) {
        // A leader can point to an edge or hole. Prefer the smallest containing part.
        score = isInside ? -2 / Math.max(1, cl.area) : rawDist * 0.5;
        reason = 'leader';
      } else if (isInside) {
        score = -1 / Math.max(1, cl.area);
        reason = 'inside';
      }

      // When two exterior parts tie on bbox distance (e.g. a wide label under Part 1 whose tail grazes Part 2),
      // prefer the part closest to the text's CAD insertion origin + center BEFORE falling back to smaller area!
      const originAnchorDist =
        pointToBBoxDistance(matchOriginPt, cl.bbox) + pointToBBoxDistance(textItem.anchor, cl.bbox);
      const scoreEps = score >= 0 && bestScore >= 0 ? 1e-6 : 1e-12;
      const scoreBetter = score < bestScore - scoreEps;
      const scoreTied = Math.abs(score - bestScore) <= scoreEps;
      const tieBetter =
        score >= 0
          ? originAnchorDist < bestOriginAnchorDist - 1e-6 ||
            (Math.abs(originAnchorDist - bestOriginAnchorDist) <= 1e-6 && cl.area < bestArea)
          : cl.area < bestArea;

      if (scoreBetter || (scoreTied && tieBetter)) {
        bestScore = score;
        bestOriginAnchorDist = originAnchorDist;
        bestArea = cl.area;
        bestRawDist = isInside ? 0 : rawDist;
        bestPartId = cl.id;
        bestReason = reason;
        bestContainingHolePoly = containingHolePoly;
      }
    }

    // In selection-scoped mode, NEVER steal an unselected text that belongs to an unselected neighbouring part,
    // an outer plate across a cutout barrier, OR an unselected nested blank sitting inside a selected plate's cutout!
    if (bestPartId) {
      const bestCl = partClusterById.get(bestPartId);
      const fromSelectedInsert = Boolean(textItem.sourceInsertId && scopeIds?.has(textItem.sourceInsertId));
      let stolenFromNestedBlankInHole = false;
      if (bestContainingHolePoly && scopeIds && !fromSelectedInsert && outOfScopeGeoShapes.length > 0) {
        const holeBBox = bboxFromPoints(bestContainingHolePoly);
        stolenFromNestedBlankInHole = outOfScopeGeoShapes.some((shape) => {
          if (!bboxContainsBBox(holeBBox, shape.bbox, 1e-3)) return false;
          const sp = shape.polygon?.[0] ?? bboxCenter(shape.bbox);
          return pointInPolygon(sp, bestContainingHolePoly!);
        });
      }
      if (
        stolenFromNestedBlankInHole ||
        (bestCl && isCloserToUnselectedNeighbour(textItem, bestCl, bestRawDist))
      ) {
        noStackTextIds.add(textItem.id);
        bestPartId = null;
      }
    }

    if (bestPartId) {
      if (bestScore >= 0 && (EDGE_NOTE_RE.test(textItem.cleanText) || LOCAL_NOTE_RE.test(textItem.cleanText))) {
        continue; // Only a nearby stacked label can connect an otherwise ambiguous annotation.
      }
      if (
        profile.textSearchDistance === 'auto' && MATERIAL_HEADING_RE.test(textItem.cleanText) &&
        !PART_NAME_PATTERNS.some((re) => re.test(textItem.cleanText)) &&
        !QTY_PATTERNS.some((re) => re.test(textItem.cleanText)) &&
        bestRawDist > 4 * (textItem.bbox.maxY - textItem.bbox.minY)
      ) {
        detachedHeadings.push({ text: textItem, partId: bestPartId, distance: bestRawDist });
        continue;
      }
      textItem.assignedPartId = bestPartId;
      textItem.distanceToPart = bestRawDist;
      textItem.matchReason = bestReason;
      partTextMap.get(bestPartId)!.push(textItem);
    }
  }

  const sheetDefaultCandidateIds = new Set<string>(sheetNoteIds);
  const partsWithDetachedHeadings = new Set(detachedHeadings.map(({ partId }) => partId));
  const isLoneHeadingOnMultiPartSheet = workingClusters.length > 1 && partsWithDetachedHeadings.size === 1;
  for (const { text, partId, distance } of detachedHeadings) {
    const labels = partTextMap.get(partId)!;
    const hasCloserPartLabel = labels.some((label) => label.distanceToPart !== null && label.distanceToPart < distance &&
      (PART_NAME_PATTERNS.some((re) => re.test(label.cleanText)) ||
        PART_METADATA_PATTERNS.some((re) => re.test(label.cleanText))));
    if (hasCloserPartLabel || isLoneHeadingOnMultiPartSheet) {
      noStackTextIds.add(text.id);
      sheetDefaultCandidateIds.add(text.id);
      continue;
    }
    text.assignedPartId = partId;
    text.distanceToPart = distance;
    text.matchReason = 'nearest';
    labels.push(text);
  }

  // 3b. Keep a stacked multi-line label together. A callout such as "3 stk Flad 15x75x685" over "S355"
  // placed between two parts can have its top line nearer the part above and its bottom line nearer the
  // part below; the label as a whole belongs to the part it is nearest to. Deliberately narrow: only
  // spatially matched free text with the Smart parser, only lines closer to each other than to their parts,
  // only a block sitting between exactly two parts on opposite sides, never when two lines carry the same
  // kind of field (then they are separate labels), never adding a field the destination part already has,
  // and never past the search distance.
  if (workingClusters.length > 1 && texts.length > 1 && profile.textDirection === 'any' &&
    profile.parseMode === 'smart-auto') {
    const lineItems = texts.filter((t) =>
      (t.kind === 'text' || t.kind === 'mtext') && t.matchReason === 'nearest' && t.assignedPartId &&
      !t.sourceInsertId && !t.cleanText.includes('\n')).sort((a, b) => a.bbox.minX - b.bbox.minX);
    const maxLineH = lineItems.reduce((m, t) => Math.max(m, t.bbox.maxY - t.bbox.minY), 1e-3);
    const labelDsu = createDisjointSet(lineItems.length);
    for (let i = 0; i < lineItems.length; i++) {
      const a = lineItems[i];
      for (let j = i + 1; j < lineItems.length; j++) {
        const b = lineItems[j];
        if (b.bbox.minX - a.bbox.minX > maxLineH) break;
        if (a.layer !== b.layer) continue;
        const refH = Math.max(1e-3, a.bbox.maxY - a.bbox.minY, b.bbox.maxY - b.bbox.minY);
        const vGap = Math.max(a.bbox.minY - b.bbox.maxY, b.bbox.minY - a.bbox.maxY, 0);
        if (vGap > refH * 2.2 || Math.abs(a.bbox.minX - b.bbox.minX) > refH) continue;
        // Lines of one label sit closer to each other than to the parts; otherwise they are two labels.
        if (!(vGap < (a.distanceToPart ?? 0) && vGap < (b.distanceToPart ?? 0))) continue;
        labelDsu.union(i, j);
      }
    }
    const labelBlocks = new Map<number, DetectedTextItem[]>();
    for (let i = 0; i < lineItems.length; i++) {
      const root = labelDsu.find(i);
      const block = labelBlocks.get(root);
      if (block) block.push(lineItems[i]);
      else labelBlocks.set(root, [lineItems[i]]);
    }
    // Field kinds a single label line carries. Any name the Smart parser reads counts as a part name ("AX-101",
    // "AX-A 3 stk", "3 stk Flad 15x75x685"), except a bare structural-steel style grade ("S335", also an unknown
    // or mistyped one), which counts as a material: a description line over its grade line is one label.
    const STEEL_GRADE_LIKE = /^S[2-9]\d{2}[A-Z0-9+]*$/i;
    const familyCache = new Map<string, Set<string>>();
    const lineFamilies = (t: DetectedTextItem): Set<string> => {
      const cached = familyCache.get(t.id);
      if (cached) return cached;
      const families = new Set<string>();
      if (QTY_PATTERNS.some((re) => re.test(t.cleanText))) families.add('qty');
      if (MATERIAL_PATTERNS.some((re) => re.test(t.cleanText))) families.add('material');
      if (THICKNESS_PATTERNS.some((re) => re.test(t.cleanText))) families.add('thickness');
      const parsed = parsePartMetadataFromTexts([t], profile, 1, '\u0000');
      // Fields the Smart parser derives (e.g. the thickness of "20x100x300") count as well.
      if (parsed.quantityMatched) families.add('qty');
      if (parsed.material) families.add('material');
      if (parsed.thickness) families.add('thickness');
      if (STEEL_GRADE_LIKE.test(t.cleanText.trim())) {
        families.add('material');
      } else {
        if (PART_NAME_PATTERNS.some((re) => re.test(t.cleanText))) families.add('name');
        if (!parsed.partName.startsWith('\u0000')) families.add('name');
      }
      familyCache.set(t.id, families);
      return families;
    };
    const hasRepeatedFamily = (lines: readonly DetectedTextItem[]) => {
      const seen = new Set<string>();
      for (const t of lines) {
        for (const f of lineFamilies(t)) {
          if (seen.has(f)) return true;
          seen.add(f);
        }
      }
      return false;
    };
    const onOppositeSides = (a: BBox, b: BBox, mid: BBox) =>
      (a.minY >= mid.maxY && b.maxY <= mid.minY) || (b.minY >= mid.maxY && a.maxY <= mid.minY) ||
      (a.minX >= mid.maxX && b.maxX <= mid.minX) || (b.minX >= mid.maxX && a.maxX <= mid.minX);
    for (const block of labelBlocks.values()) {
      if (block.length < 2) continue;
      const partIds = [...new Set(block.map((t) => t.assignedPartId!))];
      if (partIds.length !== 2) continue;
      // Two lines of the same field kind (two quantities, two part numbers, ...) are two separate labels.
      if (hasRepeatedFamily(block)) continue;
      const [clA, clB] = partIds.map((id) => partClusterById.get(id));
      if (!clA || !clB) continue;
      const blockBBox = emptyBBox();
      for (const t of block) mergeBBox(blockBBox, t.bbox);
      if (!onOppositeSides(clA.bbox, clB.bbox, blockBBox)) continue;
      const distA = bboxDistance(blockBBox, clA.bbox);
      const distB = bboxDistance(blockBBox, clB.bbox);
      if (Math.abs(distA - distB) <= 1e-9) continue;
      const bestCl = distA < distB ? clA : clB;
      const moves = block.filter((t) => t.assignedPartId !== bestCl.id);
      if (moves.some((t) => {
        const d = bboxDistance(t.bbox, bestCl.bbox);
        return d > effectiveSearchDistance || isCloserToUnselectedNeighbour(t, bestCl, d);
      })) continue;
      // Never give the destination a second name/material/... it already has from another label. A text the user
      // moved there by hand does not count: moving one label by hand must never push another label to a third part.
      const blockIds = new Set(block.map((t) => t.id));
      const destinationOwn = (partTextMap.get(bestCl.id) ?? []).filter((t) => !blockIds.has(t.id) && t.matchReason !== 'manual');
      const destinationFamilies = new Set(destinationOwn.flatMap((t) => [...lineFamilies(t)]));
      if (moves.some((t) => [...lineFamilies(t)].some((f) => destinationFamilies.has(f)))) continue;
      for (const t of moves) {
        const prevList = partTextMap.get(t.assignedPartId!);
        const prevIdx = prevList ? prevList.indexOf(t) : -1;
        if (prevList && prevIdx >= 0) prevList.splice(prevIdx, 1);
        t.assignedPartId = bestCl.id;
        t.distanceToPart = bboxDistance(t.bbox, bestCl.bbox);
        t.matchReason = 'stacked';
        partTextMap.get(bestCl.id)!.push(t);
      }
    }
  }

  // 4. Stacked single-line TEXT propagation (respects `textDirection !== 'inside'`, search distance cap, and unselected neighbour guard)
  if (workingClusters.length > 0 && texts.length > 1 && profile.textDirection !== 'inside') {
    let changed = true;
    let passes = 0;
    while (changed && passes < 4) {
      changed = false;
      passes++;
      for (const un of texts) {
        if (un.assignedPartId || sheetNoteIds.has(un.id)) continue;
        if (noStackTextIds.has(un.id)) continue;
        if (overrides.textAssignments && Object.prototype.hasOwnProperty.call(overrides.textAssignments, un.id)) {
          continue; // Respect explicit user unassign
        }
        if (un.kind !== 'text' && un.kind !== 'mtext') continue;
        const unH = Math.max(1e-3, un.bbox.maxY - un.bbox.minY);
        let bestSeed: DetectedTextItem | null = null;
        let bestGap = Infinity;

        for (const seed of texts) {
          if (!seed.assignedPartId || seed.id === un.id) continue;
          if (seed.kind !== 'text' && seed.kind !== 'mtext') continue;
          const seedH = Math.max(1e-3, seed.bbox.maxY - seed.bbox.minY);
          const refH = Math.max(unH, seedH);
          const vGap = un.bbox.maxY < seed.bbox.minY
            ? seed.bbox.minY - un.bbox.maxY
            : seed.bbox.maxY < un.bbox.minY
              ? un.bbox.minY - seed.bbox.maxY
              : 0;
          if (vGap > refH * 2.2) continue;
          const hOverlap = Math.min(un.bbox.maxX, seed.bbox.maxX) - Math.max(un.bbox.minX, seed.bbox.minX);
          const leftAligned = Math.abs(un.bbox.minX - seed.bbox.minX) <= refH * 3;
          if (hOverlap < 0 && !leftAligned) continue;
          const targetCluster = partClusterById.get(seed.assignedPartId);
          if (!targetCluster) continue;
          const distToTarget = bboxDistance(un.bbox, targetCluster.bbox);
          if (distToTarget > maxStackDist) continue;
          if (isCloserToUnselectedNeighbour(un, targetCluster, distToTarget)) continue;
          if (vGap < bestGap) {
            bestGap = vGap;
            bestSeed = seed;
          }
        }

        if (bestSeed && bestSeed.assignedPartId) {
          const targetCluster = partClusterById.get(bestSeed.assignedPartId);
          if (targetCluster) {
            un.assignedPartId = targetCluster.id;
            un.distanceToPart = bboxDistance(un.bbox, targetCluster.bbox);
            un.matchReason = 'stacked';
            partTextMap.get(targetCluster.id)!.push(un);
            changed = true;
          }
        }
      }
    }
  }

  // User merges: every text not assigned by hand goes back to the part it had before the merge (see textsBeforeMerge).
  if (textsBeforeMerge && mergedIdByMemberId.size > 0) {
    const mergedIds = new Set(mergedIdByMemberId.values());
    for (const list of partTextMap.values()) list.length = 0;
    for (const t of texts) {
      const manual =
        overrides.textAssignments && Object.prototype.hasOwnProperty.call(overrides.textAssignments, t.id);
      const before = manual ? undefined : textsBeforeMerge.get(t.id);
      // A label no part had claimed (e.g. centred between two fragments of one part) may go to the merged part —
      // that is often why the user merged; it is never taken from another part.
      const claimedByMerge = Boolean(before && !before.partId && t.assignedPartId && mergedIds.has(t.assignedPartId));
      if (before && !claimedByMerge) {
        const targetId = before.partId ? (mergedIdByMemberId.get(before.partId) ?? before.partId) : null;
        const target = targetId ? partClusterById.get(targetId) : undefined;
        if (target && targetId) {
          t.assignedPartId = targetId;
          t.distanceToPart = bboxDistance(t.bbox, target.bbox);
          t.matchReason = before.matchReason;
        } else {
          t.assignedPartId = null;
          t.distanceToPart = null;
          t.matchReason = 'unassigned';
        }
      }
      if (t.assignedPartId) partTextMap.get(t.assignedPartId)?.push(t);
    }
  }

  // Look outside the selection for nearby labels, but never turn rejected candidates into
  // sheet notes, material defaults or map bounds. A label detached by hand stays available.
  if (scopeIds) {
    texts = texts.filter(t => t.assignedPartId !== null || overrides.textAssignments?.[t.id] === null);
  }

  // Pre-compile custom regexes ONCE before parsing all parts
  const precompiledRegex =
    profile.parseMode === 'custom-regex' ? compileProfileCustomRegexes(profile.customRegex) : undefined;

  const regexWarningsSet = new Set<string>(precompiledRegex?.warnings ?? []);
  const parts: DetectedSplitPart[] = workingClusters.map((cl, idx) => {
    const associated = partTextMap.get(cl.id) ?? [];
    associated.sort((a, b) => {
      const dy = b.anchor.y - a.anchor.y;
      if (Math.abs(dy) > 1e-3) return dy;
      return a.anchor.x - b.anchor.x;
    });

    const sz = bboxSize(cl.bbox);
    const standaloneCaption = associated.length === 0 && texts.length === 0 && workingClusters.length === 1 &&
      cl.isFrameContour && freeFieldCaption;
    const parsed = parsePartMetadataFromTexts(standaloneCaption
      ? [{ rawText: standaloneCaption, cleanText: standaloneCaption }] : associated, profile, idx + 1, 'Part', precompiledRegex);
    const stored = hasUnselectedGeometry ? undefined : doc.customProperties;
    const archive = cl.restoredContourKey ? splitArchives.get(cl.restoredContourKey) : undefined;
    if (associated.length === 0 && archive) {
      parsed.partName = archive.name;
      parsed.material = archive.material;
      parsed.thickness = archive.thickness;
      parsed.quantity = archive.quantity;
    } else if (associated.length === 0 && workingClusters.length === 1 && stored &&
      hasStoredPartSize(doc, sz.width, sz.height)) {
      parsed.partName = stored.PartName;
      parsed.material = stored.Material ?? '';
      parsed.thickness = stored.Thickness ?? '';
      const quantity = Number(stored.Quantity);
      if (Number.isSafeInteger(quantity) && quantity > 0) parsed.quantity = quantity;
    }
    // An explicit name on the outer panel wins over a nearby label, never a name on a hole.
    if (cl.stockName) parsed.partName = cl.stockName;
    for (const w of parsed.warnings) regexWarningsSet.add(w);

    const layerSet = new Set<string>();
    const previewPolylines: Point2D[][] = [];
    for (const e of cl.entities) {
      layerSet.add(e.layer);
      for (const pl of entityToPreviewPolylines(e, workingDoc)) {
        previewPolylines.push(pl);
      }
    }

    return {
      id: cl.id,
      index: idx + 1,
      entityIds: cl.entityIds,
      entities: cl.entities,
      textIds: associated.map((t) => t.id),
      bbox: cl.bbox,
      width: sz.width,
      height: sz.height,
      area: cl.area,
      holeCount: cl.holeCount,
      layers: Array.from(layerSet),
      previewPolylines,
      parsed,
      isFrameContour: cl.isFrameContour,
      contourKey: cl.contourKey,
      contourShape: cl.contourShape,
      restoredContourKey: cl.restoredContourKey,
      mergedFromIds: cl.mergedFromIds,
      openOutline: cl.outlineGaps && cl.outlineGaps.length > 0
        ? {
          gaps: cl.outlineGaps,
          insideClosedOutline: Boolean(cl.outlinesInsideOwnOutline),
          enclosedPartIds: [...new Set((cl.enclosedClusterIds ?? [])
            .map((id) => (partClusterById.has(id) ? id : mergedPartOfMember.get(id)))
            .filter((id): id is string => Boolean(id) && id !== cl.id))],
        }
        : undefined,
    };
  });

  // Apply sheet-wide material & thickness defaults discovered from genuine sheet notes (per-part material/thickness ALWAYS wins!).
  // Never inherit from leaders, parts-list/position rows, position-range notes, or title-block part-number fields.
  let sheetDefaults: SplitSheetDefaults | undefined;
  if (profile.parseMode === 'smart-auto' && parts.length > 0) {
    const hasIgnoredSheetFrame = frames.some((f) => f.ignored && f.reasonCode !== 'title-block' && f.reasonCode !== 'parts-list');
    const namedPartCount = parts.filter((p) => p.textIds.length > 0).length;
    const sheetMatValues: string[] = [];
    const sheetThkValues: string[] = [];
    const sourceTextIds: string[] = [];
    const sourceTexts: string[] = [];
    for (const t of texts) {
      if (t.assignedPartId !== null) continue;
      if (t.kind !== 'text' && t.kind !== 'mtext') continue;
      if (overrides.textAssignments && Object.prototype.hasOwnProperty.call(overrides.textAssignments, t.id)) continue;
      const cleanTrimmed = t.cleanText.trim();
      const lines = cleanTrimmed.split('\n').map((l) => l.trim());
      if (lines.some((l) => PLATE_POSITION_RE.test(l) || TITLE_PART_NUMBER_RE.test(l) || isPositionRangeNote(l))) continue;
      if (QTY_PATTERNS.some((re) => re.test(cleanTrimmed))) continue;

      const isExplicitSheetNote = SHEET_NOTE_RE.test(cleanTrimmed) || ORDER_SHEET_HEADER_RE.test(cleanTrimmed);
      const isFramedSheetMaterialNote =
        hasIgnoredSheetFrame &&
        parts.length >= 2 &&
        namedPartCount >= 2 &&
        (sheetDefaultCandidateIds.has(t.id) || MATERIAL_HEADING_RE.test(cleanTrimmed)) &&
        !PART_NAME_PATTERNS.some((re) => re.test(cleanTrimmed));

      if (!isExplicitSheetNote && !isFramedSheetMaterialNote) continue;
      const parsedNote = parsePartMetadataFromTexts([t], profile, 1, '\u0000');
      if (!parsedNote.material && !parsedNote.thickness) continue;
      sourceTextIds.push(t.id);
      sourceTexts.push(t.cleanText);
      if (parsedNote.material && !sheetMatValues.some((v) => v.toLowerCase() === parsedNote.material.toLowerCase())) {
        sheetMatValues.push(parsedNote.material);
      }
      if (parsedNote.thickness && !sheetThkValues.some((v) => v.toLowerCase() === parsedNote.thickness.toLowerCase())) {
        sheetThkValues.push(parsedNote.thickness);
      }
    }
    const defaultMaterial = sheetMatValues.length === 1 ? sheetMatValues[0] : '';
    const defaultThickness = sheetThkValues.length === 1 ? sheetThkValues[0] : '';
    if (defaultMaterial || defaultThickness) {
      sheetDefaults = { material: defaultMaterial, thickness: defaultThickness, sourceTextIds, sourceTexts };
      for (const p of parts) {
        if (!p.parsed.material && defaultMaterial) p.parsed.material = defaultMaterial;
        if (!p.parsed.thickness && defaultThickness) p.parsed.thickness = defaultThickness;
      }
    }
  }

  const worldBBox = emptyBBox();
  for (const p of parts) mergeBBox(worldBBox, p.bbox);
  for (const f of frames) mergeBBox(worldBBox, f.bbox);
  for (const t of texts) mergeBBox(worldBBox, t.bbox);
  if (!isBBoxValid(worldBBox)) {
    worldBBox.minX = 0;
    worldBBox.minY = 0;
    worldBBox.maxX = 100;
    worldBBox.maxY = 100;
  }

  // Summarize ignored drawing frames and title blocks so no geometry is ever hidden without notice.
  const docEntById = new Map(doc.entities.map((e) => [e.id, e]));
  for (const fr of frames) {
    if (!fr.ignored || fr.id.startsWith('frame-blk-')) continue;
    const cat: SplitFilteredCategory =
      fr.reasonCode === 'title-block' || fr.reasonCode === 'parts-list' ? 'titleblock' : 'frame';
    let recorded = false;
    for (const id of fr.entityIds) {
      const e = workingEntById.get(id) ?? docEntById.get(id);
      if (e) {
        noteFiltered(cat, e.layer, 1);
        recorded = true;
      }
    }
    if (!recorded) noteFiltered(cat, '', Math.max(1, fr.entityIds.length));
  }
  const FILTERED_ORDER: readonly SplitFilteredCategory[] = [
    'frame', 'titleblock', 'dimension', 'bend', 'centerline', 'hatch', 'construction', 'hidden',
  ];
  const filteredOut: SplitFilteredOutItem[] = FILTERED_ORDER
    .filter((cat) => (filteredBuckets.get(cat)?.count ?? 0) > 0)
    .map((cat) => {
      const b = filteredBuckets.get(cat)!;
      return { category: cat, entityCount: b.count, layers: [...b.layers].sort((a, c) => a.localeCompare(c)) };
    });

  return {
    parts,
    texts,
    frames,
    filteredOut,
    ...(sheetDefaults ? { sheetDefaults } : {}),
    unassignedTextIds: texts.filter((t) => !t.assignedPartId).map((t) => t.id),
    layerStats,
    worldBBox,
    regexWarnings: Array.from(regexWarningsSet),
    effectiveSearchDistance,
    effectiveProximityGap: effectiveGap,
    skippedLooseGeoCount,
    scopedSelection: Boolean(scopeIds),
    hasUnselectedGeometry,
  };
}

// ============================================================================
// Resolution, Document Construction & Batch Export
// ============================================================================

export function resolveSplitPartsForExport(
  doc: CadDocument,
  analysis: SplitAnalysisResult,
  profile: SplitCustomerProfile,
  edits?: Readonly<Record<string, SplitPartUserEdit>>,
): ResolvedSplitPartForExport[] {
  const textById = new Map<string, DetectedTextItem>();
  for (const t of analysis.texts) textById.set(t.id, t);
  const sourceBase = sanitizeDrawingBaseName(doc.name, 'Drawing');
  const splitArchives = readSplitArchives(doc);

  const resolvedDraft = analysis.parts.map((part) => {
    const edit = edits?.[part.id];
    const enabled = edit?.enabled ?? true;
    const partName =
      (edit?.partName !== undefined ? edit.partName : part.parsed.partName).trim() ||
      `Part_${String(part.index).padStart(2, '0')}`;
    const material = (edit?.material !== undefined ? edit.material : part.parsed.material).trim();
    const thickness = (edit?.thickness !== undefined ? edit.thickness : part.parsed.thickness).trim();
    const quantity =
      edit?.quantity !== undefined && Number.isFinite(edit.quantity) && edit.quantity >= 1
        ? Math.round(edit.quantity)
        : part.parsed.quantity;
    const textAction: SplitTextAction =
      edit?.textActionOverride && edit.textActionOverride !== 'default'
        ? edit.textActionOverride
        : profile.textAction;

    const matchedTexts = part.textIds
      .map((id) => textById.get(id))
      .filter((t): t is DetectedTextItem => Boolean(t));

    const rawCombined =
      edit?.rawCombinedOverride !== undefined ? edit.rawCombinedOverride : part.parsed.rawCombined;
    const remainder =
      edit?.remainderOverride !== undefined ? edit.remainderOverride : part.parsed.remainder;

    const tmplCtx: TemplateContext = {
      part: partName,
      index: part.index,
      material,
      thickness,
      qty: quantity,
      raw: rawCombined,
      remainder,
      source: sourceBase,
      width: part.width,
      height: part.height,
    };

    const computedFree = renderSplitTemplate(profile.freeFieldTemplate || '{raw}', tmplCtx)
      .replace(/\|\s*\|/g, '|')
      .replace(/^\s*\|\s*|\s*\|\s*$/g, '')
      .trim();
    let storedFree: string | undefined;
    if (part.textIds.length === 0 && edit?.rawCombinedOverride === undefined && edit?.remainderOverride === undefined) {
      const archive = part.restoredContourKey ? splitArchives.get(part.restoredContourKey) : undefined;
      const freeField = profile.freeFieldName.trim();
      if (archive?.freeField === freeField) storedFree = archive.info;
      else if (!analysis.hasUnselectedGeometry && analysis.parts.length === 1 && hasStoredPartSize(doc, part.width, part.height)) {
        storedFree = doc.customProperties?.[freeField];
      }
    }
    const freeFieldValue =
      textAction === 'delete-only'
        ? ''
        : edit?.freeFieldValue !== undefined
          ? edit.freeFieldValue
          : storedFree ?? computedFree;

    const props: Record<string, string> = {};
    if (textAction !== 'delete-only') {
      // Write structured fields FIRST so the user's explicit freeFieldName & extraProperties NEVER get silently overwritten!
      if (profile.writeStructuredProperties) {
        props.PartName = partName;
        if (material) props.Material = material;
        if (thickness) props.Thickness = thickness;
        props.Quantity = String(quantity);
        props.SourceDrawing = doc.name;
        props.PartSize = splitPartSize(part.width, part.height, doc.settings.units);
      }
      const freeKey = profile.freeFieldName.trim();
      if (freeKey && freeFieldValue.trim()) {
        props[freeKey] = freeFieldValue.trim();
      }
      for (const extra of profile.extraProperties) {
        const k = extra.key.trim();
        if (!k) continue;
        props[k] = renderSplitTemplate(extra.value, { ...tmplCtx, free: freeFieldValue });
      }
    }

    const baseFileName = renderSplitFileNameStem(profile.fileNameTemplate, {
      ...tmplCtx,
      free: freeFieldValue,
    });

    // Detect raw property truncation/overflow BEFORE sanitizeCustomProperties clamps keys/values to 256 / 16KB
    // so Active Drawing Cleanup NEVER silently deletes source text while truncating archived metadata!
    let propertyLimitViolation: 'count' | 'length' | undefined;
    const rawEntries = Object.entries(props);
    let nonEmptyRawCount = 0;
    for (const [k, v] of rawEntries) {
      const trimmedKey = k.trim();
      if (!trimmedKey) continue;
      // Check raw untrimmed value length (matching sanitizeCustomProperties which preserves leading/trailing whitespace!)
      const rawVal = String(v);
      if (trimmedKey.length > CUSTOM_PROPERTY_MAX_KEY_LEN || rawVal.length > CUSTOM_PROPERTY_MAX_VALUE_LEN) {
        propertyLimitViolation = 'length';
        break;
      }
      nonEmptyRawCount++;
    }
    if (!propertyLimitViolation && nonEmptyRawCount > CUSTOM_PROPERTY_MAX_COUNT) {
      propertyLimitViolation = 'count';
    }

    return {
      part,
      enabled,
      partName,
      material,
      thickness,
      quantity,
      freeFieldName: profile.freeFieldName.trim(),
      freeFieldValue,
      textAction,
      customProperties: sanitizeCustomProperties(props),
      propertyLimitViolation,
      baseFileName,
      fileName: `${baseFileName}.${profile.exportFormat}`,
      matchedTexts,
    };
  });

  // Deduplicate enabled parts FIRST so disabled parts NEVER steal clean filenames from enabled parts!
  const enabledIndices: number[] = [];
  for (let i = 0; i < resolvedDraft.length; i++) {
    if (resolvedDraft[i].enabled) enabledIndices.push(i);
  }
  const enabledNames = deduplicateBatchFileNames(
    enabledIndices.map((idx) => ({ baseName: resolvedDraft[idx].baseFileName, ext: profile.exportFormat })),
  );
  enabledIndices.forEach((idx, pos) => {
    resolvedDraft[idx].fileName = enabledNames[pos];
  });

  return resolvedDraft;
}

/** Build a clean standalone CadDocument for one split part. */
export function buildSplitPartDocument(
  sourceDoc: CadDocument,
  resolved: ResolvedSplitPartForExport,
  profile: SplitCustomerProfile,
): CadDocument {
  sourceDoc = withoutSurfaceMarks(sourceDoc);
  const blank = createBlankDocument(resolved.partName, sourceDoc.settings.units);
  const { part } = resolved;
  const targetLayer = profile.targetTextLayer.trim() || 'ETCH';

  const usedLayersByUpper = new Map<string, string>([['0', '0']]);
  const registerLayer = (layerName: string) => {
    const up = layerName.toUpperCase();
    if (!usedLayersByUpper.has(up)) usedLayersByUpper.set(up, layerName);
  };
  const usedBlocks = new Set<string>();

  const stripBlockText = resolved.textAction === 'delete-only' || resolved.textAction === 'move-to-property';
  const moveBlockText = resolved.textAction === 'move-to-layer';
  const excludedSet = new Set(profile.excludedLayers.map((l) => l.trim().toUpperCase()));
  excludedSet.add(CUT_LIST_LAYER); // A reopened DXF stores the table as ordinary lines and text.

  const collectReferencedBlocks = (ent: CadEntity) => {
    if (ent.type === 'insert' && sourceDoc.blocks[ent.blockName] && !usedBlocks.has(ent.blockName)) {
      usedBlocks.add(ent.blockName);
      for (const child of sourceDoc.blocks[ent.blockName].entities) {
        if (!isEntityVisible(child, sourceDoc)) continue;
        if (excludedSet.has(child.layer.toUpperCase())) continue;
        if (stripBlockText && TEXT_ENTITY_TYPES.has(child.type)) continue;
        registerLayer(moveBlockText && TEXT_ENTITY_TYPES.has(child.type) ? targetLayer : child.layer);
        collectReferencedBlocks(child);
      }
    }
  };

  for (const ent of part.entities) {
    collectReferencedBlocks(ent);
  }

  // Build filtered block definitions first so origin alignment & exported geometry both respect excluded/hidden layers,
  // while remapping dynamic block `visibility` state entity indices so dynamic blocks ALWAYS keep their active variant!
  const remapDynamicParams = (
    params: CadDocument['blocks'][string]['dynamicParams'],
    indexMap: Map<number, number>,
  ) =>
    params?.map((p) =>
      p.kind === 'visibility' && p.states
        ? {
            ...p,
            states: Object.fromEntries(
              Object.entries(p.states).map(([st, idxs]) => [
                st,
                idxs.map((oldI) => indexMap.get(oldI)).filter((ni): ni is number => ni !== undefined),
              ]),
            ),
          }
        : { ...p },
    );

  const blocks: CadDocument['blocks'] = {};
  const bboxBlocks: CadDocument['blocks'] = {};
  for (const bName of usedBlocks) {
    const def = sourceDoc.blocks[bName];
    if (!def) continue;
    const filteredEntities: CadEntity[] = [];
    const geoOnlyEntities: CadEntity[] = [];
    const filteredIdxMap = new Map<number, number>();
    const geoIdxMap = new Map<number, number>();
    for (let origIdx = 0; origIdx < def.entities.length; origIdx++) {
      const child = def.entities[origIdx];
      if (!isEntityVisible(child, sourceDoc)) continue;
      if (excludedSet.has(child.layer.toUpperCase())) continue;
      if (stripBlockText && TEXT_ENTITY_TYPES.has(child.type)) continue;
      const c = cloneEntity(child);
      if (c.type === 'insert' && stripBlockText && c.attributes) {
        delete c.attributes;
      }
      if (moveBlockText && TEXT_ENTITY_TYPES.has(c.type)) {
        c.layer = targetLayer;
      }
      filteredIdxMap.set(origIdx, filteredEntities.length);
      filteredEntities.push(c);
      if (!TEXT_ENTITY_TYPES.has(c.type) && !NON_GEO_TYPES.has(c.type)) {
        geoIdxMap.set(origIdx, geoOnlyEntities.length);
        geoOnlyEntities.push(c);
      }
    }
    blocks[bName] = {
      ...def,
      dynamicParams: remapDynamicParams(def.dynamicParams, filteredIdxMap),
      attDefs: stripBlockText ? [] : def.attDefs ? def.attDefs.map((a) => ({ ...a })) : undefined,
      ...(stripBlockText ? { suppressAttributes: true } : {}),
      entities: filteredEntities,
    };
    const useGeoOnly = geoOnlyEntities.length > 0;
    bboxBlocks[bName] = {
      ...def,
      dynamicParams: remapDynamicParams(def.dynamicParams, useGeoOnly ? geoIdxMap : filteredIdxMap),
      attDefs: [],
      suppressAttributes: true,
      entities: useGeoOnly ? geoOnlyEntities : filteredEntities,
    };
  }

  // Compute exact origin shift strictly from cutting geometry (excluding dimensions & stripped block text)
  const cuttingEntities = part.entities.filter((e) => e.type !== 'dimension');
  const bboxMeasureEntities = (cuttingEntities.length > 0 ? cuttingEntities : part.entities).map((e) => {
    if (e.type === 'insert' && stripBlockText && e.attributes) {
      const c = cloneEntity(e);
      if (c.type === 'insert') delete c.attributes;
      return c;
    }
    return e;
  });
  const bboxMeasureDoc: CadDocument = usedBlocks.size > 0 ? { ...sourceDoc, blocks: bboxBlocks } : sourceDoc;
  const actualGeoBBox = computeExactEntitiesBBox(bboxMeasureEntities, bboxMeasureDoc);
  const refBBox = isBBoxValid(actualGeoBBox) ? actualGeoBBox : part.bbox;

  let dx = 0;
  let dy = 0;
  if (profile.originMode === 'origin-bottom-left') {
    dx = -refBBox.minX;
    dy = -refBBox.minY;
  } else if (profile.originMode === 'origin-center') {
    const c = bboxCenter(refBBox);
    dx = -c.x;
    dy = -c.y;
  }

  const outEntities: CadEntity[] = [];
  const emittedEntityIds = new Set<string>();

  for (const ent of part.entities) {
    if (emittedEntityIds.has(ent.id)) continue;
    const cloned = cloneEntity(ent);
    // In by-block mode, strip INSERT attributes when textAction is delete-only / move-to-property
    if (cloned.type === 'insert' && stripBlockText && cloned.attributes) {
      delete cloned.attributes;
    }
    const shifted = Math.abs(dx) > 1e-12 || Math.abs(dy) > 1e-12 ? translateEntity(cloned, dx, dy) : cloned;
    outEntities.push(shifted);
    emittedEntityIds.add(shifted.id);
    registerLayer(shifted.layer);
  }

  // Handle matched text entities according to textAction
  if (resolved.textAction === 'keep' || resolved.textAction === 'move-to-layer') {
    const entById = new Map<string, CadEntity>();
    for (const e of sourceDoc.entities) entById.set(e.id, e);

    const handledIds = new Set<string>();
    for (const t of resolved.matchedTexts) {
      if (t.kind === 'attrib') continue;
      // In by-block mode, internal block texts stay inside the cloned BlockDefinition (already moved/kept there)
      if (t.sourceInsertId && profile.detectionMode === 'by-block') continue;
      const key = t.entity ? t.id : t.sourceEntityId;
      if (handledIds.has(key)) continue;
      handledIds.add(key);
      const orig = t.entity ?? entById.get(t.sourceEntityId);
      if (!orig || emittedEntityIds.has(orig.id)) continue;
      const cloned = cloneEntity(orig);
      const shifted = Math.abs(dx) > 1e-12 || Math.abs(dy) > 1e-12 ? translateEntity(cloned, dx, dy) : cloned;
      if (resolved.textAction === 'move-to-layer') {
        shifted.layer = targetLayer;
      }
      outEntities.push(shifted);
      emittedEntityIds.add(shifted.id);
      registerLayer(shifted.layer);
    }
  }

  // Include only referenced layers (deduplicated case-insensitively)
  const sourceLayerByUpper = new Map(sourceDoc.layers.map((l) => [l.name.toUpperCase(), l]));
  const layers = Array.from(usedLayersByUpper.entries()).map(([up, layerName]) => {
    const existing = sourceLayerByUpper.get(up);
    if (existing) return { ...existing };
    return {
      name: layerName,
      color: up === 'ETCH' ? '#fbbf24' : '#4ade80',
      linetype: 'CONTINUOUS' as const,
      lineweight: 0.18,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
      description: layerName === targetLayer ? 'Split Part Engraving / Label Layer' : undefined,
    };
  });

  const outBBox = {
    minX: refBBox.minX + dx,
    minY: refBBox.minY + dy,
    maxX: refBBox.maxX + dx,
    maxY: refBBox.maxY + dy,
  };
  const center = bboxCenter(outBBox);
  const maxSpan = Math.max(1e-3, outBBox.maxX - outBBox.minX, outBBox.maxY - outBBox.minY);
  const zoom = Math.max(0.01, Math.min(500, 420 / maxSpan));

  return {
    ...blank,
    name: resolved.fileName.replace(/\.[^.]+$/, ''),
    // A cut part contains model geometry only. Blank drawing templates add two paper viewports.
    layouts: [],
    entities: outEntities,
    layers,
    currentLayer: layers[0]?.name ?? '0',
    blocks,
    dimStyle: { ...sourceDoc.dimStyle },
    dimStyles: sourceDoc.dimStyles ? sourceDoc.dimStyles.map((d) => ({ ...d })) : blank.dimStyles,
    textStyles: sourceDoc.textStyles ? sourceDoc.textStyles.map((ts) => ({ ...ts })) : blank.textStyles,
    currentTextStyle: sourceDoc.currentTextStyle ?? blank.currentTextStyle,
    settings: { ...sourceDoc.settings },
    customProperties:
      Object.keys(resolved.customProperties).length > 0 ? { ...resolved.customProperties } : undefined,
    camera: { x: center.x, y: center.y, zoom },
  };
}

/** RFC 4180 CSV cell escaper with OWASP CWE-1236 formula-injection neutralization. */
export function escapeCsvCell(val: string, delimiter: ',' | ';' = ','): string {
  let s = String(val ?? '');
  // Neutralize spreadsheet formula triggers (=, +, -, @, leading tab/CR) on non-numeric strings
  if (/^[\t\r ]*[=+@-]/.test(s) && !/^-?\d+(?:[.,]\d+)?$/.test(s.trim())) {
    s = `'${s}`;
  }
  if (s.includes(delimiter) || /[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/** Build BOM CSV and Manifest JSON sidecars (accepting optional final disk filenames after folder auto-rename). */
export function buildSplitBomAndManifest(
  sourceDoc: CadDocument,
  profile: SplitCustomerProfile,
  artifacts: readonly SplitExportArtifact[],
  enabledParts: readonly ResolvedSplitPartForExport[],
  fileNameOverrides?: readonly string[],
): {
  bomCsv?: { fileName: string; content: string };
  manifestJson?: { fileName: string; content: string };
} {
  const sourceBase = sanitizeDrawingBaseName(sourceDoc.name, 'Drawing');
  const freeColName = profile.freeFieldName.trim() || 'PartInfo';
  const csvDelim = profile.csvDelimiter ?? ';';
  const finalNameAt = (i: number) => fileNameOverrides?.[i] ?? artifacts[i].serialized.fileName;

  let bomCsv: { fileName: string; content: string } | undefined;
  if (profile.includeBomCsv) {
    const includeFreeCol = enabledParts.some((e) => e.textAction !== 'delete-only');
    const extraKeys = includeFreeCol ? profile.extraProperties.map((e) => e.key.trim()).filter(Boolean) : [];
    const headers = [
      'Index',
      'FileName',
      'PartName',
      'Material',
      'Thickness',
      'Quantity',
      `Width_${sourceDoc.settings.units}`,
      `Height_${sourceDoc.settings.units}`,
      ...(includeFreeCol ? [freeColName] : []),
      ...extraKeys,
    ];
    const rows = artifacts.map((a, i) => {
      const srcPart = enabledParts[i].part;
      return [
        String(a.partIndex),
        finalNameAt(i),
        a.partName,
        a.material,
        a.thickness,
        String(a.quantity),
        Number(srcPart.width.toFixed(2)).toString(),
        Number(srcPart.height.toFixed(2)).toString(),
        ...(includeFreeCol ? [a.freeFieldValue] : []),
        ...extraKeys.map((k) => a.customProperties[k] ?? ''),
      ]
        .map((cell) => escapeCsvCell(cell, csvDelim))
        .join(csvDelim);
    });
    const content =
      '\uFEFF' + [headers.map((h) => escapeCsvCell(h, csvDelim)).join(csvDelim), ...rows].join('\r\n') + '\r\n';
    bomCsv = { fileName: `${sourceBase}_parts_bom.csv`, content };
  }

  let manifestJson: { fileName: string; content: string } | undefined;
  if (profile.includeManifestJson) {
    const manifest = {
      generator: 'Desk2D Split Parts Studio',
      sourceDrawing: sourceDoc.name,
      units: sourceDoc.settings.units,
      profileName: profile.name,
      exportedAt: new Date().toISOString(),
      partCount: artifacts.length,
      parts: artifacts.map((a, i) => ({
        index: a.partIndex,
        fileName: finalNameAt(i),
        partName: a.partName,
        material: a.material,
        thickness: a.thickness,
        quantity: a.quantity,
        width: Number(enabledParts[i].part.width.toFixed(3)),
        height: Number(enabledParts[i].part.height.toFixed(3)),
        customProperties: a.customProperties,
      })),
    };
    manifestJson = {
      fileName: `${sourceBase}_parts_manifest.json`,
      content: JSON.stringify(manifest, null, 2) + '\n',
    };
  }

  return { bomCsv, manifestJson };
}

/** Export all enabled split parts into individual serialized files + optional BOM CSV & manifest JSON (+ optional ZIP archive). */
export function buildSplitPartsExportBatch(
  sourceDoc: CadDocument,
  analysis: SplitAnalysisResult,
  profile: SplitCustomerProfile,
  edits?: Readonly<Record<string, SplitPartUserEdit>>,
  options?: { skipZip?: boolean },
): SplitBatchExportOutput {
  const resolvedAll = resolveSplitPartsForExport(sourceDoc, analysis, profile, edits);
  const enabled = resolvedAll.filter((r) => r.enabled);
  if (enabled.length === 0) {
    throw new Error('SPLITPARTS: Select at least one part to export.');
  }

  const artifacts: SplitExportArtifact[] = enabled.map((item) => {
    const partDoc = buildSplitPartDocument(sourceDoc, item, profile);
    const stem = item.fileName.replace(/\.[^.]+$/, '');
    const serialized = serializeDrawingForFormat(partDoc, profile.exportFormat, stem);
    return {
      partId: item.part.id,
      partIndex: item.part.index,
      partName: item.partName,
      material: item.material,
      thickness: item.thickness,
      quantity: item.quantity,
      freeFieldName: profile.freeFieldName.trim() || 'PartInfo',
      freeFieldValue: item.freeFieldValue,
      customProperties: item.customProperties,
      doc: partDoc,
      serialized: {
        ...serialized,
        fileName: item.fileName,
      },
    };
  });

  const zipEntries: Array<{ name: string; data: Uint8Array | string }> = artifacts.map((a) => ({
    name: a.serialized.fileName,
    data: a.serialized.bytes,
  }));

  const sourceBase = sanitizeDrawingBaseName(sourceDoc.name, 'Drawing');
  const { bomCsv, manifestJson } = buildSplitBomAndManifest(sourceDoc, profile, artifacts, enabled);
  if (bomCsv) zipEntries.push({ name: bomCsv.fileName, data: bomCsv.content });
  if (manifestJson) zipEntries.push({ name: manifestJson.fileName, data: manifestJson.content });

  const notices: string[] = [];
  for (const a of artifacts) {
    for (const n of a.serialized.notices) {
      notices.push(`${a.serialized.fileName}: ${n}`);
    }
  }

  const zip: BatchExportResult | undefined = options?.skipZip
    ? undefined
    : {
        bytes: createZipArchive(zipEntries),
        fileName: `${sourceBase}_split_parts.zip`,
        mimeType: 'application/zip',
        count: artifacts.length,
        notices,
      };

  return {
    artifacts,
    bomCsv,
    manifestJson,
    zip,
  };
}

function buildCleanupPlan(
  sourceDoc: CadDocument,
  resolvedEnabled: readonly ResolvedSplitPartForExport[],
  totalPartsInDoc: number,
  isScopedSelection = false,
): {
  deleteIds: Set<string>;
  moveIds: Set<string>;
  affectedTextCount: number;
  deletedTextCount: number;
  skippedLockedCount: number;
  movedAny: boolean;
  blockedByPropertyLimit: boolean;
  propertyLimitReason?: 'count' | 'length';
  mergedProps: Record<string, string> | undefined;
} {
  const deleteIds = new Set<string>();
  const moveIds = new Set<string>();

  // Only delete matched text for 'move-to-property' when at least one destination custom property will actually be stored!
  for (const item of resolvedEnabled) {
    const canSafelyMoveToProp =
      item.textAction !== 'move-to-property' || Object.keys(item.customProperties).length > 0;
    for (const t of item.matchedTexts) {
      if (t.kind === 'attrib' || t.kind === 'dimension' || t.sourceInsertId) continue;
      if (item.textAction === 'delete-only' || (item.textAction === 'move-to-property' && canSafelyMoveToProp)) {
        deleteIds.add(t.sourceEntityId);
      } else if (item.textAction === 'move-to-layer') {
        moveIds.add(t.sourceEntityId);
      }
    }
  }

  let affectedTextCount = 0;
  let skippedLockedCount = 0;
  let movedAny = false;
  const actuallyDeletedIds = new Set<string>();
  if (deleteIds.size > 0 || moveIds.size > 0) {
    for (const ent of sourceDoc.entities) {
      if (deleteIds.has(ent.id)) {
        if (isEntityLocked(ent, sourceDoc)) skippedLockedCount++;
        else {
          affectedTextCount++;
          actuallyDeletedIds.add(ent.id);
        }
      } else if (moveIds.has(ent.id)) {
        if (isEntityLocked(ent, sourceDoc)) skippedLockedCount++;
        else {
          affectedTextCount++;
          movedAny = true;
        }
      }
    }
  }

  // Only write custom properties for parts whose matched text is ACTUALLY being deleted/moved in this pass!
  // This prevents reopened or selection-scoped Pass 2 cleanups from overwriting earlier archived summaries.
  const baseProps = sanitizeCustomProperties(sourceDoc.customProperties);
  const existingSplitNums = Object.keys(baseProps)
    .map((k) => /^SplitPart_(\d+)$/.exec(k))
    .filter((m): m is RegExpExecArray => Boolean(m))
    .map((m) => parseInt(m[1], 10))
    .filter((n) => Number.isFinite(n) && n >= 1);
  const hasExistingSplitPartKeys = existingSplitNums.length > 0;
  const hasPriorSinglePartProps =
    Object.prototype.hasOwnProperty.call(baseProps, 'PartName') ||
    Object.prototype.hasOwnProperty.call(baseProps, 'SourceDrawing');
  let nextSplitPartSeq = existingSplitNums.length > 0 ? Math.max(...existingSplitNums) + 1 : 1;

  const extraProps: Record<string, string> = {};
  const movePropParts = resolvedEnabled.filter(
    (r) =>
      r.textAction === 'move-to-property' &&
      Object.keys(r.customProperties).length > 0 &&
      r.matchedTexts.some(
        (t) => t.kind !== 'attrib' && t.kind !== 'dimension' && !t.sourceInsertId && actuallyDeletedIds.has(t.sourceEntityId),
      ),
  );
  // Block before deleting any source text if any part's raw properties were truncated (>16KB / >256 keys) during resolution!
  for (const item of movePropParts) {
    if (item.propertyLimitViolation) {
      return {
        deleteIds,
        moveIds,
        affectedTextCount: 0,
        deletedTextCount: 0,
        skippedLockedCount,
        movedAny: false,
        blockedByPropertyLimit: true,
        propertyLimitReason: item.propertyLimitViolation,
        mergedProps: sourceDoc.customProperties,
      };
    }
  }
  const hasConflictingExistingKey =
    movePropParts.length === 1 &&
    Object.keys(movePropParts[0].customProperties).some((k) =>
      Object.prototype.hasOwnProperty.call(baseProps, k),
    );
  const useIndexedSplitKeys =
    totalPartsInDoc > 1 ||
    movePropParts.length > 1 ||
    isScopedSelection ||
    hasExistingSplitPartKeys ||
    hasPriorSinglePartProps ||
    hasConflictingExistingKey;
  if (!useIndexedSplitKeys && movePropParts.length === 1) {
    Object.assign(extraProps, movePropParts[0].customProperties);
  }
  // A standalone part already has drawing-level properties. Only a frame-layer
  // cut also needs an archive to distinguish it from a frame after cleanup.
  const archivedParts = useIndexedSplitKeys ? movePropParts : movePropParts.filter(({ part }) => part.isFrameContour);
  if (archivedParts.length > 0) {
    const claimedKeys = new Set<string>([...Object.keys(baseProps), ...Object.keys(extraProps)]);
    for (const item of archivedParts) {
      // Never overwrite an already-occupied SplitPart_NN slot from an earlier cleanup pass; allocate the next free slot!
      let candidateKey = `SplitPart_${String(item.part.index).padStart(2, '0')}`;
      if (claimedKeys.has(candidateKey)) {
        while (claimedKeys.has(`SplitPart_${String(nextSplitPartSeq).padStart(2, '0')}`)) {
          nextSplitPartSeq++;
        }
        candidateKey = `SplitPart_${String(nextSplitPartSeq++).padStart(2, '0')}`;
      }
      claimedKeys.add(candidateKey);
      const freeSummary =
        item.freeFieldValue && item.freeFieldValue !== item.partName
          ? item.freeFieldValue.replace(/\n/g, ' | ').trim()
          : '';
      // Preserve ALL effective configured values in `item.customProperties` — even if a user mapped a free/extra field
      // onto a standard name like `Material={raw}`, `PartSize={raw}`, or `PartName={raw}`! Skip only unmodified derived metadata.
      const defaultPartSize = splitPartSize(item.part.width, item.part.height, sourceDoc.settings.units);
      const defaultSourceDrawing = sourceDoc.name.replace(/\n/g, ' | ').trim();
      const emittedBasics = new Map<string, string>([
        ['PartName', item.partName],
        ['Material', item.material],
        ['Thickness', item.thickness],
        ['Quantity', String(item.quantity)],
        ['SourceDrawing', defaultSourceDrawing],
        ['PartSize', defaultPartSize],
      ]);
      const extraSummaryParts: string[] = [];
      for (const [propKey, propVal] of Object.entries(item.customProperties)) {
        const cleanVal = propVal.replace(/\n/g, ' | ').trim();
        if (!cleanVal) continue;
        const basicVal = emittedBasics.get(propKey);
        if (basicVal !== undefined && cleanVal === basicVal) continue;
        if (cleanVal === item.partName || (freeSummary && cleanVal === freeSummary)) continue;
        extraSummaryParts.push(`${propKey}=${cleanVal}`);
      }
      const summary = [
        item.partName,
        item.material,
        item.thickness,
        `${item.quantity}x`,
        freeSummary,
        ...extraSummaryParts,
      ]
        .filter(Boolean)
        .join(' · ');
      if (item.part.contourKey) {
        const archive: ArchivedSplitPart = {
          contour: item.part.contourKey,
          shape: item.part.contourShape,
          name: item.partName,
          material: item.material,
          thickness: item.thickness,
          quantity: item.quantity,
          freeField: item.freeFieldName,
          info: item.freeFieldValue,
        };
        extraProps[candidateKey] = summary + SPLIT_ARCHIVE_MARKER + JSON.stringify(archive);
      } else if (summary) extraProps[candidateKey] = summary;
    }
  }

  // Validate raw extra property keys AND 16KB value length BEFORE sanitizeCustomProperties truncates anything,
  // so neither 257+ parts nor >16KB summaries ever silently lose archived text while deleting source annotations!
  const validExtraEntries: Array<[string, string]> = [];
  let valueExceedsLimit = false;
  for (const [k, v] of Object.entries(extraProps)) {
    if (k.trim().length > CUSTOM_PROPERTY_MAX_KEY_LEN || v.length > CUSTOM_PROPERTY_MAX_VALUE_LEN) {
      valueExceedsLimit = true;
      break;
    }
    const single = sanitizeCustomProperties({ [k]: v });
    const sk = Object.keys(single)[0];
    if (sk) validExtraEntries.push([sk, single[sk]]);
  }

  if (valueExceedsLimit) {
    return {
      deleteIds,
      moveIds,
      affectedTextCount: 0,
      deletedTextCount: 0,
      skippedLockedCount,
      movedAny: false,
      blockedByPropertyLimit: true,
      propertyLimitReason: 'length',
      mergedProps: sourceDoc.customProperties,
    };
  }

  if (validExtraEntries.length === 0) {
    return {
      deleteIds,
      moveIds,
      affectedTextCount,
      deletedTextCount: actuallyDeletedIds.size,
      skippedLockedCount,
      movedAny,
      blockedByPropertyLimit: false,
      mergedProps: sourceDoc.customProperties,
    };
  }

  const combinedKeys = new Set<string>(Object.keys(baseProps));
  for (const [k] of validExtraEntries) combinedKeys.add(k);

  if (combinedKeys.size > CUSTOM_PROPERTY_MAX_COUNT) {
    return {
      deleteIds,
      moveIds,
      affectedTextCount: 0,
      deletedTextCount: 0,
      skippedLockedCount,
      movedAny: false,
      blockedByPropertyLimit: true,
      propertyLimitReason: 'count',
      mergedProps: sourceDoc.customProperties,
    };
  }

  const mergedCandidate: Record<string, string> = { ...baseProps };
  for (const [k, v] of validExtraEntries) mergedCandidate[k] = v;
  const mergedProps = sanitizeCustomProperties(mergedCandidate);

  return {
    deleteIds,
    moveIds,
    affectedTextCount,
    deletedTextCount: actuallyDeletedIds.size,
    skippedLockedCount,
    movedAny,
    blockedByPropertyLimit: false,
    mergedProps: Object.keys(mergedProps).length > 0 ? mergedProps : sourceDoc.customProperties,
  };
}

/** Only remove whole parts. A scoped analysis alone cannot tell whether a hole or caption was left out.
 * Compare both directions against the original sheet, and reject the entire operation on a mismatch. */
export function planSplitPartRemoval(
  source: CadDocument,
  parts: readonly ResolvedSplitPartForExport[],
  sheet: SplitAnalysisResult,
) {
  const enabled = parts.filter(item => item.enabled);
  const geometry = new Set(enabled.flatMap(item => item.part.entityIds));
  const labels = new Set(enabled.flatMap(item => item.matchedTexts.map(t => t.sourceEntityId)));
  const ids = new Set([...geometry, ...labels]);
  const covered = new Set<string>();
  const labelOwners = new Set<string>();
  let blocked = geometry.size === 0;
  for (const part of sheet.parts) {
    if (!part.entityIds.some(id => geometry.has(id))) continue;
    for (const id of part.entityIds) {
      if (!geometry.has(id)) blocked = true;
      covered.add(id);
    }
    for (const id of part.textIds) labelOwners.add(id);
  }
  if (covered.size !== geometry.size || labelOwners.size !== labels.size ||
      [...labelOwners].some(id => !labels.has(id))) blocked = true;
  for (const item of parts) {
    if (!item.enabled && (item.part.entityIds.some(id => ids.has(id)) ||
        item.matchedTexts.some(t => ids.has(t.sourceEntityId)))) blocked = true;
  }
  // Exploded block members are not individually editable in the source. Never erase the parent INSERT instead.
  let found = 0;
  for (const entity of source.entities) {
    if (!ids.has(entity.id)) continue;
    found++;
    if (isEntityLocked(entity, source) || entity.type === 'dimension' || entity.type === 'insert') blocked = true;
  }
  if (found !== ids.size || source.constraints?.some(rule => rule.entityIds.some(id => ids.has(id)))) blocked = true;
  return {
    blocked,
    geometryCount: geometry.size,
    textCount: labels.size,
    apply: (current: CadDocument): CadDocument => {
      if (blocked || current.entities !== source.entities || current.layers !== source.layers ||
          current.constraints !== source.constraints) return current;
      return { ...current, entities: current.entities.filter(e => !ids.has(e.id)), modifiedAt: new Date().toISOString() };
    },
  };
}

/** Lightweight O(N) preview of active-drawing text cleanup targets without cloning the document. */
export function countSplitCleanupTargets(
  sourceDoc: CadDocument,
  resolvedParts: readonly ResolvedSplitPartForExport[],
  isScopedSelection = false,
): {
  affectedTextCount: number;
  deletedTextCount: number;
  skippedLockedCount: number;
  blockedByPropertyLimit: boolean;
  propertyLimitReason?: 'count' | 'length';
} {
  const enabled = resolvedParts.filter((r) => r.enabled);
  const plan = buildCleanupPlan(sourceDoc, enabled, resolvedParts.length, isScopedSelection);
  return {
    affectedTextCount: plan.affectedTextCount,
    deletedTextCount: plan.deletedTextCount,
    skippedLockedCount: plan.skippedLockedCount,
    blockedByPropertyLimit: plan.blockedByPropertyLimit,
    propertyLimitReason: plan.propertyLimitReason,
  };
}

/** Details for the confirmation, derived from the same plan and lock checks as Apply. */
export function previewSplitCleanupTexts(
  sourceDoc: CadDocument,
  resolvedParts: readonly ResolvedSplitPartForExport[],
  isScopedSelection: boolean,
): Array<{ id: string; text: string; layer: string; action: 'delete' | 'move' }> {
  const enabled = resolvedParts.filter((r) => r.enabled);
  const plan = buildCleanupPlan(sourceDoc, enabled, resolvedParts.length, isScopedSelection);
  if (plan.blockedByPropertyLimit || plan.affectedTextCount === 0) return [];
  const textById = new Map<string, string>();
  for (const part of enabled) {
    for (const text of part.matchedTexts) {
      if (!text.sourceInsertId && text.kind !== 'attrib' && text.kind !== 'dimension') {
        textById.set(text.sourceEntityId, text.cleanText);
      }
    }
  }
  return sourceDoc.entities.flatMap<{ id: string; text: string; layer: string; action: 'delete' | 'move' }>((ent) => {
    const text = textById.get(ent.id);
    if (!text || isEntityLocked(ent, sourceDoc)) return [];
    if (plan.deleteIds.has(ent.id)) return [{ id: ent.id, text, layer: ent.layer, action: 'delete' as const }];
    if (plan.moveIds.has(ent.id)) return [{ id: ent.id, text, layer: ent.layer, action: 'move' as const }];
    return [];
  });
}

/**
 * In-place cleanup of matched text entities on the source document:
 * - Respects locked layers (never deletes or modifies entities on locked layers).
 * - Never deletes or moves DIMENSION entities.
 * - Preserves per-part custom property metadata on the source drawing ONLY for `textAction === 'move-to-property'`
 *   and blocks text deletion if adding new properties would exceed `CUSTOM_PROPERTY_MAX_COUNT` (256) or 16 KB value limits.
 */
export function applySplitTextCleanupToDocument(
  sourceDoc: CadDocument,
  analysis: SplitAnalysisResult,
  profile: SplitCustomerProfile,
  edits?: Readonly<Record<string, SplitPartUserEdit>>,
): {
  doc: CadDocument;
  affectedTextCount: number;
  skippedLockedCount: number;
  blockedByPropertyLimit?: boolean;
  propertyLimitReason?: 'count' | 'length';
} {
  const resolvedAll = resolveSplitPartsForExport(sourceDoc, analysis, profile, edits);
  const resolved = resolvedAll.filter((r) => r.enabled);
  const plan = buildCleanupPlan(sourceDoc, resolved, resolvedAll.length, Boolean(analysis.scopedSelection));

  if (plan.blockedByPropertyLimit) {
    return {
      doc: sourceDoc,
      affectedTextCount: 0,
      skippedLockedCount: plan.skippedLockedCount,
      blockedByPropertyLimit: true,
      propertyLimitReason: plan.propertyLimitReason,
    };
  }

  if (plan.affectedTextCount === 0) {
    return {
      doc: sourceDoc,
      affectedTextCount: 0,
      skippedLockedCount: plan.skippedLockedCount,
      blockedByPropertyLimit: false,
    };
  }

  const targetLayer = profile.targetTextLayer.trim() || 'ETCH';
  const nextEntities: CadEntity[] = [];
  for (const ent of sourceDoc.entities) {
    if (plan.deleteIds.has(ent.id)) {
      if (isEntityLocked(ent, sourceDoc)) {
        nextEntities.push(ent);
      }
      continue;
    }
    if (plan.moveIds.has(ent.id)) {
      if (isEntityLocked(ent, sourceDoc)) {
        nextEntities.push(ent);
      } else {
        nextEntities.push({ ...ent, layer: targetLayer });
      }
      continue;
    }
    nextEntities.push(ent);
  }

  let layers = sourceDoc.layers;
  if (plan.movedAny && !layers.some((l) => l.name.toUpperCase() === targetLayer.toUpperCase())) {
    layers = [
      ...layers,
      {
        name: targetLayer,
        color: '#fbbf24',
        linetype: 'CONTINUOUS',
        lineweight: 0.18,
        visible: true,
        frozen: false,
        locked: false,
        printable: true,
        description: 'Split Part Engraving / Label Layer',
      },
    ];
  }

  return {
    doc: {
      ...sourceDoc,
      layers,
      entities: nextEntities,
      customProperties: plan.mergedProps,
      modifiedAt: new Date().toISOString(),
    },
    affectedTextCount: plan.affectedTextCount,
    skippedLockedCount: plan.skippedLockedCount,
    blockedByPropertyLimit: false,
  };
}
