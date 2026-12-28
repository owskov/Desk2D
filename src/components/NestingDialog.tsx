import { isoCutNotice } from '@core/isoLinkText';
import { useStudioWindow } from './StudioWindow';
import { withoutSurfaceMarks } from '@core/cutAnnotations';
import { usePanelState } from './panelUndo';
import { useFillPrompt } from './FillChoice';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { NumberInput } from './NumberInput';
import { ContextFeedbackButton } from './ContextFeedback';
import {
  CadDocument,
  CadUnit,
  detectHardwareCapabilities,
  dispatchWorkerOrFallback,
  documentBBox,
  extractDroppedFiles,
  hasFileDragPayload,
  isEntityVisible,
  WorkerAbortError,
} from '@core/index';
import {
  allocateUniqueNestFileName,
  buildCompositeNestDocument,
  buildNestExportFileName,
  buildNestOverviewCsv,
  buildNestOverviewPdf,
  buildNestSheetOverview,
  buildSheetLocalExportDocument,
  checkNestStudioExportSafety,
  closeRemnantPolyline,
  countNestDuplicates,
  DEFAULT_NEST_USE_DEDICATED_LAYER,
  detectNestMaterialGroups,
  diagnoseOpenOutlines,
  disambiguateSourceFileName,
  findNonPartSuspects,
  findRemnantSuspects,
  fitPartLabelInContour,
  formatOverviewArea,
  formatCutListThickness,
  formatFinishedAndCutSize,
  formatOverviewNumber,
  isNonCuttingLayer,
  layoutNestSheetTitle,
  localizeUnplacedReason,
  nestPartRowLabel,
  nestPartGeomSig,
  nestPartStableKey,
  reconcileRememberedParts,
  repeatedQtyOffers,
  removeNestDuplicates,
  scaleDoubtfulLayersByQty,
  getDefaultCamParamsForUnits,
  getSheetPresetsForUnits,
  NEST_FILL_BASE_BUDGET_MS,
  NEST_FILL_DEFAULT_LIMIT,
  NEST_FILL_MAX_ROUND,
  NEST_MAX_PART_QTY,
  NEST_PART_ROTATION_OPTIONS,
  NEST_ROTATION_PRESETS,
  grainRotationsDeg,
  nestDrawingScope,
  nestPartGrainDeg,
  nestPartKerf,
  nestPartThickness,
  nestParts2D,
  nestTimeBudgetMs,
  nestWorkerTimeoutMs,
  highQualityProbeOptions,
  savesWholeSheet,
  parseSpreadsheetPaste,
  parseStrictQtyToken,
  parseTypedQty,
  prepareAppliedNestEntitiesAndLayers,
  resolveBomPasteRowTargets,
  resolveNestRemnant,
  resolvePartRotationOverrideAngles,
  resolveScopeAfterExternalAdd,
  type ExtractedNestPart,
  type NestRemnantResolution,
  type NestedPartPlacement,
  type NestExternalSource,
  type NestDoubtfulLayer,
  type NestGravity,
  type NestLayerChoice,
  type NestOptions,
  type NestPartRotOverride,
  type NestPlacementMode,
  type NestQuality,
  type NestRememberedPartState,
  type NestResult,
  type NestRotationPresetId,
  type NestSheetGrain,
  type NestNonPartSuspect,
  type NestOpenOutline,
  type SkippedNestEntity,
  nestExportButtonLabel,
  nestExportFiles,
  nestExportScopeNote,
  nestExportScopeOptions,
  nestExportScopeValue,
  nestLeftOutList,
  nestMarkingList,
  nestSheetFilesMessage,
  normalizeNestExportScope,
  parseNestExportScope,
  recallNestDialogSettings,
  rememberNestDialogSettings,
  type NestExportScope,
} from '@cam/index';
import { formatPrepNumber, NestPrepPanel, stripTrailingDims, type NestSuspectState } from './NestPrepPanel';
import { historyCount, historyJoin, historyLine, historyLineCount } from '@core/historyMessage';
import { writeDxf } from '@dxf/index';
import { createZipArchive } from '@export/zipPackager';
import { bboxFromPoints, type Point2D } from '@geom/index';
import {
  NESTING_FILE_ACCEPT,
  NESTING_SUPPORTED_EXT_LABEL,
  parseExternalCadFileForNesting,
} from './nestingFileLoader';
import { formatUi } from '../libs/core/i18n';
import { useUiI18n } from './UiLanguageContext';
import { withoutNestRun, type NestAgainRequest } from '../libs/cam/nestAgain';
import { nestSourceIdsOf, planPriorNests, stampNestRun, withoutPriorNests, withoutReplacedNests, type PriorNest } from '../libs/cam/nestReplace';
import { isKerfToolpath, withoutSourcesAndKerf } from '../libs/cam/kerfSources';
import { camAddedHolesText, camNestAgainNoteText, camSheetSafetyBlockedText, camUseDrawingCoordsButtonText, camUsedDrawingCoordsText } from './camStudioText';
import { earlierNestParts, isEarlierNestSheetFile, keptNestPartCount } from '../libs/cam/nestEarlierSheets';

export interface NestingOpenTabOption {
  id: string;
  title: string;
  doc: CadDocument;
}

export interface NestingDialogProps {
  doc: CadDocument;
  selectedIds: Set<string>;
  openTabs?: readonly NestingOpenTabOption[];
  onApplyDoc: (
    updater: (d: CadDocument) => CadDocument,
    logs: string[],
    nextSelection?: Set<string>,
    onOutcome?: (applied: boolean) => void,
    zoomExtents?: boolean,
  ) => void;
  /** Downloads one file: text, or bytes (the ZIP of one cutting file per sheet). */
  onDownloadText: (fileName: string, content: string | Uint8Array, mime?: string) => void;
  onClose: () => void;
  /** Remnant nesting (Preview / Experimental) is on: shows the Stock sheet / Remnant switch. */
  remnantEnabled?: boolean;
  /** `remnant:<entityId>` opens with that outline as the sheet; `resume` brings back the settings kept for a canvas pick. */
  initialTab?: string;
  /** Close the Studio and pick the remnant outline on the canvas (it reopens with the picked remnant). */
  onStartRemnantPick?: () => void;
  /** Undoable drawing repair that is not a nesting result (e.g. closing an open remnant outline). */
  onRepairDoc?: (updater: (d: CadDocument) => CadDocument, logMsg: string) => void;
  /** Close the Studio, select these objects and zoom to p1–p2 (an outline that does not close), with a history line. */
  onShowOnDrawing?: (ids: readonly string[], p1: Point2D, p2: Point2D, logLine: string) => void;
  /**
   * Opened from CNC / CAM Studio for a router (cam-tommer-afstand-01): start with the gap the bit needs, or repeat an
   * earlier nest with it (same parts, quantities, sheet and place; Apply replaces that nest).
   */
  routerStart?: NestAgainRequest | { gap: number } | null;
}

type SourceScope = 'selection' | 'all' | 'files-only';
type SheetSource = 'sheet' | 'remnant';

/** Studio settings kept while the user picks a remnant on the canvas, so the round trip loses nothing. */
interface NestDialogDraft {
  docId: string;
  sheetSource: SheetSource;
  remnantId: string | null;
  scope: SourceScope;
  /** The stock sheet (preset and size), so a round trip to the drawing keeps it. */
  presetId?: string;
  sheetWStr?: string;
  sheetHStr?: string;
  spacingStr: string;
  marginStr: string;
  kerfStr: string;
  rotationPreset: NestRotationPresetId;
  /** Grain of the stock sheet, for parts with a fixed grain. */
  sheetGrain?: NestSheetGrain;
  quality: NestQuality;
  gravity: NestGravity;
  allowPartInHole: boolean;
  fillSheetMode?: boolean;
  partEnabled: Record<string, boolean>;
  partQty: Record<string, number>;
  partRot: Record<string, NestPartRotOverride>;
  partCustomNames?: Record<string, string>;
  showPartLabels?: boolean;
  useDedicatedLayer?: boolean;
  includeFramesInDxf?: boolean;
  includeLabelsInDxf?: boolean;
  /** Check before cutting: the gap tolerance and the title block / frame choices. */
  bridgeTol?: number | null;
  nonPartChoice?: Record<string, NestSuspectState>;
  /** Cut or mark, per layer whose role the name does not tell; how marking text goes into the files. */
  layerChoices?: Record<string, NestLayerChoice>;
  packKerfFor?: string;
  markTextAs?: 'text' | 'strokes';
  /** Remembered multi-material mode and remnant material choice across canvas round-trips. */
  materialMode?: 'separate' | 'combined' | null;
  remnantMaterialKey?: string;
  /** "Show on Drawing": the next opening of the Studio for this drawing before this time brings the settings back. */
  returnUntil?: number;
}
let keptDraft: NestDialogDraft | null = null;
/** Cut or mark per doubtful layer, kept for each drawing while the app runs (asked once per drawing). */
const keptLayerChoices = new Map<string, Record<string, NestLayerChoice>>();
/** Separate-vs-combined material choice, kept per drawing while the app runs (asked once per drawing). */
const keptMaterialMode = new Map<string, 'separate' | 'combined'>();
const NEST_UNIT_TO_MM: Record<string, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
/** How long settings wait for the return after "Show on Drawing". */
const SHOW_ON_DRAWING_KEEP_MS = 30 * 60 * 1000;

/** Plain-language reason (and remedy) for an outline that cannot be used as a remnant. */
function remnantProblemText(
  r: Extract<NestRemnantResolution, { ok: false }>,
  tr: (s: string) => string,
  units: string,
  dimPrec: number,
): string {
  switch (r.problem) {
    case 'open':
      return r.gap !== undefined
        ? `${tr('The remnant outline is open: its ends are')} ${r.gap.toFixed(dimPrec)} ${units} ${tr('apart. Close it to use it as a sheet.')}`
        : tr('The remnant outline is not closed (there is a gap between its lines). Join the lines (JOIN) or draw the missing piece, then pick it again.');
    case 'self-intersecting':
      return tr('The remnant outline crosses itself, so its inside is not defined. Redraw it as one closed loop, then pick it again.');
    case 'too-small':
      return tr('The picked outline is too small to hold any part. Pick the outline of the remnant itself.');
    case 'not-contour':
      return tr('That object is not an outline. Pick a closed polyline, circle, ellipse, spline or region.');
    default:
      return tr('The picked remnant is no longer in the drawing. Pick its outline again.');
  }
}

/**
 * One question per layer whose name says neither cut nor mark (nesting-bukkelinjer-02). Closed shapes on it inside a
 * part are not cut until the user answers; text and lines alone stay out of the cutting files unless kept as marking.
 */
function NestLayerQuestions({
  layers,
  choices,
  onChoose,
  containerRef,
  highlightPulse,
}: {
  layers: readonly NestDoubtfulLayer[];
  choices: Record<string, NestLayerChoice>;
  onChoose: (layer: string, choice: NestLayerChoice) => void;
  containerRef?: React.RefObject<HTMLDivElement | null>;
  highlightPulse?: boolean;
}) {
  const { tr: __tr, trFmt: __trFmt } = useUiI18n();
  const [editingLayers, setEditingLayers] = useState<Record<string, boolean>>({});
  return (
    <div ref={containerRef} className="nest-layer-questions" data-testid="nest-layer-questions" role="group" aria-label={__tr('Layers to check', 'nestLayers')}>
      {layers.map((d) => {
        const choice = choices[d.layer];
        const closed = d.closed > 0;
        // Closed shapes inside parts stay unanswered until chosen; open lines/text default to Leave out ('cut') until confirmed.
        const effectiveChoice: NestLayerChoice | undefined = choice ?? (closed ? undefined : 'cut');
        const isAnswered = choice !== undefined;
        const isFolded = isAnswered && !editingLayers[d.layer];
        const extra = d.texts + d.open > 0 ? __trFmt('Texts: {texts}, lines: {lines}.', { texts: d.texts, lines: d.open }, 'nestLayers') : '';
        const summaryText = closed
          ? choice === 'cut'
            ? __trFmt('Layer {layer} ({count}): cut as holes.', { layer: d.layer, count: d.closed }, 'nestLayers')
            : choice === 'mark'
              ? __trFmt('Layer {layer} ({count}): kept as marking (not cut).', { layer: d.layer, count: d.closed }, 'nestLayers')
              : __trFmt('Layer {layer} has closed shapes inside parts: {count}. Are they cut? Nothing on it is cut until you choose.', { layer: d.layer, count: d.closed }, 'nestLayers')
          : effectiveChoice === 'mark'
            ? __trFmt('Layer {layer}: kept as marking (not cut).', { layer: d.layer }, 'nestLayers')
            : __trFmt('Layer {layer}: left out of cutting files (not cut).', { layer: d.layer }, 'nestLayers');
        const fullText = extra ? `${summaryText} ${extra}` : summaryText;
        return (
          <div
            key={d.layer}
            className={`nest-layer-q${closed && !choice ? ' pending' : ''}${closed && !choice && highlightPulse ? ' pulse' : ''}${isFolded ? ' folded' : ''}`}
            data-testid="nest-layer-q"
            data-layer={d.layer}
            data-choice={effectiveChoice ?? ''}
            data-folded={isFolded ? 'true' : 'false'}
          >
            <span className="nest-layer-q-text" title={isFolded ? fullText : undefined}>
              {isFolded ? `✓ ${fullText}` : fullText}
            </span>
            {isFolded ? (
              <button
                type="button"
                className="mini-btn nest-folded-change-btn"
                data-testid="nest-layer-change"
                onClick={() => setEditingLayers((prev) => ({ ...prev, [d.layer]: true }))}
              >
                {__tr('Change', 'nestLayers')}
              </button>
            ) : (
              <span className="nest-layer-q-actions">
                <button
                  type="button"
                  className={`mini-btn${effectiveChoice === 'cut' ? ' accent' : ''}`}
                  data-testid="nest-layer-cut"
                  aria-pressed={effectiveChoice === 'cut'}
                  onClick={() => {
                    onChoose(d.layer, 'cut');
                    setEditingLayers((prev) => ({ ...prev, [d.layer]: false }));
                  }}
                >
                  {effectiveChoice === 'cut' ? '✓ ' : ''}
                  {closed ? __tr('Cut as holes', 'nestLayers') : __tr('Leave out', 'nestLayers')}
                </button>
                <button
                  type="button"
                  className={`mini-btn${effectiveChoice === 'mark' ? ' accent' : ''}`}
                  data-testid="nest-layer-mark"
                  aria-pressed={effectiveChoice === 'mark'}
                  onClick={() => {
                    onChoose(d.layer, 'mark');
                    setEditingLayers((prev) => ({ ...prev, [d.layer]: false }));
                  }}
                >
                  {effectiveChoice === 'mark' ? '✓ ' : ''}
                  {__tr('Keep as marking (not cut)', 'nestLayers')}
                </button>
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** "2500 × 1250 mm (Euro Metal)": the size stays, the name in brackets is shown in the UI language (tekstfejl-samlekort-2). */
export function sheetPresetLabel(label: string, tr: (text: string, ctx?: string) => string): string {
  const m = /^(.+) \((.+)\)$/.exec(label);
  return m ? `${m[1]} (${tr(m[2], 'nestPreset')})` : label;
}

const PALETTE_COUNT = 10;

interface ImportNotice {
  id: string;
  level: 'error' | 'warn' | 'info';
  text: string;
}

interface RemovedSourceUndo {
  sources: NestExternalSource[];
  label: string;
}

interface PreviewSnapshot {
  result: NestResult;
  compositeDoc: CadDocument;
  activeDocEntityIds: Set<string>;
  signature: string;
  usedWorker: boolean;
  placementMode: NestPlacementMode;
  useDedicatedLayer: boolean;
  docId: string;
  docUnits: CadUnit;
  docModifiedAt: string;
  sourceSnapById: Map<string, string>;
  extractedParts: ExtractedNestPart[];
  skippedEntities: SkippedNestEntity[];
  requestedQtyByPart: Map<string, number>;
}

function svgDecimalsForUnits(units: CadUnit): number {
  if (units === 'm' || units === 'ft') return 4;
  if (units === 'in' || units === 'cm') return 3;
  return 2;
}

function buildSvgPathWithHoles(
  outer: readonly Point2D[],
  holes: readonly (readonly Point2D[])[],
  flipYHeight: number,
  decimals: number,
  offsetX = 0,
  offsetY = 0,
): string {
  const ringToD = (pts: readonly Point2D[]): string => {
    if (pts.length < 2) return '';
    let d = `M ${(pts[0].x + offsetX).toFixed(decimals)} ${(flipYHeight - (pts[0].y + offsetY)).toFixed(decimals)}`;
    for (let i = 1; i < pts.length; i++) {
      d += ` L ${(pts[i].x + offsetX).toFixed(decimals)} ${(flipYHeight - (pts[i].y + offsetY)).toFixed(decimals)}`;
    }
    return `${d} Z`;
  };
  const parts = [ringToD(outer)];
  for (const h of holes) {
    const hd = ringToD(h);
    if (hd) parts.push(hd);
  }
  return parts.join(' ');
}

function parsePositiveNum(raw: string, fallback: number, minVal = 1e-4): number {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= minVal ? n : fallback;
}

function parseNonNegNum(raw: string, fallback: number): number {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

const PartMiniThumb: React.FC<{
  part: ExtractedNestPart;
  colorIdx: number;
  decimals: number;
}> = React.memo(({ part, colorIdx, decimals }) => {
  const { d, vb } = useMemo(() => {
    const b = bboxFromPoints(part.outerPolygon);
    const w = Math.max(1e-5, b.maxX - b.minX);
    const h = Math.max(1e-5, b.maxY - b.minY);
    const pad = Math.max(w, h) * 0.12;
    const path = buildSvgPathWithHoles(
      part.outerPolygon,
      part.holes.map((hl) => hl.polygon),
      b.maxY + b.minY,
      decimals,
      0,
      0,
    );
    return {
      d: path,
      vb: `${(b.minX - pad).toFixed(decimals)} ${(b.minY - pad).toFixed(decimals)} ${(w + pad * 2).toFixed(decimals)} ${(h + pad * 2).toFixed(decimals)}`,
    };
  }, [decimals, part]);

  return (
    <svg className={`nest-part-thumb nest-color-${colorIdx % PALETTE_COUNT}`} viewBox={vb} aria-hidden="true">
      <path d={d} className="nest-thumb-path" strokeWidth="2.5%" vectorEffect="non-scaling-stroke" fillRule="evenodd" />
    </svg>
  );
});

export const NestingDialog: React.FC<NestingDialogProps> = ({
  doc,
  selectedIds,
  openTabs = [],
  onApplyDoc,
  onDownloadText,
  onClose,
  remnantEnabled = false,
  initialTab,
  onStartRemnantPick,
  onRepairDoc,
  onShowOnDrawing,
  routerStart = null,
}) => {
  const { tr: __tr, trFmt: __trFmt, lang } = useUiI18n();
  // Read once: the Studio starts from it, and the user changes the values from there
  const { askFill, fillDialog } = useFillPrompt(true);
  const routerStartRef = useRef(routerStart);
  const again: NestAgainRequest | null =
    routerStartRef.current && 'run' in routerStartRef.current ? (routerStartRef.current as NestAgainRequest) : null;
  const routerGapStart = routerStartRef.current?.gap;
  // The engine names unnamed parts "Part #3", "Disc #4" …; show the kind word, hole count, and decimal mark in the user's language.
  const showPartLabel = (label: string) => {
    const localized = label.replace(/^(Part|Disc|Ellipse|Spline|Contour|Block) #/, (_m, kind: string) => `${__tr(kind, 'nestPart')} #`);
    const commaMark = formatPrepNumber(1.5, 1, lang).includes(',');
    return localized.replace(
      /\((\d+\.\d+)×(\d+\.\d+)(?:,\s*(\d+)H)?\)$/,
      (_m, a: string, b: string, holesStr?: string) => {
        const fa = commaMark ? a.replace('.', ',') : a;
        const fb = commaMark ? b.replace('.', ',') : b;
        if (!holesStr) return `(${fa}×${fb})`;
        const hn = Number(holesStr);
        const hTxt = hn === 1 ? __tr('1 hole', 'nestPart') : __trFmt('{count} holes', { count: hn }, 'nestPart');
        return `(${fa}×${fb}, ${hTxt})`;
      },
    );
  };
  // Settings kept for a remnant pick on the canvas come back once, for the same drawing only.
  const restoredRef = useRef<NestDialogDraft | null | undefined>(undefined);
  if (restoredRef.current === undefined) {
    const back = initialTab === 'resume' || initialTab?.startsWith('remnant:') || (keptDraft?.returnUntil ?? 0) > Date.now();
    restoredRef.current = back && keptDraft?.docId === doc.id ? keptDraft : null;
    keptDraft = null;
  }
  const restored = restoredRef.current;
  const recalledRef = useRef<ReturnType<typeof recallNestDialogSettings> | undefined>(undefined);
  if (recalledRef.current === undefined) {
    recalledRef.current = restored ? null : recallNestDialogSettings(doc.id, doc.settings.units);
  }
  const recalled = recalledRef.current;
  const recalledSheet = recalled?.sheetTouched ? recalled : null;
  const initialRemnantId = initialTab?.startsWith('remnant:') ? initialTab.slice('remnant:'.length) : restored?.remnantId ?? null;
  const hw = useMemo(() => detectHardwareCapabilities(), []);
  const presets = useMemo(() => getSheetPresetsForUnits(doc.settings.units), [doc.settings.units]);
  const camDefaults = useMemo(() => getDefaultCamParamsForUnits(doc.settings.units), [doc.settings.units]);
  const svgDec = useMemo(() => svgDecimalsForUnits(doc.settings.units), [doc.settings.units]);

  const docStep =
    doc.settings.units === 'm'
      ? '0.01'
      : doc.settings.units === 'ft'
        ? '0.05'
        : doc.settings.units === 'in'
          ? '0.25'
          : doc.settings.units === 'cm'
            ? '0.5'
            : '5';
  const gapStep =
    doc.settings.units === 'm'
      ? '0.001'
      : doc.settings.units === 'ft'
        ? '0.005'
        : doc.settings.units === 'in'
          ? '0.025'
          : doc.settings.units === 'cm'
            ? '0.1'
            : '0.5';
  const dimPrec =
    doc.settings.units === 'm' || doc.settings.units === 'ft' ? 3 : doc.settings.units === 'in' ? 2 : 1;

  // External file & open-tab sources added directly into Nesting Studio
  const [externalSources, setExternalSources] = useState<NestExternalSource[]>([]);
  const [importProgress, setImportProgress] = useState<{ done: number; total: number } | null>(null);
  const [importNotices, setImportNotices] = useState<ImportNotice[]>([]);
  const [removedUndo, setRemovedUndo] = useState<RemovedSourceUndo | null>(null);
  const [confirmClosePending, setConfirmClosePending] = useState(false);
  /** Remove duplicates changed the drawing in this session: closing keeps that change (Ctrl+Z undoes it). */
  const [drawingCleaned, setDrawingCleaned] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);

  const activeImportBatchesRef = useRef(0);
  const dragDepthRef = useRef(0);
  const nextExtSeqRef = useRef(1);
  const scopeTouchedRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Source scope & extraction options
  const [scope, setScope] = usePanelState<SourceScope>(restored?.scope ?? (selectedIds.size > 0 ? 'selection' : 'all'));

  // Remnant nesting (Preview): a picked closed outline replaces the stock sheet.
  const [sheetSource, setSheetSource] = usePanelState<SheetSource>(
    remnantEnabled && (initialRemnantId || restored?.sheetSource === 'remnant') ? 'remnant' : 'sheet',
  );
  const [remnantId, setRemnantId] = usePanelState<string | null>(remnantEnabled ? initialRemnantId : null);
  const remnantMode = remnantEnabled && sheetSource === 'remnant';
  const remnant = useMemo(
    () => (remnantMode && remnantId ? resolveNestRemnant(doc, remnantId) : null),
    [doc, remnantId, remnantMode],
  );
  const remnantOk = remnant?.ok ? remnant : null;
  /** The remnant's outline and cut-outs are the sheet, never parts. */
  const remnantEntityIds = useMemo(() => {
    if (!remnantMode) return null;
    const ids = new Set<string>(remnantOk?.sourceEntityIds ?? []);
    if (remnantId) ids.add(remnantId);
    return ids;
  }, [remnantId, remnantMode, remnantOk]);
  const selectedPartIds = useMemo(
    () => (remnantEntityIds ? [...selectedIds].filter((id) => !remnantEntityIds.has(id)) : [...selectedIds]),
    [remnantEntityIds, selectedIds],
  );

  const effectiveScope: SourceScope =
    scope === 'files-only' && externalSources.length > 0
      ? 'files-only'
      : scope === 'selection' && selectedPartIds.length > 0
        ? 'selection'
        : 'all';

  const [groupHoles, setGroupHoles] = usePanelState(true);
  const [autoChain, setAutoChain] = usePanelState(true);
  const [resolveBlocks, setResolveBlocks] = usePanelState(true);
  const [excludeNonCutting, setExcludeNonCutting] = usePanelState(true);

  const includeBaseDoc = effectiveScope !== 'files-only';

  // Nests of the same parts already in the drawing (User Test r2 bug 5): an untouched one is replaced by Apply, one
  // changed by hand (or holding only some of these parts) is kept unless the user chooses to replace it.
  const [replaceChangedNest, setReplaceChangedNest] = useState(false);
  const againRun = again?.run;
  // Check before cutting (nesting-rodet-fil-01). bridgeTol: chaining tolerance chosen with "Close gaps up to …".
  const defaultChainTol = useMemo(() => 0.05 / (NEST_UNIT_TO_MM[doc.settings.units] ?? 1), [doc.settings.units]);
  const [bridgeTol, setBridgeTol] = usePanelState<number | null>(restored?.bridgeTol ?? null);
  const [nonPartChoice, setNonPartChoice] = usePanelState<Record<string, NestSuspectState>>(restored?.nonPartChoice ?? {});
  // A closed shape on a layer whose name says neither cut nor mark (an engraving frame on GRAVYR) is not cut before
  // the user chooses; the choice is kept for the drawing.
  const [layerChoices, setLayerChoicesState] = usePanelState<Record<string, NestLayerChoice>>(
    () => restored?.layerChoices ?? keptLayerChoices.get(doc.id) ?? {},
  );
  const setLayerChoice = useCallback(
    (layer: string, choice: NestLayerChoice) => {
      setLayerChoicesState((prev) => {
        const next = { ...prev, [layer]: choice };
        keptLayerChoices.set(doc.id, next);
        return next;
      });
    },
    [doc.id],
  );
  // A decision to include old paths must not carry over to another set of drawings.
  const kerfSources = JSON.stringify([includeBaseDoc ? doc.id : null, ...externalSources.map(s => s.sourceId)]);
  const [packKerfFor, setPackKerfFor] = usePanelState(restored?.packKerfFor ?? recalled?.packKerfFor ?? '');
  const legacyKerf: NonNullable<NestOptions['legacyKerf']> = packKerfFor === kerfSources ? 'pack' : 'omit';
  const [markTextAs, setMarkTextAs] = usePanelState<'text' | 'strokes'>(restored?.markTextAs ?? recalled?.markTextAs ?? 'text');
  // Multi-material choice (nesting-materialer-01): asked once per drawing; defaults safely to separate sheets so materials never mix unasked.
  const [materialModeChoice, setMaterialModeChoice] = useState<'separate' | 'combined' | null>(
    () => (restored?.materialMode !== undefined ? restored.materialMode : null) ?? recalled?.materialMode ?? keptMaterialMode.get(doc.id) ?? null,
  );
  const [materialBannerEditing, setMaterialBannerEditing] = useState(false);
  const [activeMaterialFilter, setActiveMaterialFilter] = useState<string>('all');
  const [remnantMaterialKey, setRemnantMaterialKey] = useState<string>(restored?.remnantMaterialKey ?? '');
  const chooseMaterialMode = useCallback(
    (mode: 'separate' | 'combined') => {
      setMaterialModeChoice(mode);
      setMaterialBannerEditing(false);
      keptMaterialMode.set(doc.id, mode);
      setActiveMaterialFilter('all');
      setExportScope('each');
    },
    [doc.id],
  );
  const [prepFailed, setPrepFailed] = useState<{ kind: 'duplicates' | 'bridge'; ids: string[] } | null>(null);
  const [prepNotice, setPrepNotice] = useState<string | null>(null);
  /** The drawing before the last Remove duplicates: its result is shown only while that change stands. */
  const prepDocRef = useRef<CadDocument | null>(null);
  const suspectState = useCallback(
    (s: NestNonPartSuspect): NestSuspectState => nonPartChoice[s.key] ?? (s.certain ? 'left-out' : 'included'),
    [nonPartChoice],
  );

  // A title block or drawing frame is never a part without a word: a sure one is left out (it can be nested with one
  // click), an unsure one stays with a warning. Leaving a frame out can free the parts it held, so look again.
  const { composite, suspects, skippedHoles, addedHoles } = useMemo(() => {
    const opts = {
      groupHoles,
      attachMarkings: true,
      autoChainOpenContours: autoChain,
      chainTolerance: bridgeTol ?? undefined,
      resolveBlocks,
      excludeNonCuttingLayers: excludeNonCutting,
      legacyKerf,
      layerChoices,
      undecidedLayers: 'mark' as const,
    };
    const selection = effectiveScope === 'selection' ? selectedPartIds : null;
    const source = includeBaseDoc ? nestDrawingScope(doc, selection, remnantEntityIds, opts) : null;
    let ids = source?.ids ?? [];
    let comp = buildCompositeNestDocument(doc, ids, includeBaseDoc, externalSources, opts);
    const found: NestNonPartSuspect[] = [];
    const seen = new Set<string>();
    for (let round = 0; includeBaseDoc && round < 4; round++) {
      const drawingParts = comp.parts.filter((p) => comp.partMetaById.get(p.id)?.sourceKind === 'drawing');
      const fresh = findNonPartSuspects(comp.compositeDoc, drawingParts).filter((x) => !seen.has(x.key));
      if (fresh.length === 0) break;
      for (const x of fresh) {
        seen.add(x.key);
        found.push(x);
      }
      const drop = new Set(fresh.filter((x) => x.outerIds.length > 0 && suspectState(x) === 'left-out').flatMap((x) => x.outerIds));
      if (drop.size === 0) break;
      ids = ids.filter((id) => !drop.has(id));
      comp = buildCompositeNestDocument(doc, ids, includeBaseDoc, externalSources, opts);
    }
    let addedHoles = 0;
    if (selection && source) {
      for (const part of comp.parts) {
        if (comp.partMetaById.get(part.id)?.sourceKind !== 'drawing') continue;
        for (const hole of part.holes) {
          if (!hole.sourceEntityIds.some(id => source.picked.has(id))) addedHoles++;
        }
      }
    }
    comp.legacyKerfCount += source?.selectedKerfCount ?? 0;
    return { composite: comp, suspects: found, skippedHoles: source?.skippedHoles, addedHoles };
  }, [doc, selectedPartIds, remnantEntityIds, effectiveScope, includeBaseDoc, externalSources, groupHoles, autoChain, bridgeTol, resolveBlocks, excludeNonCutting, suspectState, legacyKerf, layerChoices]);
  // Parts of an open tab that an earlier nesting already laid out (a sheet file, or a nested sheet saved without its
  // tags) start unticked, so they are not cut twice (nesting-pladerest K2).
  const earlierNestByPart = useMemo(() => earlierNestParts(composite.parts, externalSources), [composite.parts, externalSources]);
  // A remnant sheet drawn among the parts (a remnant word in its layer, block or a text inside it, or the remnant of an
  // earlier nesting in the same drawing or tab) is not nested as a part without a word: its row starts unticked, with
  // the way to Nest on Remnant (nesting-pladerest K2).
  const allSuspects = useMemo(
    () => [
      ...suspects,
      ...findRemnantSuspects(composite.compositeDoc, composite.parts, new Set(suspects.map((x) => x.partId)), composite.earlierRemnantIds),
    ],
    [composite, suspects],
  );
  // A sure title block inside a block that also holds real parts cannot be left out by id: its row starts unticked.
  const defaultOffParts = useMemo(
    () =>
      new Set([
        ...allSuspects.filter((x) => x.outerIds.length === 0 && suspectState(x) === 'left-out').map((x) => x.partId),
        ...earlierNestByPart.keys(),
      ]),
    [allSuspects, earlierNestByPart, suspectState],
  );

  // The geometry that feeds the parts: every visible line, arc, circle and polyline of the drawing in scope.
  const prepScopeIds = useMemo(() => {
    if (!includeBaseDoc) return [];
    const inScope = new Set(composite.activeDocEntityIds);
    return doc.entities
      .filter((e) =>
        inScope.has(e.id) &&
        (e.type === 'line' || e.type === 'arc' || e.type === 'circle' || e.type === 'polyline') &&
        isEntityVisible(e, doc) &&
        !(excludeNonCutting && isNonCuttingLayer(e.layer)),
      )
      .map((e) => e.id);
  }, [composite.activeDocEntityIds, doc, excludeNonCutting, includeBaseDoc]);
  // The parts tell which lines close an outline: those are never a copy of the polyline edge they lie on.
  const drawingParts = useMemo(
    () => composite.parts.filter((p) => composite.partMetaById.get(p.id)?.sourceKind === 'drawing'),
    [composite],
  );
  const duplicateCount = useMemo(() => countNestDuplicates(doc, prepScopeIds, { parts: drawingParts }), [doc, drawingParts, prepScopeIds]);
  const openOutlines = useMemo<NestOpenOutline[]>(
    () =>
      includeBaseDoc && autoChain
        ? diagnoseOpenOutlines(
            doc,
            composite.skipped.filter((sk) => composite.activeDocEntityIds.has(sk.entityId)),
            drawingParts,
            { chainTolerance: bridgeTol ?? defaultChainTol, scopeIds: prepScopeIds },
          )
        : [],
    [autoChain, bridgeTol, composite, defaultChainTol, doc, drawingParts, includeBaseDoc, prepScopeIds],
  );
  const prepFailedByKey = useMemo(() => {
    const m = new Map<string, 'duplicates' | 'bridge'>();
    if (!prepFailed) return m;
    const tried = new Set(prepFailed.ids);
    for (const o of openOutlines) if (o.entityIds.some((id) => tried.has(id))) m.set(o.key, prepFailed.kind);
    return m;
  }, [openOutlines, prepFailed]);
  const discsInOpenOutline = useMemo(() => new Set(openOutlines.flatMap((o) => o.discPartIds)), [openOutlines]);
  const suspectByPart = useMemo(() => new Map(allSuspects.map((x) => [x.partId, x])), [allSuspects]);

  // Multi-material detection across extracted outer parts (hole/bend/engrave layers inside parts are excluded).
  const materialDetection = useMemo(() => detectNestMaterialGroups(composite.parts, doc.settings.units), [composite.parts, doc.settings.units]);
  const hasMultipleMaterials = materialDetection.hasMultipleMaterials;
  const effectiveMaterialMode: 'separate' | 'combined' = hasMultipleMaterials ? (materialModeChoice ?? 'separate') : 'combined';
  const materialColorIdxByName = useMemo(() => {
    const m = new Map<string, number>();
    materialDetection.groups.forEach((g, idx) => m.set(g.name, idx));
    return m;
  }, [materialDetection.groups]);
  const activeRemnantMaterial = useMemo(() => {
    if (!remnantMode || !hasMultipleMaterials || effectiveMaterialMode !== 'separate') return null;
    return materialDetection.groups.find((g) => g.key === remnantMaterialKey) ?? materialDetection.groups[0] ?? null;
  }, [effectiveMaterialMode, hasMultipleMaterials, materialDetection.groups, remnantMaterialKey, remnantMode]);
  const defaultQtyForPart = useCallback((p: ExtractedNestPart): number => {
    return p.suggestedQty && p.suggestedQty >= 1 ? p.suggestedQty : 1;
  }, []);

  // Pick a sensible initial sheet preset that fits BOTH the largest part AND total part area (~1.35x)
  const pickBestPresetForParts = useCallback(
    (parts: readonly ExtractedNestPart[]) => {
      const largestLong = parts.reduce((m, p) => Math.max(m, Math.max(p.width, p.height)), 0);
      const largestShort = parts.reduce((m, p) => Math.max(m, Math.min(p.width, p.height)), 0);
      const totalArea = parts.reduce((sum, p) => sum + p.grossArea, 0);
      const marginPad = camDefaults.partSpacing * 2;
      const targetArea = totalArea * 1.35;

      const fitDim = presets.filter(
        (pr) =>
          Math.max(pr.width, pr.height) >= largestLong + marginPad &&
          Math.min(pr.width, pr.height) >= largestShort + marginPad,
      );
      if (fitDim.length > 0) {
        const sorted = [...fitDim].sort((a, b) => a.width * a.height - b.width * b.height);
        const fitArea = sorted.find((pr) => pr.width * pr.height >= targetArea);
        return fitArea ?? sorted[sorted.length - 1];
      }
      return presets[0] ?? { id: 'custom', label: 'Custom', width: camDefaults.sheetW, height: camDefaults.sheetH };
    },
    [camDefaults.partSpacing, camDefaults.sheetH, camDefaults.sheetW, presets],
  );

  const initialPreset = useMemo(() => pickBestPresetForParts(composite.parts), []); // eslint-disable-line react-hooks/exhaustive-deps

  // Sheet & spacing settings
  const againSheet = again?.sheet ?? null;
  const sheetTouchedRef = useRef(restored?.sheetWStr !== undefined || recalledSheet !== null || againSheet !== null);
  const [presetId, setPresetId] = usePanelState<string>(() => {
    if (!againSheet) return restored?.presetId ?? recalledSheet?.presetId ?? initialPreset.id;
    const same = presets.find((pr) => Math.abs(pr.width - againSheet.w) < 1e-9 && Math.abs(pr.height - againSheet.h) < 1e-9);
    return same?.id ?? 'custom';
  });
  const [sheetWStr, setSheetWStr] = usePanelState<string>(
    againSheet ? String(Number(againSheet.w.toPrecision(10))) : restored?.sheetWStr ?? recalledSheet?.sheetWStr ?? String(initialPreset.width),
  );
  const [sheetHStr, setSheetHStr] = usePanelState<string>(
    againSheet ? String(Number(againSheet.h.toPrecision(10))) : restored?.sheetHStr ?? recalledSheet?.sheetHStr ?? String(initialPreset.height),
  );
  const [spacingStr, setSpacingStr] = usePanelState<string>(
    // A gap the user set in this session (kept draft or remembered settings) wins over the router's suggestion; "Nest again" asks for its gap
    again ? String(again.gap) : restored?.spacingStr ?? recalled?.spacingStr ?? String(routerGapStart ?? camDefaults.partSpacing),
  );
  const [marginStr, setMarginStr] = usePanelState<string>(
    again ? String(again.margin) : restored?.marginStr ?? recalled?.marginStr ?? String(routerGapStart ?? camDefaults.partSpacing),
  );
  const [kerfStr, setKerfStr] = usePanelState<string>(restored?.kerfStr ?? recalled?.kerfStr ?? '0');

  const sheetW = parsePositiveNum(sheetWStr, camDefaults.sheetW);
  const sheetH = parsePositiveNum(sheetHStr, camDefaults.sheetH);
  const partSpacing = parseNonNegNum(spacingStr, camDefaults.partSpacing);
  const sheetMargin = parseNonNegNum(marginStr, partSpacing);
  const kerfAllowance = parseNonNegNum(kerfStr, 0);

  // Auto-select a fitting sheet preset when first parts arrive on an untouched blank session
  const prevPartCountRef = useRef(composite.parts.length);
  useEffect(() => {
    const prevCount = prevPartCountRef.current;
    prevPartCountRef.current = composite.parts.length;
    if (prevCount === 0 && composite.parts.length > 0) {
      if (!sheetTouchedRef.current) {
        const best = pickBestPresetForParts(composite.parts);
        setPresetId(best.id);
        setSheetWStr(String(best.width));
        setSheetHStr(String(best.height));
      }
      // Move focus cleanly to the first Qty cell when transitioning from 0 -> N parts
      const firstPart = composite.parts[0];
      if (firstPart) {
        window.requestAnimationFrame(() => {
          const inp = qtyInputRefs.current.get(firstPart.id);
          if (inp && document.activeElement && !cardRef.current?.contains(document.activeElement)) {
            inp.focus();
            inp.select();
          }
        });
      }
    }
  }, [composite.parts, pickBestPresetForParts]);

  // Optimization strategy settings
  const [rotationPreset, setRotationPreset] = usePanelState<NestRotationPresetId>(restored?.rotationPreset ?? recalled?.rotationPreset ?? '90');
  // Parts with a fixed grain lie along the sheet's grain (default along X); shown only when there are such parts.
  const [sheetGrain, setSheetGrain] = usePanelState<NestSheetGrain>(restored?.sheetGrain ?? recalled?.sheetGrain ?? 'x');
  const grainByPartId = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of composite.parts) {
      const g = nestPartGrainDeg(p);
      if (g !== undefined) m.set(p.id, g);
    }
    return m;
  }, [composite.parts]);
  const [quality, setQuality] = usePanelState<NestQuality>(restored?.quality ?? recalled?.quality ?? 'balanced');
  const [gravity, setGravity] = usePanelState<NestGravity>(restored?.gravity ?? recalled?.gravity ?? 'bottom-left');
  const [allowPartInHole, setAllowPartInHole] = usePanelState(restored?.allowPartInHole ?? recalled?.allowPartInHole ?? true);
  const [fillSheetMode, setFillSheetMode] = usePanelState(again ? false : restored?.fillSheetMode ?? recalled?.fillSheetMode ?? false);
  // "Continue filling" reruns Fill Sheet with a doubled time budget and copy limit for the same settings.
  const [fillRound, setFillRound] = useState<{ signature: string; round: number }>({ signature: '', round: 0 });
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Output placement & export settings (preserve original layers & colors by default!)
  const [placementMode, setPlacementMode] = usePanelState<NestPlacementMode>('next-to-drawing');
  const [drawSheetFrames, setDrawSheetFrames] = usePanelState(recalled?.drawSheetFrames ?? true);
  const [drawSheetLabels, setDrawSheetLabels] = usePanelState(recalled?.drawSheetLabels ?? true);
  const [useDedicatedLayer, setUseDedicatedLayer] = usePanelState(
    restored?.useDedicatedLayer ?? recalled?.useDedicatedLayer ?? DEFAULT_NEST_USE_DEDICATED_LAYER,
  );
  const [zoomOnApply, setZoomOnApply] = usePanelState(true);
  // The remnant outline in the sheet DXF (on NEST_SHEET, never cut): off each time the Studio opens, so nobody gets it
  // in a cutting file without seeing the tick.
  const [remnantOutlineInDxf, setRemnantOutlineInDxf] = useState(false);
  const [includeFramesInDxf, setIncludeFramesInDxf] = usePanelState(
    restored?.includeFramesInDxf ?? recalled?.includeFramesInDxf ?? true,
  );
  const [includeLabelsInDxf, setIncludeLabelsInDxf] = usePanelState(
    restored?.includeLabelsInDxf ?? recalled?.includeLabelsInDxf ?? false,
  );

  // Reconcile remembered per-part quantities, enabled flags, rotations & custom names on reopen
  const initialReconciledRef = useRef<ReturnType<typeof reconcileRememberedParts> | null | undefined>(undefined);
  if (initialReconciledRef.current === undefined) {
    if (!again && !restored && recalled?.partStates) {
      initialReconciledRef.current = reconcileRememberedParts(drawingParts, recalled);
    } else {
      initialReconciledRef.current = null;
    }
  }
  const initialReconciled = initialReconciledRef.current;
  const [partsChangedBanner, setPartsChangedBanner] = useState<{
    keptCount: number;
    addedCount: number;
    removedCount: number;
    modifiedCount: number;
  } | null>(() =>
    initialReconciled?.changed
      ? {
          keptCount: initialReconciled.keptCount,
          addedCount: initialReconciled.addedCount,
          removedCount: initialReconciled.removedCount,
          modifiedCount: initialReconciled.modifiedCount,
        }
      : null,
  );

  // Per-part spreadsheet overrides
  const [partEnabled, setPartEnabled] = usePanelState<Record<string, boolean>>(
    () => restored?.partEnabled ?? initialReconciled?.partEnabled ?? {},
  );
  const isPartOn = useCallback((id: string) => partEnabled[id] ?? !defaultOffParts.has(id), [partEnabled, defaultOffParts]);
  const [partQty, setPartQty] = usePanelState<Record<string, number>>(() => {
    if (!again) return restored?.partQty ?? initialReconciled?.partQty ?? {};
    // The earlier nest's quantities, matched by the part's source objects (outer + holes)
    const key = (ids: readonly string[]) => [...ids].sort().join(',');
    const byKey = new Map(again.quantities.map((q) => [key(q.sourceIds), q.count]));
    const out: Record<string, number> = {};
    for (const p of composite.parts) {
      const n = byKey.get(key(p.sourceEntityIds));
      if (n !== undefined) out[p.id] = n;
    }
    return out;
  });
  const [qtyDrafts, setQtyDrafts] = usePanelState<Record<string, string>>({});
  const [partRot, setPartRot] = usePanelState<Record<string, NestPartRotOverride>>(
    () => restored?.partRot ?? initialReconciled?.partRot ?? {},
  );
  /** The user's own rotation on a row turns a part with a fixed grain across the sheet's grain (it is still used). */
  const againstGrain = useCallback((partId: string, ov: NestPartRotOverride) => {
    const g = grainByPartId.get(partId);
    const angles = resolvePartRotationOverrideAngles(ov);
    if (g === undefined || !angles) return false;
    const ok = grainRotationsDeg(g, sheetGrain).map((a) => Math.round(a * 1000));
    return angles.some((a) => !ok.includes(Math.round((((a % 360) + 360) % 360) * 1000)));
  }, [grainByPartId, sheetGrain]);
  const againstGrainCount = useMemo(
    () => composite.parts.filter((p) => againstGrain(p.id, partRot[p.id] ?? 'auto')).length,
    [composite.parts, againstGrain, partRot],
  );
  const [partCustomNames, setPartCustomNames] = usePanelState<Record<string, string>>(
    () => restored?.partCustomNames ?? initialReconciled?.partCustomNames ?? {},
  );
  const [editingNamePartId, setEditingNamePartId] = useState<string | null>(null);
  const [editingNameDraft, setEditingNameDraft] = useState<string>('');
  const editingNameRef = useRef<string | null>(null);
  editingNameRef.current = editingNamePartId;
  const [partFilter, setPartFilter] = useState('');
  const [focusedCell, setFocusedCell] = useState<{ partId: string; col: 'qty' | 'rot' } | null>(null);
  const [bulkRotValue, setBulkRotValue] = useState<string>('');
  const layerQuestionsRef = useRef<HTMLDivElement>(null);
  const [layerQuestionPulse, setLayerQuestionPulse] = useState(false);

  const getEffectivePartLabel = useCallback(
    (part: ExtractedNestPart): string => {
      const custom = partCustomNames[part.id]?.trim();
      if (custom) return custom;
      return showPartLabel(part.label);
    },
    [partCustomNames, showPartLabel],
  );
  const getEffectiveShortName = useCallback(
    (part: ExtractedNestPart): string | undefined => {
      const custom = partCustomNames[part.id]?.trim();
      if (custom) return custom;
      return part.partName?.trim() || undefined;
    },
    [partCustomNames],
  );
  const startRenamePart = useCallback(
    (part: ExtractedNestPart) => {
      setEditingNamePartId(part.id);
      setEditingNameDraft(partCustomNames[part.id]?.trim() || part.partName?.trim() || '');
    },
    [partCustomNames],
  );
  const commitRenamePart = useCallback((partId: string, raw: string) => {
    const clean = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 48);
    setPartCustomNames((prev) => {
      const next = { ...prev };
      if (clean) next[partId] = clean;
      else delete next[partId];
      return next;
    });
    setEditingNamePartId((cur) => (cur === partId ? null : cur));
  }, []);
  const cancelRenamePart = useCallback(() => {
    setEditingNamePartId(null);
  }, []);

  const qtyInputRefs = useRef<Map<string, HTMLInputElement>>(new Map());
  const rotSelectRefs = useRef<Map<string, HTMLSelectElement>>(new Map());
  const rmBtnRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const optionsBtnRef = useRef<HTMLButtonElement>(null);
  const selectAllCheckboxRef = useRef<HTMLInputElement>(null);
  const preEditCellRef = useRef<{ partId: string; enabled: boolean; qty: number } | null>(null);

  // Live refs for window-level keyboard handler (keeps single mount/unmount effect)
  const externalSourcesRef = useRef(externalSources);
  externalSourcesRef.current = externalSources;
  const qtyDraftsRef = useRef(qtyDrafts);
  qtyDraftsRef.current = qtyDrafts;
  const partFilterRef = useRef(partFilter);
  partFilterRef.current = partFilter;
  const showAdvancedRef = useRef(showAdvanced);
  showAdvancedRef.current = showAdvanced;
  const confirmCloseRef = useRef(confirmClosePending);
  confirmCloseRef.current = confirmClosePending;

  // Sync defaults cleanly when document units change
  const prevUnitsRef = useRef(doc.settings.units);
  useEffect(() => {
    if (prevUnitsRef.current === doc.settings.units) return;
    prevUnitsRef.current = doc.settings.units;
    sheetTouchedRef.current = false;
    const nextDefs = getDefaultCamParamsForUnits(doc.settings.units);
    const nextPresets = getSheetPresetsForUnits(doc.settings.units);
    const first = nextPresets[0];
    if (first) {
      setPresetId(first.id);
      setSheetWStr(String(first.width));
      setSheetHStr(String(first.height));
    } else {
      setPresetId('custom');
      setSheetWStr(String(nextDefs.sheetW));
      setSheetHStr(String(nextDefs.sheetH));
    }
    setSpacingStr(String(nextDefs.partSpacing));
    setMarginStr(String(nextDefs.partSpacing));
    setKerfStr('0');
  }, [doc.settings.units]);

  // Preview state bound strictly to a snapshot signature
  const [previewSnapshot, setPreviewSnapshot] = useState<PreviewSnapshot | null>(null);
  const [previewInvalidReason, setPreviewInvalidReason] = useState<null | 'cancelled' | 'error'>(null);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  /** Visible note when a typed or pasted quantity was above the per-part limit and was lowered to it. */
  const [qtyNotice, setQtyNotice] = useState<string | null>(null);
  const [activeSheetIdx, setActiveSheetIdx] = useState<number | 'all'>(0);
  // What Export Sheet DXF writes. Every sheet by default; one file, one material, or a single sheet when chosen on purpose.
  const [exportScope, setExportScope] = useState<NestExportScope | `mat:${string}`>('each');
  const studio = useStudioWindow('nest');
  const [previewZoom, setPreviewZoom] = useState(1);
  const zoomLabel = useRef<HTMLButtonElement>(null);
  const paneRef = useRef<HTMLDivElement | null>(null);
  const zoomByButton = (step: number) => {
    const svg = paneRef.current?.querySelector('svg');
    const current = svg ? parseFloat(svg.style.width) / 100 : previewZoom;
    const next = step ? Math.max(0.5, Math.min(3, current + step)) : 1;
    if (svg) svg.style.width = svg.style.height = next * 100 + '%';
    if (zoomLabel.current) zoomLabel.current.textContent = next * 100 + '%';
    setPreviewZoom(next);
  };
  const wheelCleanup = useRef<() => void>(() => {});
  const bindSheetZoom = useCallback((pane: HTMLDivElement | null) => {
    wheelCleanup.current();
    paneRef.current = pane;
    if (!pane) return;
    const svg = pane.querySelector('svg')!;
    let settle: number | undefined;
    const wheel = (event: WheelEvent) => {
      if (!event.deltaY) return;
      event.preventDefault();
      const zoom = Math.max(0.5, Math.min(3, parseFloat(svg.style.width) / 100 + (event.deltaY < 0 ? 0.25 : -0.25)));
      const start = svg.getScreenCTM();
      if (!start || !start.a || !start.d) return;
      const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(start.inverse());
      // Let the browser scale the existing paths while scrolling. Recompute label sizes once at rest.
      const size = zoom * 100 + '%';
      svg.style.width = svg.style.height = size;
      if (zoomLabel.current) zoomLabel.current.textContent = size;
      const end = svg.getScreenCTM();
      if (end) {
        const moved = point.matrixTransform(end);
        pane.scrollBy(moved.x - event.clientX, moved.y - event.clientY);
      }
      window.clearTimeout(settle);
      settle = window.setTimeout(() => setPreviewZoom(parseFloat(svg.style.width) / 100), 100);
    };
    pane.addEventListener('wheel', wheel, { passive: false });
    wheelCleanup.current = () => {
      window.clearTimeout(settle);
      pane.removeEventListener('wheel', wheel);
    };
  }, []);
  const [showPartLabels, setShowPartLabels] = useState(restored?.showPartLabels ?? recalled?.showPartLabels ?? true);

  // Remember sheet, gap, label, layer and per-part choices for this drawing across reopenings.
  useEffect(() => {
    const partStates: Record<string, NestRememberedPartState> = {};
    const partOrderKeys: string[] = [];
    for (const p of drawingParts) {
      const key = nestPartStableKey(p);
      partOrderKeys.push(key);
      partStates[key] = {
        qty: Math.max(1, partQty[p.id] ?? defaultQtyForPart(p)),
        automaticQty: partQty[p.id] === undefined && Boolean(p.suggestedQty || p.repeatedQty),
        enabled: isPartOn(p.id),
        rot: partRot[p.id] ?? 'auto',
        ...(partCustomNames[p.id]?.trim() ? { customName: partCustomNames[p.id].trim() } : {}),
        geomSig: nestPartGeomSig(p),
      };
    }
    rememberNestDialogSettings(doc.id, {
      units: doc.settings.units,
      presetId,
      sheetWStr,
      sheetHStr,
      sheetTouched: sheetTouchedRef.current,
      spacingStr,
      marginStr,
      kerfStr,
      fillSheetMode,
      rotationPreset,
      sheetGrain,
      quality,
      gravity,
      allowPartInHole,
      showPartLabels,
      drawSheetFrames,
      drawSheetLabels,
      useDedicatedLayer,
      includeFramesInDxf,
      includeLabelsInDxf,
      markTextAs,
      packKerfFor,
      ...(materialModeChoice ? { materialMode: materialModeChoice } : {}),
      partStates,
      partOrderKeys,
    });
  }, [
    defaultQtyForPart,
    doc.id,
    doc.settings.units,
    presetId,
    sheetWStr,
    sheetHStr,
    spacingStr,
    marginStr,
    kerfStr,
    fillSheetMode,
    rotationPreset,
    sheetGrain,
    quality,
    gravity,
    allowPartInHole,
    showPartLabels,
    drawSheetFrames,
    drawSheetLabels,
    useDedicatedLayer,
    includeFramesInDxf,
    includeLabelsInDxf,
    markTextAs,
    packKerfFor,
    materialModeChoice,
    drawingParts,
    partQty,
    isPartOn,
    partRot,
    partCustomNames,
  ]);
  const [hoveredPartId, setHoveredPartId] = useState<string | null>(null);
  const [hoveredPlacement, setHoveredPlacement] = useState<NestedPartPlacement | null>(null);
  const [showSkipped, setShowSkipped] = useState(false);

  const mountedRef = useRef(true);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const jobIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const openerWasKeyboardRef = useRef(false);

  const unappliedRef = useRef(false);
  const requestClose = useCallback((force = false) => {
    if (!force && unappliedRef.current && !confirmCloseRef.current) {
      setConfirmClosePending(true);
      return;
    }
    if (!force && externalSourcesRef.current.length > 0 && !confirmCloseRef.current) {
      setConfirmClosePending(true);
      return;
    }
    onCloseRef.current();
  }, []);

  // Focus trap, Esc cell-revert / session-guard, and window drag-reset (runs strictly ONCE on mount/unmount)
  useEffect(() => {
    mountedRef.current = true;
    const active = document.activeElement as HTMLElement | null;
    openerRef.current = active;
    openerWasKeyboardRef.current = Boolean(active?.matches?.(':focus-visible'));
    const card = cardRef.current;
    const getVisibleFocusable = () =>
      card
        ? Array.from(
            card.querySelectorAll<HTMLElement>(
              'input:not([type="hidden"]):not([disabled]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), button:not([disabled]):not([tabindex="-1"]), [tabindex="0"]',
            ),
          ).filter((el) => {
            const st = window.getComputedStyle(el);
            return st.display !== 'none' && st.visibility !== 'hidden' && el.offsetParent !== null;
          })
        : [];
    if (card) {
      const items = getVisibleFocusable();
      (items.find((el) => el.dataset.testid === 'nest-part-qty') ??
        items.find((el) => el.dataset.testid === 'nest-add-files-btn') ??
        items[0] ??
        card).focus();
    }

    const resetDragOverlay = () => {
      dragDepthRef.current = 0;
      setIsDragOver(false);
    };

    const onWinKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        const activeEl = document.activeElement as HTMLElement | null;

        // 0. Inside part-name inline edit -> cancel rename without closing modal
        if (editingNameRef.current !== null) {
          setEditingNamePartId(null);
          return;
        }

        // 1. Inside Qty cell with an active unblurred edit -> revert to pre-focus Qty/enabled without closing modal
        const activePartId = activeEl?.dataset?.partId;
        if (
          activeEl?.dataset?.testid === 'nest-part-qty' &&
          activePartId &&
          qtyDraftsRef.current[activePartId] !== undefined
        ) {
          const prevSnap = preEditCellRef.current;
          if (prevSnap && prevSnap.partId === activePartId) {
            setPartEnabled((prev) => ({ ...prev, [activePartId]: prevSnap.enabled }));
            setPartQty((prev) => ({ ...prev, [activePartId]: prevSnap.qty }));
          }
          setQtyDrafts((prev) => {
            const next = { ...prev };
            delete next[activePartId];
            return next;
          });
          setStatusMsg(__tr('Cancelled cell edit.', 'nest'));
          return;
        }

        // 2. Inside search filter with text -> clear filter without closing modal
        if (activeEl?.dataset?.testid === 'nest-part-filter' && partFilterRef.current.length > 0) {
          setPartFilter('');
          return;
        }

        // 3. Close Options popover first if open and restore focus to Options button
        if (showAdvancedRef.current) {
          setShowAdvanced(false);
          window.requestAnimationFrame(() => optionsBtnRef.current?.focus());
          return;
        }

        // 4. Confirm close when external files are loaded (second Esc closes immediately!)
        if (externalSourcesRef.current.length > 0 && !confirmCloseRef.current) {
          setConfirmClosePending(true);
          return;
        }

        onCloseRef.current();
        return;
      }

      if (e.key !== 'Tab' || !card) return;
      const items = getVisibleFocusable();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', onWinKeyDown);
    window.addEventListener('dragend', resetDragOverlay);
    window.addEventListener('drop', resetDragOverlay);
    window.addEventListener('blur', resetDragOverlay);
    return () => {
      window.removeEventListener('keydown', onWinKeyDown);
      window.removeEventListener('dragend', resetDragOverlay);
      window.removeEventListener('drop', resetDragOverlay);
      window.removeEventListener('blur', resetDragOverlay);
      const opener = openerRef.current;
      const restoreToHeaderBtn = Boolean(opener?.closest?.('.cad-header, .cad-ribbon'));
      if (opener && document.contains(opener) && (!restoreToHeaderBtn || openerWasKeyboardRef.current)) {
        opener.focus();
      }
      mountedRef.current = false;
      jobIdRef.current++;
      abortRef.current?.abort();
    };
  }, []);

  // Multi-file ingestion handler (drag-and-drop OR file picker button)
  const addPartFiles = useCallback(
    async (rawFiles: readonly File[], skippedDirectories: readonly string[] = []) => {
      const files = [...rawFiles].sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }),
      );
      if (files.length === 0 && skippedDirectories.length === 0) return;

      activeImportBatchesRef.current += 1;
      setConfirmClosePending(false);
      setImportProgress({ done: 0, total: files.length });

      const notices: ImportNotice[] = [];
      if (skippedDirectories.length > 0) {
        notices.push({
          id: `dir-${Date.now()}`,
          level: 'warn',
          text: `Skipped folder(s): ${skippedDirectories.join(', ')} — drop individual CAD files (${NESTING_SUPPORTED_EXT_LABEL}).`,
        });
      }

      const parsedBatch: Array<{
        fileName: string;
        doc: CadDocument;
        originalUnits: CadUnit;
        warnings: string[];
      }> = [];

      try {
        for (let i = 0; i < files.length; i++) {
          const file = files[i];
          const res = await parseExternalCadFileForNesting(file, doc.settings.units, { lang, askFill });
          if (!mountedRef.current) return;
          setImportProgress({ done: i + 1, total: files.length });

          if (!res.ok) {
            notices.push({
              id: `err-${Date.now()}-${i}`,
              level: 'error',
              text: `${res.fileName}: ${res.error}`,
            });
          } else {
            parsedBatch.push({
              fileName: res.fileName,
              doc: res.doc,
              originalUnits: res.originalUnits,
              warnings: res.warnings,
            });
            for (const w of res.warnings) {
              notices.push({
                id: `warn-${Date.now()}-${i}-${Math.random()}`,
                level: 'warn',
                text: `${res.fileName}: ${w}`,
              });
            }
          }
        }

        if (!mountedRef.current) return;

        if (parsedBatch.length > 0) {
          const firstSeq = nextExtSeqRef.current;
          nextExtSeqRef.current += parsedBatch.length;
          setExternalSources((prev) => {
            const existingNames = new Set(prev.map((s) => s.fileName));
            const added: NestExternalSource[] = parsedBatch.map((item, idx) => {
              const uniqueName = disambiguateSourceFileName(item.fileName, existingNames);
              existingNames.add(uniqueName);
              return {
                sourceId: `file-${firstSeq + idx}`,
                fileName: uniqueName,
                kind: 'file',
                doc: item.doc,
                originalUnits: item.originalUnits,
                warnings: item.warnings,
              };
            });
            return [...prev, ...added];
          });
          setRemovedUndo(null);
          // Keep the active drawing when it has geometry; switch to files-only only when the drawing is empty.
          setScope((prev) => resolveScopeAfterExternalAdd(prev, doc.entities.length));
          setStatusMsg(parsedBatch.length === 1 ? __tr('Loaded 1 part file into Nesting Studio.', 'nest') : __trFmt('Loaded {count} part files into Nesting Studio.', { count: parsedBatch.length }, 'nest'));
        }

        if (notices.length > 0) {
          setImportNotices((prev) => [...prev, ...notices].slice(-10));
        }
      } finally {
        activeImportBatchesRef.current = Math.max(0, activeImportBatchesRef.current - 1);
        if (mountedRef.current && activeImportBatchesRef.current === 0) {
          setImportProgress(null);
        }
      }
    },
    [doc.entities.length, doc.settings.units, selectedIds.size, lang],
  );

  // Import parts from other open Desk2D drawing tabs in 1 click (deduplicated by tabId!)
  const importedTabIds = useMemo(
    () => new Set(externalSources.map((s) => s.tabId).filter((id): id is string => Boolean(id))),
    [externalSources],
  );

  const importableOpenTabs = useMemo(
    () => openTabs.filter((t) => t.doc.id !== doc.id && t.doc.entities.length > 0 && !importedTabIds.has(t.id)),
    [doc.id, importedTabIds, openTabs],
  );

  const handleImportOpenTabs = useCallback(() => {
    if (importableOpenTabs.length === 0) return;
    setConfirmClosePending(false);
    setRemovedUndo(null);
    const firstSeq = nextExtSeqRef.current;
    nextExtSeqRef.current += importableOpenTabs.length;
    setExternalSources((prev) => {
      const existingNames = new Set(prev.map((s) => s.fileName));
      const added: NestExternalSource[] = importableOpenTabs.map((tab, idx) => {
        const uniqueName = disambiguateSourceFileName(tab.title || tab.doc.name || 'Tab', existingNames);
        existingNames.add(uniqueName);
        return {
          sourceId: `tab-${firstSeq + idx}`,
          tabId: tab.id,
          fileName: uniqueName,
          kind: 'tab',
          doc: tab.doc,
          originalUnits: tab.doc.settings.units,
        };
      });
      return [...prev, ...added];
    });
    setScope((prev) => resolveScopeAfterExternalAdd(prev, doc.entities.length));
    const added = importableOpenTabs.length;
    const sheetFiles = importableOpenTabs.filter((t) => isEarlierNestSheetFile({ fileName: t.title || t.doc.name || '', doc: t.doc })).length;
    setStatusMsg(
      [
        added === 1 ? __tr('Added 1 open tab.', 'nestTabs') : __trFmt('Added {count} open tabs.', { count: added }, 'nestTabs'),
        sheetFiles === 0
          ? ''
          : sheetFiles === 1
            ? __tr('1 of them is a sheet file of an earlier nesting: its parts start unticked.', 'nestTabs')
            : __trFmt('{count} of them are sheet files of an earlier nesting: their parts start unticked.', { count: sheetFiles }, 'nestTabs'),
      ]
        .filter(Boolean)
        .join(' '),
    );
  }, [doc.entities.length, importableOpenTabs, __tr, __trFmt]);

  const handleRemoveExternalSource = useCallback((sourceId: string) => {
    setExternalSources((prev) => {
      const target = prev.find((s) => s.sourceId === sourceId);
      if (target) {
        setRemovedUndo({ sources: [target], label: target.fileName });
        setStatusMsg(__trFmt('Removed "{name}" from the nesting.', { name: target.fileName }, 'nest'));
      }
      const next = prev.filter((s) => s.sourceId !== sourceId);
      if (next.length === 0) setConfirmClosePending(false);
      return next;
    });
    // Ensure focus stays safely inside modal after row deletion
    window.requestAnimationFrame(() => {
      if (!cardRef.current?.contains(document.activeElement)) {
        const firstInput = cardRef.current?.querySelector<HTMLElement>(
          '[data-testid="nest-part-qty"], [data-testid="nest-add-files-btn"]',
        );
        firstInput?.focus();
      }
    });
  }, []);

  const handleClearExternalSources = useCallback(() => {
    setExternalSources((prev) => {
      if (prev.length > 0) {
        setRemovedUndo({
          sources: prev,
          label: prev.length === 1 ? __tr('1 file') : __trFmt('{count} files', { count: prev.length }),
        });
        setStatusMsg(
          prev.length === 1
            ? __tr('Cleared 1 added file.')
            : __trFmt('Cleared {count} added files.', { count: prev.length }),
        );
      }
      return [];
    });
    setImportNotices([]);
    setConfirmClosePending(false);
    setScope(selectedIds.size > 0 ? 'selection' : 'all');
  }, [selectedIds.size, __tr, __trFmt]);

  const handleUndoRemove = useCallback(() => {
    if (!removedUndo) return;
    setExternalSources((prev) => {
      const existingIds = new Set(prev.map((s) => s.sourceId));
      const restore = removedUndo.sources.filter((s) => !existingIds.has(s.sourceId));
      return [...prev, ...restore];
    });
    setStatusMsg(__trFmt('Restored {name}.', { name: removedUndo.label }, 'nest'));
    setRemovedUndo(null);
  }, [removedUndo]);

  // Modal-wide drag & drop handlers (stopPropagation prevents App.tsx from opening separate tabs!)
  const handleModalDragEnter = (e: React.DragEvent) => {
    if (!hasFileDragPayload(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDragOver(true);
  };
  const handleModalDragOver = (e: React.DragEvent) => {
    if (!hasFileDragPayload(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  };
  const handleModalDragLeave = (e: React.DragEvent) => {
    if (!hasFileDragPayload(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.relatedTarget === null) {
      dragDepthRef.current = 0;
      setIsDragOver(false);
      return;
    }
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragOver(false);
  };
  const handleModalDrop = (e: React.DragEvent) => {
    if (!hasFileDragPayload(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragOver(false);
    const { files, skippedDirectories } = extractDroppedFiles(e.dataTransfer);
    void addPartFiles(files, skippedDirectories);
  };

  // Open tabs whose parts an earlier nesting already laid out, while those parts are still unticked: say why.
  const earlierNestOffSources = useMemo(() => {
    const bySource = new Map<string, { sourceId: string; fileName: string; sheetFile: boolean; count: number }>();
    for (const [partId, reason] of earlierNestByPart) {
      if (isPartOn(partId)) continue;
      const meta = composite.partMetaById.get(partId);
      if (!meta) continue;
      const row = bySource.get(meta.sourceId) ?? { sourceId: meta.sourceId, fileName: meta.sourceName, sheetFile: reason === 'sheet-file', count: 0 };
      row.count++;
      bySource.set(meta.sourceId, row);
    }
    return [...bySource.values()];
  }, [composite.partMetaById, earlierNestByPart, isPartOn]);

  // Detect any loaded external files that yielded 0 nestable closed contours
  const zeroPartExternalSources = useMemo(
    () => externalSources.filter((src) => (composite.partCountBySourceId.get(src.sourceId) ?? 0) === 0),
    [composite.partCountBySourceId, externalSources],
  );

  // Unit-proportional placement origin
  const computeOrigin = useCallback(
    (d: CadDocument, mode: NestPlacementMode, w: number, sp: number): Point2D => {
      if (mode === 'origin' || mode === 'replace-originals') return { x: 0, y: 0 };
      const bb = documentBBox(d);
      if (!Number.isFinite(bb.maxX) || !Number.isFinite(bb.minY)) return { x: 0, y: 0 };
      const pad = Math.max(w * 0.1, sp * 10, w * 0.02);
      return { x: Number((bb.maxX + pad).toFixed(4)), y: Number(bb.minY.toFixed(4)) };
    },
    [],
  );

  // The same parts nested on a remnant again (core-pladerest-03): the remnant is read from the drawing as Apply leaves
  // it, so the earlier copies of these parts that Apply replaces are not cut-outs to keep free. Only the parts that are
  // ticked count: an earlier nest of parts left out stays, and stays free.
  const remnantAfterReplace = useMemo(() => {
    if (!remnantOk || !includeBaseDoc) return null;
    const allowed = activeRemnantMaterial ? new Set(activeRemnantMaterial.partIds) : null;
    const sources = new Set<string>();
    for (const p of composite.parts) {
      if (!isPartOn(p.id) || (allowed && !allowed.has(p.id))) continue;
      for (const id of p.sourceEntityIds) sources.add(id);
    }
    if (sources.size === 0) return null;
    const after = withoutReplacedNests(doc, sources, { exceptRun: againRun, replaceAsked: replaceChangedNest });
    if (after.runs.length === 0) return null;
    const r = resolveNestRemnant(after.doc, remnantOk.pickedId);
    return r.ok ? { remnant: r, runs: after.runs, sources } : null;
  }, [activeRemnantMaterial, againRun, composite.parts, doc, includeBaseDoc, isPartOn, remnantOk, replaceChangedNest]);
  /** The sheet a remnant nest packs onto. */
  const sheetRemnant = remnantAfterReplace?.remnant ?? remnantOk;

  // Build options + deterministic config signature
  const {
    nestOptions: baseNestOptions,
    configSignature: baseConfigSignature,
    highSignature,
    requestedQtyByPart,
  } = useMemo(() => {
    const quantities: Record<string, number> = {};
    const partRotationsDeg: Record<string, number[]> = {};
    const reqMap = new Map<string, number>();
    const partKeyTokens: string[] = [];
    const remnantAllowedIds = activeRemnantMaterial ? new Set(activeRemnantMaterial.partIds) : null;

    for (const p of composite.parts) {
      const enabled = isPartOn(p.id) && (!remnantAllowedIds || remnantAllowedIds.has(p.id));
      const q = enabled ? Math.max(1, partQty[p.id] ?? defaultQtyForPart(p)) : 0;
      quantities[p.id] = q;
      reqMap.set(p.id, q);
      const ov = partRot[p.id] ?? 'auto';
      const ovAngles = resolvePartRotationOverrideAngles(ov);
      if (ovAngles) partRotationsDeg[p.id] = ovAngles;
      partKeyTokens.push(`${p.id}=${q}:${ov}`);
    }

    const useSeparateMaterials = !remnantOk && hasMultipleMaterials && effectiveMaterialMode === 'separate';
    const enabledMaterials = new Set<string>();
    if (hasMultipleMaterials) {
      for (const p of composite.parts) {
        if ((reqMap.get(p.id) ?? 0) > 0) {
          const mat = materialDetection.materialByPartId.get(p.id);
          if (mat) enabledMaterials.add(mat);
        }
      }
    }
    const singleEnabledMaterialLabel =
      activeRemnantMaterial?.name ?? (!useSeparateMaterials && enabledMaterials.size === 1 ? [...enabledMaterials][0] : undefined);

    const opts: NestOptions = {
      sheetWidth: sheetW,
      sheetHeight: sheetH,
      spacing: partSpacing,
      sheetMargin,
      kerfAllowance,
      allowedRotationsDeg: NEST_ROTATION_PRESETS[rotationPreset].angles,
      partRotationsDeg,
      ...(grainByPartId.size > 0 ? { sheetGrain } : {}),
      quantities,
      drawSheetFrames: remnantOk ? false : drawSheetFrames,
      drawSheetLabels,
      // Nest again: where the earlier nest lay (it is replaced on Apply)
      origin: again?.origin && placementMode === 'next-to-drawing' ? again.origin : computeOrigin(doc, placementMode, sheetW, partSpacing),
      sheetContour: sheetRemnant?.contour,
      quality,
      gravity,
      allowPartInHole,
      groupHoles,
      autoChainOpenContours: autoChain,
      chainTolerance: bridgeTol ?? undefined,
      resolveBlocks,
      excludeNonCuttingLayers: excludeNonCutting,
      outputLayer: useDedicatedLayer ? 'NESTED' : undefined,
      legacyKerf,
      layerChoices,
      undecidedLayers: 'mark',
      markTextAs,
      fillSheet: fillSheetMode,
      timeBudgetMs: nestTimeBudgetMs(quality),
      lang,
      ...(useSeparateMaterials
        ? { materialGroups: materialDetection.groups.map((g) => ({ name: g.name, partIds: g.partIds })) }
        : {}),
      ...(singleEnabledMaterialLabel ? { materialLabel: singleEnabledMaterialLabel } : {}),
    };

    const extToken = externalSources.map((s) => `${s.sourceId}:${s.fileName}`).join(',');
    const layoutKey = [
      doc.id,
      doc.modifiedAt,
      doc.settings.units,
      doc.entities.length,
      effectiveScope,
      extToken,
      composite.sourceEntityIds.length,
      sheetW,
      sheetH,
      partSpacing,
      sheetMargin,
      kerfAllowance,
      rotationPreset,
      grainByPartId.size > 0 ? `grain:${sheetGrain}` : '-',
      gravity,
      allowPartInHole,
      groupHoles,
      autoChain,
      bridgeTol ?? '-',
      resolveBlocks,
      excludeNonCutting,
      legacyKerf,
      Object.entries(layerChoices).sort().map(([k, v]) => `${k}=${v}`).join(','),
      markTextAs,
      placementMode,
      drawSheetFrames,
      drawSheetLabels,
      useDedicatedLayer,
      fillSheetMode,
      lang,
      hasMultipleMaterials ? `mat:${effectiveMaterialMode}:${activeRemnantMaterial?.key ?? '-'}` : 'mat:single',
      remnantMode ? `remnant:${remnantId ?? '-'}:${sheetRemnant ? `${sheetRemnant.holeCount}:${sheetRemnant.netArea}` : 'invalid'}:${remnantAfterReplace?.runs.join(',') ?? ''}` : 'sheet',
      partKeyTokens.join('|'),
    ].join('#');

    return { nestOptions: opts, configSignature: `${quality}#${layoutKey}`, highSignature: `high#${layoutKey}`, requestedQtyByPart: reqMap };
  }, [
    activeRemnantMaterial,
    allowPartInHole,
    autoChain,
    bridgeTol,
    defaultQtyForPart,
    effectiveMaterialMode,
    hasMultipleMaterials,
    isPartOn,
    legacyKerf,
    layerChoices,
    markTextAs,
    materialDetection.groups,
    materialDetection.materialByPartId,
    composite.parts,
    composite.sourceEntityIds.length,
    computeOrigin,
    doc,
    drawSheetFrames,
    drawSheetLabels,
    effectiveScope,
    excludeNonCutting,
    externalSources,
    fillSheetMode,
    gravity,
    groupHoles,
    kerfAllowance,
    lang,
    partEnabled,
    partQty,
    partRot,
    partSpacing,
    placementMode,
    quality,
    remnantId,
    remnantMode,
    remnantOk,
    remnantAfterReplace,
    sheetRemnant,
    resolveBlocks,
    rotationPreset,
    sheetGrain,
    grainByPartId,
    sheetH,
    sheetMargin,
    sheetW,
    useDedicatedLayer,
  ]);

  const fillRoundNow =
    fillSheetMode && fillRound.signature === baseConfigSignature ? Math.min(fillRound.round, NEST_FILL_MAX_ROUND) : 0;
  const nestOptions = useMemo<NestOptions>(
    () =>
      baseNestOptions.fillSheet
        ? {
            ...baseNestOptions,
            fillTimeBudgetMs: NEST_FILL_BASE_BUDGET_MS * 2 ** fillRoundNow,
            maxFillCopies: NEST_FILL_DEFAULT_LIMIT * 2 ** fillRoundNow,
          }
        : baseNestOptions,
    [baseNestOptions, fillRoundNow],
  );
  const configSignature = fillRoundNow > 0 ? `${baseConfigSignature}#fill-round:${fillRoundNow}` : baseConfigSignature;

  const totalRequestedCopies = useMemo(() => {
    let sum = 0;
    for (const q of requestedQtyByPart.values()) sum += q;
    return sum;
  }, [requestedQtyByPart]);

  const [saving, setSaving] = useState<{ signature: string; result: NestResult } | null>(null);
  const acceptedHigh = useRef<typeof saving>(null);

  // Execute nesting preview in dedicated Web Worker
  const runPreview = useCallback(() => {
    if (remnantMode && !remnantOk) {
      abortRef.current?.abort();
      jobIdRef.current++;
      setBusy(false);
      setPreviewSnapshot(null);
      setPreviewInvalidReason(null);
      setHoveredPlacement(null);
      setStatusMsg(
        remnant && !remnant.ok
          ? remnantProblemText(remnant, __tr, doc.settings.units, dimPrec)
          : __tr('Pick the remnant outline on the canvas: click "Pick Objects on Canvas →".'),
      );
      return;
    }
    const enabledCount = composite.parts.filter((p) => (requestedQtyByPart.get(p.id) ?? 0) > 0).length;
    if (enabledCount === 0) {
      if (
        typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' &&
        __FREE2DCAD_MUTANT_HARNESS__ &&
        composite.parts.length === 0 &&
        (globalThis as { __DESK2D_TEST__?: { getMutant?: () => string | null } }).__DESK2D_TEST__?.getMutant?.() ===
          'M17_NEST_SILENT_ZERO'
      ) {
        onCloseRef.current();
        return;
      }
      abortRef.current?.abort();
      jobIdRef.current++;
      setBusy(false);
      setPreviewSnapshot(null);
      setPreviewInvalidReason(null);
      setHoveredPlacement(null);
      setStatusMsg(
        composite.parts.length === 0
          ? __trFmt('No closed 2D parts detected. Drop CAD files ({ext}) or draw closed contours.', { ext: NESTING_SUPPORTED_EXT_LABEL })
          : __tr('Enable at least one part (Qty >= 1) in the Parts sheet to run nesting.'),
      );
      return;
    }

    const jobId = ++jobIdRef.current;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    const snapSig = configSignature;
    // Parts nested on a remnant land on the remnant itself; the originals always stay.
    const snapPlacement: NestPlacementMode = remnantOk ? 'next-to-drawing' : placementMode;
    const snapRemnant = Boolean(remnantOk);
    const snapLayer = useDedicatedLayer;
    const snapParts = composite.parts;
    const snapSkipped = composite.skipped;
    const snapCompositeDoc = composite.compositeDoc;
    const snapActiveIds = new Set(composite.activeDocEntityIds);
    const snapReq = new Map(requestedQtyByPart);
    const snapDocId = doc.id;
    const snapUnits = doc.settings.units;
    const snapModifiedAt = doc.modifiedAt;
    const sourceSnapById = new Map<string, string>();
    for (const e of doc.entities) {
      if (snapActiveIds.has(e.id)) sourceSnapById.set(e.id, JSON.stringify(e));
    }

    setBusy(true);
    setPreviewInvalidReason(null);
    setStatusMsg(
      nestOptions.fillSheet
        ? __tr('Filling the sheet… Click Stop to cancel.')
        : __tr('Computing 2D true-shape nesting in background worker...'),
    );

    // Reuse only the exact preview the user accepted. Any intervening edit invalidates it.
    const accepted = acceptedHigh.current;
    acceptedHigh.current = null;
    setSaving(null);
    const preview = accepted?.signature === snapSig
      ? Promise.resolve({ result: accepted.result, usedWorker: true })
      : dispatchWorkerOrFallback(
          { kind: 'nest', doc: snapCompositeDoc, entityIds: composite.sourceEntityIds, options: nestOptions },
          () => nestParts2D(snapCompositeDoc, composite.sourceEntityIds, nestOptions),
          {
            timeoutMs: nestWorkerTimeoutMs(nestOptions),
            signal: ctrl.signal,
            dedicatedWorker: true,
            allowFallbackOnError: !hw.workerSupported,
          },
        );
    void preview
      .then(({ result: res, usedWorker }) => {
        if (!mountedRef.current || jobIdRef.current !== jobId) return;
        const over100 =
          !Number.isFinite(res.utilizationPct) ||
          res.utilizationPct > 100 ||
          res.sheets.some((s) => !Number.isFinite(s.utilizationPct) || s.utilizationPct > 100);
        if (over100) {
          setHoveredPlacement(null);
          setPreviewSnapshot(null);
          setPreviewInvalidReason('error');
          setStatusMsg(__tr('Nesting stopped: calculated utilization exceeded 100% (invalid overlap).'));
          return;
        }
        const labelByPartId = new Map<string, string>();
        for (const p of snapParts) labelByPartId.set(p.id, p.label);
        const relabeledPlacements = res.placements.map((pl) => ({
          ...pl,
          partLabel: labelByPartId.get(pl.partId) ?? pl.partLabel,
        }));
        const relabeledSheets = res.sheets.map((sh) => ({
          ...sh,
          parts: (sh.parts ?? []).map((entry) => ({
            ...entry,
            label: labelByPartId.get(entry.partId) ?? entry.label,
          })),
        }));
        const relabeledResult: NestResult = { ...res, placements: relabeledPlacements, sheets: relabeledSheets };

        setHoveredPlacement(null);
        setPreviewInvalidReason(null);
        setPreviewSnapshot({
          result: relabeledResult,
          compositeDoc: snapCompositeDoc,
          activeDocEntityIds: snapActiveIds,
          signature: snapSig,
          usedWorker,
          placementMode: snapPlacement,
          useDedicatedLayer: snapLayer,
          docId: snapDocId,
          docUnits: snapUnits,
          docModifiedAt: snapModifiedAt,
          sourceSnapById,
          extractedParts: snapParts,
          skippedEntities: snapSkipped,
          requestedQtyByPart: snapReq,
        });
        setActiveSheetIdx((prev) => {
          if (prev === 'all') return relabeledResult.sheetsUsed > 1 ? 'all' : 0;
          if (relabeledResult.sheetsUsed === 0) return 0;
          return prev >= relabeledResult.sheetsUsed ? 0 : prev;
        });

        // Never delay the first preview, or fall back to doing speculative work on the UI thread.
        const probe = usedWorker && snapCompositeDoc.entities.length <= 512
          ? highQualityProbeOptions(nestOptions, res, totalRequestedCopies)
          : null;
        if (probe) {
          void dispatchWorkerOrFallback<NestResult>(
            { kind: 'nest', doc: snapCompositeDoc, entityIds: composite.sourceEntityIds, options: probe },
            () => res,
            { timeoutMs: 800, signal: ctrl.signal, dedicatedWorker: true, allowFallbackOnError: false },
          ).then(({ result }) => {
            if (mountedRef.current && jobIdRef.current === jobId && savesWholeSheet(res, result)) {
              setSaving({ signature: highSignature, result });
            }
          }).catch(() => { /* The original preview remains usable on timeout or cancellation. */ });
        }

        // A Fill Sheet that stopped early says so in its own notice with a Continue button (see `fillStopNotice`).
        const fillNote = '';
        const budgetNote =
          relabeledResult.timedOut && !relabeledResult.fillCapped
            ? ` · ${__tr('Time limit reached: the last parts were placed with a quicker, less tight method. All parts are placed, but the layout may leave gaps')}`
            : '';

        if (snapRemnant) {
          const missed = relabeledResult.unplacedIds.length;
          const firstReason = Object.values(relabeledResult.unplacedReasons)[0];
          setStatusMsg(
            relabeledResult.placedCount > 0
              ? `${__tr('Preview only — click Apply to Drawing to place')} ${relabeledResult.placedCount} ${__tr('part(s) on the remnant')} · ${formatOverviewNumber(relabeledResult.utilizationPct, 1, lang)}% ${__tr('of the remnant used')} (${relabeledResult.durationMs} ms)${missed > 0 ? ` · ${missed} ${__tr('part(s) do not fit on the remnant')}` : ''}${fillNote}${budgetNote}.`
              : `${__tr('0 parts fit on the remnant')}${firstReason ? ` — ${firstReason}` : ''}. ${__tr('Lower the margin or gap, allow rotation, or pick a larger remnant.')}`,
          );
          return;
        }
        setStatusMsg(
          relabeledResult.placedCount > 0
            ? `${__trFmt(
                relabeledResult.sheetsUsed > 1
                  ? 'Preview only — click Apply to Drawing to place {count} part(s) across {sheets} sheet(s) · {pct}% overall yield ({ms} ms{engine})'
                  : 'Preview only — click Apply to Drawing to place {count} part(s) across {sheets} sheet(s) · {pct}% utilization ({ms} ms{engine})',
                {
                  count: relabeledResult.placedCount,
                  sheets: relabeledResult.sheetsUsed,
                  pct: formatOverviewNumber(relabeledResult.utilizationPct, 1, lang),
                  ms: relabeledResult.durationMs,
                  engine: usedWorker ? ` · ${__tr('in background', 'nestEngine')}` : '',
                },
              )}${fillNote}${budgetNote}.`
            : __trFmt('0 parts placed — check sheet size vs part dimensions ({count} oversized).', {
                count: relabeledResult.unplacedIds.length,
              }),
        );
      })
      .catch((err: unknown) => {
        if (!mountedRef.current || jobIdRef.current !== jobId) return;
        if (err instanceof WorkerAbortError && err.reason === 'cancelled') {
          setPreviewInvalidReason('cancelled');
          setStatusMsg(__tr('Nesting preview cancelled — click Re-Nest to refresh.'));
          return;
        }
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('100%')) {
          setHoveredPlacement(null);
          setPreviewSnapshot(null);
          setPreviewInvalidReason('error');
          setStatusMsg(__tr('Nesting stopped: calculated utilization exceeded 100% (invalid overlap).'));
          return;
        }
        setPreviewInvalidReason('error');
        setStatusMsg(__trFmt('Nesting error: {message}', { message: msg }));
      })
      .finally(() => {
        if (mountedRef.current && jobIdRef.current === jobId) setBusy(false);
      });
  }, [
    composite.activeDocEntityIds,
    composite.compositeDoc,
    composite.parts,
    composite.skipped,
    composite.sourceEntityIds,
    configSignature,
    highSignature,
    totalRequestedCopies,
    doc.entities,
    doc.id,
    doc.modifiedAt,
    doc.settings.units,
    hw.workerSupported,
    __tr,
    lang,
    dimPrec,
    nestOptions,
    placementMode,
    remnant,
    remnantMode,
    remnantOk,
    requestedQtyByPart,
    useDedicatedLayer,
  ]);

  // Debounced auto-preview strictly when configSignature changes (immune to resize/Options drawer re-renders & StrictMode-safe)
  const runPreviewRef = useRef(runPreview);
  runPreviewRef.current = runPreview;
  useEffect(() => {
    const timer = window.setTimeout(() => {
      runPreviewRef.current();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [configSignature]);

  const previewResult = previewSnapshot?.result ?? null;
  const isPreviewFresh = Boolean(
    previewSnapshot && !busy && previewInvalidReason === null && previewSnapshot.signature === configSignature,
  );
  const priorNests = useMemo(() => {
    if (!previewResult) return null;
    const placed = nestSourceIdsOf(previewResult.addedEntities);
    // On a remnant read without the earlier copies of the ticked parts, those copies go even for a part that did not fit.
    const sources = remnantMode && remnantAfterReplace ? new Set([...placed, ...remnantAfterReplace.sources]) : placed;
    return planPriorNests(doc, sources, againRun);
  }, [againRun, doc, previewResult, remnantAfterReplace, remnantMode]);
  const sheetsOf = (list: readonly PriorNest[]) => list.reduce((s, r) => s + r.sheets, 0);

  const partColorMap = useMemo(() => {
    const map = new Map<string, number>();
    composite.parts.forEach((p, idx) => map.set(p.id, idx));
    return map;
  }, [composite.parts]);

  // Box Maker plates show a finished and a cut size: the part list gets the room to keep each on one line at 1366 × 768.
  const hasCutSizes = useMemo(() => composite.parts.some((p) => nestPartKerf(p) !== undefined), [composite.parts]);

  const extractedPartById = useMemo(() => {
    const map = new Map<string, ExtractedNestPart>();
    for (const p of previewSnapshot?.extractedParts ?? composite.parts) map.set(p.id, p);
    return map;
  }, [composite.parts, previewSnapshot?.extractedParts]);

  const hoveredSize = hoveredPlacement && (extractedPartById.get(hoveredPlacement.partId)?.cutSize ?? hoveredPlacement);
  const placementsBySheet = useMemo(() => {
    const map = new Map<number, NestedPartPlacement[]>();
    if (!previewResult) return map;
    for (const pl of previewResult.placements) {
      let arr = map.get(pl.sheetIndex);
      if (!arr) {
        arr = [];
        map.set(pl.sheetIndex, arr);
      }
      arr.push(pl);
    }
    return map;
  }, [previewResult]);

  const overviewLabelMaps = useMemo(() => {
    const displayLabelByPartId = new Map<string, string>();
    const partNameByPartId = new Map<string, string>();
    // What a chip under "Parts on sheet" shows: the short name, as in the parts list (the full label is its tooltip).
    const chipNameByPartId = new Map<string, string>();
    for (const p of previewSnapshot?.extractedParts ?? composite.parts) {
      const shown = getEffectivePartLabel(p);
      displayLabelByPartId.set(p.id, shown);
      const sn = getEffectiveShortName(p);
      if (sn) partNameByPartId.set(p.id, sn);
      const meta = composite.partMetaById.get(p.id);
      chipNameByPartId.set(
        p.id,
        sn ??
          nestPartRowLabel({
            shown,
            raw: p.label,
            custom: Boolean(partCustomNames[p.id]?.trim()),
            sourceName: meta && meta.sourceKind !== 'drawing' ? meta.sourceName : undefined,
            partWord: __tr('Part', 'nestPart'),
          }).name,
      );
    }
    return { displayLabelByPartId, partNameByPartId, chipNameByPartId };
  }, [composite.parts, composite.partMetaById, getEffectivePartLabel, getEffectiveShortName, partCustomNames, previewSnapshot?.extractedParts]);

  const sheetOverview = useMemo(() => {
    if (!previewResult) return null;
    return buildNestSheetOverview(previewResult, {
      units: doc.settings.units,
      lang,
      displayLabelByPartId: overviewLabelMaps.displayLabelByPartId,
      partNameByPartId: overviewLabelMaps.partNameByPartId,
      requestedQtyByPart: previewSnapshot?.requestedQtyByPart ?? requestedQtyByPart,
    });
  }, [
    doc.settings.units,
    lang,
    overviewLabelMaps.displayLabelByPartId,
    overviewLabelMaps.partNameByPartId,
    previewResult,
    previewSnapshot?.requestedQtyByPart,
    requestedQtyByPart,
  ]);

  const overviewRowRefs = useRef<Map<string, HTMLTableRowElement>>(new Map());

  const placedCountByPart = useMemo(() => {
    const counts = new Map<string, number>();
    if (!previewResult) return counts;
    for (const pl of previewResult.placements) {
      counts.set(pl.partId, (counts.get(pl.partId) ?? 0) + 1);
    }
    return counts;
  }, [previewResult]);

  // Filtered rows for the spreadsheet grid (supports material filter pill, remnant material, and text search)
  const visibleParts = useMemo(() => {
    const q = partFilter.trim().toLowerCase();
    const matKey = activeRemnantMaterial
      ? activeRemnantMaterial.key
      : hasMultipleMaterials && activeMaterialFilter !== 'all'
        ? activeMaterialFilter
        : null;
    if (!q && !matKey) return composite.parts;
    return composite.parts.filter((p) => {
      if (matKey) {
        const pMat = materialDetection.materialByPartId.get(p.id)?.toLowerCase() ?? '';
        if (pMat !== matKey) return false;
      }
      if (!q) return true;
      const meta = composite.partMetaById.get(p.id);
      const custom = partCustomNames[p.id]?.toLowerCase() ?? '';
      return (
        p.label.toLowerCase().includes(q) ||
        custom.includes(q) ||
        (meta?.sourceName.toLowerCase().includes(q) ?? false) ||
        p.layer.toLowerCase().includes(q)
      );
    });
  }, [activeMaterialFilter, activeRemnantMaterial, composite.partMetaById, composite.parts, hasMultipleMaterials, materialDetection.materialByPartId, partCustomNames, partFilter]);

  const isFiltered = partFilter.trim().length > 0 || (hasMultipleMaterials && activeMaterialFilter !== 'all');
  const qtyOffers = useMemo(() => repeatedQtyOffers(visibleParts, isPartOn, partQty), [visibleParts, isPartOn, partQty]);

  // Master select-all checkbox state
  const enabledVisibleCount = useMemo(
    () => visibleParts.filter((p) => isPartOn(p.id)).length,
    [isPartOn, visibleParts],
  );
  const allVisibleEnabled = visibleParts.length > 0 && enabledVisibleCount === visibleParts.length;
  const someVisibleEnabled = enabledVisibleCount > 0 && enabledVisibleCount < visibleParts.length;
  useEffect(() => {
    if (selectAllCheckboxRef.current) {
      selectAllCheckboxRef.current.indeterminate = someVisibleEnabled;
    }
  }, [someVisibleEnabled]);

  // Spreadsheet cell navigation & bulk editing helpers
  const focusCell = useCallback(
    (rowIdx: number, col: 'qty' | 'rot' | 'rm') => {
      if (rowIdx < 0 || rowIdx >= visibleParts.length) return;
      const part = visibleParts[rowIdx];
      if (!part) return;
      if (col === 'qty') {
        const el = qtyInputRefs.current.get(part.id);
        if (el) {
          el.focus();
          el.select();
        }
      } else if (col === 'rot') {
        const el = rotSelectRefs.current.get(part.id);
        if (el) el.focus();
      } else {
        const el = rmBtnRefs.current.get(part.id) ?? rotSelectRefs.current.get(part.id);
        if (el) el.focus();
      }
    },
    [visibleParts],
  );

  const qtyLimitNotice = useCallback(
    (typed: string) =>
      __trFmt('Max {max} copies per part: {typed} was changed to {max}.', { max: NEST_MAX_PART_QTY, typed }),
    [__trFmt],
  );

  const applyQtyTextChange = useCallback((partId: string, raw: string) => {
    // Keep every digit the user typed: a quantity above the limit is lowered visibly, never cut short in silence.
    const parsed = parseTypedQty(raw);
    if (parsed.kind === 'empty') {
      setQtyDrafts((prev) => ({ ...prev, [partId]: '' }));
      return;
    }
    setFillSheetMode(false);
    if (parsed.value <= 0) {
      setQtyNotice(null);
      setQtyDrafts((prev) => ({ ...prev, [partId]: '0' }));
      setPartEnabled((prev) => ({ ...prev, [partId]: false }));
    } else {
      const clamped = parsed.value;
      setQtyNotice(parsed.capped ? qtyLimitNotice(parsed.typed) : null);
      setQtyDrafts((prev) => ({ ...prev, [partId]: String(clamped) }));
      setPartEnabled((prev) => ({ ...prev, [partId]: true }));
      setPartQty((prev) => ({ ...prev, [partId]: clamped }));
    }
  }, [qtyLimitNotice]);

  const commitQtyDraftOnBlur = useCallback(
    (partId: string) => {
      const draft = qtyDrafts[partId];
      if (draft === undefined) return;
      if (draft === '') {
        setQtyDrafts((prev) => {
          const next = { ...prev };
          delete next[partId];
          return next;
        });
        return;
      }
      const num = Number(draft);
      if (!Number.isFinite(num) || num <= 0) {
        setPartEnabled((prev) => ({ ...prev, [partId]: false }));
      } else {
        const clamped = Math.min(NEST_MAX_PART_QTY, Math.max(1, Math.floor(num)));
        setPartEnabled((prev) => ({ ...prev, [partId]: true }));
        setPartQty((prev) => ({ ...prev, [partId]: clamped }));
      }
      setQtyDrafts((prev) => {
        const next = { ...prev };
        delete next[partId];
        return next;
      });
    },
    [qtyDrafts],
  );

  const handleFillDownFromCell = useCallback(
    (partId: string, col: 'qty' | 'rot') => {
      const idx = visibleParts.findIndex((p) => p.id === partId);
      if (idx < 0 || idx >= visibleParts.length - 1) return;
      const targets = visibleParts.slice(idx + 1);
      if (col === 'qty') {
        const srcEnabled = isPartOn(partId);
        const srcPart = composite.parts.find((p) => p.id === partId);
        const srcQty = Math.max(1, partQty[partId] ?? (srcPart ? defaultQtyForPart(srcPart) : 1));
        setFillSheetMode(false);
        setPartEnabled((prev) => {
          const next = { ...prev };
          for (const t of targets) next[t.id] = srcEnabled;
          return next;
        });
        if (srcEnabled) {
          setPartQty((prev) => {
            const next = { ...prev };
            for (const t of targets) next[t.id] = srcQty;
            return next;
          });
        }
        setQtyDrafts((prev) => {
          const next = { ...prev };
          for (const t of targets) delete next[t.id];
          return next;
        });
        setStatusMsg(__trFmt(targets.length === 1 ? 'Filled Qty ({qty}) down 1 row.' : 'Filled Qty ({qty}) down {count} rows.', { qty: srcEnabled ? srcQty : 0, count: targets.length }, 'nest'));
      } else {
        const srcRot = partRot[partId] ?? 'auto';
        setPartRot((prev) => {
          const next = { ...prev };
          for (const t of targets) next[t.id] = srcRot;
          return next;
        });
        const label = NEST_PART_ROTATION_OPTIONS.find((o) => o.value === srcRot)?.label ?? srcRot;
        setStatusMsg(__trFmt(targets.length === 1 ? 'Filled Rotation ({rotation}) down 1 row.' : 'Filled Rotation ({rotation}) down {count} rows.', { rotation: __tr(label), count: targets.length }, 'nest'));
      }
    },
    [isPartOn, partEnabled, partQty, partRot, visibleParts],
  );

  const handleSpreadsheetPaste = useCallback(
    (e: React.ClipboardEvent, startRowIdx: number, startCol: 'qty' | 'rot') => {
      const text = e.clipboardData.getData('text/plain');
      if (!text) return;

      const trimmedTrailing = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n+$/g, '');
      const isMulti =
        /[\n\t;]/.test(trimmedTrailing) ||
        (/,/.test(trimmedTrailing) && !/^\s*\d+,\d+\s*$/.test(trimmedTrailing));

      // Single-cell paste into Qty: accept exact integers or `.00`/`,00`, reject fractional decimals cleanly!
      if (startCol === 'qty' && !isMulti) {
        const parsedSingle = parseStrictQtyToken(trimmedTrailing);
        e.preventDefault();
        const targetPart = visibleParts[startRowIdx];
        if (!targetPart) return;
        if (!parsedSingle.ok) {
          setQtyNotice(
            __trFmt('Ignored invalid quantity "{value}": enter a whole number from 0 to {max}.', {
              value: trimmedTrailing.slice(0, 24),
              max: NEST_MAX_PART_QTY,
            }),
          );
          return;
        }
        setFillSheetMode(false);
        if (parsedSingle.value <= 0) {
          setPartEnabled((prev) => ({ ...prev, [targetPart.id]: false }));
        } else {
          setPartEnabled((prev) => ({ ...prev, [targetPart.id]: true }));
          setPartQty((prev) => ({ ...prev, [targetPart.id]: parsedSingle.value }));
        }
        setQtyDrafts((prev) => {
          const next = { ...prev };
          delete next[targetPart.id];
          return next;
        });
        setQtyNotice(parsedSingle.capped ? qtyLimitNotice(trimmedTrailing.trim().slice(0, 24)) : null);
        return;
      }

      // Multi-cell paste OR paste into Rotation: ALWAYS preventDefault so garbage never leaks into the input!
      e.preventDefault();
      const parsed = parseSpreadsheetPaste(text, startCol === 'qty' ? 'qty' : 'rotation', {
        parts: composite.parts,
        partMetaById: composite.partMetaById,
      });
      if (parsed.ambiguousNumericLabels.length > 0) {
        setStatusMsg(
          `No rows updated from paste — ambiguous numeric paste matches loaded part(s): ${parsed.ambiguousNumericLabels.slice(0, 3).join(', ')}. Include a header row (Part/Qty/Rotation or Qty/Rotation) to clarify.`,
        );
        return;
      }
      if (parsed.rows.length === 0) {
        setStatusMsg(
          parsed.invalidLines.length > 0
            ? startCol === 'rot'
              ? __tr('No rows updated from paste — header row does not match the Rotation column.')
              : __tr('No rows updated from paste — unreadable, duplicate, or misplaced column header row.')
            : __tr('Clipboard had no pasteable Qty/Rotation values.'),
        );
        return;
      }

      const nextEnabled: Record<string, boolean> = {};
      const nextQty: Record<string, number> = {};
      const nextRot: Record<string, NestPartRotOverride> = {};
      const clearDrafts: string[] = [];
      let touchedQty = false;
      let touchedRot = false;
      let updatedRows = 0;
      const unmatchedNames: string[] = [];
      const ambiguousNames: string[] = [];
      let overflowRows = 0;

      // Strict unambiguous filename lookup for 3-column BOM pastes (`Part\tQty\tRotation`)
      // resolved across ALL extracted parts (never restricted to filtered rows, never falling back to focused row!).
      const bomResolutions = parsed.hasNameColumn
        ? resolveBomPasteRowTargets(parsed.rows, composite.parts, composite.partMetaById)
        : null;

      for (let i = 0; i < parsed.rows.length; i++) {
        const patch = parsed.rows[i];
        const hasAnyValue =
          patch.enabled !== undefined || patch.qty !== undefined || patch.rotation !== undefined;

        let targetPartId: string | undefined;
        if (bomResolutions) {
          const res = bomResolutions[i];
          if (res.kind === 'ambiguous') {
            if (hasAnyValue) ambiguousNames.push(`${res.label} (${res.count} contours)`);
            continue;
          }
          if (res.kind === 'unmatched') {
            if (hasAnyValue) unmatchedNames.push(res.label);
            continue;
          }
          if (res.kind === 'blank') continue;
          targetPartId = res.partId;
        } else {
          const rowIdx = startRowIdx + i;
          if (rowIdx >= visibleParts.length) {
            if (hasAnyValue) overflowRows++;
            continue;
          }
          targetPartId = visibleParts[rowIdx]?.id;
        }

        if (!targetPartId || !hasAnyValue) continue;
        updatedRows++;

        if (patch.enabled !== undefined) {
          nextEnabled[targetPartId] = patch.enabled;
          touchedQty = true;
          clearDrafts.push(targetPartId);
        }
        if (patch.qty !== undefined) {
          nextQty[targetPartId] = patch.qty;
          touchedQty = true;
          clearDrafts.push(targetPartId);
        }
        if (patch.rotation !== undefined) {
          nextRot[targetPartId] = patch.rotation;
          touchedRot = true;
        }
      }

      if (touchedQty) {
        setFillSheetMode(false);
        setPartEnabled((prev) => ({ ...prev, ...nextEnabled }));
        setPartQty((prev) => ({ ...prev, ...nextQty }));
        setQtyDrafts((prev) => {
          const next = { ...prev };
          for (const id of clearDrafts) delete next[id];
          return next;
        });
      }
      if (touchedRot) {
        setPartRot((prev) => ({ ...prev, ...nextRot }));
      }

      const what = touchedQty && touchedRot ? 'Qty + Rotation' : touchedQty ? 'Qty' : 'Rotation';
      const notes: string[] = [];
      if (parsed.hasNameColumn) notes.push('matched by filename');
      if (parsed.cappedLines.length > 0) notes.push(`${parsed.cappedLines.length} qty capped at ${NEST_MAX_PART_QTY}`);
      if (parsed.invalidLines.length > 0) {
        notes.push(
          `${parsed.invalidLines.length} unreadable line(s): #${parsed.invalidLines.slice(0, 4).join(', #')}`,
        );
      }
      if (ambiguousNames.length > 0) {
        notes.push(`ambiguous filename(s) skipped: ${ambiguousNames.slice(0, 3).join(', ')}`);
      }
      if (unmatchedNames.length > 0) {
        notes.push(`${unmatchedNames.length} unmatched filename(s)`);
      }
      if (overflowRows > 0) notes.push(`${overflowRows} row(s) past end of table ignored`);
      const suffix = notes.length > 0 ? ` (${notes.join(' · ')})` : '';

      setStatusMsg(
        updatedRows > 0
          ? `Pasted ${updatedRows} row(s) (${what})${suffix}.`
          : `No rows updated from paste${suffix}.`,
      );
    },
    [__trFmt, composite.partMetaById, composite.parts, qtyLimitNotice, visibleParts],
  );

  // Commit strictly FRESH previewed nest to CAD document with clean sanitized layers & zero mutated layer flags!
  const handleApplyToDrawing = () => {
    const snapAfterReplace = remnantMode ? remnantAfterReplace : null;
    if (!isPreviewFresh || !previewSnapshot || previewSnapshot.result.placedCount === 0) {
      setStatusMsg(__tr('Wait for preview to finish updating before applying.'));
      return;
    }

    const snap = previewSnapshot;
    const res = snap.result;

    const removeSourceIds = new Set<string>();
    let preservedSharedOrLockedCount = 0;

    if (snap.placementMode === 'replace-originals') {
      const placedByPart = new Map<string, number>();
      for (const pl of res.placements) {
        placedByPart.set(pl.partId, (placedByPart.get(pl.partId) ?? 0) + 1);
      }
      const partsBySrc = new Map<string, ExtractedNestPart[]>();
      for (const part of snap.extractedParts) {
        for (const sid of part.sourceEntityIds) {
          if (!snap.activeDocEntityIds.has(sid)) continue;
          const list = partsBySrc.get(sid) ?? [];
          list.push(part);
          partsBySrc.set(sid, list);
        }
      }
      const skippedSrcIds = new Set(snap.skippedEntities.map((sk) => sk.entityId));
      const lockedLayers = new Set(doc.layers.filter((l) => l.locked).map((l) => l.name.toLowerCase()));
      const docEntById = new Map(doc.entities.map((e) => [e.id, e]));

      for (const [sid, parts] of partsBySrc) {
        const origEnt = docEntById.get(sid);
        if (!origEnt) continue;
        const isLocked = lockedLayers.has(origEnt.layer.toLowerCase());
        const hasSkippedSibling = skippedSrcIds.has(sid);
        const allPartsFullyPlaced = parts.every((p) => {
          const req = snap.requestedQtyByPart.get(p.id) ?? 1;
          const got = placedByPart.get(p.id) ?? 0;
          return req > 0 && got >= req;
        });
        if (!isLocked && !hasSkippedSibling && allPartsFullyPlaced) {
          removeSourceIds.add(sid);
        } else if (parts.some((p) => (placedByPart.get(p.id) ?? 0) > 0)) {
          preservedSharedOrLockedCount++;
        }
      }
    }

    const placedSelectionIds = new Set<string>();
    for (const pl of res.placements) {
      for (const eid of pl.placedEntityIds) placedSelectionIds.add(eid);
    }

    const preservedNote =
      preservedSharedOrLockedCount > 0
        ? ` (${preservedSharedOrLockedCount} shared/locked/partial source entity preserved)`
        : '';
    const logMsg = res.remnant
      ? res.unplacedIds.length > 0
        ? historyLine('NEST (remnant): Packed {count} part(s) on the remnant — {pct}% used, {unplaced} did not fit. Ctrl+Z undoes.', {
            count: res.placedCount,
            pct: formatOverviewNumber(res.utilizationPct, 1, lang),
            unplaced: res.unplacedIds.length,
          })
        : historyLine('NEST (remnant): Packed {count} part(s) on the remnant — {pct}% used. Ctrl+Z undoes.', {
            count: res.placedCount,
            pct: formatOverviewNumber(res.utilizationPct, 1, lang),
          })
      : res.unplacedIds.length > 0
        ? historyLine('NEST: Packed {count} part(s) on {sheets} sheet(s) ({pct}% used, {unplaced} unplaced).', {
            count: res.placedCount,
            sheets: res.sheetsUsed,
            pct: formatOverviewNumber(res.utilizationPct, 1, lang),
            unplaced: res.unplacedIds.length,
          }) + preservedNote
        : historyLine('NEST: Packed {count} part(s) on {sheets} sheet(s) ({pct}% used).', {
            count: res.placedCount,
            sheets: res.sheetsUsed,
            pct: formatOverviewNumber(res.utilizationPct, 1, lang),
          }) + preservedNote;

    const frameAndLabelIds = new Set<string>([...res.frameEntityIds, ...res.labelEntityIds]);
    const customNameByEntityId = new Map<string, string>();
    for (const pl of res.placements) {
      const custom = partCustomNames[pl.partId]?.trim();
      if (custom) {
        for (const eid of pl.placedEntityIds) customNameByEntityId.set(eid, custom);
      }
    }

    const partIndexById = new Map<string, number>();
    const partShortById = new Map<string, string>();
    snap.extractedParts.forEach((p, idx) => {
      partIndexById.set(p.id, idx);
      const sn = getEffectiveShortName(p);
      if (sn) partShortById.set(p.id, sn);
    });
    const sheetByIdx = new Map(res.sheets.map((s) => [s.sheetIndex, s]));
    const sheetPartsByIdx = new Map<number, Array<{ label: string; count: number }>>();
    for (const sh of res.sheets) {
      if (sh.parts.length > 0) {
        sheetPartsByIdx.set(
          sh.sheetIndex,
          sh.parts.map((p) => ({
            label: partShortById.get(p.partId) || `#${(partIndexById.get(p.partId) ?? 0) + 1}`,
            count: p.count,
          })),
        );
      } else {
        const countByName = new Map<string, number>();
        for (const pl of res.placements) {
          if (pl.sheetIndex !== sh.sheetIndex) continue;
          const nm = partShortById.get(pl.partId) || `#${(partIndexById.get(pl.partId) ?? 0) + 1}`;
          countByName.set(nm, (countByName.get(nm) ?? 0) + 1);
        }
        sheetPartsByIdx.set(sh.sheetIndex, [...countByName.entries()].map(([label, count]) => ({ label, count })));
      }
    }
    const labelIdSet = new Set(res.labelEntityIds);
    const replacing = priorNests ? [...priorNests.replace, ...(replaceChangedNest ? priorNests.ask : [])] : [];
    const replacedSheets = replacing.reduce((n, r) => n + r.goneSheets, 0);
    const keptPriorSheets = replacing.reduce((n, r) => n + r.keptSheets, 0);

    onApplyDoc(
      (d) => {
        if (d.id !== snap.docId || d.settings.units !== snap.docUnits || d.modifiedAt !== snap.docModifiedAt) {
          return d;
        }
        const liveById = new Map(d.entities.map((e) => [e.id, e]));
        for (const [sid, snapJson] of snap.sourceSnapById) {
          const liveEnt = liveById.get(sid);
          if (!liveEnt || JSON.stringify(liveEnt) !== snapJson) return d;
        }

        const existingIds = new Set(d.entities.map((e) => e.id));
        // Nest again (from CNC / CAM Studio), and an earlier nest of the same parts: it gives way to the new one with
        // its sheet frames, labels and kerf toolpaths. Nothing the user drew is removed (one Apply = one Undo).
        let newSources = nestSourceIdsOf(res.addedEntities);
        // Nested on a remnant read without the earlier copies of these parts: those copies go, also of a part that did
        // not fit this time, or they would lie under the new parts.
        if (snapAfterReplace) newSources = new Set([...newSources, ...snapAfterReplace.sources]);
        const prior = planPriorNests(d, newSources, again?.run);
        let replaceRuns = [...prior.replace, ...(replaceChangedNest ? prior.ask : [])].map((r) => r.run);
        if (snapAfterReplace) replaceRuns = [...new Set([...replaceRuns, ...snapAfterReplace.runs])];
        const base = withoutPriorNests(again ? withoutNestRun(d, again.run) : d, replaceRuns, newSources).entities;
        const kept = withoutSourcesAndKerf(base, removeSourceIds);
        const freshRaw = res.addedEntities
          .filter((e) => !existingIds.has(e.id))
          .map((e) => {
            if (e.type === 'text' && labelIdSet.has(e.id) && typeof e.nestCopy?.sheet === 'number') {
              const sh = sheetByIdx.get(e.nestCopy.sheet);
              if (sh) {
                const titleLayout = layoutNestSheetTitle({
                  sheet: sh,
                  units: snap.docUnits,
                  dimPrec,
                  remnant: Boolean(res.remnant),
                  parts: sheetPartsByIdx.get(sh.sheetIndex),
                  lang,
                });
                return {
                  ...e,
                  text: titleLayout.text,
                  height: titleLayout.height,
                  position: { x: sh.originX, y: sh.originY + sh.height + titleLayout.yOffset },
                };
              }
            }
            const custom = customNameByEntityId.get(e.id);
            if (custom && e.nestCopy) return { ...e, nestCopy: { ...e.nestCopy, partName: custom, customPartName: true } };
            return e;
          });

        const prepared = prepareAppliedNestEntitiesAndLayers(
          freshRaw,
          frameAndLabelIds,
          d.layers,
          snap.compositeDoc.layers,
        );

        const newRun = res.addedEntities.find((e) => e.nestCopy)?.nestCopy?.run;
        return {
          ...d,
          layers: prepared.layers,
          entities: [...kept, ...(newRun ? stampNestRun(prepared.entities, newRun) : prepared.entities)],
          modifiedAt: new Date().toISOString(),
        };
      },
      [
        logMsg,
        ...(keptPriorSheets > 0
          ? [historyLine('NEST: Replaced the earlier copies of these parts. Earlier sheets removed: {gone}. Sheets with other parts that stay: {kept}. Ctrl+Z brings them back.', { gone: replacedSheets, kept: keptPriorSheets })]
          : replacedSheets > 0
          ? [historyLineCount(replacedSheets,
            'NEST: Replaced the earlier nest of the same parts (1 sheet). Ctrl+Z brings it back.',
            'NEST: Replaced the earlier nest of the same parts ({count} sheets). Ctrl+Z brings it back.')]
          : []),
        ...((includeBaseDoc && doc.entities.some(isKerfToolpath)) || externalSources.some(s => s.doc.entities.some(isKerfToolpath))
          ? [historyLine('Run KERFCOMP on the packed parts before GCODEOUT.')]
          : []),
      ],
      placedSelectionIds,
      (applied) => {
        if (!mountedRef.current) return;
        if (applied) {
          onCloseRef.current();
        } else {
          setStatusMsg(__tr('Could not apply: drawing changed while previewing or active TRACE protection blocked edits.'));
        }
      },
      zoomOnApply,
    );
  };

  // Sheet groups by material present in the current preview (in sheet order)
  const previewMaterialSheets = useMemo(() => {
    const groups: Array<{ name: string; sheetIndices: number[] }> = [];
    if (!previewResult) return groups;
    const byName = new Map<string, number[]>();
    for (const sh of previewResult.sheets) {
      if (!sh.material) continue;
      let list = byName.get(sh.material);
      if (!list) {
        list = [];
        byName.set(sh.material, list);
        groups.push({ name: sh.material, sheetIndices: list });
      }
      list.push(sh.sheetIndex);
    }
    return groups;
  }, [previewResult]);

  const resolveMaterialsOnSheets = useCallback(
    (sheetIndices: readonly number[], res: NestResult): string[] => {
      if (!hasMultipleMaterials) return [];
      const set = new Set<string>();
      const idxSet = new Set(sheetIndices);
      for (const sh of res.sheets) {
        if (idxSet.has(sh.sheetIndex) && sh.material) set.add(sh.material);
      }
      if (set.size > 0) return [...set];
      for (const pl of res.placements) {
        if (!idxSet.has(pl.sheetIndex)) continue;
        const m = materialDetection.materialByPartId.get(pl.partId);
        if (m) set.add(m);
      }
      return [...set];
    },
    [hasMultipleMaterials, materialDetection.materialByPartId],
  );

  // Normalize export scope cleanly against current preview sheets and material groups
  const exportSheetCount = previewResult?.sheets.length ?? 0;
  const exportMaterial = typeof exportScope === 'string' && exportScope.startsWith('mat:')
    ? previewMaterialSheets.find((group) => group.name === exportScope.slice(4))
    : undefined;
  const exportMaterialScopeName = exportMaterial?.name;
  const exportScopeNow: NestExportScope = exportMaterialScopeName
    ? 'each'
    : normalizeNestExportScope(
        typeof exportScope === 'string' && exportScope.startsWith('mat:') ? 'each' : (exportScope as NestExportScope),
        exportSheetCount,
      );
  const exportScopeSelectVal = exportMaterialScopeName ? `mat:${exportMaterialScopeName}` : nestExportScopeValue(exportScopeNow);

  const exportNote = useMemo(() => {
    if (!previewResult || previewResult.sheets.length < 2) return '';
    if (exportMaterialScopeName) {
      const grp = previewMaterialSheets.find((g) => g.name === exportMaterialScopeName);
      if (grp) {
        const keep = new Set(grp.sheetIndices);
        const missing = previewResult.sheets.reduce((a, sh) => (keep.has(sh.sheetIndex) ? a : a + sh.placedCount), 0);
        return __trFmt(
          'Only {material} is exported. Parts on other sheets: {count}.',
          { material: exportMaterialScopeName, count: missing },
          'nestMat',
        );
      }
    }
    return nestExportScopeNote(exportScopeNow, previewResult.sheets.map((sh) => ({ parts: sh.placedCount })), lang);
  }, [__trFmt, exportMaterialScopeName, exportScopeNow, lang, previewMaterialSheets, previewResult]);

  const [unsafeExportBlock, setUnsafeExportBlock] = useState<string | null>(null);
  useEffect(() => setUnsafeExportBlock(null), [previewSnapshot, exportScope]);

  // Export clean, bed-zeroed (0,0) Sheet DXF (with sanitized CAD-legal cutting layers & Windows/Unicode-safe material filenames)
  const handleExportSheetDxf = (useDrawingCoords = false) => {
    setUnsafeExportBlock(null);
    if (!isPreviewFresh || !previewSnapshot || !previewResult) return;
    const sheetCount = previewResult.sheets.length;
    const partLabelById = new Map<string, string>();
    for (const p of previewSnapshot.extractedParts) {
      const sn = getEffectiveShortName(p);
      if (sn) partLabelById.set(p.id, sn);
    }
    const withRemnantOutline = Boolean(previewResult.remnant) && remnantOutlineInDxf;
    const opts = {
      includeFrames: includeFramesInDxf,
      includeSheetNumber: includeFramesInDxf,
      includeLabels: includeLabelsInDxf,
      includeRemnantOutline: withRemnantOutline,
      lang,
      partLabelById,
      useDrawingCoords,
    };

    const matGrp = exportMaterialScopeName
      ? previewMaterialSheets.find((g) => g.name === exportMaterialScopeName) ?? null
      : null;

    const targetFilters: Array<{ filter: number | 'all' | readonly number[]; sheetIndices: number[] }> = matGrp
      ? matGrp.sheetIndices.map((idx) => ({ filter: idx, sheetIndices: [idx] }))
      : exportScopeNow === 'combined'
        ? [{ filter: 'all', sheetIndices: previewResult.sheets.map((s) => s.sheetIndex) }]
        : nestExportFiles(exportScopeNow, sheetCount).map((f) => ({ filter: f[0], sheetIndices: [f[0]] }));

    const builtItems = targetFilters
      .map((tf) => ({
        tf,
        built: buildSheetLocalExportDocument(previewSnapshot.compositeDoc, previewResult, tf.filter, opts),
      }))
      .filter((x): x is { tf: (typeof targetFilters)[number]; built: NonNullable<ReturnType<typeof buildSheetLocalExportDocument>> } => Boolean(x.built));
    if (builtItems.length === 0) return;
    if (!useDrawingCoords) {
      const safety = checkNestStudioExportSafety(
        previewResult,
        builtItems.map(({ tf }) => (typeof tf.filter === 'number' || tf.filter === 'all' ? tf.filter : tf.filter[0])),
        builtItems.map(({ built }) => built),
        kerfAllowance,
      );
      if (!safety.ok) {
        const msg = camSheetSafetyBlockedText(safety.issues, doc.settings.units, lang);
        setUnsafeExportBlock(msg);
        setStatusMsg(msg);
        return;
      }
    }

    const zipEntryUsed = new Set<string>();
    const files = builtItems.map(({ tf, built }) => {
      const mats = resolveMaterialsOnSheets(tf.sheetIndices, previewResult);
      const rawName = buildNestExportFileName({
        docName: doc.name,
        material: mats.length > 0 ? mats : undefined,
        suffix: built.suffix,
        ext: 'dxf',
      });
      const name = builtItems.length > 1 ? allocateUniqueNestFileName(rawName, zipEntryUsed) : rawName;
      return { name, data: writeDxf(withoutSurfaceMarks(built.exportDoc)) };
    });

    let fileName: string;
    if (files.length === 1) {
      fileName = allocateUniqueNestFileName(files[0].name);
      onDownloadText(fileName, files[0].data, 'application/dxf');
    } else {
      const allExportedIndices = builtItems.flatMap((x) => x.tf.sheetIndices);
      const zipMats = resolveMaterialsOnSheets(allExportedIndices, previewResult);
      const rawZipName = buildNestExportFileName({
        docName: doc.name,
        material: zipMats.length > 0 ? zipMats : undefined,
        suffix: 'sheets',
        ext: 'zip',
      });
      fileName = allocateUniqueNestFileName(rawZipName);
      onDownloadText(fileName, createZipArchive(files), 'application/zip');
    }

    const msgSheets = matGrp
      ? matGrp.sheetIndices.map((idx) => previewResult.sheets[idx]).filter(Boolean)
      : previewResult.sheets;
    const doneMsg = nestSheetFilesMessage({
        scope: matGrp ? 'each' : exportScopeNow,
        sheets: msgSheets.map((sh) => ({
          parts: sh.placedCount,
          textsLeft: sh.textsLeft,
          linesLeft: sh.linesLeft,
          leftByLayer: sh.leftByLayer,
        })),
        unplaced: previewResult.leftOut?.unplaced ?? previewResult.unplacedIds.length,
        file: fileName,
        format: 'DXF',
        remnant: Boolean(previewResult.remnant),
        ...(previewResult.remnant ? { remnantOutline: withRemnantOutline } : {}),
        lang,
      });
    setStatusMsg(useDrawingCoords ? `${doneMsg} ${camUsedDrawingCoordsText(lang)}` : doneMsg);
  };

  const handleExportOverviewPdf = () => {
    if (!isPreviewFresh || !previewSnapshot || !previewResult) return;
    const matGrp = exportMaterialScopeName
      ? previewMaterialSheets.find((g) => g.name === exportMaterialScopeName) ?? null
      : null;
    const sheetFilter: number | 'all' | readonly number[] = matGrp
      ? matGrp.sheetIndices
      : typeof exportScopeNow === 'number'
        ? exportScopeNow
        : 'all';
    const exportedIndices = matGrp
      ? matGrp.sheetIndices
      : typeof exportScopeNow === 'number'
        ? [exportScopeNow]
        : previewResult.sheets.map((s) => s.sheetIndex);
    const pdfMats = resolveMaterialsOnSheets(exportedIndices, previewResult);
    const pdfSuffix =
      typeof sheetFilter === 'number'
        ? (() => {
            const sh = previewResult.sheets[sheetFilter];
            const n = (sh?.sheetIndex ?? sheetFilter) + 1;
            return `sheet-${n}`;
          })()
        : 'sheets';
    const fileName = allocateUniqueNestFileName(
      buildNestExportFileName({
        docName: doc.name,
        material: pdfMats.length > 0 ? pdfMats : undefined,
        suffix: pdfSuffix,
        ext: 'pdf',
      }),
    );
    const displayLabelByPartId = new Map<string, string>();
    const partNameByPartId = new Map<string, string>();
    for (const p of previewSnapshot.extractedParts) {
      displayLabelByPartId.set(p.id, getEffectivePartLabel(p));
      const sn = getEffectiveShortName(p);
      if (sn) partNameByPartId.set(p.id, sn);
    }
    const pdfBytes = buildNestOverviewPdf(previewResult, {
      docName: doc.name || 'Desk2D',
      units: doc.settings.units,
      lang,
      sheetFilter,
      displayLabelByPartId,
      partNameByPartId,
      requestedQtyByPart: previewSnapshot.requestedQtyByPart,
    });
    onDownloadText(fileName, pdfBytes, 'application/pdf');
    setStatusMsg(
      __trFmt('Exported sheet overview PDF ({file}) with sheet numbers and per-sheet part counts.', {
        file: fileName,
      }),
    );
  };

  const handleExportOverviewCsv = () => {
    if (!isPreviewFresh || !previewSnapshot || !previewResult) return;
    const matGrp = exportMaterialScopeName
      ? previewMaterialSheets.find((g) => g.name === exportMaterialScopeName) ?? null
      : null;
    const sheetFilter: number | 'all' | readonly number[] = matGrp
      ? matGrp.sheetIndices
      : typeof exportScopeNow === 'number'
        ? exportScopeNow
        : 'all';
    const exportedIndices = matGrp
      ? matGrp.sheetIndices
      : typeof exportScopeNow === 'number'
        ? [exportScopeNow]
        : previewResult.sheets.map((s) => s.sheetIndex);
    const csvMats = resolveMaterialsOnSheets(exportedIndices, previewResult);
    const csvSuffix =
      typeof sheetFilter === 'number'
        ? (() => {
            const sh = previewResult.sheets[sheetFilter];
            const n = (sh?.sheetIndex ?? sheetFilter) + 1;
            return `sheet-${n}`;
          })()
        : 'overview';
    const fileName = allocateUniqueNestFileName(
      buildNestExportFileName({
        docName: doc.name,
        material: csvMats.length > 0 ? csvMats : undefined,
        suffix: csvSuffix,
        ext: 'csv',
      }),
    );
    const scopedOverview = buildNestSheetOverview(previewResult, {
      units: doc.settings.units,
      lang,
      sheetFilter,
      displayLabelByPartId: overviewLabelMaps.displayLabelByPartId,
      partNameByPartId: overviewLabelMaps.partNameByPartId,
      requestedQtyByPart: previewSnapshot.requestedQtyByPart,
    });
    const csvText = buildNestOverviewCsv(scopedOverview, { lang, docName: doc.name || 'Desk2D' });
    onDownloadText(fileName, csvText, 'text/csv;charset=utf-8');
    setStatusMsg(
      __trFmt('Exported sheet overview CSV ({file}).', { file: fileName }, 'nestOverview'),
    );
  };

  const renderSheetW = previewResult?.effectiveSheetWidth ?? sheetW;
  const renderSheetH = previewResult?.effectiveSheetHeight ?? sheetH;
  const renderMargin = previewResult?.effectiveMargin ?? sheetMargin;

  const visibleSheets = useMemo(() => {
    if (!previewResult || previewResult.sheets.length === 0) return [];
    if (activeSheetIdx === 'all') return previewResult.sheets;
    const sh = previewResult.sheets[activeSheetIdx] ?? previewResult.sheets[0];
    return sh ? [sh] : [];
  }, [activeSheetIdx, previewResult]);

  const svgScene = useMemo(() => {
    const effW = Math.max(1e-4, renderSheetW);
    const effH = Math.max(1e-4, renderSheetH);
    const gap = Math.max(1e-4, effW * 0.08);
    const count = Math.max(1, visibleSheets.length);
    const totalW = count * effW + (count - 1) * gap;
    const padX = Math.max(effW, effH) * 0.07;
    const padTop = Math.max(effW, effH) * 0.1;
    const padBot = Math.max(effW, effH) * 0.09;
    const vbW = totalW + padX * 2;
    const vbH = effH + padTop + padBot;
    return {
      viewBox: `${(-padX).toFixed(svgDec)} ${(-padTop).toFixed(svgDec)} ${vbW.toFixed(svgDec)} ${vbH.toFixed(svgDec)}`,
      vbW,
      vbH,
      gap,
      gridStep: Math.max(1e-4, effW / 20),
    };
  }, [renderSheetH, renderSheetW, svgDec, visibleSheets.length]);

  // The preview's width on screen, so the sheet's size labels stay readable in a small window (User Test
  // core-pladerest-01 R1: about 5 px high at 1366 × 768).
  const [previewPx, setPreviewPx] = useState({ w: 0, h: 0 });
  const previewObserver = useRef<ResizeObserver | null>(null);
  const previewSvgRef = useCallback((el: SVGSVGElement | null) => {
    previewObserver.current?.disconnect();
    previewObserver.current = null;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect.width ?? 0);
      const h = Math.round(entries[0]?.contentRect.height ?? 0);
      setPreviewPx((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    });
    ro.observe(el);
    previewObserver.current = ro;
  }, []);
  useEffect(() => () => previewObserver.current?.disconnect(), []);
  /** Numbers on screen with the UI language's decimal mark (27,0 % in German, 27.0 % in English). */
  const fmtUi = useCallback((n: number, decimals: number) => formatOverviewNumber(n, decimals, lang), [lang]);

  const activeSheetSummary =
    previewResult && activeSheetIdx !== 'all' ? previewResult.sheets[activeSheetIdx] ?? previewResult.sheets[0] : null;
  const kpiUtil = activeSheetSummary ? activeSheetSummary.utilizationPct : previewResult?.utilizationPct ?? 0;
  const kpiWaste = activeSheetSummary ? activeSheetSummary.wastePct : previewResult?.wastePct ?? 0;

  const sheetTabOrder = useMemo<Array<number | 'all'>>(() => {
    const tabs: Array<number | 'all'> = (previewResult?.sheets ?? []).map((s) => s.sheetIndex);
    if (tabs.length > 1) tabs.push('all');
    return tabs;
  }, [previewResult?.sheets]);

  const handleSheetTabKeyDown = (e: React.KeyboardEvent, idxInTabs: number) => {
    if (sheetTabOrder.length < 2) return;
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idxInTabs + 1) % sheetTabOrder.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idxInTabs - 1 + sheetTabOrder.length) % sheetTabOrder.length;
    if (nextIdx === null) return;
    e.preventDefault();
    const nextVal = sheetTabOrder[nextIdx];
    setActiveSheetIdx(nextVal);
    const nextDomId = nextVal === 'all' ? 'nest-tab-all' : `nest-tab-${nextVal}`;
    window.requestAnimationFrame(() => document.getElementById(nextDomId)?.focus());
  };

  const activeTabDomId = activeSheetIdx === 'all' ? 'nest-tab-all' : `nest-tab-${activeSheetIdx}`;

  // Sheet tab strip (nesting-tal-finpuds-01): arrows when tabs are hidden, and the active tab scrolled into view.
  const sheetTabsRef = useRef<HTMLDivElement | null>(null);
  const [tabsOverflow, setTabsOverflow] = useState<{ prev: boolean; next: boolean }>({ prev: false, next: false });
  const updateTabsOverflow = useCallback(() => {
    const el = sheetTabsRef.current;
    if (!el) return;
    const prev = el.scrollLeft > 1;
    const next = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setTabsOverflow((cur) => (cur.prev === prev && cur.next === next ? cur : { prev, next }));
  }, []);
  useEffect(() => {
    const el = sheetTabsRef.current;
    if (!el) return undefined;
    updateTabsOverflow();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateTabsOverflow) : null;
    ro?.observe(el);
    el.addEventListener('scroll', updateTabsOverflow, { passive: true });
    return () => {
      ro?.disconnect();
      el.removeEventListener('scroll', updateTabsOverflow);
    };
  }, [updateTabsOverflow, previewResult?.sheets.length]);
  const scrollSheetTabs = (dir: -1 | 1) => {
    const el = sheetTabsRef.current;
    if (el) el.scrollBy({ left: dir * Math.max(120, el.clientWidth * 0.7) });
  };
  // Clicking a row of identical sheets marks all of its sheets in the tab strip.
  const activeGroupSheets = useMemo(() => {
    if (activeSheetIdx === 'all' || !sheetOverview) return null;
    const row = sheetOverview.rows.find((r) => r.sheetIndices.includes(activeSheetIdx));
    return row && row.sheetCount > 1 ? new Set(row.sheetIndices) : null;
  }, [activeSheetIdx, sheetOverview]);
  // A string, so the strip only scrolls when the chosen sheet or group changes, not on every render.
  const activeGroupKey = activeGroupSheets ? [...activeGroupSheets].join(',') : '';
  useEffect(() => {
    const el = sheetTabsRef.current;
    const tab = el ? document.getElementById(activeTabDomId) : null;
    if (!el || !tab) return;
    // Scroll only the strip, never the dialog around it. A row of identical sheets brings all of its tabs into
    // view when they fit; otherwise, and for a single sheet, the active tab.
    const span = (t: HTMLElement) => [t.offsetLeft - el.offsetLeft, t.offsetLeft - el.offsetLeft + t.offsetWidth];
    let [left, right] = span(tab);
    if (activeGroupKey) {
      const tabs = activeGroupKey.split(',').map((i) => document.getElementById(`nest-tab-${i}`)).filter((t): t is HTMLElement => !!t);
      const lo = Math.min(...tabs.map((t) => span(t)[0]));
      const hi = Math.max(...tabs.map((t) => span(t)[1]));
      if (tabs.length && hi - lo + 16 <= el.clientWidth) [left, right] = [lo, hi];
    }
    if (left < el.scrollLeft) el.scrollTo({ left: Math.max(0, left - 8) });
    else if (right > el.scrollLeft + el.clientWidth) el.scrollTo({ left: right - el.clientWidth + 8 });
    updateTabsOverflow();
  }, [activeTabDomId, activeGroupKey, previewResult?.sheets.length, updateTabsOverflow]);
  const focusedVisibleIdx = focusedCell ? visibleParts.findIndex((p) => p.id === focusedCell.partId) : -1;
  const canFillDown = focusedVisibleIdx >= 0 && focusedVisibleIdx < visibleParts.length - 1;
  const fillBtnLabel = __tr(focusedCell?.col === 'rot' ? '↓ Fill Rot' : focusedCell?.col === 'qty' ? '↓ Fill Qty' : '↓ Fill');
  const importingFiles = importProgress !== null;
  const importBtnLabel = importProgress
    ? importProgress.total > 1
      ? __trFmt('Loading {done}/{total}…', { done: importProgress.done, total: importProgress.total })
      : __tr('Loading…')
    : composite.parts.length === 0 && externalSources.length === 0
      ? __tr('+ Add Part Files…')
      : __tr('+ Add Files…');
  const placedCount = previewResult?.placedCount ?? 0;
  // Before export: what follows the parts as marking, and what the cutting files leave out, by layer.
  const marksNow = previewResult ? nestMarkingList(previewResult.addedEntities, lang) : '';
  const leftNow = previewResult?.leftOut ? nestLeftOutList({ ...previewResult.leftOut, unplaced: 0 }, lang) : '';
  const marksHaveText = composite.parts.some((p) =>
    p.markingEntities?.some((e) => e.type === 'text' || e.type === 'mtext'),
  );
  // Live quantity-scaled doubtful layers so bend/engrave line counters follow part quantities immediately (Item 4).
  const displayDoubtfulLayers = useMemo(() => {
    const qtyMap = fillSheetMode && previewResult ? placedCountByPart : requestedQtyByPart;
    return scaleDoubtfulLayersByQty(composite.doubtfulLayers, qtyMap);
  }, [composite.doubtfulLayers, fillSheetMode, placedCountByPart, previewResult, requestedQtyByPart]);
  // A layer with closed shapes on parts waits for Cut or Mark: nothing is exported or applied before the answer.
  const pendingLayers = composite.doubtfulLayers.filter((d) => d.closed > 0 && !layerChoices[d.layer]);
  const applyDisabled = !isPreviewFresh || !previewResult || placedCount === 0 || pendingLayers.length > 0;
  // Fill Sheet never stops early in silence: say how many parts it placed, why it stopped, and offer to go on.
  const fillStopped = Boolean(isPreviewFresh && fillSheetMode && previewResult?.fillCapped);
  const fillStopNotice = !fillStopped || !previewResult
    ? null
    : previewResult.fillStopReason === 'max-copies'
      ? __trFmt('Fill Sheet stopped at its copy limit with {count} parts placed. There is room for more.', {
          count: placedCount,
        })
      : __trFmt('Fill Sheet stopped after {seconds} s with {count} parts placed. There may be room for more.', {
          seconds: Math.max(1, Math.round((previewResult.fillTimeBudgetMs ?? NEST_FILL_BASE_BUDGET_MS) / 1000)),
          count: placedCount,
        });
  const canContinueFill = fillStopped && fillRoundNow < NEST_FILL_MAX_ROUND;
  const continueFill = () => setFillRound({ signature: baseConfigSignature, round: fillRoundNow + 1 });
  // Auto-preview alone is not an edit. Warn on close only after settings have changed.
  const initialSignature = useRef(configSignature);
  unappliedRef.current = !applyDisabled && initialSignature.current !== configSignature;

  const makeDraft = (sheet: SheetSource): NestDialogDraft => ({
      docId: doc.id,
      sheetSource: sheet,
      remnantId,
      scope,
      presetId,
      sheetWStr,
      sheetHStr,
      spacingStr,
      marginStr,
      kerfStr,
      rotationPreset,
      sheetGrain,
      quality,
      gravity,
      allowPartInHole,
      fillSheetMode,
      partEnabled,
      partQty,
      partRot,
      partCustomNames,
      showPartLabels,
      useDedicatedLayer,
      includeFramesInDxf,
      includeLabelsInDxf,
      bridgeTol,
      nonPartChoice,
      packKerfFor,
      layerChoices,
      markTextAs,
      materialMode: materialModeChoice,
      remnantMaterialKey,
  });
  const jumpToPendingLayerQuestion = useCallback(() => {
    const el = layerQuestionsRef.current;
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    setLayerQuestionPulse(true);
    window.setTimeout(() => setLayerQuestionPulse(false), 1200);
    window.requestAnimationFrame(() => {
      const firstPendingBtn = el.querySelector<HTMLButtonElement>('.nest-layer-q.pending [data-testid="nest-layer-cut"]');
      firstPendingBtn?.focus();
    });
  }, []);
  const startRemnantPick = () => {
    if (!onStartRemnantPick) return;
    keptDraft = makeDraft('remnant');
    onStartRemnantPick();
  };

  // --- Check before cutting -------------------------------------------------------------------------------------
  const prepCount = (count: number, one: string, many: string) => __trFmt(count === 1 ? one : many, { count }, 'nestPrep');
  const prepFmt = (v: number) => formatPrepNumber(v, dimPrec, lang);
  const removeDuplicatesFromParts = () => {
    if (!onRepairDoc || duplicateCount.total === 0) return;
    const ids = prepScopeIds;
    const c = duplicateCount;
    const list = historyJoin([
      ...(c.lines ? [historyCount(c.lines, '1 line', '{count} lines')] : []),
      ...(c.arcs ? [historyCount(c.arcs, '1 arc', '{count} arcs')] : []),
      ...(c.circles ? [historyCount(c.circles, '1 circle', '{count} circles')] : []),
      ...(c.other ? [historyCount(c.other, '1 other object', '{count} other objects')] : []),
    ]);
    const tried = openOutlines.filter((o) => o.fix === 'remove-duplicates').flatMap((o) => o.entityIds);
    onRepairDoc(
      (d) => {
        const res = removeNestDuplicates(d, ids, { parts: d === doc ? drawingParts : undefined });
        return res.count.total > 0 ? { ...res.doc, modifiedAt: new Date().toISOString() } : d;
      },
      historyLine('NEST: Removed duplicates: {list} (Ctrl+Z undoes).', { list }),
    );
    setPrepFailed(tried.length ? { kind: 'duplicates', ids: tried } : null);
    prepDocRef.current = doc;
    setPrepNotice(prepCount(c.total, 'Removed 1 duplicate. Ctrl+Z undoes it.', 'Removed {count} duplicates. Ctrl+Z undoes it.'));
    setDrawingCleaned(true);
  };
  const bridgeGaps = (tol: number, outlines: readonly NestOpenOutline[]) => {
    setBridgeTol((prev) => Math.max(prev ?? 0, tol));
    setPrepFailed({ kind: 'bridge', ids: outlines.flatMap((o) => o.entityIds) });
    setPrepNotice(null);
  };
  const resetBridge = () => {
    setBridgeTol(null);
    setPrepFailed(null);
  };
  const showOutlineOnDrawing = (o: NestOpenOutline) => {
    if (!onShowOnDrawing) return;
    keptDraft = { ...makeDraft(sheetSource), returnUntil: Date.now() + SHOW_ON_DRAWING_KEEP_MS };
    const { minX, minY, maxX, maxY } = o.bbox;
    const pad = Math.max(maxX - minX, maxY - minY) * 0.15;
    onShowOnDrawing(
      o.entityIds,
      { x: minX - pad, y: minY - pad },
      { x: maxX + pad, y: maxY + pad },
      historyLine(
        'NEST: Selected the outline that does not close ({w} × {h} {units}, {count} objects). Fix it, then open 2D Nesting again: your settings are kept.',
        { w: prepFmt(maxX - minX), h: prepFmt(maxY - minY), units: doc.settings.units, count: o.objects },
      ),
    );
  };
  const setSuspect = (x: NestNonPartSuspect, next: NestSuspectState) => {
    setNonPartChoice((prev) => ({ ...prev, [x.key]: next }));
    if (x.outerIds.length === 0) setPartEnabled((prev) => ({ ...prev, [x.partId]: next === 'included' }));
  };
  // A cleanup that was undone (Ctrl+Z) or replaced is no longer reported.
  const duplicatesTried = prepDocRef.current !== null && prepDocRef.current !== doc && prepDocRef.current.modifiedAt !== doc.modifiedAt;
  const visiblePrepFailed = prepFailed?.kind === 'bridge' ? (bridgeTol !== null ? prepFailedByKey : new Map()) : duplicatesTried ? prepFailedByKey : new Map();
  const prepSuspects = allSuspects.map((x) => ({ suspect: x, state: suspectState(x), label: showPartLabel(x.label) }));
  // Nest on Remnant with this outline as the sheet: the other parts of the drawing (or of the selection) go on it.
  const remnantTargetId = (x: NestNonPartSuspect) =>
    remnantEnabled && x.kind === 'remnant' && x.remnantEntityId && doc.entities.some((e) => e.id === x.remnantEntityId) ? x.remnantEntityId : null;
  const nestOnSuspectRemnant = (x: NestNonPartSuspect) => {
    const id = remnantTargetId(x);
    if (!id) return;
    setRemnantId(id);
    setSheetSource('remnant');
  };
  const leftOutRemnants = prepSuspects.filter((x) => x.suspect.kind === 'remnant' && x.state === 'left-out');
  // Only remnants in the list: offer to nest on one of them instead of an empty nesting.
  const onlyRemnantOffer =
    !remnantMode && leftOutRemnants.length > 0 && composite.parts.every((p) => suspectByPart.get(p.id)?.kind === 'remnant')
      ? leftOutRemnants.find((x) => remnantTargetId(x.suspect)) ?? null
      : null;
  const remnantFix = remnant && !remnant.ok ? remnant.fix : undefined;
  const closeRemnantOutline = () => {
    if (!remnantFix || !onRepairDoc) return;
    onRepairDoc(
      (d) => closeRemnantPolyline(d, remnantFix.entityId),
      'NESTREMNANT: Closed the remnant outline with a straight segment between its ends (Ctrl+Z undoes).',
    );
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={() => requestClose(false)}
      onDragEnter={handleModalDragEnter}
      onDragOver={handleModalDragOver}
      onDragLeave={handleModalDragLeave}
      onDrop={handleModalDrop}
    >
      {fillDialog}
      <div
        ref={cardRef}
        className={`modal-card nest-studio-modal ${isDragOver ? 'drag-over' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={__tr("2D True-Shape Nesting Studio")}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Hidden multi-file picker input */}
        <input
          ref={fileInputRef}
          data-testid="nest-file-input"
          type="file"
          multiple
          accept={NESTING_FILE_ACCEPT}
          style={{ display: 'none' }}
          onChange={(e) => {
            const list = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = '';
            if (list.length > 0) void addPartFiles(list);
          }}
        />

        {/* Full-modal drag-and-drop overlay */}
        {isDragOver && (
          <div className="nest-drop-overlay" aria-live="polite">
            <div className="nest-drop-overlay-card">
              <div className="nest-drop-overlay-icon" aria-hidden="true">
                ⬇
              </div>
              <div className="nest-drop-overlay-title">{__tr("Drop part files to add to Nesting Sheet")}</div>
              <div className="nest-drop-overlay-sub">
                {NESTING_SUPPORTED_EXT_LABEL} {__tr("· Multiple files supported")}
              </div>
            </div>
          </div>
        )}

        {/* Header */}
        <div className="modal-header nest-studio-header" onDoubleClick={studio.onDoubleClick}>
          <div className="nest-header-title">
            <h3 style={{ margin: 0 }}>{__tr("2D True-Shape Nesting Studio")}</h3>
            <span className="nest-header-meta">
              {doc.settings.units} · {composite.parts.length} {__tr("part(s) detected")}
              {externalSources.length > 0
                ? ` (${__trFmt(
                    externalSources.length === 1 ? '1 added file/tab' : '{count} added files/tabs',
                    { count: externalSources.length },
                  )})`
                : ''} ·{' '}
              {hw.workerSupported ? __trFmt('Web Worker ({n} cores)', { n: hw.hardwareConcurrency }) : __tr('Main Thread')}
            </span>
          </div>
          <div className="nest-header-controls">
            <div className="nest-seg-group" role="group" aria-label={__tr("Part Source Scope")}>
              <button
                type="button"
                aria-pressed={effectiveScope === 'selection'}
                className={`nest-seg-btn ${effectiveScope === 'selection' ? 'active' : ''}`}
                disabled={selectedPartIds.length === 0}
                onClick={() => {
                  scopeTouchedRef.current = true;
                  setScope('selection');
                }}
                title={
                  selectedPartIds.length > 0
                    ? __trFmt('Use {count} selected entities (+ added files)', { count: selectedPartIds.length })
                    : selectedIds.size > 0
                      ? __tr("Only the remnant is selected. Select the parts as well, or nest every part in the drawing (Whole Drawing).")
                      : __tr('No entities selected in drawing')
                }
              >
                {__tr("Selected (")}{selectedPartIds.length})
              </button>
              <button
                type="button"
                aria-pressed={effectiveScope === 'all'}
                className={`nest-seg-btn ${effectiveScope === 'all' ? 'active' : ''}`}
                onClick={() => {
                  scopeTouchedRef.current = true;
                  setScope('all');
                }}
                title={__tr("Include active drawing + any added files")}
              >
                {__tr("Whole Drawing (")}{doc.entities.length})
              </button>
              {externalSources.length > 0 && (
                <button
                  type="button"
                  data-testid="nest-scope-files-only"
                  aria-pressed={effectiveScope === 'files-only'}
                  className={`nest-seg-btn ${effectiveScope === 'files-only' ? 'active' : ''}`}
                  onClick={() => {
                    scopeTouchedRef.current = true;
                    setScope('files-only');
                  }}
                  title={__tr("Nest only external files added to this session (ignore active drawing)")}
                >
                  {__tr("Files Only (")}{externalSources.length})
                </button>
              )}
            </div>
            <ContextFeedbackButton toolId="nesting" toolLabel={__tr('Nesting Studio')} />
            {studio.button}
            <button
              type="button"
              className="icon-btn"
              onClick={() => requestClose(false)}
              aria-label={__tr("Close Nesting Studio")}
              title={__tr("Close (Esc)")}
            >
              ✕
            </button>
          </div>
        </div>

        {((includeBaseDoc && doc.isoLinks?.length) || externalSources.some(s => s.doc.isoLinks?.length)) ?
          <div role="status" className="file-action-notice warning">{isoCutNotice(lang)}</div> : null}
        {/* Inline session-discard guard (never silently throws away 10+ imported files on accidental Esc/click) */}
        {confirmClosePending && (
          <div className="nest-confirm-close-bar" data-testid="nest-confirm-close-bar" role="alert">
            <span>
              {!applyDisabled
                ? externalSources.length > 0
                  ? __tr('Preview only. Apply to Drawing to keep the parts, or discard the preview and added files.')
                  : __tr('Preview only. Apply to Drawing to keep the parts, or discard the preview.')
                : externalSources.length > 0
                  ? __trFmt('Discard {count} added file(s) and your Qty/Rotation changes?', { count: externalSources.length })
                  : __tr('Discard your Qty/Rotation changes?')}
              {drawingCleaned && (
                <> {__tr('The removed duplicates stay removed from the drawing; Ctrl+Z after closing brings them back.', 'nestPrep')}</>
              )}
            </span>
            <div className="nest-confirm-close-actions">
              {!applyDisabled && <button type="button" className="mini-btn accent" onClick={handleApplyToDrawing}>{lang === 'da' ? 'Overfør til tegning' : __tr("Apply to Drawing")}</button>}
              <button
                type="button"
                className="mini-btn"
                onClick={() => {
                  setConfirmClosePending(false);
                  setStatusMsg(__tr('Returned to Nesting Studio.', 'nest'));
                }}
              >
                {__tr("Keep Editing")}
              </button>
              <button
                type="button"
                data-testid="nest-discard-close-btn"
                className="mini-btn danger"
                onClick={() => requestClose(true)}
              >
                {__tr("Discard &amp; Close")}
              </button>
            </div>
          </div>
        )}

        {/* Compact Top Sheet & Solver Bar */}
        <div className="nest-top-bar-wrap">
          <div className="nest-top-bar">
            {remnantEnabled && (
              <div className="nest-inline-field">
                <span>{__tr("Nest on")}</span>
                <div className="nest-seg-group" role="group" aria-label={__tr("Nest on stock sheet or remnant")}>
                  <button
                    type="button"
                    data-testid="nest-source-sheet"
                    aria-pressed={!remnantMode}
                    className={`nest-seg-btn ${!remnantMode ? 'active' : ''}`}
                    onClick={() => setSheetSource('sheet')}
                  >
                    {__tr("Stock sheet")}
                  </button>
                  <button
                    type="button"
                    data-testid="nest-source-remnant"
                    aria-pressed={remnantMode}
                    className={`nest-seg-btn ${remnantMode ? 'active' : ''}`}
                    onClick={() => setSheetSource('remnant')}
                    title={__tr("Nest inside a leftover plate: any closed outline on the canvas, with its holes kept free")}
                  >
                    {__tr("Remnant")}
                  </button>
                </div>
              </div>
            )}
            {remnantMode ? (
              <div className="nest-top-group nest-remnant-group" data-testid="nest-remnant-info">
                {hasMultipleMaterials && effectiveMaterialMode === 'separate' && activeRemnantMaterial && (
                  <label className="nest-inline-field nest-remnant-mat-field">
                    <span>{__tr('Material', 'nestMat')}</span>
                    <select
                      data-testid="nest-remnant-material"
                      aria-label={__tr('Material for this remnant', 'nestMat')}
                      value={activeRemnantMaterial.key}
                      onChange={(e) => setRemnantMaterialKey(e.target.value)}
                    >
                      {materialDetection.groups.map((g) => (
                        <option key={g.key} value={g.key}>
                          {g.name} ({g.partIds.length})
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {!remnantId ? (
                  <span className="nest-remnant-text">{__tr("No remnant picked yet.")}</span>
                ) : remnantOk ? (
                  <span className="nest-remnant-text" title={__tr("Closed contours inside the remnant are cut-outs: parts keep the margin to them")}>
                    {__tr("Remnant")} {fmtUi(remnantOk.width, dimPrec)} × {fmtUi(remnantOk.height, dimPrec)} {doc.settings.units}
                    {' · '}
                    {(sheetRemnant ?? remnantOk).holeCount} {__tr("cut-out(s) kept free")}
                  </span>
                ) : (
                  <span className="nest-remnant-text nest-remnant-error" role="alert" data-testid="nest-remnant-problem">
                    {remnant && !remnant.ok ? remnantProblemText(remnant, __tr, doc.settings.units, dimPrec) : ''}
                  </span>
                )}
                {remnantFix && onRepairDoc && (
                  <button type="button" data-testid="nest-remnant-fix" className="mini-btn accent" onClick={closeRemnantOutline}>
                    {__tr("Close Outline")}
                  </button>
                )}
                {onStartRemnantPick && (
                  <button
                    type="button"
                    data-testid="nest-remnant-pick"
                    className={`mini-btn ${remnantOk ? '' : 'accent'}`}
                    onClick={startRemnantPick}
                    title={__tr("Close the Studio, click the remnant outline on the canvas, and come back with your settings")}
                  >
                    {__tr("Pick Objects on Canvas →")}
                  </button>
                )}
              </div>
            ) : (
            <div className="nest-top-group">
              <label className="nest-inline-field nest-preset-field">
                <span>{__tr("Sheet", 'nest')}</span>
                <select
                  aria-label={__tr("Sheet Preset")}
                  value={presetId}
                  onChange={(e) => {
                    const id = e.target.value;
                    sheetTouchedRef.current = true;
                    setPresetId(id);
                    const found = presets.find((p) => p.id === id);
                    if (found) {
                      setSheetWStr(String(found.width));
                      setSheetHStr(String(found.height));
                    }
                  }}
                >
                  {presets.map((pr) => (
                    <option key={pr.id} value={pr.id}>
                      {sheetPresetLabel(pr.label, __tr)}
                    </option>
                  ))}
                  <option value="custom">{__tr("Custom Size")}</option>
                </select>
              </label>
              <label className="nest-inline-field nest-num-field">
                <span>{__trFmt('W ({units})', { units: doc.settings.units }, 'nestSheet')}</span>
                <NumberInput
                  data-testid="nest-sheet-w"
                  min="0.001"
                  step={docStep}
                  value={sheetWStr}
                  onChange={(e) => {
                    sheetTouchedRef.current = true;
                    setPresetId('custom');
                    setSheetWStr(e.target.value);
                  }}
                  onDraftChange={(t) => {
                    if (t.trim() !== '') return;
                    sheetTouchedRef.current = true;
                    setPresetId('custom');
                    setSheetWStr('');
                  }}
                  onBlur={() => setSheetWStr((v) => String(parsePositiveNum(v, camDefaults.sheetW)))}
                />
              </label>
              <button
                type="button"
                className="mini-btn nest-swap-btn"
                onClick={() => {
                  sheetTouchedRef.current = true;
                  setPresetId('custom');
                  setSheetWStr(sheetHStr);
                  setSheetHStr(sheetWStr);
                }}
                aria-label={__tr("Swap sheet width and height")}
                title={__tr("Swap sheet width and height (Landscape / Portrait)")}
              >
                ⇄
              </button>
              <label className="nest-inline-field nest-num-field">
                <span>{__trFmt('H ({units})', { units: doc.settings.units }, 'nestSheet')}</span>
                <NumberInput
                  data-testid="nest-sheet-h"
                  min="0.001"
                  step={docStep}
                  value={sheetHStr}
                  onChange={(e) => {
                    sheetTouchedRef.current = true;
                    setPresetId('custom');
                    setSheetHStr(e.target.value);
                  }}
                  onDraftChange={(t) => {
                    if (t.trim() !== '') return;
                    sheetTouchedRef.current = true;
                    setPresetId('custom');
                    setSheetHStr('');
                  }}
                  onBlur={() => setSheetHStr((v) => String(parsePositiveNum(v, camDefaults.sheetH)))}
                />
              </label>
            </div>
            )}

            <div className="nest-top-divider" aria-hidden="true" />

            <div className="nest-top-group">
              <label className="nest-inline-field nest-num-sm" title={__tr("Minimum gap between adjacent parts")}>
                <span>{__tr("Gap")}</span>
                <NumberInput
                  data-testid="nest-gap"
                  min="0"
                  step={gapStep}
                  value={spacingStr}
                  onChange={(e) => setSpacingStr(e.target.value)}
                  onDraftChange={(t) => t.trim() === '' && setSpacingStr('')}
                  onBlur={() => setSpacingStr(String(partSpacing))}
                />
              </label>
              <label
                className="nest-inline-field nest-num-sm"
                title={remnantMode ? __tr("Clearance to the remnant outline and to every cut-out, measured square to each edge (also slanted and curved edges)") : __tr("Border clearance around outer edges of sheet")}
              >
                <span>{__tr("Margin")}</span>
                <NumberInput
                  min="0"
                  step={gapStep}
                  value={marginStr}
                  onChange={(e) => setMarginStr(e.target.value)}
                  onDraftChange={(t) => t.trim() === '' && setMarginStr('')}
                  onBlur={() => setMarginStr(String(sheetMargin))}
                />
              </label>
              <label className="nest-inline-field nest-num-sm" title={__tr("Extra laser/plasma/mill kerf allowance added to part gap")}>
                <span>{__tr("Kerf")}</span>
                <NumberInput
                  min="0"
                  step={gapStep}
                  value={kerfStr}
                  onChange={(e) => setKerfStr(e.target.value)}
                  onDraftChange={(t) => t.trim() === '' && setKerfStr('')}
                  onBlur={() => setKerfStr(String(kerfAllowance))}
                />
              </label>
            </div>

            <div className="nest-top-divider" aria-hidden="true" />

            <div className="nest-top-group">
              <label className="nest-inline-field nest-rot-global" title={__tr("Default rotation for parts set to Auto")}>
                <span>{__tr("Default Rot")}</span>
                <select
                  aria-label={__tr("Default Rotation")}
                  value={rotationPreset}
                  onChange={(e) => setRotationPreset(e.target.value as NestRotationPresetId)}
                >
                  {(Object.keys(NEST_ROTATION_PRESETS) as NestRotationPresetId[]).map((id) => (
                    <option key={id} value={id}>
                      {__tr(NEST_ROTATION_PRESETS[id].label)}
                    </option>
                  ))}
                </select>
              </label>
              {grainByPartId.size > 0 && (
                <label
                  className="nest-inline-field nest-sheet-grain"
                  data-testid="nest-sheet-grain"
                  title={__tr("Parts with a fixed grain lie with their grain along the sheet's grain (turned 180° at most), whatever the default rotation. A part that cannot lie that way is left out with the reason. Your own rotation on a row still wins.")}
                >
                  <span>
                    {grainByPartId.size === 1
                      ? __tr('1 part has a fixed grain · sheet grain')
                      : __trFmt('{count} parts have a fixed grain · sheet grain', { count: grainByPartId.size })}
                  </span>
                  {againstGrainCount > 0 && (
                    <span className="nest-against-grain" role="status">
                      {againstGrainCount === 1
                        ? __tr('⚠ 1 part turned against its grain by your own rotation')
                        : __trFmt('⚠ {count} parts turned against their grain by your own rotation', { count: againstGrainCount })}
                    </span>
                  )}
                  <select aria-label={__tr('Sheet grain')} value={sheetGrain} onChange={(e) => setSheetGrain(e.target.value as NestSheetGrain)}>
                    <option value="x">{__tr('Along X (sheet width)')}</option>
                    <option value="y">{__tr('Along Y (sheet height)')}</option>
                  </select>
                </label>
              )}
              <div className="nest-inline-field">
                <span>{__tr("Quality")}</span>
                <div className="nest-seg-group" role="group" aria-label={__tr("Optimization Quality")}>
                  {(['fast', 'balanced', 'high'] as NestQuality[]).map((q) => (
                    <button
                      key={q}
                      type="button"
                      aria-pressed={quality === q}
                      className={`nest-seg-btn ${quality === q ? 'active' : ''}`}
                      onClick={() => setQuality(q)}
                    >
                      {__tr(q === 'fast' ? 'Fast' : q === 'balanced' ? 'Bal' : 'High', 'nestQuality')}
                    </button>
                  ))}
                </div>
              </div>
              <button
                ref={optionsBtnRef}
                type="button"
                data-testid="nest-options-btn"
                className={`mini-btn nest-adv-btn ${showAdvanced ? 'accent' : ''}`}
                aria-expanded={showAdvanced}
                aria-controls="nest-advanced-drawer"
                onClick={() => setShowAdvanced((v) => !v)}
                title={__tr("Geometry, Gravity & Drawing Output Options")}
              >
                {__tr("⚙ Options")} {showAdvanced ? '▴' : '▾'}
              </button>
            </div>
          </div>

          {/* Floating Options Popover (never crushes Parts Spreadsheet or Preview at 1280×720!) */}
          {showAdvanced && (
            <div id="nest-advanced-drawer" className="nest-advanced-drawer">
              <div className="nest-adv-col">
                <div className="nest-adv-title">{__tr("Packing &amp; Geometry")}</div>
                <label className="nest-field">
                  <span>{__tr("Gravity Direction")}</span>
                  <select value={gravity} onChange={(e) => setGravity(e.target.value as NestGravity)}>
                    <option value="bottom-left">{__tr("Bottom-Left (Rows)")}</option>
                    <option value="left-bottom">{__tr("Left-Bottom (Columns)")}</option>
                  </select>
                </label>
                <div className="nest-check-grid">
                  <label className="nest-check" title={__tr("Nest smaller parts inside holes/cutouts of larger parts")}>
                    <input type="checkbox" checked={allowPartInHole} onChange={(e) => setAllowPartInHole(e.target.checked)} />
                    <span>{__tr("Part-in-hole nesting")}</span>
                  </label>
                  <label className="nest-check" title={__tr("Keep interior bolt holes rigidly attached to their parent part")}>
                    <input type="checkbox" checked={groupHoles} onChange={(e) => setGroupHoles(e.target.checked)} />
                    <span>{__tr("Keep holes with part")}</span>
                  </label>
                  <label className="nest-check" title={__tr("Stitch touching LINE, ARC, and open POLYLINE segments into closed parts")}>
                    <input type="checkbox" checked={autoChain} onChange={(e) => setAutoChain(e.target.checked)} />
                    <span>{__tr("Auto-chain lines/arcs")}</span>
                  </label>
                  <label className="nest-check" title={__tr("Extract nestable parts inside block references (INSERT)")}>
                    <input type="checkbox" checked={resolveBlocks} onChange={(e) => setResolveBlocks(e.target.checked)} />
                    <span>{__tr("Resolve blocks")}</span>
                  </label>
                  <label className="nest-check" title={__tr("Skip DEFPOINTS, CENTER, DIMENSIONS, HATCH, and hidden layers")}>
                    <input type="checkbox" checked={excludeNonCutting} onChange={(e) => setExcludeNonCutting(e.target.checked)} />
                    <span>{__tr("Ignore non-cutting layers")}</span>
                  </label>
                  <label className="nest-check" title={__tr("Fill the remaining sheet space with copies of the enabled parts until no more fit")}>
                    <input type="checkbox" checked={fillSheetMode} onChange={(e) => setFillSheetMode(e.target.checked)} />
                    <span>{__tr("Fill sheet (max copies)")}</span>
                  </label>
                </div>
                {!groupHoles && (
                  <div className="nest-holes-off-inline" data-testid="nest-holes-off-option-warn" role="alert">
                    ⚠ {__tr('Keep holes with part is off: plates are cut without their holes, and each hole is cut as a separate part.')}
                  </div>
                )}
              </div>

              <div className="nest-adv-col">
                <div className="nest-adv-head-row">
                  <div className="nest-adv-title">{__tr("Drawing Output &amp; Export")}</div>
                  <button
                    type="button"
                    className="mini-btn"
                    onClick={() => {
                      setShowAdvanced(false);
                      window.requestAnimationFrame(() => optionsBtnRef.current?.focus());
                    }}
                    aria-label={__tr("Close Options")}
                  >
                    {__tr("Done")}
                  </button>
                </div>
                {remnantMode ? (
                  <div className="nest-field">
                    <span>{__tr("Placement Location")}</span>
                    <span className="nest-remnant-text">{__tr("On the remnant (originals stay)")}</span>
                  </div>
                ) : (
                <label className="nest-field">
                  <span>{__tr("Placement Location")}</span>
                  <select value={placementMode} onChange={(e) => setPlacementMode(e.target.value as NestPlacementMode)}>
                    <option value="next-to-drawing">{__tr("Next to Drawing (Keep Originals)")}</option>
                    <option value="origin">{__tr("At Origin (0, 0) (Keep Originals)")}</option>
                    <option value="replace-originals">{__tr("Replace Drawing Source Parts at (0, 0)")}</option>
                  </select>
                </label>
                )}
                <div className="nest-check-grid">
                  <label className="nest-check">
                    <input type="checkbox" checked={drawSheetFrames} onChange={(e) => setDrawSheetFrames(e.target.checked)} />
                    <span>{__tr("Sheet frames")}</span>
                  </label>
                  <label className="nest-check">
                    <input type="checkbox" checked={drawSheetLabels} onChange={(e) => setDrawSheetLabels(e.target.checked)} />
                    <span>{__tr("Sheet title labels")}</span>
                  </label>
                  <label className="nest-check" title={__tr('Keep original part layers and colors by default; turn on to put all cuts on one NESTED layer')}>
                    <input
                      type="checkbox"
                      data-testid="nest-opt-dedicated-layer"
                      checked={useDedicatedLayer}
                      onChange={(e) => setUseDedicatedLayer(e.target.checked)}
                    />
                    <span>{__tr('All cuts on one layer (NESTED)')}</span>
                  </label>
                  <label className="nest-check">
                    <input type="checkbox" checked={zoomOnApply} onChange={(e) => setZoomOnApply(e.target.checked)} />
                    <span>{__tr("Zoom Extents on apply")}</span>
                  </label>
                  <label className="nest-check" title="NEST_SHEET · NEST_LABELS">
                    <input
                      type="checkbox"
                      data-testid="nest-opt-dxf-frames"
                      checked={includeFramesInDxf}
                      onChange={(e) => setIncludeFramesInDxf(e.target.checked)}
                    />
                    <span>{__tr('Frame and sheet number in DXF')}</span>
                  </label>
                  <label className="nest-check" title={__tr('Include sheet titles and part labels on their own NEST_LABELS layer in exported DXF')}>
                    <input
                      type="checkbox"
                      data-testid="nest-opt-dxf-labels"
                      checked={includeLabelsInDxf}
                      onChange={(e) => setIncludeLabelsInDxf(e.target.checked)}
                    />
                    <span>{__tr('Labels in DXF (NEST_LABELS)')}</span>
                  </label>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Main 2-Pane Split: Left = Files + Parts Spreadsheet | Right = Live Nest Preview */}
        <div className="nest-studio-body">
          {/* LEFT PANE: File Intake + Excel-Style Parts Spreadsheet */}
          <section className={`nest-parts-pane${hasMultipleMaterials ? ' has-materials' : ''}${hasCutSizes ? ' has-cut-sizes' : ''}`} aria-label={__tr("Parts and Files Spreadsheet")}>
            {partsChangedBanner && (
              <div className="nest-parts-changed-banner" data-testid="nest-parts-changed-notice" role="status">
                <span>
                  {partsChangedBanner.keptCount > 0
                    ? __tr('The parts in the drawing changed since last time. Quantities for unchanged parts were kept; check the list before exporting.')
                    : __tr('The parts in the drawing changed since last time, so quantities were reset to 1.')}
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={__tr('Dismiss notice')}
                  onClick={() => setPartsChangedBanner(null)}
                >
                  ✕
                </button>
              </div>
            )}
            {hasMultipleMaterials && (() => {
              const matFolded = materialModeChoice !== null && !materialBannerEditing;
              const matText =
                materialModeChoice === null
                  ? __trFmt(
                      'Parts are on {count} material layers ({layers}). Nest each material on its own sheet, or all on the same sheet?',
                      {
                        count: materialDetection.groups.length,
                        layers: materialDetection.groups.map((g) => `${g.name} (${g.partIds.length})`).join(', '),
                      },
                      'nestMat',
                    )
                  : effectiveMaterialMode === 'separate'
                    ? __trFmt(
                        'Separate sheets per material ({layers}).',
                        { layers: materialDetection.groups.map((g) => g.name).join(', ') },
                        'nestMat',
                      )
                    : __trFmt(
                        'All materials on the same sheet ({layers}).',
                        { layers: materialDetection.groups.map((g) => g.name).join(', ') },
                        'nestMat',
                      );
              return (
                <div
                  className={`nest-material-banner ${materialModeChoice === null ? 'pending' : 'answered'}${matFolded ? ' folded' : ''}`}
                  data-testid={materialModeChoice === null ? 'nest-material-question' : 'nest-material-bar'}
                  data-mode={effectiveMaterialMode}
                  data-folded={matFolded ? 'true' : 'false'}
                  role="group"
                  aria-label={__tr('Material layers', 'nestMat')}
                >
                  <span className="nest-material-banner-text" title={matFolded ? matText : undefined}>
                    {matFolded ? `✓ ${matText}` : matText}
                  </span>
                  {matFolded ? (
                    <button
                      type="button"
                      className="mini-btn nest-folded-change-btn"
                      data-testid="nest-material-change"
                      onClick={() => setMaterialBannerEditing(true)}
                    >
                      {__tr('Change', 'nestMat')}
                    </button>
                  ) : (
                    <span className="nest-material-banner-actions">
                      <button
                        type="button"
                        className={`mini-btn${effectiveMaterialMode === 'separate' ? ' accent' : ''}`}
                        data-testid="nest-material-separate"
                        aria-pressed={effectiveMaterialMode === 'separate'}
                        onClick={() => chooseMaterialMode('separate')}
                      >
                        {effectiveMaterialMode === 'separate' ? '✓ ' : ''}
                        {__tr('Separate sheets', 'nestMat')}
                      </button>
                      <button
                        type="button"
                        className={`mini-btn${effectiveMaterialMode === 'combined' ? ' accent' : ''}`}
                        data-testid="nest-material-combined"
                        aria-pressed={effectiveMaterialMode === 'combined'}
                        onClick={() => chooseMaterialMode('combined')}
                      >
                        {effectiveMaterialMode === 'combined' ? '✓ ' : ''}
                        {__tr('All on same sheet', 'nestMat')}
                      </button>
                    </span>
                  )}
                </div>
              );
            })()}
            {composite.legacyKerfCount > 0 && (
              <div className="nest-material-banner pending" data-testid="nest-legacy-kerf" role="group" aria-labelledby="nest-legacy-kerf-label">
                <span className="nest-material-banner-text" id="nest-legacy-kerf-label">
                  {__trFmt('Possible toolpaths from an older file on CAM_KERF: {count}. Including them can duplicate parts.',
                    { count: composite.legacyKerfCount }, 'nestLayers')}
                </span>
                <span className="nest-material-banner-actions">
                  {(['omit', 'pack'] as const).map(choice => (
                    <button
                      key={choice}
                      type="button"
                      className={`mini-btn${legacyKerf === choice ? ' accent' : ''}`}
                      aria-pressed={legacyKerf === choice}
                      data-testid={`nest-legacy-${choice}`}
                      onClick={() => setPackKerfFor(choice === 'pack' ? kerfSources : '')}
                    >
                      {legacyKerf === choice && '✓ '}
                      {choice === 'omit' ? __tr('Leave them out', 'nestLayers') : __tr('Nest them as parts', 'nestLayers')}
                    </button>
                  ))}
                </span>
              </div>
            )}
            {(addedHoles > 0 || skippedHoles) && (
              <div className="nest-parts-changed-banner" data-testid="nest-selection-info" role="status">
                <span>
                  {addedHoles > 0 && camAddedHolesText(addedHoles, lang)}
                  {skippedHoles && __tr('Holes selected without their part are left out. Select the outer outline or use Whole Drawing.')}
                </span>
              </div>
            )}
            {displayDoubtfulLayers.length > 0 && (
              <NestLayerQuestions
                layers={displayDoubtfulLayers}
                choices={layerChoices}
                onChoose={setLayerChoice}
                containerRef={layerQuestionsRef}
                highlightPulse={layerQuestionPulse}
              />
            )}
            {!groupHoles && (
              <div className="nest-holes-off-banner" data-testid="nest-holes-off-banner" role="alert">
                <span>
                  ⚠{' '}
                  {composite.detachedHoleCount > 0
                    ? __trFmt(
                        composite.detachedHoleCount === 1
                          ? 'Keep holes with part is off: 1 hole is nested as a separate part, so its plate is cut without the hole.'
                          : 'Keep holes with part is off: {count} holes are nested as separate parts, so the plates are cut without their holes.',
                        { count: composite.detachedHoleCount },
                      )
                    : __tr('Keep holes with part is off: plates are cut without their holes, and each hole is cut as a separate part.')}
                </span>
                <button
                  type="button"
                  className="mini-btn accent"
                  data-testid="nest-holes-re-enable-btn"
                  onClick={() => setGroupHoles(true)}
                >
                  {__tr('Keep holes with part')}
                </button>
              </div>
            )}
            <NestPrepPanel
              doc={doc}
              dimPrec={dimPrec}
              duplicates={duplicateCount}
              outlines={openOutlines}
              failed={visiblePrepFailed}
              suspects={prepSuspects}
              bridgeTolerance={bridgeTol}
              defaultTolerance={defaultChainTol}
              notice={duplicatesTried ? prepNotice : null}
              onRemoveDuplicates={removeDuplicatesFromParts}
              onBridge={bridgeGaps}
              onResetBridge={resetBridge}
              onShowOnDrawing={onShowOnDrawing ? showOutlineOnDrawing : undefined}
              onSuspect={setSuspect}
              canNestOnRemnant={(x) => remnantTargetId(x) !== null}
              onNestOnRemnant={nestOnSuspectRemnant}
            />
            {/* File Intake / Dropzone Bar */}
            {composite.parts.length === 0 && externalSources.length === 0 ? (
              <div data-testid="nest-dropzone" className="nest-dropzone prominent-full">
                <div className="nest-dropzone-icon" aria-hidden="true">
                  📂
                </div>
                <strong className="nest-dropzone-title">{__tr("Add or Drop Part Files to Nest")}</strong>
                <p className="nest-dropzone-sub">
                  {effectiveScope === 'selection'
                    ? __trFmt('No closed 2D parts detected in the current selection. Drop 1 or 50 CAD files here ({ext}) — then edit Qty & Rotation like a spreadsheet.', { ext: NESTING_SUPPORTED_EXT_LABEL })
                    : __trFmt('No closed 2D parts detected in the drawing. Drop 1 or 50 CAD files here ({ext}) — then edit Qty & Rotation like a spreadsheet.', { ext: NESTING_SUPPORTED_EXT_LABEL })}
                </p>
                <div className="nest-dropzone-actions">
                  <button
                    type="button"
                    data-testid="nest-add-files-btn"
                    className="mini-btn accent"
                    disabled={importingFiles}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    {importBtnLabel}
                  </button>
                  {importableOpenTabs.length > 0 && (
                    <button
                      type="button"
                      data-testid="nest-import-tabs-btn"
                      className="mini-btn"
                      onClick={handleImportOpenTabs}
                    >
                      {__tr("+ From Open Tabs (")}{importableOpenTabs.length})
                    </button>
                  )}
                  {effectiveScope === 'selection' && doc.entities.length > 0 && (
                    <button
                      type="button"
                      className="mini-btn"
                      onClick={() => {
                        scopeTouchedRef.current = true;
                        setScope('all');
                      }}
                    >
                      {__tr("Use Whole Drawing")}
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div data-testid="nest-dropzone" className="nest-dropzone compact">
                <div className="nest-dropzone-bar">
                  <button
                    type="button"
                    data-testid="nest-add-files-btn"
                    className="mini-btn accent"
                    disabled={importingFiles}
                    onClick={() => fileInputRef.current?.click()}
                    title={__trFmt('Select one or more {ext} part files', { ext: NESTING_SUPPORTED_EXT_LABEL })}
                  >
                    {importBtnLabel}
                  </button>
                  {importableOpenTabs.length > 0 && (
                    <button
                      type="button"
                      data-testid="nest-import-tabs-btn"
                      className="mini-btn"
                      onClick={handleImportOpenTabs}
                      title={__tr("Import parts from other open Desk2D drawing tabs")}
                    >
                      {__tr("+ Open Tabs (")}{importableOpenTabs.length})
                    </button>
                  )}
                  <span className="nest-dropzone-hint">{__tr("or drop")} {NESTING_SUPPORTED_EXT_LABEL} {__tr("anywhere")}</span>
                  {externalSources.length > 0 && (
                    <button
                      type="button"
                      data-testid="nest-clear-files-btn"
                      className="mini-btn danger nest-clear-btn"
                      onClick={handleClearExternalSources}
                      title={__tr("Remove all added external files from this nesting session")}
                    >
                      {__tr("Clear Files (")}{externalSources.length})
                    </button>
                  )}
                </div>
              </div>
            )}

            {again && (
              <div className="nest-undo-strip" data-testid="nest-again-note" role="status">
                <span>
                  {camNestAgainNoteText(
                    again.gap,
                    doc.settings.units,
                    again.quantities.reduce((n, q) => n + q.count, 0),
                    lang,
                  )}
                </span>
              </div>
            )}

            {/* Undo strip after removing a file or clearing files */}
            {removedUndo && (
              <div className="nest-undo-strip" data-testid="nest-undo-strip" role="status">
                <span>{__tr("Removed")} {removedUndo.label}.</span>
                <button
                  type="button"
                  data-testid="nest-undo-remove-btn"
                  className="mini-btn"
                  onClick={handleUndoRemove}
                >
                  {__tr("Undo")}
                </button>
              </div>
            )}

            {/* Import Warnings / Zero-Contour External File Diagnostics */}
            {(importNotices.length > 0 || zeroPartExternalSources.length > 0 || earlierNestOffSources.length > 0) && (
              <div className="nest-import-banner" data-testid="nest-import-banner" role="alert">
                <div className="nest-import-banner-list">
                  {importNotices.map((n) => (
                    <div key={n.id} className={`nest-notice-line ${n.level}`}>
                      {n.text}
                    </div>
                  ))}
                  {earlierNestOffSources.map((src) => (
                    <div key={`earlier-${src.sourceId}`} className="nest-notice-line warn" data-testid="nest-earlier-nest-note">
                      <span>
                        <strong>{src.fileName}</strong>
                        {': '}
                        {src.sheetFile
                          ? src.count === 1
                            ? __tr('a sheet file of an earlier nesting. Its part starts unticked, so it is not cut twice. Tick it to nest it anyway.', 'nestTabs')
                            : __trFmt('a sheet file of an earlier nesting. Its {count} parts start unticked, so they are not cut twice. Tick a part to nest it anyway.', { count: src.count }, 'nestTabs')
                          : src.count === 1
                            ? __tr('1 part lies on a sheet of an earlier nesting and starts unticked, so it is not cut twice. Tick it to nest it anyway.', 'nestTabs')
                            : __trFmt('{count} parts lie on a sheet of an earlier nesting and start unticked, so they are not cut twice. Tick a part to nest it anyway.', { count: src.count }, 'nestTabs')}
                      </span>
                    </div>
                  ))}
                  {zeroPartExternalSources.map((src) => {
                    const skCount = composite.skippedCountBySourceId.get(src.sourceId) ?? 0;
                    // A sheet file that keeps its nest data: its parts are never nested again; say so (nesting-pladerest K2).
                    const kept = isEarlierNestSheetFile(src) ? keptNestPartCount(src.doc) : 0;
                    if (kept > 0) {
                      return (
                        <div key={src.sourceId} className="nest-notice-line warn" data-testid="nest-earlier-nest-note">
                          <span>
                            <strong>{src.fileName}</strong>
                            {': '}
                            {kept === 1
                              ? __tr('a sheet file of an earlier nesting. Its part keeps its nest data, so it is not nested or cut again.', 'nestTabs')
                              : __trFmt('a sheet file of an earlier nesting. Its {count} parts keep their nest data, so they are not nested or cut again.', { count: kept }, 'nestTabs')}
                          </span>
                          <button
                            type="button"
                            className="nest-notice-rm"
                            onClick={() => handleRemoveExternalSource(src.sourceId)}
                            aria-label={__trFmt('Remove file {name}', { name: src.fileName })}
                          >
                            ✕
                          </button>
                        </div>
                      );
                    }
                    return (
                      <div key={src.sourceId} className="nest-notice-line warn">
                        <span>
                          <strong>{src.fileName}</strong>{__tr(": 0 closed parts detected")}
                          {skCount > 0 ? ` ${skCount === 1 ? __tr('(1 skipped)', 'nest') : __trFmt('({count} skipped)', { count: skCount }, 'nest')}` : ''}.
                        </span>
                        <button
                          type="button"
                          className="nest-notice-rm"
                          onClick={() => handleRemoveExternalSource(src.sourceId)}
                          aria-label={__trFmt('Remove file {name}', { name: src.fileName })}
                        >
                          {__tr("Remove")}
                        </button>
                      </div>
                    );
                  })}
                </div>
                {importNotices.length > 0 && (
                  <button
                    type="button"
                    className="icon-btn nest-banner-close"
                    onClick={() => setImportNotices([])}
                    aria-label={__tr("Dismiss import notices")}
                  >
                    ✕
                  </button>
                )}
              </div>
            )}

            {/* Spreadsheet Bulk Controls Bar */}
            {composite.parts.length > 0 && (
              <div className="nest-sheet-toolbar">
                <div className="nest-sheet-toolbar-left">
                  <strong className="nest-parts-count">
                    {__tr("Parts (")}{isFiltered ? `${visibleParts.length}/${composite.parts.length}` : composite.parts.length}) ·{' '}
                    {fillSheetMode ? __tr('Fill Sheet') : __trFmt('{count} pcs', { count: totalRequestedCopies })}
                  </strong>
                  {leftOutRemnants.length > 0 && (
                    <span className="nest-tag warn" data-testid="nest-parts-remnant-off">
                      {leftOutRemnants.length === 1
                        ? __tr('1 remnant sheet not nested', 'nestPrep')
                        : __trFmt('{count} remnant sheets not nested', { count: leftOutRemnants.length }, 'nestPrep')}
                    </span>
                  )}
                  {qtyNotice && (
                    <span className="nest-qty-notice" data-testid="nest-qty-notice" role="status">
                      {qtyNotice}
                    </span>
                  )}
                  {composite.parts.length >= 6 && (
                    <input
                      type="search"
                      data-testid="nest-part-filter"
                      className="nest-filter-input"
                      placeholder={__tr('Filter parts or layers…', 'nestMat')}
                      aria-label={__tr("Filter parts by filename or layer")}
                      value={partFilter}
                      onChange={(e) => setPartFilter(e.target.value)}
                    />
                  )}
                </div>
                {hasMultipleMaterials && (
                  <div className="nest-material-filter-pills" role="group" aria-label={__tr('Filter by material', 'nestMat')}>
                    <button
                      type="button"
                      data-testid="nest-mat-filter-all"
                      className={`nest-mat-pill${activeMaterialFilter === 'all' ? ' active' : ''}`}
                      aria-pressed={activeMaterialFilter === 'all'}
                      onClick={() => setActiveMaterialFilter('all')}
                    >
                      {__tr('All', 'nestMat')} ({composite.parts.length})
                    </button>
                    {materialDetection.groups.map((g, idx) => (
                      <button
                        key={g.key}
                        type="button"
                        data-testid={`nest-mat-filter-${g.key}`}
                        className={`nest-mat-pill nest-color-${idx % PALETTE_COUNT}${activeMaterialFilter === g.key ? ' active' : ''}`}
                        aria-pressed={activeMaterialFilter === g.key}
                        onClick={() => setActiveMaterialFilter((cur) => (cur === g.key ? 'all' : g.key))}
                      >
                        <span className="nest-mat-dot" aria-hidden="true" />
                        {g.name} ({g.partIds.length})
                      </button>
                    ))}
                  </div>
                )}
                <div className="nest-sheet-toolbar-right">
                  <span className="nest-tb-label">{__tr(isFiltered ? 'Visible Qty:' : 'Qty:')}</span>
                  {[1, 2, 5, 10].map((q) => (
                    <button
                      key={q}
                      type="button"
                      className="mini-btn nest-qty-preset"
                      onClick={() => {
                        setFillSheetMode(false);
                        const nextQty: Record<string, number> = {};
                        const nextEn: Record<string, boolean> = {};
                        for (const p of visibleParts) {
                          nextQty[p.id] = q;
                          nextEn[p.id] = true;
                        }
                        setPartQty((prev) => ({ ...prev, ...nextQty }));
                        setPartEnabled((prev) => ({ ...prev, ...nextEn }));
                        setQtyDrafts((prev) => {
                          const next = { ...prev };
                          for (const p of visibleParts) delete next[p.id];
                          return next;
                        });
                      }}
                      title={
                        isFiltered
                          ? __trFmt('Set quantity of {count} visible parts to {qty}', { count: visibleParts.length, qty: q })
                          : __trFmt('Set quantity of all parts to {qty}', { qty: q })
                      }
                    >
                      ×{q}
                    </button>
                  ))}
                  <select
                    data-testid="nest-bulk-rot"
                    className="nest-bulk-rot-select"
                    aria-label={isFiltered ? __tr('Set rotation for visible filtered parts') : __tr('Set rotation for all parts')}
                    value={bulkRotValue}
                    onChange={(e) => {
                      const val = e.target.value as NestPartRotOverride | '';
                      if (!val) return;
                      const nextRot: Record<string, NestPartRotOverride> = {};
                      for (const p of visibleParts) nextRot[p.id] = val;
                      setPartRot((prev) => ({ ...prev, ...nextRot }));
                      setBulkRotValue('');
                      const optLabel = NEST_PART_ROTATION_OPTIONS.find((o) => o.value === val)?.label ?? val;
                      setStatusMsg(
                        `Set Rotation = ${optLabel} for ${visibleParts.length} ${isFiltered ? 'visible ' : ''}part(s).`,
                      );
                    }}
                  >
                    <option value="">{__tr(isFiltered ? 'Visible Rot…' : 'All Rot…')}</option>
                    {NEST_PART_ROTATION_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {__trFmt(isFiltered ? 'Visible: {label}' : 'All: {label}', { label: __tr(opt.label) })}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    data-testid="nest-fill-down-btn"
                    className="mini-btn"
                    disabled={!canFillDown}
                    onClick={() => {
                      if (focusedCell) handleFillDownFromCell(focusedCell.partId, focusedCell.col);
                    }}
                    title={__tr("Copy focused cell's Qty or Rotation down to all visible rows below (Ctrl+D)")}
                  >
                    {fillBtnLabel}
                  </button>
                </div>
              </div>
            )}

            {/* Excel-Style Parts Spreadsheet */}
            {composite.parts.length > 0 ? (
              <div className="nest-grid-scroll">
                {!fillSheetMode && qtyOffers.map(({ first, qty, values }) => {
                  const source = composite.partMetaById.get(first.id);
                  const name = first.partName ?? showPartLabel(first.label);
                  return (
                    <div className="nest-holes-off-banner nest-repeated-qty" key={first.id}>
                      <span>{__trFmt('{name} ({count}) may already be laid out. Each counts once.', {
                        name: externalSources.length && source ? `${source.sourceName} · ${name}` : name,
                        count: Object.keys(values).length,
                      }, 'nestMat')}</span>
                      <button
                        type="button"
                        className="mini-btn"
                        data-testid="nest-use-text-qty"
                        onClick={() => {
                          setPartQty(prev => ({ ...prev, ...values }));
                          setQtyDrafts(prev => {
                            const next = { ...prev };
                            for (const id of Object.keys(values)) delete next[id];
                            return next;
                          });
                        }}
                      >
                        {__trFmt('Use ×{qty} for each', { qty }, 'nestMat')}
                      </button>
                    </div>
                  );
                })}
                {visibleParts.length === 0 ? (
                  <div className="nest-empty-parts">
                    <p style={{ margin: 0 }}>{__tr("No parts match \"")}{partFilter}".</p>
                    <button type="button" className="mini-btn" onClick={() => { setPartFilter(''); setActiveMaterialFilter('all'); }}>
                      {__tr("Clear Filter")}
                    </button>
                  </div>
                ) : (
                  <table className={`nest-grid-table${hasMultipleMaterials ? ' has-materials' : ''}${externalSources.length > 0 ? ' has-ext-rm' : ''}`} aria-label={__tr("Parts Quantity and Rotation Spreadsheet")}>
                    <thead>
                      <tr>
                        <th className="col-check">
                          <input
                            ref={selectAllCheckboxRef}
                            type="checkbox"
                            checked={allVisibleEnabled}
                            aria-label={__tr("Include all visible parts")}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setPartEnabled((prev) => {
                                const next = { ...prev };
                                for (const p of visibleParts) next[p.id] = checked;
                                return next;
                              });
                            }}
                          />
                        </th>
                        <th className="col-part">{__tr('Part / File')}</th>
                        {hasMultipleMaterials && <th className="col-material">{__tr('Material', 'nestMat')}</th>}
                        <th className="col-qty" title={__trFmt("Whole number 0–{max} (0 excludes part). ↑↓/Enter move rows; Ctrl+V pastes from Excel.", { max: NEST_MAX_PART_QTY })}>
                          {__tr("Qty")}
                        </th>
                        <th
                          className="col-rot"
                          title={__tr("↑↓/Enter move rows · Space or Alt+↓ opens list · Keys: A=Auto, 0=Lock, 1=0/180°, 9=90°, 4=45°, 2=15°, 5=Free")}
                        >
                          {__tr("Rotation")}
                        </th>
                        <th className="col-status">{__tr("Nest")}</th>
                        <th className="col-rm" aria-label={__tr("Remove file")} />
                      </tr>
                    </thead>
                    <tbody>
                      {visibleParts.map((part, rowIdx) => {
                        const colorIdx = partColorMap.get(part.id) ?? rowIdx;
                        const meta = composite.partMetaById.get(part.id);
                        const enabled = isPartOn(part.id);
                        const qty = Math.max(1, partQty[part.id] ?? defaultQtyForPart(part));
                        const checkQty = enabled && part.ambiguousQty && partQty[part.id] === undefined && qtyDrafts[part.id] === undefined;
                        const isSuggestedQty = Boolean(
                          enabled &&
                          part.suggestedQty &&
                          part.suggestedQty > 1 &&
                          (partQty[part.id] === undefined || partQty[part.id] === part.suggestedQty) &&
                          qtyDrafts[part.id] === undefined,
                        );
                        const size = part.cutSize ?? part;
                        const kerf = nestPartKerf(part);
                        const qtyDisplay =
                          qtyDrafts[part.id] !== undefined ? qtyDrafts[part.id] : enabled ? String(qty) : '0';
                        const partMaterialName = hasMultipleMaterials ? materialDetection.materialByPartId.get(part.id) : undefined;
                        const partMaterialColorIdx = partMaterialName !== undefined ? (materialColorIdxByName.get(partMaterialName) ?? 0) : 0;
                        const rotOv = partRot[part.id] ?? 'auto';
                        const placed = placedCountByPart.get(part.id) ?? 0;
                        const unplacedReason = previewResult?.unplacedReasons[part.id];
                        const isOversized = Boolean(unplacedReason && unplacedReason.startsWith('Exceeds'));
                        const isHovered = hoveredPartId === part.id;
                        const isExternal = meta && meta.sourceKind !== 'drawing';

                        const statusBadge = !enabled
                          ? __tr('Off')
                          : isOversized
                            ? __tr('Oversized')
                            : unplacedReason && placed === 0
                              ? __tr('Unplaced')
                              : fillSheetMode
                                ? `×${placed}`
                                : `${placed}/${qty}`;
                        const effLabel = getEffectivePartLabel(part);
                        const rowLabel = nestPartRowLabel({
                          shown: effLabel,
                          raw: part.label,
                          custom: Boolean(partCustomNames[part.id]?.trim()),
                          sourceName: isExternal ? meta.sourceName : undefined,
                          partWord: __tr('Part', 'nestPart'),
                        });
                        const isEditingName = editingNamePartId === part.id;

                        return (
                          <tr
                            key={part.id}
                            data-testid="nest-part-row"
                            className={`nest-grid-row ${!enabled ? 'disabled' : ''} ${isHovered ? 'highlighted' : ''}`}
                            onMouseEnter={() => setHoveredPartId(part.id)}
                            onMouseLeave={() => setHoveredPartId((prev) => (prev === part.id ? null : prev))}
                          >
                            <td className="col-check">
                              <input
                                type="checkbox"
                                checked={enabled}
                                aria-label={__trFmt('Include {name}', { name: effLabel })}
                                onChange={(e) => {
                                  const on = e.target.checked;
                                  setPartEnabled((prev) => ({ ...prev, [part.id]: on }));
                                  setQtyDrafts((prev) => {
                                    const next = { ...prev };
                                    delete next[part.id];
                                    return next;
                                  });
                                }}
                              />
                            </td>

                            <td className="col-part">
                              <div className="nest-part-cell">
                                <PartMiniThumb part={part} colorIdx={colorIdx} decimals={svgDec} />
                                <div className="nest-part-info">
                                  <div className="nest-part-name-row">
                                    {isEditingName ? (
                                      <input
                                        type="text"
                                        autoFocus
                                        data-testid="nest-part-name-input"
                                        className="nest-part-name-input"
                                        maxLength={48}
                                        placeholder={showPartLabel(part.label)}
                                        aria-label={__trFmt('Part name for #{n}', { n: colorIdx + 1 })}
                                        value={editingNameDraft}
                                        onChange={(e) => setEditingNameDraft(e.target.value)}
                                        onBlur={() => commitRenamePart(part.id, editingNameDraft)}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') {
                                            e.preventDefault();
                                            commitRenamePart(part.id, editingNameDraft);
                                          } else if (e.key === 'Escape') {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            cancelRenamePart();
                                          }
                                        }}
                                      />
                                    ) : (
                                      <>
                                        <div
                                          className="nest-part-name"
                                          title={`${effLabel} — ${__tr('Click to rename part')}`}
                                          onClick={() => startRenamePart(part)}
                                        >
                                          <span className="nest-part-idx">#{colorIdx + 1}</span>
                                          {rowLabel.name}
                                        </div>
                                        <button
                                          type="button"
                                          data-testid="nest-part-rename-btn"
                                          className="nest-part-rename-btn"
                                          aria-label={__trFmt('Rename {name}', { name: effLabel })}
                                          title={__tr('Rename part')}
                                          onClick={() => startRenamePart(part)}
                                        >
                                          ✎
                                        </button>
                                      </>
                                    )}
                                  </div>
                                  {rowLabel.file && !isEditingName && (
                                    <div className="nest-part-file" data-testid="nest-part-file" title={rowLabel.file}>
                                      {rowLabel.file}
                                    </div>
                                  )}
                                  <div className={`nest-part-sub${kerf !== undefined ? ' nest-part-sub-wrap' : ''}`}>
                                    {kerf !== undefined ? (
                                      <span className="nest-part-dims nest-part-finished-cut" data-testid="nest-part-finished-cut">
                                        {/* Finished size and cut size each on their own line; in a narrow column they wrap
                                            between words and never run under the tags below them. */}
                                        {formatFinishedAndCutSize(size.width, size.height, kerf, doc.settings.units, lang)
                                          .split(' · ')
                                          .map((line, i) => <span key={i} className="nest-part-size-line">{line}</span>)}
                                      </span>
                                    ) : (
                                    <span className="nest-part-dims">
                                      {fmtUi(size.width, dimPrec)}×{fmtUi(size.height, dimPrec)} {doc.settings.units}
                                    </span>
                                    )}
                                    {nestPartThickness(part) !== undefined && (
                                      <span className="nest-tag" data-testid="nest-part-thickness">
                                        {__tr('Thickness', 'nestOverview')} {formatCutListThickness(nestPartThickness(part)!, doc.settings.units, lang)}
                                      </span>
                                    )}
                                    {part.holes.length > 0 && (
                                      <span className="nest-tag" data-holes={part.holes.length}>
                                        {part.holes.length === 1
                                          ? __tr('1 hole', 'nestPart')
                                          : __trFmt('{count} holes', { count: part.holes.length }, 'nestPart')}
                                      </span>
                                    )}
                                    {part.sourceKind === 'chained' && (
                                      <span className="nest-tag chained">{__tr("chained")}</span>
                                    )}
                                    {suspectByPart.has(part.id) && (
                                      <span className="nest-tag warn" data-testid="nest-part-suspect-tag">
                                        {suspectByPart.get(part.id)!.kind === 'remnant'
                                          ? __tr('remnant sheet', 'nestPrep')
                                          : suspectByPart.get(part.id)!.kind === 'frame'
                                          ? __tr('frame?', 'nestPrep')
                                          : suspectByPart.get(part.id)!.kind === 'marking'
                                            ? __tr('bend or marking layer', 'nestPrep')
                                            : __tr('title block?', 'nestPrep')}
                                      </span>
                                    )}
                                    {earlierNestByPart.has(part.id) && (
                                      <span
                                        className="nest-tag warn"
                                        data-testid="nest-part-earlier-nest-tag"
                                        title={
                                          earlierNestByPart.get(part.id) === 'sheet-file'
                                            ? __tr('From a sheet file of an earlier nesting: it starts unticked, so it is not cut twice.', 'nestTabs')
                                            : __tr('On a sheet of an earlier nesting: it starts unticked, so it is not cut twice.', 'nestTabs')
                                        }
                                      >
                                        {__tr('earlier nesting', 'nestTabs')}
                                      </span>
                                    )}
                                    {discsInOpenOutline.has(part.id) && (
                                      <span className="nest-tag warn" data-testid="nest-part-in-open-tag">{__tr('in open outline', 'nestPrep')}</span>
                                    )}
                                    {meta?.unitConvertedFrom && (
                                      <span
                                        className="nest-tag unit"
                                        title={__trFmt('Converted automatically from {from} to {to}', { from: meta.unitConvertedFrom, to: doc.settings.units })}
                                      >
                                        {meta.unitConvertedFrom}→{doc.settings.units}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>
                            </td>

                            {hasMultipleMaterials && (
                              <td className="col-material">
                                <span
                                  className={`nest-mat-badge nest-color-${partMaterialColorIdx % PALETTE_COUNT}`}
                                  data-testid="nest-part-material"
                                  title={partMaterialName ?? ''}
                                >
                                  <span className="nest-mat-dot" aria-hidden="true" />
                                  <span className="nest-mat-name">{partMaterialName ?? '—'}</span>
                                </span>
                              </td>
                            )}

                            <td className="col-qty">
                              <input
                                ref={(el) => {
                                  if (el) qtyInputRefs.current.set(part.id, el);
                                  else qtyInputRefs.current.delete(part.id);
                                }}
                                data-testid="nest-part-qty"
                                data-row={rowIdx}
                                data-part-id={part.id}
                                data-suggested={isSuggestedQty ? 'true' : undefined}
                                type="text"
                                inputMode="numeric"
                                className={`nest-cell-input${isSuggestedQty || checkQty ? ' suggested' : ''}`}
                                title={
                                  isSuggestedQty
                                    ? __trFmt(
                                        'Suggested from drawing text “{source}” — edit the quantity cell to change',
                                        { source: part.suggestedQtySource ?? `×${part.suggestedQty}` },
                                        'nestMat',
                                      )
                                    : undefined
                                }
                                aria-label={__trFmt('Quantity of {name}', { name: showPartLabel(part.label) })}
                                value={qtyDisplay}
                                onFocus={(e) => {
                                  setFocusedCell({ partId: part.id, col: 'qty' });
                                  preEditCellRef.current = { partId: part.id, enabled, qty };
                                  e.currentTarget.select();
                                }}
                                onChange={(e) => applyQtyTextChange(part.id, e.target.value)}
                                onBlur={() => commitQtyDraftOnBlur(part.id)}
                                onPaste={(e) => handleSpreadsheetPaste(e, rowIdx, 'qty')}
                                onKeyDown={(e) => {
                                  if (isExternal && meta && e.altKey && (e.key === 'Delete' || e.key === 'Backspace')) {
                                    e.preventDefault();
                                    handleRemoveExternalSource(meta.sourceId);
                                    return;
                                  }
                                  if ((e.ctrlKey || e.metaKey || e.altKey) && e.key.toLowerCase() === 'd') {
                                    e.preventDefault();
                                    commitQtyDraftOnBlur(part.id);
                                    handleFillDownFromCell(part.id, 'qty');
                                    return;
                                  }
                                  if (e.key === 'Enter' || e.key === 'ArrowDown') {
                                    e.preventDefault();
                                    commitQtyDraftOnBlur(part.id);
                                    focusCell(e.shiftKey ? rowIdx - 1 : rowIdx + 1, 'qty');
                                    return;
                                  }
                                  if (e.key === 'ArrowUp') {
                                    e.preventDefault();
                                    commitQtyDraftOnBlur(part.id);
                                    focusCell(rowIdx - 1, 'qty');
                                    return;
                                  }
                                  if (e.key === 'ArrowRight') {
                                    const inp = e.currentTarget;
                                    const atEnd =
                                      inp.selectionStart === inp.value.length && inp.selectionEnd === inp.value.length;
                                    const allSelected =
                                      inp.selectionStart === 0 && inp.selectionEnd === inp.value.length;
                                    if (atEnd || allSelected) {
                                      e.preventDefault();
                                      commitQtyDraftOnBlur(part.id);
                                      focusCell(rowIdx, 'rot');
                                    }
                                  }
                                }}
                              />
                              {checkQty && (
                                <span className="nest-qty-from-text" data-testid="nest-part-check-qty"
                                  title={__tr('The quantity in the drawing is ambiguous. Enter the quantity for this part.', 'nestMat')}>
                                  {__tr('Check qty', 'nestMat')}
                                </span>
                              )}
                              {isSuggestedQty && part.suggestedQty && (
                                <span
                                  className="nest-qty-from-text"
                                  data-testid="nest-part-suggested-qty"
                                  title={__trFmt(
                                    'Suggested from drawing text “{source}” — edit the quantity cell to change',
                                    { source: part.suggestedQtySource ?? `×${part.suggestedQty}` },
                                    'nestMat',
                                  )}
                                >
                                  {__tr('from text', 'nestMat')}
                                </span>
                              )}
                            </td>

                            <td className="col-rot">
                              <select
                                ref={(el) => {
                                  if (el) rotSelectRefs.current.set(part.id, el);
                                  else rotSelectRefs.current.delete(part.id);
                                }}
                                data-testid="nest-part-rot"
                                data-row={rowIdx}
                                className={`nest-cell-select ${rotOv !== 'auto' ? 'overridden' : ''}${againstGrain(part.id, rotOv) ? ' against-grain' : ''}`}
                                title={againstGrain(part.id, rotOv) ? __tr('Your rotation goes against the fixed grain of this part: it is used as you chose.') : undefined}
                                aria-label={__trFmt('Rotation for {name}', { name: showPartLabel(part.label) })}
                                value={rotOv}
                                onFocus={() => setFocusedCell({ partId: part.id, col: 'rot' })}
                                onChange={(e) =>
                                  setPartRot((prev) => ({ ...prev, [part.id]: e.target.value as NestPartRotOverride }))
                                }
                                onPaste={(e) => handleSpreadsheetPaste(e, rowIdx, 'rot')}
                                onKeyDown={(e) => {
                                  if (isExternal && meta && e.altKey && (e.key === 'Delete' || e.key === 'Backspace')) {
                                    e.preventDefault();
                                    handleRemoveExternalSource(meta.sourceId);
                                    return;
                                  }
                                  if ((e.ctrlKey || e.metaKey || e.altKey) && e.key.toLowerCase() === 'd') {
                                    e.preventDefault();
                                    handleFillDownFromCell(part.id, 'rot');
                                    return;
                                  }
                                  // Plain ↑/↓ and Enter move rows like Excel (Alt+↓ or Space opens native dropdown)
                                  if (e.key === 'Enter' || (!e.altKey && e.key === 'ArrowDown')) {
                                    e.preventDefault();
                                    focusCell(e.shiftKey ? rowIdx - 1 : rowIdx + 1, 'rot');
                                    return;
                                  }
                                  if (!e.altKey && e.key === 'ArrowUp') {
                                    e.preventDefault();
                                    focusCell(rowIdx - 1, 'rot');
                                    return;
                                  }
                                  if (e.key === 'F2') {
                                    e.preventDefault();
                                    (e.currentTarget as HTMLSelectElement & { showPicker?: () => void }).showPicker?.();
                                    return;
                                  }
                                  if (e.key === 'ArrowLeft') {
                                    e.preventDefault();
                                    focusCell(rowIdx, 'qty');
                                    return;
                                  }
                                  if (e.key === 'ArrowRight' && isExternal) {
                                    e.preventDefault();
                                    focusCell(rowIdx, 'rm');
                                    return;
                                  }
                                  // Rapid single-key rotation shortcuts in spreadsheet mode
                                  if (!e.ctrlKey && !e.metaKey && !e.altKey) {
                                    const k = e.key.toLowerCase();
                                    const quickMap: Record<string, NestPartRotOverride> = {
                                      a: 'auto',
                                      '0': '0',
                                      '1': '0-180',
                                      '9': '90',
                                      '4': '45',
                                      '2': '15',
                                      '5': '5',
                                    };
                                    if (quickMap[k]) {
                                      e.preventDefault();
                                      setPartRot((prev) => ({ ...prev, [part.id]: quickMap[k] }));
                                    }
                                  }
                                }}
                              >
                                {NEST_PART_ROTATION_OPTIONS.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {__tr(opt.label)}
                                  </option>
                                ))}
                              </select>
                            </td>

                            <td className="col-status">
                              {previewResult || !enabled ? (
                                <span
                                  className={`nest-status-pill ${
                                    !enabled ? 'muted' : unplacedReason || placed < qty ? 'warn' : 'ok'
                                  }`}
                                  title={unplacedReason ? localizeUnplacedReason(unplacedReason, lang) : (enabled ? (placed === 1 ? __tr('Placed 1 copy') : __trFmt('Placed {count} copies', { count: placed })) : __tr('Excluded (Qty = 0)'))}
                                >
                                  {statusBadge}
                                </span>
                              ) : (
                                <span className="nest-status-pill muted">…</span>
                              )}
                            </td>

                            <td className="col-rm">
                              {isExternal && meta ? (
                                <button
                                  ref={(el) => {
                                    if (el) rmBtnRefs.current.set(part.id, el);
                                    else rmBtnRefs.current.delete(part.id);
                                  }}
                                  type="button"
                                  data-testid="nest-row-rm-btn"
                                  data-row={rowIdx}
                                  tabIndex={-1}
                                  className="nest-row-rm-btn"
                                  onClick={() => handleRemoveExternalSource(meta.sourceId)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'ArrowLeft') {
                                      e.preventDefault();
                                      focusCell(rowIdx, 'rot');
                                    } else if (e.key === 'ArrowDown') {
                                      e.preventDefault();
                                      focusCell(rowIdx + 1, 'rm');
                                    } else if (e.key === 'ArrowUp') {
                                      e.preventDefault();
                                      focusCell(rowIdx - 1, 'rm');
                                    }
                                  }}
                                  aria-label={__trFmt('Remove file {name}', { name: meta.sourceName })}
                                  title={__trFmt('Remove {name} (Alt+Delete, or → from Rotation)', { name: meta.sourceName })}
                                >
                                  ×
                                </button>
                              ) : null}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            ) : externalSources.length > 0 ? (
              <div className="nest-empty-parts">
                <p style={{ margin: 0 }}>{__tr("No closed 2D parts detected in added files.")}</p>
                <p className="nest-empty-sub">
                  {__tr("Check the warnings above, or open ⚙ Options to toggle Auto-chain lines/arcs or Ignore non-cutting layers.")}
                </p>
              </div>
            ) : null}

            {/* Spreadsheet Footer: Keyboard Shortcuts + Skipped Diagnostics */}
            <div className="nest-grid-footer">
              <span className="nest-grid-tip">
                {composite.parts.length > 0
                  ? __tr('↑↓/Enter rows · Space Rot · Ctrl+V Excel · Ctrl+D fill · Alt+Del remove')
                  : __tr('Tip: Drop multiple files at once, or click + Add Part Files…')}
              </span>
              {composite.skipped.length > 0 && (
                <button
                  type="button"
                  className="nest-skipped-toggle"
                  aria-expanded={showSkipped}
                  onClick={() => setShowSkipped((s) => !s)}
                >
                  {showSkipped ? '▾' : '▸'} {__tr("Skipped (")}{composite.skipped.length})
                </button>
              )}
            </div>

            {showSkipped && composite.skipped.length > 0 && (
              <div className="nest-skipped-list">
                {composite.skipped.slice(0, 60).map((sk, i) => {
                  const nonCutM = /^Non-cutting layer \((.+)\)$/.exec(sk.reason);
                  const reasonLabel = nonCutM
                    ? __trFmt('Non-cutting layer ({layer})', { layer: nonCutM[1] }, 'nestSkip')
                    : __tr(sk.reason, 'nestSkip');
                  return (
                    <div key={`${sk.entityId}-${i}`} className="nest-skipped-item">
                      <span className="nest-skipped-type">{__tr(sk.entityType, 'nestSkip')}</span>
                      <span className="nest-skipped-layer">[{sk.layer}]</span>
                      <span className="nest-skipped-reason">{reasonLabel}</span>
                    </div>
                  );
                })}
                {composite.skipped.length > 60 && (
                  <div className="nest-skipped-more">{__tr("… and")} {composite.skipped.length - 60} {__tr("more")}</div>
                )}
              </div>
            )}
          </section>

          {/* RIGHT PANE: Live KPI Bar + Interactive Sheet Preview */}
          <section className="nest-preview-pane" aria-label={__tr("Nested Sheet Preview")}>
            {isPreviewFresh && previewResult && saving && saving.signature === highSignature && quality !== 'high' && (
              <div className="nest-sheet-saving" role="status">
                <strong>{__tr('Sheets Used')} {previewResult.sheetsUsed} → {saving.result.sheetsUsed}</strong>
                <button type="button" className="mini-btn accent" data-testid="nest-use-high" onClick={() => {
                  acceptedHigh.current = saving;
                  setQuality('high');
                }}>
                  {__tr('Use High quality', 'nestQuality')}
                </button>
              </div>
            )}
            {/* KPI Bar */}
            <div className="nest-kpi-bar">
              <div className="nest-kpi">
                <span className="nest-kpi-label">{__tr("Sheets Used")}</span>
                <strong className="nest-kpi-val">{previewResult?.sheetsUsed ?? 0}</strong>
              </div>
              <div className="nest-kpi">
                <span className="nest-kpi-label">{__tr("Parts Placed")}</span>
                <strong
                  className={`nest-kpi-val ${
                    previewResult && previewResult.unplacedIds.length > 0
                      ? 'warn'
                      : previewResult && previewResult.placedCount > 0
                        ? 'ok'
                        : ''
                  }`}
                >
                  {previewResult?.placedCount ?? 0}
                  {fillSheetMode ? ` ${__tr('(Fill)')}` : ` / ${totalRequestedCopies}`}
                </strong>
              </div>
              <div className="nest-kpi nest-kpi-util">
                <div className="nest-kpi-util-head">
                  <span className="nest-kpi-label">
                    {previewResult?.remnant
                      ? __tr('Remnant used')
                      : activeSheetSummary
                        ? activeSheetSummary.material
                          ? `${activeSheetSummary.material} · ${formatUi(__tr('Sheet {n} Yield', 'tekstfejl'), { n: activeSheetSummary.sheetIndex + 1 })}`
                          : formatUi(__tr('Sheet {n} Yield', 'tekstfejl'), { n: activeSheetSummary.sheetIndex + 1 })
                        : __tr('Total Utilization', 'tekstfejl')}
                  </span>
                  <strong className="nest-kpi-val accent">{fmtUi(kpiUtil, 1)}%</strong>
                </div>
                <div className="nest-util-bar" aria-hidden="true">
                  <div className="nest-util-fill" style={{ width: `${Math.min(100, Math.max(0, kpiUtil))}%` }} />
                </div>
              </div>
              <div className="nest-kpi">
                <span className="nest-kpi-label">{__tr('Scrap / Waste', 'tekstfejl')}</span>
                <strong className="nest-kpi-val">{fmtUi(kpiWaste, 1)}%</strong>
              </div>
              <div className="nest-kpi">
                <span className="nest-kpi-label">{__tr("Solver")}</span>
                <strong className="nest-kpi-val mono">
                  {busy
                    ? __tr('Running…', 'nest')
                    : previewInvalidReason === 'error'
                      ? __tr('Failed', 'tekstfejl')
                      : previewInvalidReason === 'cancelled'
                        ? __tr('Cancelled', 'tekstfejl')
                        : !isPreviewFresh && previewResult
                          ? __tr('Updating…', 'tekstfejl')
                          : previewResult
                            ? `${previewResult.durationMs} ms`
                            : '—'}
                </strong>
              </div>
            </div>

            {/* Sheet Tabs + Viewport Toolbar */}
            <div className="nest-preview-toolbar">
              <div className="nest-sheet-tabs-wrap">
              {(tabsOverflow.prev || tabsOverflow.next) && (
                <button
                  type="button"
                  className="mini-btn nest-tabs-arrow"
                  data-testid="nest-tabs-prev"
                  disabled={!tabsOverflow.prev}
                  onClick={() => scrollSheetTabs(-1)}
                  aria-label={__tr('Earlier sheets', 'nestOverview')}
                  title={__tr('Earlier sheets', 'nestOverview')}
                >
                  ‹
                </button>
              )}
              <div className="nest-sheet-tabs" role="tablist" aria-label={__tr("Nested Sheets")} ref={sheetTabsRef}>
                {(previewResult?.sheets ?? []).map((sh, tabIdx) => (
                  <button
                    key={sh.sheetIndex}
                    id={`nest-tab-${sh.sheetIndex}`}
                    type="button"
                    role="tab"
                    aria-selected={activeSheetIdx === sh.sheetIndex}
                    aria-controls="nest-sheet-tabpanel"
                    tabIndex={activeSheetIdx === sh.sheetIndex ? 0 : -1}
                    data-in-group={activeGroupSheets?.has(sh.sheetIndex) ? 'true' : undefined}
                    className={`nest-sheet-tab ${activeSheetIdx === sh.sheetIndex ? 'active' : ''}${activeGroupSheets?.has(sh.sheetIndex) ? ' in-group' : ''}`}
                    onClick={() => setActiveSheetIdx(sh.sheetIndex)}
                    onKeyDown={(e) => handleSheetTabKeyDown(e, tabIdx)}
                  >
                    {sh.material
                      ? `${sh.material} · ${previewResult?.remnant ? __tr('Remnant') : `${__tr('Sheet', 'nest')} ${sh.sheetIndex + 1}`}`
                      : previewResult?.remnant
                        ? __tr("Remnant")
                        : `${__tr("Sheet", 'nest')} ${sh.sheetIndex + 1}`}{' '}
                    <span>({sh.utilizationPct.toFixed(0)}%)</span>
                  </button>
                ))}
                {(previewResult?.sheets.length ?? 0) > 1 && (
                  <button
                    id="nest-tab-all"
                    type="button"
                    role="tab"
                    aria-selected={activeSheetIdx === 'all'}
                    aria-controls="nest-sheet-tabpanel"
                    tabIndex={activeSheetIdx === 'all' ? 0 : -1}
                    className={`nest-sheet-tab ${activeSheetIdx === 'all' ? 'active' : ''}`}
                    onClick={() => setActiveSheetIdx('all')}
                    onKeyDown={(e) => handleSheetTabKeyDown(e, sheetTabOrder.length - 1)}
                  >
                    {__tr("All (")}{previewResult?.sheetsUsed})
                  </button>
                )}
              </div>
              {(tabsOverflow.prev || tabsOverflow.next) && (
                <button
                  type="button"
                  className="mini-btn nest-tabs-arrow"
                  data-testid="nest-tabs-next"
                  disabled={!tabsOverflow.next}
                  onClick={() => scrollSheetTabs(1)}
                  aria-label={__tr('More sheets', 'nestOverview')}
                  title={__tr('More sheets', 'nestOverview')}
                >
                  ›
                </button>
              )}
              </div>
              <div className="nest-view-controls">
                <button
                  type="button"
                  className={`mini-btn ${fillSheetMode && previewInvalidReason !== 'cancelled' ? 'accent' : ''}`}
                  aria-pressed={fillSheetMode && previewInvalidReason !== 'cancelled'}
                  onClick={() => {
                    // After Stop there is no filled sheet, so the button reads as off and one click fills again
                    // instead of quietly switching filling off.
                    if (fillSheetMode && previewInvalidReason === 'cancelled') runPreview();
                    else setFillSheetMode((v) => !v);
                  }}
                  title={__tr("Fill sheet with maximum copies of enabled parts")}
                >
                  {fillSheetMode && previewInvalidReason !== 'cancelled' ? '✓ ' : '▦ '}
                  {__tr('Fill Sheet')}
                </button>
                <label
                  className="nest-check compact"
                  title={__tr('Show part labels in the preview. To include labels or the sheet edge in the DXF file, turn them on in Options.')}
                >
                  <input type="checkbox" checked={showPartLabels} onChange={(e) => setShowPartLabels(e.target.checked)} />
                  <span>{__tr("Labels")}</span>
                </label>
                <button
                  type="button"
                  className="mini-btn"
                  aria-label={__tr("Zoom out preview")}
                  onClick={() => zoomByButton(-0.25)}
                  title={__tr("Zoom Out")}
                >
                  −
                </button>
                <button
                  type="button"
                  className="mini-btn"
                  ref={zoomLabel}
                  aria-label={__tr("Reset preview zoom to 100%")}
                  onClick={() => zoomByButton(0)}
                  title={__tr("Fit Sheet (100%)")}
                >
                  {Math.round(previewZoom * 100)}%
                </button>
                <button
                  type="button"
                  className="mini-btn"
                  aria-label={__tr("Zoom in preview")}
                  onClick={() => zoomByButton(0.25)}
                  title={__tr("Zoom In")}
                >
                  +
                </button>
                {busy ? (
                  <button
                    type="button"
                    className="mini-btn danger"
                    onClick={() => {
                      abortRef.current?.abort();
                      jobIdRef.current++;
                      setBusy(false);
                      setPreviewInvalidReason('cancelled');
                      setStatusMsg(__tr('Nesting cancelled — click Re-Nest to compute fresh preview.'));
                    }}
                  >
                    {__tr("Stop")}
                  </button>
                ) : (
                  <button type="button" className="mini-btn accent" onClick={runPreview}>
                    {__tr("↻ Re-Nest")}
                  </button>
                )}
              </div>
            </div>

            {/* Sheet Overview: grouped identical sheets, material totals & unplaced parts */}
            {previewResult && sheetOverview && (sheetOverview.rows.length > 0 || sheetOverview.unplacedParts.length > 0) && (
              <div
                className={`nest-sheet-overview${sheetOverview.rows.length <= 1 ? ' single-sheet' : ''}`}
                data-testid="nest-sheet-overview"
                aria-label={__tr('Sheet overview', 'nestOverview')}
              >
                {sheetOverview.rows.length > 0 && (
                  <div className="nest-overview-table-scroll" data-testid="nest-sheet-parts">
                    <table
                      className={`nest-overview-table${sheetOverview.hasAnyMaterial || sheetOverview.hasAnyThickness ? ' has-material' : ''}`}
                      aria-label={__tr('Sheet overview', 'nestOverview')}
                    >
                      <thead>
                        <tr>
                          <th className="col-ov-sheet">{__tr('Sheet', 'nest')}</th>
                          {(sheetOverview.hasAnyMaterial || sheetOverview.hasAnyThickness) && (
                            <th className="col-ov-mat">{__tr('Material / Thk.', 'nestOverview')}</th>
                          )}
                          <th className="col-ov-size">{__tr('Sheet size', 'nestOverview')}</th>
                          <th className="col-ov-parts">{__tr('Parts on sheet', 'nestOverview')}</th>
                          <th className="col-ov-yield">{__tr('Used', 'nestOverview')}</th>
                          <th className="col-ov-scrap">{__tr('Scrap', 'nestOverview')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sheetOverview.rows.map((row, rIdx) => {
                          const isSelected = activeSheetIdx !== 'all' && row.sheetIndices.includes(activeSheetIdx);
                          const matColorIdx = row.material ? (materialColorIdxByName.get(row.material) ?? 0) : 0;
                          const matDisplay = row.material
                            ? row.thicknessLabel && !row.material.toLowerCase().includes(row.thicknessLabel.replace(/\s+/g, '').toLowerCase())
                              ? `${row.material} · ${row.thicknessLabel}`
                              : row.material
                            : row.thicknessLabel || __tr('Default', 'nestOverview');
                          const sheetNumsTitle =
                            row.sheetCount > 1
                              ? `${row.sheetLabel} (${row.displaySheetNumbers.map((n) => `#${n}`).join(', ')})`
                              : row.sheetLabel;
                          return (
                            <tr
                              key={row.key}
                              ref={(el) => {
                                if (el) overviewRowRefs.current.set(row.key, el);
                                else overviewRowRefs.current.delete(row.key);
                              }}
                              data-testid="nest-overview-row"
                              data-sheet-index={row.representativeSheetIndex}
                              data-sheet-count={row.sheetCount}
                              data-sheet-numbers={row.displaySheetNumbers.join(',')}
                              tabIndex={isSelected || (activeSheetIdx === 'all' && rIdx === 0) ? 0 : -1}
                              aria-selected={isSelected}
                              className={`nest-overview-row${isSelected ? ' active' : ''}`}
                              onClick={() => setActiveSheetIdx(row.representativeSheetIndex)}
                              onKeyDown={(e) => {
                                if (e.key === 'ArrowDown') {
                                  e.preventDefault();
                                  const next = sheetOverview.rows[Math.min(sheetOverview.rows.length - 1, rIdx + 1)];
                                  if (next) overviewRowRefs.current.get(next.key)?.focus();
                                } else if (e.key === 'ArrowUp') {
                                  e.preventDefault();
                                  const prev = sheetOverview.rows[Math.max(0, rIdx - 1)];
                                  if (prev) overviewRowRefs.current.get(prev.key)?.focus();
                                } else if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  setActiveSheetIdx(row.representativeSheetIndex);
                                }
                              }}
                              title={`${sheetNumsTitle} — ${__tr('Click or press Enter to view sheet', 'nestOverview')}`}
                            >
                              <td className="col-ov-sheet">
                                <span className="nest-ov-sheet-label">{row.sheetLabel}</span>
                              </td>
                              {(sheetOverview.hasAnyMaterial || sheetOverview.hasAnyThickness) && (
                                <td className="col-ov-mat">
                                  <span className={`nest-ov-mat-pill nest-color-${matColorIdx % PALETTE_COUNT}`} title={matDisplay}>
                                    <span className="nest-mat-dot" aria-hidden="true" />
                                    <span className="nest-ov-mat-text">{matDisplay}</span>
                                  </span>
                                </td>
                              )}
                              <td className="col-ov-size mono">
                                {formatOverviewNumber(row.width, Math.abs(row.width - Math.round(row.width)) < 1e-4 ? 0 : dimPrec, lang)} × {formatOverviewNumber(row.height, Math.abs(row.height - Math.round(row.height)) < 1e-4 ? 0 : dimPrec, lang)} {doc.settings.units}
                              </td>
                              <td className="col-ov-parts">
                                <div className="nest-ov-parts-list">
                                  {row.parts.map((entry) => {
                                    const cIdx = partColorMap.get(entry.partId) ?? Math.max(0, entry.partNumber - 1);
                                    const isHi = hoveredPartId === entry.partId;
                                    return (
                                      <span
                                        key={entry.partId}
                                        data-testid="nest-sheet-part-chip"
                                        className={`nest-sheet-part-chip nest-color-${cIdx % PALETTE_COUNT}${isHi ? ' highlighted' : ''}`}
                                        onMouseEnter={() => setHoveredPartId(entry.partId)}
                                        onMouseLeave={() => setHoveredPartId((prev) => (prev === entry.partId ? null : prev))}
                                        title={`#${entry.partNumber} ${entry.label} · ${formatOverviewNumber(entry.width, dimPrec, lang)}×${formatOverviewNumber(entry.height, dimPrec, lang)} ${doc.settings.units}`}
                                      >
                                        <span className="nest-sheet-part-dot" aria-hidden="true" />
                                        {entry.partNumber > 0 && <span className="nest-ov-part-num">#{entry.partNumber}</span>}
                                        <span className="nest-sheet-part-name">{overviewLabelMaps.chipNameByPartId.get(entry.partId) ?? entry.label}</span>
                                        <strong className="nest-sheet-part-qty">×{entry.countPerSheet}</strong>
                                      </span>
                                    );
                                  })}
                                </div>
                              </td>
                              <td className="col-ov-yield mono">
                                {formatOverviewNumber(row.utilizationPct, 1, lang)}%
                              </td>
                              <td
                                className="col-ov-scrap mono"
                                title={`${formatOverviewArea(row.scrapAreaPerSheet, lang)} ${sheetOverview.areaUnit}`}
                              >
                                {formatOverviewNumber(row.wastePct, 1, lang)}%
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* Material Totals Bar — always visible below rows */}
                {sheetOverview.materialTotals.length > 0 && (
                  <div className="nest-overview-totals" data-testid="nest-overview-totals" aria-label={__tr('Total by material', 'nestOverview')}>
                    <span className="nest-ov-totals-heading">{__tr('Total by material', 'nestOverview')}:</span>
                    <div className="nest-ov-totals-chips">
                      {sheetOverview.materialTotals.map((tot) => {
                        const matColorIdx = tot.material ? (materialColorIdxByName.get(tot.material) ?? 0) : 0;
                        const matName = tot.material
                          ? tot.thicknessLabel && !tot.material.toLowerCase().includes(tot.thicknessLabel.replace(/\s+/g, '').toLowerCase())
                            ? `${tot.material} · ${tot.thicknessLabel}`
                            : tot.material
                          : tot.thicknessLabel || __tr('Default', 'nestOverview');
                        const sheetUnitWord = __tr(tot.sheetCount === 1 ? 'sheet' : 'sheets', 'nestOverview');
                        const partUnitWord = __tr(tot.placedPartsCount === 1 ? 'part' : 'parts', 'nestOverview');
                        return (
                          <button
                            key={tot.key}
                            type="button"
                            data-testid="nest-overview-material-total"
                            data-material={tot.material || 'default'}
                            data-sheets={tot.sheetCount}
                            data-parts={tot.placedPartsCount}
                            className={`nest-ov-total-chip nest-color-${matColorIdx % PALETTE_COUNT}`}
                            onClick={() => {
                              if (tot.sheetIndices.length > 0) setActiveSheetIdx(tot.sheetIndices[0]);
                            }}
                            title={__tr('Click to view first sheet of this material', 'nestOverview')}
                          >
                            <span className="nest-mat-dot" aria-hidden="true" />
                            <span className="nest-ov-total-mat">{matName}</span>
                            <strong className="nest-ov-total-sheets">{tot.sheetCount} {sheetUnitWord}</strong>
                            <span className="nest-ov-total-sep" aria-hidden="true">·</span>
                            <span className="nest-ov-total-area mono">{formatOverviewArea(tot.totalArea, lang)} {sheetOverview.areaUnit}</span>
                            <span className="nest-ov-total-sep" aria-hidden="true">·</span>
                            <span className="nest-ov-total-parts">{tot.placedPartsCount} {partUnitWord}</span>
                          </button>
                        );
                      })}
                      {sheetOverview.materialTotals.length > 1 && (
                        <span className="nest-ov-grand-total" data-testid="nest-overview-grand-total">
                          <strong>{__tr('Grand total', 'nestOverview')}:</strong>{' '}
                          {sheetOverview.totalSheets} {__tr(sheetOverview.totalSheets === 1 ? 'sheet' : 'sheets', 'nestOverview')} ·{' '}
                          <span className="mono">{formatOverviewArea(sheetOverview.totalArea, lang)} {sheetOverview.areaUnit}</span> ·{' '}
                          {sheetOverview.totalPlacedParts} {__tr(sheetOverview.totalPlacedParts === 1 ? 'part' : 'parts', 'nestOverview')}
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {/* Unplaced Parts Callout — clearly separated */}
                {sheetOverview.unplacedParts.length > 0 && (
                  <div className="nest-overview-unplaced" data-testid="nest-overview-unplaced" role="alert">
                    <strong className="nest-ov-unplaced-title">
                      ⚠ {__tr('Unplaced parts', 'nestOverview')} ({sheetOverview.totalUnplacedParts}):
                    </strong>
                    <div className="nest-ov-unplaced-items">
                      {sheetOverview.unplacedParts.map((u) => (
                        <span
                          key={u.partId}
                          data-testid="nest-overview-unplaced-item"
                          className="nest-ov-unplaced-chip"
                          title={u.reason}
                        >
                          {u.partNumber > 0 && <span className="nest-ov-part-num">#{u.partNumber}</span>}
                          <span>{u.label}</span>
                          {u.material && <span className="nest-ov-unplaced-mat">({u.material})</span>}
                          <strong>×{u.unplacedCount}</strong>
                          <span className="nest-ov-unplaced-reason">— {u.reason}</span>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Interactive SVG Sheet Viewport */}
            <div
              id="nest-sheet-tabpanel"
              role="tabpanel"
              aria-labelledby={activeTabDomId}
              className="nest-canvas-wrap"
            >
              {(busy || previewInvalidReason !== null || (previewResult && !isPreviewFresh)) && (
                <div className="nest-busy-pill" role="status">
                  {busy
                    ? __tr('Packing parts in Web Worker…')
                    : previewInvalidReason === 'error'
                      ? __tr('Nesting failed — click Re-Nest to retry')
                      : previewInvalidReason === 'cancelled'
                        ? __tr('Preview stopped — click Re-Nest to refresh')
                        : __tr('Preview out of date — updating…')}
                </div>
              )}

              {hoveredPlacement && hoveredSize && (
                <div className="nest-hover-hud">
                  <strong>{partCustomNames[hoveredPlacement.partId]?.trim() || showPartLabel(hoveredPlacement.partLabel)}</strong>
                  <span>
                    {fmtUi(hoveredSize.width, dimPrec)} × {fmtUi(hoveredSize.height, dimPrec)} {doc.settings.units}
                  </span>
                  <span>{__tr("Rot:")} {hoveredPlacement.rotationDeg}°</span>
                  <span>
                    {__tr("Pos: (")}{fmtUi(hoveredPlacement.localX, dimPrec)}{fmtUi(0.5, 1).includes(',') ? '; ' : ', '}{fmtUi(hoveredPlacement.localY, dimPrec)})
                  </span>
                  {hoveredPlacement.nestedInHole && <span className="nest-tag chained">{__tr("Nested in Hole")}</span>}
                </div>
              )}

              {!previewResult || previewResult.sheetsUsed === 0 ? (
                <div className="nest-empty-canvas">
                  <div className="nest-empty-icon">▦</div>
                  <div>
                    {busy
                      ? __tr('Calculating optimal true-shape layout…')
                      : previewInvalidReason === 'cancelled'
                        ? __tr('Nesting preview cancelled — click Re-Nest to run again.')
                        : previewInvalidReason === 'error'
                          ? __tr('Nesting failed — check settings or click Re-Nest to retry.')
                          : remnantMode && !remnantOk
                            ? remnant && !remnant.ok
                              ? remnantProblemText(remnant, __tr, doc.settings.units, dimPrec)
                              : __tr('Pick the remnant outline on the canvas: click "Pick Objects on Canvas →".')
                          : composite.parts.length === 0
                            ? __tr('Live sheet preview appears here automatically as soon as parts are added.')
                            : totalRequestedCopies === 0 && onlyRemnantOffer
                              ? (
                                <span className="nest-remnant-offer" data-testid="nest-only-remnant-offer">
                                  {__trFmt('{label} looks like a remnant sheet, not a part. Nest the parts of the drawing on it instead.', { label: stripTrailingDims(onlyRemnantOffer.label) }, 'nestPrep')}{' '}
                                  <button type="button" className="mini-btn accent" data-testid="nest-only-remnant-go" onClick={() => nestOnSuspectRemnant(onlyRemnantOffer.suspect)}>
                                    {__tr('Nest on this remnant →', 'nestPrep')}
                                  </button>
                                </span>
                              )
                            : totalRequestedCopies === 0
                              ? __tr('All parts are disabled (Qty = 0) — set Qty >= 1 in the Parts sheet to nest.')
                              : !previewResult
                                ? __tr('Preparing sheet preview…')
                                : remnantMode
                                  ? __tr('No part fits on the remnant inside its margin. Lower the margin or gap, allow rotation, or pick a larger remnant.')
                                  : __tr('Parts exceed usable sheet dimensions — try a larger sheet preset or smaller sheet margin.')}
                  </div>
                </div>
              ) : (
                <div ref={bindSheetZoom} className="nest-svg-scroller" tabIndex={0} aria-label={__tr("2D Nesting Sheet Preview Viewport")}>
                  <svg
                    ref={previewSvgRef}
                    className={`nest-preview-svg ${!isPreviewFresh ? 'stale' : ''}`}
                    viewBox={svgScene.viewBox}
                    style={{
                      width: `${Math.round(previewZoom * 100)}%`,
                      height: `${Math.round(previewZoom * 100)}%`,
                    }}
                    role="img"
                    aria-label={__trFmt('2D Nesting Preview: {placed} parts on {sheets} sheets', { placed: previewResult.placedCount, sheets: previewResult.sheetsUsed })}
                  >
                    <defs>
                      <pattern
                        id="nestGridPat"
                        width={svgScene.gridStep}
                        height={svgScene.gridStep}
                        patternUnits="userSpaceOnUse"
                      >
                        <path
                          d={`M ${svgScene.gridStep.toFixed(svgDec)} 0 L 0 0 0 ${svgScene.gridStep.toFixed(svgDec)}`}
                          fill="none"
                          stroke="currentColor"
                          strokeOpacity="0.08"
                          strokeWidth="1"
                          vectorEffect="non-scaling-stroke"
                        />
                      </pattern>
                    </defs>

                    {visibleSheets.map((sh, renderIdx) => {
                      const shW = sh.width;
                      const shH = sh.height;
                      const shOffsetX = renderIdx * (shW + svgScene.gap);
                      const shPlacements = placementsBySheet.get(sh.sheetIndex) ?? [];
                      const labelFontSize = Math.max(shW, shH) * 0.022;
                      // At least about 11 px on screen, but never larger than the free band around the sheet allows.
                      // The SVG keeps its aspect ratio, so the tighter of width and height sets the scale.
                      const unitsPerPx = previewPx.w > 0 && previewPx.h > 0 ? Math.max(svgScene.vbW / previewPx.w, svgScene.vbH / previewPx.h) : 0;
                      const dimFontSize = Math.min(Math.max(shW, shH) * 0.032, Math.max(Math.max(shW, shH) * 0.017, 11 * unitsPerPx));
                      const minReadableFont = (Math.max(shW, shH) * 0.0075) / Math.max(0.5, previewZoom);
                      const rem = previewResult.remnant;
                      const remD = rem ? buildSvgPathWithHoles(rem.outerLocal, rem.holesLocal, shH, svgDec) : '';

                      return (
                        <g key={sh.sheetIndex} transform={`translate(${shOffsetX.toFixed(svgDec)}, 0)`}>
                          {rem ? (
                            <g data-testid="nest-remnant-outline">
                              <path d={remD} className="nest-svg-sheet-bg" fillRule="evenodd" />
                              <path d={remD} fill="url(#nestGridPat)" fillRule="evenodd" />
                              <path
                                d={remD}
                                fill="none"
                                className="nest-svg-sheet-border"
                                strokeWidth="2"
                                vectorEffect="non-scaling-stroke"
                              />
                            </g>
                          ) : (
                            <>
                              <rect x={0} y={0} width={shW} height={shH} className="nest-svg-sheet-bg" />
                              <rect x={0} y={0} width={shW} height={shH} fill="url(#nestGridPat)" />
                              <rect
                                x={0}
                                y={0}
                                width={shW}
                                height={shH}
                                fill="none"
                                className="nest-svg-sheet-border"
                                strokeWidth="2"
                                vectorEffect="non-scaling-stroke"
                              />
                            </>
                          )}

                          {!rem && renderMargin > 0 && shW > renderMargin * 2 && shH > renderMargin * 2 && (
                            <rect
                              x={renderMargin}
                              y={renderMargin}
                              width={shW - renderMargin * 2}
                              height={shH - renderMargin * 2}
                              fill="none"
                              stroke="var(--text-muted)"
                              strokeOpacity="0.45"
                              strokeDasharray="6 4"
                              strokeWidth="1"
                              vectorEffect="non-scaling-stroke"
                            />
                          )}

                          {(() => {
                            const svgTitle = layoutNestSheetTitle({
                              sheet: sh,
                              units: doc.settings.units,
                              dimPrec,
                              remnant: Boolean(rem),
                              lang,
                              preferredHeight: labelFontSize * 0.72,
                              maxWidth: shW * 0.96,
                              includeDimensions: false,
                            });
                            const svgFontSize = svgTitle.height / 0.72;
                            return (
                              <text x={0} y={-svgFontSize * 0.65} fontSize={svgFontSize} className="nest-svg-sheet-title">
                                {svgTitle.text}
                              </text>
                            );
                          })()}
                          <text
                            x={shW * 0.5}
                            y={shH + dimFontSize * 1.45}
                            textAnchor="middle"
                            fontSize={dimFontSize}
                            className="nest-svg-dim"
                          >
                            {fmtUi(shW, dimPrec)} {doc.settings.units}
                          </text>
                          <text
                            x={-dimFontSize * 0.9}
                            y={shH * 0.5}
                            textAnchor="middle"
                            fontSize={dimFontSize}
                            transform={`rotate(-90 ${(-dimFontSize * 0.9).toFixed(svgDec)} ${(shH * 0.5).toFixed(svgDec)})`}
                            className="nest-svg-dim"
                          >
                            {fmtUi(shH, dimPrec)} {doc.settings.units}
                          </text>

                          {shPlacements.map((pl) => {
                            const colorIdx = partColorMap.get(pl.partId) ?? 0;
                            const isHi =
                              hoveredPartId === pl.partId || hoveredPlacement?.placedEntityId === pl.placedEntityId;
                            const pathD = buildSvgPathWithHoles(pl.previewOuter, pl.previewHoles, shH, svgDec);
                            const extractedPart = extractedPartById.get(pl.partId);
                            const rawOwnName = partCustomNames[pl.partId]?.trim() || extractedPart?.partName?.trim();
                            const baseTag = rawOwnName
                              ? rawOwnName.length > 16
                                ? `${rawOwnName.slice(0, 15)}…`
                                : rawOwnName
                              : `#${colorIdx + 1}`;
                            const fullLabel = `${baseTag}${pl.rotationDeg !== 0 ? ` · ${pl.rotationDeg}°` : ''}`;
                            const shortLabel = baseTag;
                            const fallbackLabel = `#${colorIdx + 1}`;
                            const labelCandidates =
                              fullLabel !== shortLabel
                                ? shortLabel !== fallbackLabel
                                  ? [fullLabel, shortLabel, fallbackLabel]
                                  : [fullLabel, fallbackLabel]
                                : shortLabel !== fallbackLabel
                                  ? [shortLabel, fallbackLabel]
                                  : [fallbackLabel];
                            const fittedLabel = showPartLabels
                              ? fitPartLabelInContour(pl.previewOuter, pl.previewHoles, {
                                  candidates: labelCandidates,
                                  maxFontSize: Math.max(shW, shH) * 0.018,
                                  minFontSize: minReadableFont,
                                })
                              : null;

                            return (
                              <g
                                key={pl.placedEntityId}
                                tabIndex={-1}
                                className={`nest-svg-part nest-color-${colorIdx % PALETTE_COUNT} ${isHi ? 'highlighted' : ''}`}
                                onMouseEnter={() => {
                                  setHoveredPartId(pl.partId);
                                  setHoveredPlacement(pl);
                                }}
                                onMouseLeave={() => {
                                  setHoveredPartId(null);
                                  setHoveredPlacement(null);
                                }}
                              >
                                <path
                                  d={pathD}
                                  className="nest-svg-part-path"
                                  strokeWidth={isHi ? 2.4 : 1.4}
                                  strokeDasharray={pl.nestedInHole ? '4 2' : undefined}
                                  vectorEffect="non-scaling-stroke"
                                  fillRule="evenodd"
                                />
                                {pl.previewMarks && pl.previewMarks.length > 0 && (
                                  <path
                                    d={pl.previewMarks
                                      .map((m) => m.map((q, k) => `${k === 0 ? 'M' : 'L'}${q.x.toFixed(svgDec)} ${(shH - q.y).toFixed(svgDec)}`).join(' '))
                                      .join(' ')}
                                    className="nest-svg-mark"
                                    data-testid="nest-svg-mark"
                                    strokeWidth={1}
                                    strokeDasharray="3 2"
                                    vectorEffect="non-scaling-stroke"
                                    fill="none"
                                  />
                                )}
                                {fittedLabel && (
                                  <text
                                    x={fittedLabel.x}
                                    y={shH - fittedLabel.y}
                                    textAnchor="middle"
                                    dominantBaseline="central"
                                    fontSize={fittedLabel.fontSize}
                                    className="nest-svg-part-label"
                                  >
                                    {fittedLabel.text}
                                  </text>
                                )}
                              </g>
                            );
                          })}
                        </g>
                      );
                    })}
                  </svg>
                </div>
              )}
            </div>
          </section>
        </div>

        {fillStopNotice && (
          <div className="nest-fill-stop" data-testid="nest-fill-stop" role="status">
            <span>{fillStopNotice}</span>
            {canContinueFill && (
              <button type="button" className="mini-btn accent" data-testid="nest-fill-continue" onClick={continueFill}>
                {__tr('Continue filling')}
              </button>
            )}
          </div>
        )}

        {isPreviewFresh && previewResult && (marksNow || leftNow) && (
          <div className="nest-marks" data-testid="nest-marks" role="status">
            {marksNow && (
              <span data-testid="nest-marks-kept">
                {__tr('Follows the parts, not cut:', 'nestLayers')} {marksNow}
              </span>
            )}
            {leftNow && (
              <span data-testid="nest-marks-left" className="warn">
                ⚠ {__tr('Not in the cutting files:', 'nestLayers')} {leftNow}
              </span>
            )}
            {marksHaveText && (
              <label className="nest-marks-text">
                <span>{__tr('Marking text', 'nestLayers')}</span>
                <select
                  data-testid="nest-mark-text-as"
                  value={markTextAs}
                  onChange={(e) => setMarkTextAs(e.target.value === 'strokes' ? 'strokes' : 'text')}
                >
                  <option value="text">{__tr('as text', 'nestLayers')}</option>
                  <option value="strokes">{__tr('as lines', 'nestLayers')}</option>
                </select>
              </label>
            )}
          </div>
        )}

        {/* Footer Action Bar */}
        <div className="modal-footer nest-studio-footer">
          <div className="nest-status-text" data-testid="nest-status" role="status" aria-live="polite" title={statusMsg || undefined}>
            {confirmClosePending && externalSources.length > 0
              ? __trFmt('Added files: {count}. Press Esc again or choose “{action}” to close.',
                { count: externalSources.length, action: __tr("Discard &amp; Close") }, 'nestLayers')
              : statusMsg || (composite.parts.length > 0 && totalRequestedCopies > 0 && !previewResult && previewInvalidReason === null ? __tr('Preparing sheet preview…') : __tr('Ready.', 'nest'))}
          </div>
          <div className="nest-footer-actions">
            {priorNests && priorNests.ask.length > 0 && (
              <div className="nest-layer-pending-callout nest-prior-callout" data-testid="nest-prior-ask" role="alert">
                <span>
                  ⚠{' '}
                  {replaceChangedNest && priorNests.ask.some((r) => r.keptSheets > 0)
                    ? __trFmt('Apply replaces only the earlier copies of these parts. Earlier sheets removed: {gone}. Sheets with other parts that stay: {kept}. Objects you drew yourself stay.', {
                      gone: priorNests.ask.reduce((n, r) => n + r.goneSheets, 0),
                      kept: priorNests.ask.reduce((n, r) => n + r.keptSheets, 0),
                    }, 'nestPrior')
                    : replaceChangedNest
                    ? sheetsOf(priorNests.ask) === 1
                      ? __tr('Apply replaces the earlier nest (1 sheet). Objects you drew yourself stay.', 'nestPrior')
                      : __trFmt('Apply replaces the earlier nest ({count} sheets). Objects you drew yourself stay.', { count: sheetsOf(priorNests.ask) }, 'nestPrior')
                    : sheetsOf(priorNests.ask) === 1
                      ? __tr('These parts are already nested on 1 sheet in the drawing, and that nest was changed by hand or also holds other parts. Apply adds new sheets, and Sheets only writes them all.', 'nestPrior')
                      : __trFmt('These parts are already nested on {count} sheets in the drawing, and that nest was changed by hand or also holds other parts. Apply adds new sheets, and Sheets only writes them all.', { count: sheetsOf(priorNests.ask) }, 'nestPrior')}
                </span>
                <button
                  type="button"
                  className="mini-btn accent"
                  data-testid="nest-prior-replace-btn"
                  aria-pressed={replaceChangedNest}
                  onClick={() => setReplaceChangedNest((v) => !v)}
                >
                  {replaceChangedNest ? __tr('Keep the earlier nest', 'nestPrior') : __tr('Replace the earlier nest', 'nestPrior')}
                </button>
              </div>
            )}
            {priorNests && priorNests.replace.length > 0 && (
              <span className="nest-prep-chip" data-testid="nest-prior-replace" role="status">
                {sheetsOf(priorNests.replace) === 1
                  ? __tr('Apply replaces the earlier nest of the same parts (1 sheet).', 'nestPrior')
                  : __trFmt('Apply replaces the earlier nest of the same parts ({count} sheets).', { count: sheetsOf(priorNests.replace) }, 'nestPrior')}
              </span>
            )}
            {!groupHoles && (
              <span className="nest-prep-chip" data-testid="nest-holes-off-chip" role="status">
                ⚠{' '}
                {composite.detachedHoleCount > 0
                  ? __trFmt(
                      composite.detachedHoleCount === 1
                        ? '1 hole cut separately (plates without holes)'
                        : '{count} holes cut separately (plates without holes)',
                      { count: composite.detachedHoleCount },
                    )
                  : __tr('Holes off: plates cut without holes')}
              </span>
            )}
            {duplicateCount.total + duplicateCount.linked > 0 && (
              <span className="nest-prep-chip" data-testid="nest-prep-chip" role="status">
                ⚠ {prepCount(duplicateCount.total + duplicateCount.linked, '1 duplicate is cut twice', '{count} duplicates are cut twice')}
              </span>
            )}
            {pendingLayers.length > 0 && (
              <div className="nest-layer-pending-callout" data-testid="nest-layer-pending" role="alert">
                <span>
                  ⚠ {__trFmt('Layer {layer}: cut as holes or keep as marking?', { layer: pendingLayers.map((d) => d.layer).join(', ') }, 'nestLayers')}
                </span>
                <button
                  type="button"
                  className="mini-btn accent"
                  data-testid="nest-layer-jump-btn"
                  onClick={jumpToPendingLayerQuestion}
                >
                  {__tr('Answer ↑', 'nestLayers')}
                </button>
              </div>
            )}
            {exportSheetCount > 1 && (
              <>
                <span
                  className={`nest-export-note${typeof exportScopeNow === 'number' || exportMaterialScopeName ? ' warn' : ''}`}
                  data-testid="nest-export-sheets-note"
                  role="status"
                >
                  {typeof exportScopeNow === 'number' || exportMaterialScopeName ? '⚠ ' : ''}
                  {exportNote}
                </span>
                <select
                  className="nest-export-scope"
                  data-testid="nest-export-scope"
                  aria-label={__tr('Sheets in the DXF export', 'nestFiles')}
                  value={exportScopeSelectVal}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v.startsWith('mat:')) setExportScope(v as `mat:${string}`);
                    else setExportScope(parseNestExportScope(v));
                  }}
                >
                  {previewMaterialSheets.length >= 2 ? (
                    <>
                      <option value="each">
                        {__trFmt('All {sheets} sheets, one file per sheet (ZIP)', { sheets: exportSheetCount }, 'nestFiles')}
                      </option>
                      {previewMaterialSheets.map((mg) => (
                        <option key={`mat:${mg.name}`} value={`mat:${mg.name}`}>
                          {mg.sheetIndices.length === 1
                            ? __trFmt('Only {material} (1 sheet)', { material: mg.name }, 'nestMat')
                            : __trFmt('Only {material} ({sheets} sheets, ZIP)', { material: mg.name, sheets: mg.sheetIndices.length }, 'nestMat')}
                        </option>
                      ))}
                      <option value="combined">
                        {__trFmt('All {sheets} sheets in one file', { sheets: exportSheetCount }, 'nestFiles')}
                      </option>
                      {(previewResult?.sheets ?? []).map((sh) => (
                        <option key={`sheet-${sh.sheetIndex + 1}`} value={`sheet-${sh.sheetIndex + 1}`}>
                          {sh.material
                            ? __trFmt(
                                'Only {material} · sheet {n}',
                                { material: sh.material, n: sh.sheetIndex + 1 },
                                'nestMat',
                              )
                            : __trFmt('Only sheet {n}', { n: sh.sheetIndex + 1 }, 'nestFiles')}
                        </option>
                      ))}
                    </>
                  ) : (
                    nestExportScopeOptions(exportSheetCount, lang).map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))
                  )}
                </select>
              </>
            )}
            {unsafeExportBlock && (
              <span className="nest-export-note warn" data-testid="nest-unsafe-origin-block" role="alert">
                <button
                  type="button"
                  className="mini-btn"
                  data-testid="nest-use-drawing-coords"
                  onClick={() => handleExportSheetDxf(true)}
                >
                  {camUseDrawingCoordsButtonText(lang)}
                </button>
              </span>
            )}
            <button
              type="button"
              data-testid="nest-export-pdf-btn"
              className="mini-btn"
              disabled={applyDisabled}
              onClick={handleExportOverviewPdf}
              title={
                pendingLayers.length > 0
                  ? __trFmt('Answer the question about layer {layer} before export.', { layer: pendingLayers.map((d) => d.layer).join(', ') }, 'nestLayers')
                  : __tr('Download sheet overview PDF with sheet numbers and part counts')
              }
            >
              {__tr('Export PDF')}
            </button>
            <button
              type="button"
              data-testid="nest-export-csv-btn"
              className="mini-btn"
              disabled={applyDisabled}
              onClick={handleExportOverviewCsv}
              title={
                pendingLayers.length > 0
                  ? __trFmt('Answer the question about layer {layer} before export.', { layer: pendingLayers.map((d) => d.layer).join(', ') }, 'nestLayers')
                  : __tr('Download sheet overview CSV for Excel', 'nestOverview')
              }
            >
              {__tr('Export CSV', 'nestOverview')}
            </button>
            {previewResult?.remnant && (
              <label
                className="nest-check nest-remnant-outline-check"
                title={__tr('Put the remnant outline and its holes in the DXF on layer NEST_SHEET, dashed, to line up the plate. Desk2D never cuts or prints this layer; check that your laser program leaves it out too.', 'nestFiles')}
              >
                <input
                  type="checkbox"
                  data-testid="nest-opt-dxf-remnant-outline"
                  checked={remnantOutlineInDxf}
                  onChange={(e) => setRemnantOutlineInDxf(e.target.checked)}
                />
                <span>{__tr('Remnant outline in DXF (NEST_SHEET, not cut)', 'nestFiles')}</span>
              </label>
            )}
            <button
              type="button"
              data-testid="nest-export-dxf-btn"
              className="mini-btn"
              disabled={applyDisabled}
              onClick={() => handleExportSheetDxf(false)}
              title={
                pendingLayers.length > 0
                  ? __trFmt('Answer the question about layer {layer} before export.', { layer: pendingLayers.map((d) => d.layer).join(', ') }, 'nestLayers')
                  : __tr('Download the sheets zeroed at (0, 0) as clean DXF', 'nestFiles')
              }
            >
              {exportMaterial
                ? exportMaterial.sheetIndices.length > 1
                  ? `ZIP · ${exportMaterial.name}`
                  : __trFmt('Export DXF ({material})', { material: exportMaterial.name }, 'nestMat')
                : nestExportButtonLabel(exportScopeNow, exportSheetCount, lang)}
            </button>
            <button
              type="button"
              data-testid="nest-cancel-btn"
              className="mini-btn"
              onClick={() => onCloseRef.current()}
            >
              {__tr("Cancel")}
            </button>
            <button
              type="button"
              data-testid="nest-apply-btn"
              className="mini-btn accent nest-apply-btn"
              disabled={applyDisabled}
              onClick={handleApplyToDrawing}
              title={
                pendingLayers.length > 0
                  ? __trFmt('Answer the question about layer {layer} before export.', { layer: pendingLayers.map((d) => d.layer).join(', ') }, 'nestLayers')
                  : undefined
              }
            >
              {lang === 'da'
                ? placedCount > 0 ? `Overfør ${placedCount} ${placedCount === 1 ? 'emne' : 'emner'} til tegning` : 'Overfør til tegning'
                : placedCount > 0 ? __trFmt('Apply {count} Part(s) to Drawing', { count: placedCount }) : __tr('Apply to Drawing')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
