import { ShareReviewDialog } from './CompareDataDialogs';
import { dimensionPrecision } from './DimensionFormat';
import { formatNumberForInput } from './numberInputModel';
import { isImperialUnits } from '@core/coords';
import { PlotPreview } from './PlotPreview';
import { useStudioWindow } from './StudioWindow';
import { surfaceScale } from '@core/surfaceFinish';
import { PanelUndoContext, usePanelState } from './panelUndo';
import { plotRatio } from '@core/plotScale';
import type { PlotNotes } from '@core/plotText';
import { ProgressSettings } from './ProgressSettings';
import { progress as trackActivity } from '@core/progressMetrics';
import { useUiI18n, type UiI18nContextValue } from './UiLanguageContext';
import { useMyBlocks } from './useMyBlocks';
import { BlockChecklist, MB } from './BlockChecklist';
import { formatUi } from '../libs/core/i18n';
import { UNIT_NAMES } from '../libs/core/pasteUnits';
import { blocksToFetch, fetchUnits, importStatusOf } from '@export/myBlocks';
import { entityTypeLabel } from './entityTypeLabel';
import { StartupFields } from './QuickSetup';
import type { StartupPreferences } from '@core/startupPreferences';
import { useFieldHistory } from './useFieldHistory';
import { clearQuickBandHistory, getQuickBandPrefs, setQuickBandSuggestions, setQuickBandVisible, subscribeQuickBand } from '@core/quickBand';
import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { NumberInput } from './NumberInput';
import { DataLinkDialog } from './DataLinkDialog';
import { WorkingDrawingDialog } from './WorkingDrawingDialog';
import { clearDialogDraft, stashDialogDraft, useDialogDraft } from './dialogDrafts';
import { placementBlockedReason, type PlaceEntitiesRequest } from '../engine/annotatePlacement';
import { paperSpaceView } from '@core/paperSpaceView';
import { isMaterial, HatchPatternName, Point2D } from '@geom/index';
import {
  AppLanguage,
  type TypedCommaMode,
  AppUpdateMode,
  AppUpdateState,
  ApplyAppUpdateOptions,
  BlockDefinition,
  blockReferencesTarget,
  entityBBox,
  CAD_FILE_ASSOCIATION_DEFAULTS,
  CadAssociationExt,
  CadDocument,
  CadEntity,
  CadUnit,
  CameraState,
  CapturedSourceFile,
  COMMAND_CATALOG,
  countPalePlotColors,
  describeFileAssociationItem,
  readFileAssocSelection,
  leftDesk2DTypes,
  newlyDesk2DTypes,
  selectionKeyWith,
  settingsFileAssocView,
  DESK2D_MS_STORE_APP_URL,
  DefaultDrawingFormat,
  describeBlockContents,
  askedBlockFields,
  readAskEachCopy,
  DimStyle,
  DrawingSettings,
  type UnitChangeOptions,
  DwgCompareResult,
  EntityType,
  FEATURE_REGISTRY,
  FileAssociationStatusResponse,
  filterVisibleRibbonTabs,
  getFeatureGraduationSummary,
  getFeatureGroupLabel,
  getPreExportCheck,
  findDocumentTableFormulaErrors,
  type TableFormulaErrorHit,
  isPlotPrecheckIssue,
  plotPrecheckQuietLaser,
  getRibbonTabLabel,
  getTauriInvoke,
  getLocalizedHelpCategoryLabels,
  getLocalizedHelpQuickTopics,
  getVideosForHelpArticle,
  getVisibleHelpVideos,
  getVisibleRibbonTabs,
  HELP_CATEGORY_LABELS,
  HELP_QUICK_TOPICS,
  HELP_VIDEO_CHANNEL_URL,
  HelpArticleCategory,
  isCommandVisibleInUi,
  isFeatureEnabled,
  isFeatureGraduated,
  LayoutConfig,
  loadHelpLocale,
  NamedView,
  getManualDownloadSectionUrl,
  openAllowedUpdateUrl,
  openExternalHelpUrl,
  trFmt,
  PAPER_SIZES_MM,
  PaperSizeName,
  PlotAreaChoice,
  parseNumberExpr,
  recordUsageHelpArticle,
  RibbonTabId,
  searchHelpContent,
  HELP_ARTICLES,
  setRibbonTabVisibility,
  computeTableLayout,
  TableEntity,
  tUi,
  trBi,
  trUi,
  updateAssociativeArray,
  isValidTableName,
  resolveNewTableName,
  sameTableName,
  tableNameKey,
  nothingToPrintText,
  openLayersLabel,
  sheetPrintsNothing,
  createDefaultSettings,
  defaultTextHeightForUnits,
  hasExistingDimensions,
  isDrawingEmpty,
  dialogPointFromWorld,
  fitSheetViewportsToPaper,
  inspectLayoutViewports,
  PLOT_SCALE_PRESETS,
  resolveModelPlotLayout,
  assessTiledSheetGrid,
  buildModelPlotBaseLayout,
  formatPlotScaleLabel,
  isPureModelLayout,
  isViewportSheet,
  MODEL_PLOT_SOURCE_ID,
  plotPaperUnit,
  takesInchPaperSuggestion,
  resolveInitialPlotSource,
  resolvePlotArea,
  resolveModelSelectionArea,
  type PlotSourceId,
} from '@core/index';
import { sheetPrintsBorder, resizedSheetName, clearDemoTitleFields, defaultPublishLayouts, isPristineDefaultLayout, paperLayoutsForPublishing, resolveSheetTitle, typedSheetTitle, viewportScalesSummary } from '@core/paperSheet';
import { isStoredUserSheetTitle } from '@core/titleBlockFile';
import { drawingScaleOptions, formatDrawingScale } from '@core/drawingScale';

/** An estimated (Fit) scale in whole steps: ≈1:37 or ≈20:1. */
const roughScale = (s: number) => (s >= 1 ? Math.round(s) : 1 / Math.max(1, Math.round(1 / s)));
import { findOwnTitleBlock, titleBlockIsDefault } from '@core/titleBlockDetect';
import { sheetUpdateForPlot, pickPlotChoiceFields, type PlotMemoryHandle, type PlotRecall } from '@core/plotChoices';
import { OwnTitleBlockHint } from './OwnTitleBlockHint';
import { applyPlotFix, checkDimLegibility, plotScalesForLayout, formatPlotScaleText, normalizePlotScaleText, type DimFixEffect, type DimFixPlan, type DimScalePatch, MAX_PRINTED_DIM_TEXT_MM, MIN_PRINTED_DIM_TEXT_MM, otherSheetDims, parsePlotScaleText, planDimFix, sheetDimUses, TARGET_PRINTED_DIM_TEXT_MM } from '@core/dimLegibility';
import type { AssociativeArrayMeta } from '@core/index';
import { evaluateFieldText, evaluateTableFormulas, HostHistoryState, parseCsvToTableData, tableDefaultDecimalSeparator, UndoControlMode } from '@scripting/index';
import type { InteractiveConstraintPickSpec } from '@parametric/index';
import { checkSheetFit, computeTiledPdfGrid, modelPlotExtents, suggestInchPaper, windowSheetViewport } from '@export/index';
import { inspectNestExport, nestSheetsOnlyDoc } from '@cam/index';
import { suggestMetricSheet, takesMetricSheetSuggestion } from '@export/metricPaper';
import { NestExportChoice } from './NestExportChoice';
import { getRasterImageReadyRev, renderPlotPreview, subscribeRasterImageReady, type UxCanvasOverlay } from '@renderer/index';
import { V3DialogName, V3Dialogs } from './V3Dialogs';
import { isAppRenderedDialog } from './appRenderedDialogs';
import type { CompareSession } from './CompareResultsPanel';
import type { CompareFileFacts } from '@core/compareOrder';
import { AnonBlocksSection, DynamicGripsSection } from './BlockXrefPanels';
import type { ActiveCommandState } from '../engine/commandRunner';
import type { WBlockRequest } from '../engine/blockXrefCommands';
import type { StandardPartKind } from '@niche/index';
import { isStandardPartBlockName } from '@niche/standardParts';
import { blockInsertScale, sharedCopyScale, symbolUnitScale } from '@core/v4SymbolLibrary';
import { FeedbackDialog } from './FeedbackDialog';
import { interceptFeedbackDismiss } from './feedbackDismissGuard';
import { SuperHatchDialog } from './SuperHatchDialog';
import { UnfoldDialog } from './UnfoldDialog';
import { FingerBoxDialog } from './FingerBoxDialog';
import type { SuperHatchOptions } from '@core/index';
import { PackageExportDialog } from './PackageExportDialog';
import { nestSheetsStaleKerf, refreshStaleKerfToolpaths, staleKerfRefreshedLog, type KerfRefreshResult } from '@cam/kerfCutFile';
import { clippedView } from './sheetView';
import { PdfExportButton } from './PdfExportButton';
import { UpdateDialog } from './UpdateDialog';
import { HatchGallery, HatchPatternSvg, usePatternLabel } from './HatchGallery';
import { getActiveAnnotationScale } from '@core/annotationOps';
import {
  materialUnitScale,
  formatHatchNumber,
  formatHatchPatternSize,
  hatchDrawingToPaper,
  hatchFieldNumber,
  hatchPaperScales,
  hatchPaperToDrawing,
  hatchPaperUnit,
  hatchPatternSize,
  hatchAreaOf,
  hatchScaleForSize,
  suggestHatchScale,
  type HatchArea,
} from '@core/hatchSize';
import {
  getHelpFunctions,
  helpVideoPath,
  groupHelpFunctions,
  type HelpFunction,
  type HelpPlace,
  type HelpPlaceContext,
  placeSteps,
  searchHelpFunctionsWithPreview,
  withoutEndStop,
} from '@core/helpButtons';
import { HelpButtonFace, HelpFunctionCard, HelpFunctionRow, HelpPlacePath, HelpVideoPath, useNarrowHelpRibbon } from './HelpButtonsView';
import { requestRibbonReveal } from './ribbonReveal';

export interface BlockCreateDraft {
  explicitBase?: boolean;
  name: string;
  desc: string;
  bx: number;
  by: number;
  convert: boolean;
}

export type ActiveDialog =
  | null
  | 'workingDrawing'
  | 'plot'
  | 'saveAs'
  | 'batchExport'
  | 'renameDrawing'
  | 'v4Studio'
  | 'camStudio'
  | 'v5Studio'
  | 'dataLink'
  | 'nesting'
  | 'engrave'
  | 'splitParts'
  | 'laserClean'
  | 'unfold'
  | 'fingerBox'
  | 'aiToLaser'
  | 'array'
  | 'block'
  | 'insert'
  | 'bedit'
  | 'hatch'
  | 'units'
  | 'defaultApps'
  | 'qselect'
  | 'mtext'
  | 'table'
  | 'find'
  | 'views'
  | 'calc'
  | 'help'
  | 'feedback'
  | 'superhatch'
  | 'shareViewer'
  | 'package'
  | 'update'
  | V3DialogName;

/** Every dialog except Save As, which only opens with the tab it saves (App.tsx openSaveAsFor, #176). */
export type ModalDialog = Exclude<ActiveDialog, 'saveAs'>;

const V3_DIALOG_SET = new Set<string>([
  'parameters', 'constraints', 'scripting', 'compare', 'count', 'extract',
  'palettes', 'tolerance', 'styles', 'xref', 'trace', 'layouts',
  'spell', 'aliases', 'field', 'attributes', 'preflight', 'wireReport', 'wblock',
]);

export type MTextDraft = {
  explicitHeight?: boolean;
  text: string;
  px: number;
  py: number;
  height?: number;
  width?: number;
  rot?: number;
};

interface DialogsProps {
  dialog: ActiveDialog;
  dialogTab?: string;
  /** Editable prefill for the Feedback dialog when opened from the error-report prompt. */
  feedbackInitialDescription?: string;
  onReportUpdate?: (description: string) => void;
  doc: CadDocument;
  otherDocs: CadDocument[];
  otherTabIds?: string[];
  currentTabIndex?: number;
  previousCompare?: CompareSession;
  /** DWG Compare: what each tab knows about its file (current tab, then the other tabs in otherDocs order). */
  compareFacts?: { current: CompareFileFacts; others: CompareFileFacts[] };
  compareOpened?: { tabId: string; n: number } | null;
  selectedIds: Set<string>;
  cursorWorld: Point2D;
  onClose: () => void;
  onSaveReview: (selected: ReadonlySet<CadEntity>) => void;
  /** `nestChoice`: the Sheets only / Whole drawing answer given in the PDF dialog after 2D Nesting. */
  onExportPdf: (layout: LayoutConfig, nestChoice?: 'sheets' | 'whole', plotArea?: PlotAreaChoice, update?: LayoutConfig, names?: { footer?: string; fileSheet?: string }) => void;
  /** Start interactive 2-corner window pick on Model Space, returning to the PDF dialog on completion or Esc. */
  onStartPlotWindowPick?: (returnDialogTab?: string) => void;
  /** Consumed once when returning to the PDF dialog after picking a window on the canvas. */
  pendingPlotWindow?: { minX: number; minY: number; maxX: number; maxY: number } | null;
  onConsumePendingPlotWindow?: () => void;
  onSaveLayout: (layout: LayoutConfig) => void;
  onUndo?: () => void;
  onApplyRectArray: (rows: number, cols: number, rowSp: number, colSp: number) => void;
  onApplyPolarArray: (center: Point2D, count: number, fillDeg: number, rotateItems: boolean) => void;
  onApplyPathArray: (pathEntityId: string, mode: 'count' | 'distance', value: number, align: boolean) => void;
  /** ARRAYEDIT: update an existing associative array from the same Array dialog (dialogTab `edit:<arrayId>`). */
  onUpdateArray?: (arrayId: string, patch: Partial<AssociativeArrayMeta>) => void;
  onCreateBlock: (name: string, description: string, basePoint: Point2D, convertSelection: boolean, allowRedefine?: boolean) => void;
  onInsertBlock: (name: string, pos: Point2D, scaleX: number, scaleY: number, rotDeg: number, fieldValues?: Record<string, string>) => void;
  onStartPlaceBlock?: (
    name: string,
    scaleX: number,
    scaleY: number,
    rotDeg: number,
    fieldEntry?: { values: Record<string, string>; ask: boolean },
  ) => void;
  /** Insert Block › My Blocks: place a block kept on this computer (scale before the unit conversion). */
  onStartPlaceMyBlock?: (entryId: string, scaleX: number, scaleY: number, rotDeg: number) => void;
  /** Insert Block › Fetch blocks from a file: read a DWG, DXF or .f2d (with OPEN's readers, without opening it). */
  onReadBlockFile?: (file: File) => Promise<CadDocument>;
  /** Fetch the ticked blocks of that file into the drawing (one Undo); returns their names in the drawing. */
  onFetchBlocks?: (source: CadDocument, names: readonly string[], choice: 'replace' | 'keep', fileName: string) => { roots: string[]; inner: string[] } | null;
  onStartPlaceSymbol?: (block: BlockDefinition, displayName: string, scale: number, rotDeg: number) => void;
  /** Canvas-first placement with ghost + OSNAP for annotation objects built in a dialog. */
  onPickUnfold?: (prompt: string) => void;
  onStartPlaceEntities?: (req: PlaceEntitiesRequest) => void;
  /** Section Styles: "Select Objects on Canvas →" pick, then the Section tab reopens. */
  onStartSectionStylePick?: () => void;
  onStartConstrainPick?: (spec: InteractiveConstraintPickSpec, preselectedIds?: readonly string[]) => void;
  /** Parametric panels: constraint selected on canvas, and selecting one from a list. */
  selectedConstraintId?: string | null;
  onFocusConstraint?: (constraintId: string) => void;
  onStartBlockPick?: (draft?: BlockCreateDraft) => void;
  onStartBlockPickBase?: (draft: BlockCreateDraft) => void;
  blockCreateDraft?: BlockCreateDraft | null;
  mtextDraft?: MTextDraft | null;
  onStartMTextPickPoint?: (draft: MTextDraft) => void;
  /** From the PDF dialog: the item to check and the dialog choices to restore (dialogTab `return`). */
  /** Open the Pre-Export Check; `fromPlot` shows its way back to the PDF dialog. */
  onOpenPreExportCheck?: (focusKey?: string, fromPlot?: boolean, returnSourceId?: PlotSourceId) => void;
  /** Jump straight to a table formula error cell from PlotModal without opening another dialog. */
  onJumpToTableError?: (hit: TableFormulaErrorHit) => void;
  /** Open Plot Styles (CTB/STB) from inside PlotModal and return with choices intact. */
  onOpenPlotStylesFromPlot?: (sourceId: PlotSourceId) => void;
  /** Return from Plot Styles (PLOTSTYLE) back to PlotModal on the same source. */
  onReturnToPlot?: (sourceId: string) => void;
  /** The PDF dialog's choices for the active drawing (kept per drawing while the app runs). */
  plotMemory?: PlotMemoryHandle;
  onOpenSymbolLibrary?: () => void;
  onOpenStandardParts?: (kind?: StandardPartKind) => void;
  onOpenCreateBlock?: () => void;
  onUpdateBlock: (oldName: string, nextBlock: BlockDefinition) => void;
  onDeleteBlock: (name: string) => void;
  onEnterBedit: (blockName: string) => void;
  /** Start a prepared interactive canvas command (field/grip placement, XCLIP, WBLOCK base point...). */
  onStartCommandState?: (state: ActiveCommandState) => void;
  /** Write a WBLOCK file (block / selection / drawing) from the WBLOCK dialog. */
  onWBlockExport?: (req: WBlockRequest) => void;
  /** Currently active in-canvas BEDIT block name (used to prevent self-referencing block inserts) */
  activeBeditBlock?: string | null;
  startup?: StartupPreferences;
  onSaveStartup?: (prefs: StartupPreferences) => void;
  defaultDrawingFormat: DefaultDrawingFormat;
  onUpdateDefaultDrawingFormat: (format: DefaultDrawingFormat) => void;
  showPreviewFeatures: boolean;
  onUpdateShowPreviewFeatures: (enabled: boolean) => void;
  onConfirmArrayCopy?: (message: string) => Promise<boolean>;
  hiddenRibbonTabs: readonly RibbonTabId[];
  onUpdateHiddenRibbonTabs: (hiddenTabs: RibbonTabId[]) => void;
  commandLearningHints: boolean;
  onUpdateCommandLearningHints: (enabled: boolean) => void;
  /** "Comma on the command line" (#252); null = not chosen yet (x,y applies). */
  commandComma?: TypedCommaMode | null;
  onUpdateCommandComma?: (mode: TypedCommaMode) => void;
  /** Academy Mode (Preview, off by default). */
  academyMode?: boolean;
  onUpdateAcademyMode?: (enabled: boolean) => void;
  appUpdate?: AppUpdateState;
  updateTelemetryConsent?: boolean;
  usageCounterEnabled?: boolean;
  hasUnsavedWork?: boolean;
  hasActiveBedit?: boolean;
  hasDrawingVersions?: boolean;
  hasAutosave?: boolean;
  onUpdateAppUpdateMode?: (mode: AppUpdateMode) => void;
  onUpdateTelemetryConsent?: (enabled: boolean) => void;
  onUpdateUsageCounterEnabled?: (enabled: boolean) => void;
  onCheckAppUpdates?: () => void;
  onApplyAppUpdate?: (options?: ApplyAppUpdateOptions) => void;
  onSkipAppUpdate?: () => void;
  onOpenFile?: () => void;
  onOpenUpdateDialog?: () => void;
  onSaveAllDrawings?: () => boolean | Promise<boolean>;
  uiLang?: AppLanguage;
  fileAssocStatus: FileAssociationStatusResponse | null;
  fileAssocLoading: boolean;
  fileAssocBusy: boolean;
  fileAssocMessage: string | null;
  suppressDefaultAppPrompt: boolean;
  onRefreshFileAssociations: () => void;
  onApplyFileAssociations: (
    extensions: CadAssociationExt[],
    openWindowsSettingsOnLock?: boolean,
  ) => Promise<FileAssociationStatusResponse | null>;
  onOpenWindowsDefaultApps: (keptExts?: readonly string[], pendingExts?: readonly string[]) => void;
  onUpdateSuppressDefaultAppPrompt: (suppressed: boolean) => void;
  onUpdateSettings: (patch: Partial<DrawingSettings>, opts?: UnitChangeOptions) => void;
  onUpdateDimStyle: (patch: Partial<DimStyle>) => void;
  onOpenDimStyles?: () => void;
  onUxOverlayChange?: (overlay: UxCanvasOverlay | null) => void;
  onSelectIds: (ids: Set<string>) => void;
  onSwitchSpace?: (space: string) => void;
  onCreateMText: (text: string, pos: Point2D, height: number, width: number, rotDeg: number, standard?: boolean) => void;
  onCreateTable: (table: Omit<TableEntity, 'id' | 'type' | 'layer' | 'color' | 'linetype' | 'lineweight' | 'ltscale'>) => void;
  onSaveView: (name: string) => void;
  onRestoreView: (cam: CameraState) => void;
  onDeleteView: (id: string) => void;
  onCommitDoc: (
    patch: (d: CadDocument) => CadDocument,
    pushUndo?: boolean,
    opts?: { preFinalized?: boolean; onOutcome?: (applied: boolean) => void },
  ) => void;
  onLog: (lines: string[]) => void;
  /** SUPERHATCH dialog → canvas steps (fill areas / pick item geometry) and direct fill of selected shapes. */
  onStartSuperHatchFill?: (opts: SuperHatchOptions, pending: Record<string, BlockDefinition>) => void;
  onStartSuperHatchPickItem?: () => void;
  onSuperHatchFillSelected?: (opts: SuperHatchOptions, pending: Record<string, BlockDefinition>, areas: Point2D[][][]) => void;
  onAttachXrefFile: () => void;
  onReloadXrefFile: (xrefId: string) => void;
  onReloadAllXrefs?: () => void;
  lispEnv?: Map<string, unknown>;
  /** ALIASEDIT: user-wide shortcuts + loaded LISP commands. */
  userAliases?: Record<string, string>;
  userAliasesActive?: boolean;
  onSetUserAliases?: (next: Record<string, string>) => void;
  lispCommands?: Record<string, string>;
  undoStack?: CadDocument[];
  redoStack?: CadDocument[];
  hostHistory?: HostHistoryState;
  onApplyScriptHistory?: (
    doc: CadDocument,
    undoStack: CadDocument[],
    redoStack: CadDocument[],
    undoMeta?: { undoGroupStarts?: number[]; undoMarks?: number[]; undoControl?: UndoControlMode; undoAuto?: boolean },
  ) => void;
  onUpdateUndoMeta?: (undoMeta: { undoGroupStarts?: number[]; undoMarks?: number[]; undoControl?: UndoControlMode; undoAuto?: boolean }) => void;
  onRegisterLispCommands: (cmds: Record<string, string>, nextEnv: Map<string, unknown>) => void;
  onSetCompareOverlay: (res: DwgCompareResult | null) => void;
  onSetCompareSession?: (session: CompareSession | null) => void;
  onStartPlaceTable?: (table: TableEntity, label: string) => void;
  onZoomWindow?: (p1: Point2D, p2: Point2D, options?: { onlyIfClipped?: boolean }) => void;
  onStartDialogPick?: (dialog: 'extract' | 'count' | 'workingDrawing') => void;
  onDownloadBlob: (blob: Blob, filename: string) => void;
  onRunHostAction?: (action: string, overrideDoc?: CadDocument, keepDirty?: boolean) => void;
  onRunCommand?: (cmd: string) => void;
  /** Pre-BEDIT exportable document so PUBLISH always exports the real drawing, not temporary block-editor canvas */
  exportDoc?: CadDocument;
  theme?: 'dark' | 'light';
  activeCommandName?: string | null;
  /** HATCH: the hatch the running HATCH command made last; the hatch settings suggest a scale for its area. */
  lastHatchId?: string | null;
  lastOpenedSourceFile?: CapturedSourceFile | null;
  /** File name shown on the active drawing tab, for the feedback dialog's "your drawing" option. */
  activeTabFileName?: string | null;
  /** The most recent file whose import failed (offered as an opt-in feedback attachment). */
  failedOpenFile?: CapturedSourceFile | null;
  onFailedOpenReported?: () => void;
  onCaptureCanvasPng?: () => string | null;
  onOpenFeedback?: (mode?: 'bug' | 'feature') => void;
}

const ENTITY_TYPES: EntityType[] = [
  'line', 'polyline', 'circle', 'arc', 'ellipse', 'spline', 'mline', 'wipeout', 'table', 'image', 'pdfunderlay', 'hatch', 'gradient', 'region', 'dimension', 'tolerance', 'arctext', 'text', 'mtext', 'leader', 'insert', 'xref', 'point', 'xline', 'ray', 'donut',
];

/**
 * Mark a Ribbon/header button that got focus back after the Feedback dialog was opened or closed with the mouse, so App
 * keeps the Wave 0 CAD keyboard contract: Enter/Space repeat the last command instead of re-clicking it and letters go
 * to the CLI (a key press makes the button :focus-visible, so App can't tell by itself). The mark goes when focus
 * really leaves the button — not on a window switch, after which the browser hands focus straight back — and, should
 * a blur ever be missed, on the next time the button is focused.
 */
const pointerFocusCleanups = new WeakMap<HTMLElement, () => void>();
function markPointerFocus(btn: HTMLElement) {
  pointerFocusCleanups.get(btn)?.();
  let awayWithWindow = false;
  const clear = () => {
    btn.removeAttribute('data-d2d-pointer-focus');
    btn.removeEventListener('blur', onBlur);
    btn.removeEventListener('focus', onFocus);
    pointerFocusCleanups.delete(btn);
  };
  const onBlur = () => {
    if (document.activeElement === btn) awayWithWindow = true;
    else clear();
  };
  const onFocus = () => {
    if (awayWithWindow) awayWithWindow = false;
    else clear();
  };
  btn.setAttribute('data-d2d-pointer-focus', '');
  btn.addEventListener('blur', onBlur);
  btn.addEventListener('focus', onFocus);
  pointerFocusCleanups.set(btn, clear);
}

export const Dialogs: React.FC<DialogsProps> = (props) => {
  const { dialog, doc, selectedIds, cursorWorld, onClose } = props;
  // papirrum-skriv: MTEXT and INSERT place on the active sheet, so they see its view (paper mm, 3.5 mm text, no UCS).
  const sheetDialogDoc = doc.activeSpace !== 'model' ? (paperSpaceView(doc) ?? doc) : doc;
  const cardRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const openerWasKeyboardRef = useRef(false);
  const openerDialogRef = useRef<string | null>(null);
  // Feedback returns focus to the control that opened it however it was opened. By the time this effect runs the
  // dialog has already focused its own first field, so remember (a) the element that handed focus to a modal and
  // (b) the last clicked control — Ribbon/QAT buttons blur themselves after a mouse click so typed CAD commands
  // reach the CLI, which leaves nothing focused to hand over.
  const focusHandedToModalRef = useRef<{ el: HTMLElement; at: number; pointer?: boolean } | null>(null);
  const lastClickedControlRef = useRef<{ el: HTMLElement; at: number; pointer?: boolean } | null>(null);
  const openerWasPointerRef = useRef(false);
  const openedAtRef = useRef(0);
  useEffect(() => {
    const inModal = (el: Element | null) => Boolean(el?.closest?.('.modal-backdrop'));
    const onClickCapture = (e: MouseEvent) => {
      const el = (e.target as Element | null)?.closest?.<HTMLElement>('button, [role="button"], a[href]');
      if (el && !inModal(el)) lastClickedControlRef.current = { el, at: performance.now(), pointer: e.detail > 0 };
    };
    const onFocusOutCapture = (e: FocusEvent) => {
      const from = e.target as HTMLElement | null;
      if (from instanceof HTMLElement && !inModal(from) && inModal(e.relatedTarget as Element | null)) {
        focusHandedToModalRef.current = { el: from, at: performance.now() };
      }
    };
    document.addEventListener('click', onClickCapture, true);
    document.addEventListener('focusout', onFocusOutCapture, true);
    return () => {
      document.removeEventListener('click', onClickCapture, true);
      document.removeEventListener('focusout', onFocusOutCapture, true);
    };
  }, []);

  // Accessible modal focus management: focus first control inside modal, trap Tab, restore focus on close!
  // Dialogs App.tsx draws itself (studios, Save As, Rename…) mount their own backdrop and card: nothing here for them.
  const isExternalDialog = isAppRenderedDialog(dialog);
  const isOwnedDialog = Boolean(dialog && !isExternalDialog);
  const [modalTitleId, setModalTitleId] = useState<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!isOwnedDialog || !cardRef.current) {
      setModalTitleId(undefined);
      return;
    }
    const heading = cardRef.current.querySelector<HTMLElement>(
      '.modal-header h1, .modal-header h2, .modal-header h3, h1, h2, h3',
    );
    if (!heading) {
      setModalTitleId(undefined);
      return;
    }
    if (!heading.id) heading.id = 'desk2d-modal-title';
    setModalTitleId(heading.id);
  }, [isOwnedDialog, dialog, props.dialogTab]);
  useLayoutEffect(() => {
    if (!isOwnedDialog) {
      const opener = openerRef.current;
      const restoreToHeaderBtn = Boolean(opener?.closest?.('.cad-header, .cad-ribbon'));
      // Feedback always returns focus to its trigger (WCAG). Other dialogs keep the CAD-first rule: a mouse-opened
      // Ribbon/header button does not take focus back. After a mouse close the restored button is not
      // :focus-visible, so App still sends typed commands to the CLI and Enter repeats the last command.
      const alwaysReturn = openerDialogRef.current === 'feedback';
      // A trigger that is gone, hidden, disabled or inert is skipped: focus stays where the app left it — except for
      // Feedback, which then falls back to the command line (e.g. opened from Help, or from a notice that closed).
      const isUsable = (el: HTMLElement | null): el is HTMLElement =>
        el !== null &&
        document.contains(el) &&
        el.getClientRects().length > 0 && // rendered (offsetParent is null for position: fixed)
        !el.matches(':disabled') && // also covers a disabled <fieldset> ancestor
        !['hidden', 'collapse'].includes(window.getComputedStyle(el).visibility) &&
        !el.closest('[inert], details:not([open])');
      let restored = false;
      if (isUsable(opener) && (alwaysReturn || !restoreToHeaderBtn || openerWasKeyboardRef.current)) {
        opener.focus();
        restored = document.activeElement === opener;
        if (restored && alwaysReturn && restoreToHeaderBtn && (openerWasPointerRef.current || !opener.matches(':focus-visible'))) {
          markPointerFocus(opener);
        }
      }
      if (alwaysReturn && !restored) {
        const cli = document.querySelector<HTMLElement>('input.cli-input');
        if (isUsable(cli)) cli.focus();
      }
      openerRef.current = null;
      openerWasKeyboardRef.current = false;
      openerWasPointerRef.current = false;
      openerDialogRef.current = null;
      // Signals belong to one opening: a later opening must never reuse this one's evidence.
      focusHandedToModalRef.current = null;
      lastClickedControlRef.current = null;
      return;
    }
    const active = document.activeElement as HTMLElement | null;
    let opener = active;
    const openedAt = performance.now();
    // Switched here from another dialog: Help → "Report Bug" (the real trigger lived in Help and is gone), or the
    // non-modal docked Parameters/Constraints panel, beside which ⚑ and the CLI stay usable.
    const switchedFromDialog = openerDialogRef.current !== null && openerDialogRef.current !== dialog;
    let pointerOpen = false;
    if (dialog === 'feedback' && (switchedFromDialog || !active || active === document.body || cardRef.current?.contains(active))) {
      // The newest signal from the last second wins — and after a switch only one newer than the previous dialog's
      // opening (the click that opened Help did not open this Feedback; clicks inside a modal are never recorded).
      const notBefore = switchedFromDialog ? openedAtRef.current : -Infinity;
      // The newest signal is the trigger even if it has just unmounted (e.g. a notice's "Review & send…" button):
      // then there is no trigger to return to and close falls back to the CLI — never to an older signal.
      const candidates = [focusHandedToModalRef.current, lastClickedControlRef.current]
        .filter((r): r is { el: HTMLElement; at: number; pointer?: boolean } =>
          Boolean(r && openedAt - r.at < 1000 && r.at > notBefore),
        )
        .sort((x, y) => y.at - x.at);
      if (candidates.length > 0) {
        const newest = candidates[0].el;
        opener = document.contains(newest) ? newest : null;
        pointerOpen = candidates.some((c) => c.el === newest && c.pointer);
      } else if (switchedFromDialog) {
        // Keep the previous dialog's own trigger if it is a real control outside the modals, else none (→ CLI).
        const prev = openerRef.current;
        opener = prev && prev !== document.body && !prev.closest('.modal-backdrop') ? prev : null;
        pointerOpen = openerWasPointerRef.current;
      } else {
        opener = null;
      }
    }
    openerRef.current = opener;
    openerWasPointerRef.current = pointerOpen;
    openedAtRef.current = openedAt;
    openerDialogRef.current = dialog;
    openerWasKeyboardRef.current = Boolean(active?.matches?.(':focus-visible'));
    const card = cardRef.current;
    if (!card) return;
    const getVisibleFocusable = () =>
      Array.from(
        card.querySelectorAll<HTMLElement>(
          'a[href], input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])',
        ),
      ).filter((el) => {
        const st = window.getComputedStyle(el);
        return st.display !== 'none' && st.visibility !== 'hidden' && el.offsetParent !== null && !el.closest('[inert], details:not([open])');
      });

    const focusable = getVisibleFocusable();
    // A panel can name its starting control with data-autofocus ("select" also selects its text).
    const marked = focusable.find((el) => el.hasAttribute('data-autofocus'));
    const firstPreferred = marked ?? focusable.find((el) => el.tagName !== 'BUTTON') ?? focusable[0] ?? card;
    const focusStart = () => {
      firstPreferred.focus();
      if (marked instanceof HTMLInputElement && marked.dataset.autofocus === 'select') marked.select();
    };
    focusStart();
    // A dialog opened from a canvas mouse-down loses focus to the browser's default mouse-down handling;
    // restore it once unless the user has since interacted with another control or the canvas.
    const refocusGuard = new AbortController();
    const refocusRaf = window.requestAnimationFrame(() => {
      refocusGuard.abort();
      if (!card.contains(document.activeElement)) focusStart();
    });
    const cancelRefocus = () => {
      window.cancelAnimationFrame(refocusRaf);
      refocusGuard.abort();
    };
    document.addEventListener('pointerdown', cancelRefocus, { capture: true, signal: refocusGuard.signal });
    document.addEventListener('keydown', cancelRefocus, { capture: true, signal: refocusGuard.signal });

    const onKeyDown = (e: KeyboardEvent) => {
      // Docked parametric panels are non-modal: no Tab focus trap.
      if (e.key !== 'Tab' || dialog === 'parameters' || dialog === 'constraints') return;
      const items = getVisibleFocusable();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      // Focus on the card itself (e.g. after clicking static text): Tab / Shift+Tab must still wrap inside.
      if (document.activeElement === card) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    card.addEventListener('keydown', onKeyDown);
    return () => {
      cancelRefocus();
      card.removeEventListener('keydown', onKeyDown);
    };
  }, [dialog, isOwnedDialog]);

  if (!dialog || isExternalDialog) return null;

  // Parametric panels stay docked & non-modal so the drawing (and its live re-solve) stays visible and clickable.
  const docked = dialog === 'parameters' || dialog === 'constraints';
  const updateInstallLocked = dialog === 'update' && props.appUpdate?.status === 'installing';

  return (
    <div
      className={`modal-backdrop${docked ? ' modal-docked-host' : ''}`}
      onMouseDown={
        docked || updateInstallLocked
          ? undefined
          : (e) => {
              // Feedback with typed input asks "Discard your feedback?" first (see feedbackDismissGuard.ts).
              // preventDefault keeps the browser from moving focus to <body> after "Keep editing" was focused.
              if (dialog === 'feedback' && interceptFeedbackDismiss()) {
                e.preventDefault();
                return;
              }
              // Feedback hands focus back to its trigger on close; keep the click from then moving it to <body>.
              if (dialog === 'feedback') e.preventDefault();
              onClose();
            }
      }
    >
      <div
        ref={cardRef}
        className={`modal-card${dialog === 'help' ? ' modal-help' : ''}${dialog === 'plot' ? ' modal-plot' : ''}${dialog === 'feedback' ? ' modal-feedback' : ''}${dialog === 'palettes' ? ' modal-palettes' : ''}${dialog === 'superhatch' ? ' modal-superhatch' : ''}${dialog === 'update' ? ' modal-update' : ''}${dialog === 'unfold' ? ' modal-unfold' : ''}${dialog === 'fingerBox' ? ' modal-fingerbox' : ''}${docked ? ' modal-docked' : ''}`}
        role="dialog"
        aria-modal={docked ? 'false' : 'true'}
        aria-labelledby={modalTitleId ?? (dialog === 'shareViewer' ? 'share-review-title' : dialog === 'unfold' ? 'unfold-title' : dialog === 'workingDrawing' ? 'sheet-heading' : dialog === 'update' ? 'desk2d-modal-title' : dialog === 'help' ? 'help-modal-title' : undefined)}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {dialog === 'workingDrawing' && <WorkingDrawingDialog {...props} />}
        {dialog === 'plot' && (
          <PlotModal
            doc={props.exportDoc ?? doc}
            uiLang={props.uiLang ?? 'en'}
            initialTiled={props.dialogTab === 'tiled' || Boolean(props.dialogTab?.startsWith('tiled:'))}
            initialSource={
              props.dialogTab?.startsWith('source:')
                ? props.dialogTab.slice('source:'.length)
                : props.dialogTab?.startsWith('tiled:')
                  ? props.dialogTab.slice('tiled:'.length)
                  : null
            }
            selectedIds={selectedIds}
            pendingPlotWindow={props.pendingPlotWindow ?? null}
            onConsumePendingPlotWindow={props.onConsumePendingPlotWindow}
            onStartPlotWindowPick={props.onStartPlotWindowPick}
            memory={props.plotMemory}
            onClose={onClose}
            onSaveLayout={props.onSaveLayout}
            onExportPdf={props.onExportPdf}
            onOpenPreExportCheck={props.onOpenPreExportCheck}
            onJumpToTableError={props.onJumpToTableError}
            onOpenPlotStyles={props.onOpenPlotStylesFromPlot}
            onOpenPublish={props.onRunCommand ? () => props.onRunCommand?.('PUBLISH') : undefined}
            onOpenViewports={props.onRunCommand ? () => props.onRunCommand?.('LAYOUT') : undefined}
            onOpenLayers={props.onRunCommand ? () => props.onRunCommand?.('LAYER') : undefined}
            // Block editing plots the saved drawing; the fix only applies to the drawing being edited.
            onFixDimScale={
              props.exportDoc && props.exportDoc !== doc
                ? undefined
                : (patch, log, notes, custom) => {
                    // One undo step restores the previous dimension scale (styles, individual dimensions and notes together).
                    props.onCommitDoc((d) => applyPlotFix(d, patch, notes, custom), true);
                    props.onLog([log]);
                  }
            }
            onFitSheetViewports={
              props.exportDoc && props.exportDoc !== doc
                ? undefined
                : (fixed, log) => {
                    props.onCommitDoc(
                      (d) => ({
                        ...d,
                        layouts: d.layouts.length ? d.layouts.map((l) => (l.id === fixed.id ? fixed : l)) : [fixed],
                      }),
                      true,
                    );
                    props.onLog([log]);
                  }
            }
            onUndo={props.exportDoc && props.exportDoc !== doc ? undefined : props.onUndo}
          />
        )}
        {dialog === 'unfold' && <UnfoldDialog doc={doc} selectedIds={selectedIds} onClose={onClose}
          onPick={props.onPickUnfold} onPlace={props.onStartPlaceEntities} />}
        {dialog === 'fingerBox' && <FingerBoxDialog doc={doc} onClose={onClose} onStartPlaceEntities={props.onStartPlaceEntities} />}
        {dialog === 'array' && (
          <ArrayModal
            doc={doc}
            selectedIds={selectedIds}
            selectedCount={selectedIds.size}
            defaultCenter={cursorWorld}
            onClose={onClose}
            onRect={props.onApplyRectArray}
            onPolar={props.onApplyPolarArray}
            onPath={props.onApplyPathArray}
            editArrayId={props.dialogTab?.startsWith('edit:') ? props.dialogTab.slice(5) : undefined}
            onUpdate={props.onUpdateArray}
          />
        )}
        {dialog === 'block' && (
          <BlockCreateModal
            selectedCount={selectedIds.size}
            defaultBase={() => dialogPointFromWorld(selectionBase(doc, selectedIds), doc.ucs)}
            existingBlockNames={Object.keys(doc.blocks)}
            initialDraft={props.blockCreateDraft ?? null}
            onClose={onClose}
            onCreate={props.onCreateBlock}
            onStartPick={props.onStartBlockPick}
            onStartPickBase={props.onStartBlockPickBase}
          />
        )}
        {dialog === 'insert' && (
          <BlockInsertModal
            doc={sheetDialogDoc}
            defaultPos={dialogPointFromWorld(cursorWorld, sheetDialogDoc.ucs)}
            activeBeditBlock={props.activeBeditBlock ?? null}
            onClose={onClose}
            onInsert={props.onInsertBlock}
            onStartPlace={props.onStartPlaceBlock}
            onStartPlaceMyBlock={props.onStartPlaceMyBlock}
            onOpenSymbolLibrary={props.onOpenSymbolLibrary}
            onReadBlockFile={props.onReadBlockFile}
            onFetchBlocks={props.onFetchBlocks}
          />
        )}
        {dialog === 'bedit' && (
          <BlockEditorModal
            doc={doc}
            selectedIds={selectedIds}
            initialTab={props.dialogTab}
            onCommitDoc={props.onCommitDoc}
            onLog={props.onLog}
            onStartCommandState={props.onStartCommandState}
            activeBeditBlock={props.activeBeditBlock ?? null}
            onClose={onClose}
            onUpdate={props.onUpdateBlock}
            onDelete={props.onDeleteBlock}
            onEnterCanvasBedit={props.onEnterBedit}
            onOpenSymbolLibrary={props.onOpenSymbolLibrary}
            onOpenCreateBlock={props.onOpenCreateBlock}
            onSelectIds={props.onSelectIds}
            onZoomWindow={props.onZoomWindow}
            onUxOverlayChange={props.onUxOverlayChange}
          />
        )}
        {dialog === 'hatch' && (
          <HatchModal
            settings={doc.settings}
            initialTab={props.dialogTab === 'gradient' ? 'gradient' : 'pattern'}
            showGradient={isFeatureEnabled('regions_boolean_curves', props.showPreviewFeatures)}
            sheetScale={getActiveAnnotationScale(doc)}
            area={lastHatchArea(doc, props.lastHatchId)}
            onClose={onClose}
            onSave={props.onUpdateSettings}
          />
        )}
        {dialog === 'superhatch' && (
          <SuperHatchDialog
            doc={doc}
            selectedIds={selectedIds}
            initialTab={props.dialogTab}
            onClose={onClose}
            onCommitDoc={props.onCommitDoc}
            onLog={props.onLog}
            onSelectIds={props.onSelectIds}
            onStartFill={(opts, pending) => props.onStartSuperHatchFill?.(opts, pending)}
            onStartPickItem={() => props.onStartSuperHatchPickItem?.()}
            onFillSelected={(opts, pending, areas) => props.onSuperHatchFillSelected?.(opts, pending, areas)}
          />
        )}
        {dialog === 'units' && (
          <UnitsModal
            startup={props.startup}
            onSaveStartup={props.onSaveStartup}
            focusUnits={props.dialogTab === 'drawingUnits'}
            settings={doc.settings}
            dimStyle={doc.dimStyle}
            isEmptyDrawing={isDrawingEmpty(doc)}
            hasExistingDims={hasExistingDimensions(doc)}
            hasReferences={doc.entities.some(e => e.type === 'xref') || Object.values(doc.blocks).some(b => b.entities.some(e => e.type === 'xref'))}
            defaultDrawingFormat={props.defaultDrawingFormat}
            showPreviewFeatures={props.showPreviewFeatures}
            hiddenRibbonTabs={props.hiddenRibbonTabs}
            commandLearningHints={props.commandLearningHints}
            commandComma={props.commandComma ?? null}
            onSaveCommandComma={props.onUpdateCommandComma}
            academyMode={Boolean(props.academyMode)}
            onSaveAcademyMode={props.onUpdateAcademyMode}
            appUpdate={props.appUpdate}
            updateTelemetryConsent={Boolean(props.updateTelemetryConsent)}
            usageCounterEnabled={props.usageCounterEnabled ?? true}
            uiLang={props.uiLang ?? 'en'}
            fileAssocStatus={props.fileAssocStatus}
            fileAssocLoading={props.fileAssocLoading}
            fileAssocBusy={props.fileAssocBusy}
            fileAssocMessage={props.fileAssocMessage}
            suppressDefaultAppPrompt={props.suppressDefaultAppPrompt}
            onClose={onClose}
            onSaveDefaultDrawingFormat={props.onUpdateDefaultDrawingFormat}
            onSaveShowPreviewFeatures={props.onUpdateShowPreviewFeatures}
            onSaveHiddenRibbonTabs={props.onUpdateHiddenRibbonTabs}
            onSaveCommandLearningHints={props.onUpdateCommandLearningHints}
            onSaveAppUpdateMode={props.onUpdateAppUpdateMode}
            onSaveUpdateTelemetryConsent={props.onUpdateTelemetryConsent}
            onSaveUsageCounterEnabled={props.onUpdateUsageCounterEnabled}
            onOpenUpdateDialog={props.onOpenUpdateDialog}
            onRefreshFileAssociations={props.onRefreshFileAssociations}
            onApplyFileAssociations={props.onApplyFileAssociations}
            onOpenWindowsDefaultApps={props.onOpenWindowsDefaultApps}
            onSaveSuppressDefaultAppPrompt={props.onUpdateSuppressDefaultAppPrompt}
            onSaveSettings={props.onUpdateSettings}
            onOpenDimStyles={props.onOpenDimStyles}
          />
        )}
        {dialog === 'defaultApps' && (
          <DefaultAppsModal
            onOpenFile={props.onOpenFile}
            fileAssocStatus={props.fileAssocStatus}
            fileAssocLoading={props.fileAssocLoading}
            fileAssocBusy={props.fileAssocBusy}
            fileAssocMessage={props.fileAssocMessage}
            suppressDefaultAppPrompt={props.suppressDefaultAppPrompt}
            onClose={onClose}
            onRefreshFileAssociations={props.onRefreshFileAssociations}
            onApplyFileAssociations={props.onApplyFileAssociations}
            onOpenWindowsDefaultApps={props.onOpenWindowsDefaultApps}
            onSaveSuppressDefaultAppPrompt={props.onUpdateSuppressDefaultAppPrompt}
          />
        )}
        {dialog === 'qselect' && (
          <QSelectModal
            doc={doc}
            onClose={onClose}
            onSelect={props.onSelectIds}
          />
        )}
        {dialog === 'mtext' && (
          <MTextModal
            doc={sheetDialogDoc}
            defaultPos={dialogPointFromWorld(cursorWorld, sheetDialogDoc.ucs)}
            defaultHeight={sheetDialogDoc === doc && doc.textStyles?.find((s) => s.name === doc.currentTextStyle)?.annotative ? defaultTextHeightForUnits(doc.settings.units) : sheetDialogDoc.settings.textHeight}
            units={sheetDialogDoc.settings.units}
            initialDraft={props.mtextDraft ?? null}
            onClose={onClose}
            onSwitchToModel={props.onSwitchSpace ? () => props.onSwitchSpace!('model') : undefined}
            onCreate={props.onCreateMText}
            onStartPickPoint={props.onStartMTextPickPoint}
          />
        )}
        {dialog === 'dataLink' && (
          <DataLinkDialog doc={doc} selectedIds={selectedIds} onClose={onClose}
            onCommitDoc={props.onCommitDoc} onLog={props.onLog} onStartPlaceEntities={props.onStartPlaceEntities} />
        )}
        {dialog === 'table' && (
          <TableModal
            defaultPos={cursorWorld}
            defaultHeight={doc.settings.textHeight}
            doc={doc}
            uiLang={props.uiLang ?? 'en'}
            onClose={onClose}
            onCreate={props.onCreateTable}
          />
        )}
        {dialog === 'views' && (
          <NamedViewsModal
            views={doc.namedViews ?? []}
            onClose={onClose}
            onSave={props.onSaveView}
            onRestore={props.onRestoreView}
            onDelete={props.onDeleteView}
          />
        )}
        {dialog === 'calc' && <CalculatorModal onClose={onClose} />}
        {dialog === 'help' && (
          <HelpModal
            showPreviewFeatures={props.showPreviewFeatures}
            hiddenRibbonTabs={props.hiddenRibbonTabs}
            hasDrawingVersions={props.hasDrawingVersions}
            hasAutosave={props.hasAutosave}
            onClose={onClose}
            onRunCommand={props.onRunCommand}
            onOpenFeedback={props.onOpenFeedback}
            onEnablePreview={() => props.onUpdateShowPreviewFeatures(true)}
            initialArticleId={props.dialogTab}
          />
        )}
        {dialog === 'update' && props.appUpdate && (
          <UpdateDialog
            updateState={props.appUpdate}
            uiLang={props.uiLang ?? 'en'}
            hasUnsavedWork={Boolean(props.hasUnsavedWork)}
            hasActiveBedit={Boolean(props.hasActiveBedit)}
            onClose={updateInstallLocked ? () => undefined : onClose}
            onCheckNow={() => props.onCheckAppUpdates?.()}
            onApplyUpdate={(opts) => props.onApplyAppUpdate?.(opts)}
            onSkipVersion={() => props.onSkipAppUpdate?.()}
            onChangeMode={(m) => props.onUpdateAppUpdateMode?.(m)}
            updateTelemetryConsent={Boolean(props.updateTelemetryConsent)}
            onChangeTelemetryConsent={props.onUpdateTelemetryConsent}
            onReportUpdate={props.onReportUpdate}
            onSaveAllDrawings={props.onSaveAllDrawings}
          />
        )}
        {dialog === 'feedback' && (
          <FeedbackDialog
            initialMode={props.dialogTab === 'feature' ? 'feature' : 'bug'}
            updateReport={props.dialogTab === 'update-report'}
            initialDescription={props.feedbackInitialDescription ?? ''}
            doc={props.exportDoc ?? doc}
            selectedCount={selectedIds.size}
            undoDepth={props.undoStack?.length ?? 0}
            redoDepth={props.redoStack?.length ?? 0}
            theme={props.theme ?? 'dark'}
            defaultSaveFormat={props.defaultDrawingFormat}
            activeCommand={props.activeCommandName ?? null}
            sourceFile={props.lastOpenedSourceFile ?? null}
            tabFileName={props.activeTabFileName ?? null}
            failedOpenFile={props.failedOpenFile ?? null}
            onFailedOpenReported={props.onFailedOpenReported}
            uiLang={props.uiLang ?? 'en'}
            onCaptureCanvasPng={props.onCaptureCanvasPng ?? (() => null)}
            onDownloadBlob={props.onDownloadBlob}
            onLog={props.onLog}
            onClose={onClose}
          />
        )}
        {dialog === 'shareViewer' && (
          <ShareReviewDialog key={doc.id} doc={doc} onClose={onClose} onSave={props.onSaveReview} />
        )}
        {dialog === 'package' && (
          <PackageExportDialog
            doc={props.exportDoc ?? doc}
            initialTab={props.dialogTab}
            uiLang={props.uiLang ?? 'en'}
            onClose={onClose}
            onDownloadBlob={props.onDownloadBlob}
            onLog={props.onLog}
            onConfirmArrayCopy={props.onConfirmArrayCopy}
            onRefreshKerf={() => {
              let made: KerfRefreshResult | null = null;
              props.onCommitDoc((d) => {
                made = refreshStaleKerfToolpaths(d, nestSheetsStaleKerf(d));
                return made.doc;
              }, true, {
                onOutcome: (applied) => {
                  if (applied && made) props.onLog([staleKerfRefreshedLog(made)]);
                },
              });
            }}
          />
        )}
        {V3_DIALOG_SET.has(dialog) && (
          <V3Dialogs
            dialog={dialog as V3DialogName}
            initialTab={props.dialogTab}
            doc={doc}
            otherDocs={props.otherDocs}
            otherTabIds={props.otherTabIds}
            currentTabIndex={props.currentTabIndex}
            previousCompare={props.previousCompare}
            compareFacts={props.compareFacts}
            compareOpened={props.compareOpened}
            selectedIds={selectedIds}
            cursorWorld={cursorWorld}
            onClose={onClose}
            onCommitDoc={props.onCommitDoc}
            onLog={props.onLog}
            onSelectIds={props.onSelectIds}
            onAttachXrefFile={props.onAttachXrefFile}
            onReloadXrefFile={props.onReloadXrefFile}
            onReloadAllXrefs={props.onReloadAllXrefs}
            lispEnv={props.lispEnv}
            undoStack={props.undoStack}
            redoStack={props.redoStack}
            hostHistory={props.hostHistory}
            onApplyScriptHistory={props.onApplyScriptHistory}
            onUpdateUndoMeta={props.onUpdateUndoMeta}
            onRegisterLispCommands={props.onRegisterLispCommands}
            onSetCompareOverlay={props.onSetCompareOverlay}
            onSetCompareSession={props.onSetCompareSession}
            onStartPlaceTable={props.onStartPlaceTable}
            onZoomWindow={props.onZoomWindow}
            onStartDialogPick={props.onStartDialogPick}
            onDownloadBlob={props.onDownloadBlob}
            onRunHostAction={props.onRunHostAction}
            onReturnToPlot={props.onReturnToPlot}
            onEnterBedit={props.onEnterBedit}
            onStartCommandState={props.onStartCommandState}
            onWBlockExport={props.onWBlockExport}
            onStartPlaceSymbol={props.onStartPlaceSymbol}
            onStartPlaceEntities={props.onStartPlaceEntities}
            onUxOverlayChange={props.onUxOverlayChange}
            onStartSectionStylePick={props.onStartSectionStylePick}
            onRunCommand={props.onRunCommand}
            onStartConstrainPick={props.onStartConstrainPick}
            selectedConstraintId={props.selectedConstraintId ?? null}
            onFocusConstraint={props.onFocusConstraint}
            uiLang={props.uiLang ?? 'en'}
            onOpenSymbolLibrary={props.onOpenSymbolLibrary}
            onOpenStandardParts={props.onOpenStandardParts}
            onOpenCreateBlock={props.onOpenCreateBlock}
            activeBeditBlock={props.activeBeditBlock ?? null}
            exportDoc={props.exportDoc}
            userAliases={props.userAliases}
            userAliasesActive={props.userAliasesActive}
            onSetUserAliases={props.onSetUserAliases}
            lispCommands={props.lispCommands}
            plotMemory={props.plotMemory}
          />
        )}
      </div>
    </div>
  );
};

const PlotModal: React.FC<{
  doc: CadDocument;
  uiLang?: AppLanguage;
  initialTiled?: boolean;
  initialSource?: string | null;
  selectedIds?: Set<string>;
  pendingPlotWindow?: { minX: number; minY: number; maxX: number; maxY: number } | null;
  onConsumePendingPlotWindow?: () => void;
  onStartPlotWindowPick?: (returnDialogTab?: string) => void;
  /** The choices of the last PDF dialog on this drawing, and where to keep these. */
  memory?: PlotMemoryHandle;
  onClose: () => void;
  onSaveLayout: (l: LayoutConfig) => void;
  /** Model has a translated footer and no sheet in the file name. A sheet uses its actual name in the file. */
  onExportPdf: (l: LayoutConfig, nestChoice?: 'sheets' | 'whole', plotArea?: PlotAreaChoice, update?: LayoutConfig, names?: { footer?: string; fileSheet?: string }) => void;
  onOpenPreExportCheck?: (focusKey?: string, fromPlot?: boolean, returnSourceId?: PlotSourceId) => void;
  /** Jump straight to a table formula error cell from PlotModal without opening another dialog. */
  onJumpToTableError?: (hit: TableFormulaErrorHit) => void;
  /** Open Plot Styles (CTB/STB) from inside PlotModal and return with choices kept. */
  onOpenPlotStyles?: (sourceId: PlotSourceId) => void;
  /** Open Publish PDF (all sheets in one PDF). */
  onOpenPublish?: () => void;
  /** Open Sheets & Viewports to edit viewport scales on a viewport sheet. */
  onOpenViewports?: () => void;
  /** Raise the dimension overall scale so dimensions print legibly at 1:scale (one undo step). */
  onFixDimScale?: (patch: DimScalePatch, log: string, notes?: PlotNotes, custom?: boolean) => void;
  /** Fit broken (tiny, empty or off-paper) viewports on the active sheet in one undo step. */
  onFitSheetViewports?: (fixed: LayoutConfig, log: string) => void;
  /** Undo the last single-step fix applied from inside the Plot dialog. */
  onUndo?: () => void;
  /** Open Layers (the way out when nothing on the sheet prints). */
  onOpenLayers?: () => void;
}> = ({
  doc,
  uiLang = 'en',
  initialTiled = false,
  initialSource = null,
  selectedIds,
  pendingPlotWindow,
  onConsumePendingPlotWindow,
  onStartPlotWindowPick,
  memory,
  onClose,
  onSaveLayout,
  onExportPdf,
  onOpenPreExportCheck,
  onOpenPlotStyles,
  onOpenPublish,
  onOpenViewports,
  onFixDimScale,
  onFitSheetViewports,
  onUndo,
  onOpenLayers,
  onJumpToTableError,
}) => {
  const { tr, trFmt } = useUiI18n();
  const baseLayoutForSource = useCallback(
    (src: PlotSourceId): LayoutConfig => {
      if (src === MODEL_PLOT_SOURCE_ID) return buildModelPlotBaseLayout(doc);
      return doc.layouts.find((l) => l.id === src) ?? buildModelPlotBaseLayout(doc);
    },
    [doc],
  );
  const buildFreshCfg = useCallback(
    (base: LayoutConfig, forceTiled = false): LayoutConfig => {
      const tbDef = isPureModelLayout(base) || titleBlockIsDefault(doc, base);
      const own = findOwnTitleBlock(doc, isPureModelLayout(base) ? null : base);
      const c: LayoutConfig = {
        ...clearDemoTitleFields(base),
        name: isPureModelLayout(base) ? base.name : resizedSheetName(base, base.paperSize, doc.layouts),
        title: resolveSheetTitle(base, doc.name),
        autoTitle: isStoredUserSheetTitle(base.title, base.autoTitle) ? base.autoTitle : resolveSheetTitle(base, doc.name),
        includeLayers: base.includeLayers ?? false,
        pdfA: base.pdfA ?? false,
        tiledPrint: forceTiled ? true : Boolean(base.tiledPrint),
        tileOverlapMm: base.tileOverlapMm ?? 10,
        tileCropMarks: base.tileCropMarks ?? true,
        tileScale: base.tileScale ?? 1,
        autoDarkenLightColors: base.autoDarkenLightColors ?? true,
      };
      if (!doc.layouts.length) c.showSheetBorder = memory?.modelOutput()?.showSheetBorder;
      if (tbDef) {
        const chosen = doc.layouts.length ? undefined : memory?.modelOutput()?.showTitleBlock;
        if (chosen !== undefined) c.showTitleBlock = chosen;
        else if (own.status === 'found') c.showTitleBlock = false;
      }
      // nybegynder-emne-01: a metric drawing on Desk2D's untouched A3 sheet at Fit starts on the smallest A sheet at a
      // common scale, so the title block says 1:5 instead of FIT. A remembered choice is applied over this by
      // initSourceState, and a sheet the user set up keeps its paper and scale.
      if (takesMetricSheetSuggestion(doc, base)) {
        const metric = suggestMetricSheet(doc, c);
        if (metric) {
          c.paperSize = metric.paperSize;
          c.orientation = metric.orientation;
          c.scale = metric.scale;
          if (!isPureModelLayout(base)) c.name = resizedSheetName(base, metric.paperSize, doc.layouts);
        }
      } else if (takesInchPaperSuggestion(doc, base)) {
        const { paperSize, orientation } = suggestInchPaper(doc, c);
        c.paperSize = paperSize;
        c.orientation = orientation;
        if (!isPureModelLayout(base)) c.name = resizedSheetName(base, paperSize, doc.layouts);
      }
      return c;
    },
    [doc, memory],
  );
  const initSourceState = useCallback(
    (src: PlotSourceId, forceTiled = false, carryOutput?: Partial<LayoutConfig>) => {
      const base = baseLayoutForSource(src);
      const rec = memory?.recall(base) ?? null;
      const fresh = buildFreshCfg(base, forceTiled);
      let nextCfg = fresh;
      if (rec) {
        // Tiling is a one-file choice: never restore `tiledPrint` from memory across openings.
        const { tiledPrint: _dropTiled, ...restFields } = rec.choices.fields;
        nextCfg = { ...fresh, ...restFields };
      }
      if (carryOutput) {
        nextCfg = { ...nextCfg, ...carryOutput };
      }
      // An automatic suggestion can be stale after Save As. Keep a typed title, even if it matches the old name.
      if (nextCfg.autoTitle && nextCfg.title === nextCfg.autoTitle) {
        const title = resolveSheetTitle(nextCfg, doc.name);
        nextCfg = { ...nextCfg, title, autoTitle: title };
      }
      if (forceTiled) nextCfg = { ...nextCfg, tiledPrint: true };
      // A recall without a scale (an untouched sheet suggestion, see rememberSnapshot) shows the fresh one.
      const nextScaleText = rec && rec.choices.fields.scale !== undefined
        ? normalizePlotScaleText(rec.choices.scaleText ?? String(nextCfg.scale))
        : formatPlotScaleText(nextCfg.scale);
      return { baseSheet: base, cfg: nextCfg, scaleText: nextScaleText, recall: rec };
    },
    [baseLayoutForSource, buildFreshCfg, memory, doc.name],
  );

  const [sourceId, setSourceId] = usePanelState<PlotSourceId>(() => resolveInitialPlotSource(doc, initialSource));
  const initialBundle = useMemo(() => initSourceState(sourceId, initialTiled), []); // eslint-disable-line react-hooks/exhaustive-deps
  const baseSheet = useMemo(() => baseLayoutForSource(sourceId), [baseLayoutForSource, sourceId]);
  const [recall, setRecall] = usePanelState<PlotRecall | null>(initialBundle.recall);
  const [cfg, setCfg] = usePanelState<LayoutConfig>(initialBundle.cfg);
  const [scaleText, setScaleText] = usePanelState<string>(initialBundle.scaleText);
  const [sessionOutputPatch, setSessionOutputPatch] = usePanelState<Partial<LayoutConfig>>({});
  const startCfgRef = useRef<LayoutConfig>(initialBundle.cfg);
  // After an explicit sheet write the remembered choices belong to the saved sheet, never to its pre-Undo settings.
  const choiceBaseBySourceRef = useRef<Map<PlotSourceId, LayoutConfig>>(new Map());
  const choiceBaseFor = (src: PlotSourceId, fallback: LayoutConfig) => choiceBaseBySourceRef.current.get(src) ?? fallback;
  const saveSheet = (sheet: LayoutConfig) => {
    choiceBaseBySourceRef.current.set(sourceId, sheet);
    onSaveLayout(sheet);
  };
  const draftsRef = useRef<Map<PlotSourceId, { cfg: LayoutConfig; scaleText: string; recall: PlotRecall | null }>>(
    new Map(),
  );
  // Output style choices explicitly changed in this open dialog carry across when switching Model <-> sheets.
  const updateOutputChoice = (patch: Partial<LayoutConfig>) => {
    setSessionOutputPatch((prev) => ({ ...prev, ...patch }));
    setCfg((prev) => ({ ...prev, ...patch }));
  };

  const otherPrintedSheets = useMemo(
    () => defaultPublishLayouts(doc.layouts).filter((l) => l.id !== baseSheet.id),
    [doc.layouts, baseSheet.id],
  );
  const ownTitle = useMemo(
    () => findOwnTitleBlock(doc, isPureModelLayout(baseSheet) ? null : baseSheet),
    [doc, baseSheet],
  );
  // Plot makes one sheet; with several sheets, Publish PDF makes them all in one file.
  const publishSheetCount = defaultPublishLayouts(doc.layouts).length;
  const openPublish = () => {
    if (!onOpenPublish) return;
    // Choices changed here go along; an untouched sheet or pure Model is not rewritten.
    // Tiling is a one-file choice: never flip the sheet's saved `tiledPrint` flag when switching to Publish PDF.
    if (doc.layouts.length && !isPureModelLayout(baseSheet) && JSON.stringify(cfg) !== JSON.stringify(startCfgRef.current)) {
      saveSheet({ ...cfg, tiledPrint: baseSheet.tiledPrint });
    }
    onClose();
    onOpenPublish();
  };

  const validSelectedIds = useMemo(() => {
    if (!selectedIds || selectedIds.size === 0) return [] as string[];
    const docIds = new Set(doc.entities.map((e) => e.id));
    const out: string[] = [];
    for (const id of selectedIds) if (docIds.has(id)) out.push(id);
    return out;
  }, [doc.entities, selectedIds]);
  const priorPlotArea = useMemo<PlotAreaChoice>(() => {
    const prev = initialBundle.recall?.from === 'tab' ? initialBundle.recall.choices.plotArea : undefined;
    return resolveModelSelectionArea(doc, validSelectedIds, prev);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [plotArea, setPlotArea] = usePanelState<PlotAreaChoice>(priorPlotArea);
  useLayoutEffect(() => {
    if (!pendingPlotWindow) return;
    setPlotArea({ kind: 'window', box: pendingPlotWindow });
    onConsumePendingPlotWindow?.();
    // Apply the picked window as a dialog step so Ctrl+Z returns to the prior area without touching the drawing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const studio = useStudioWindow('plot');
  const paleColorCount = useMemo(() => countPalePlotColors(doc), [doc]);
  const precheckAll = useMemo(() => getPreExportCheck(doc), [doc]);
  // Table formula errors get their own direct 1-click jump chip below (never opening a second dialog).
  const precheckIssues = useMemo(
    () => precheckAll.filter((c) => c.key !== 'tableErrors' && isPlotPrecheckIssue(c, doc)),
    [precheckAll, doc],
  );
  // Loose ends or double paths in a drawing that is not plain cut work: one neutral line, never the green tick (K4).
  const precheckQuiet = useMemo(() => plotPrecheckQuietLaser(precheckAll, doc), [precheckAll, doc]);
  const fromModelSpace = sourceId === MODEL_PLOT_SOURCE_ID;
  const [dimFixed, setDimFixed] = usePanelState<({ kind: 'scale'; factor: number } | { kind: 'arrows' } | { kind: 'notes'; scale: string } | { kind: 'sheetOnly'; factor: string; count: number }) & { at: PlotSourceId; step: number } | null>(null);
  // The inline Undo undoes the last step. It is offered only while the fix is that step: after another choice in this
  // dialog (another print source, paper …) Undo would first undo that choice, so Ctrl+Z keeps its usual order instead.
  const plotPanel = useContext(PanelUndoContext);
  const panelStep = () => plotPanel?.recordedSteps ?? 0;
  const [viewportFixedPrev, setViewportFixedPrev] = usePanelState<LayoutConfig | null>(null);
  const fmtMm = (mm: number) =>
    new Intl.NumberFormat(uiLang, { maximumFractionDigits: mm < 1 ? 2 : 1 }).format(mm);
  // pdf-tommer-papir: sizes on paper in the drawing's own unit (inches for inch and feet drawings, else mm).
  const paperUnit = plotPaperUnit(doc);
  const fmtLen = (mm: number) =>
    paperUnit === 'in' ? new Intl.NumberFormat(uiLang, { maximumFractionDigits: mm < 25.4 ? 3 : 2 }).format(mm / 25.4) : fmtMm(mm);
  const paperNum = (mm: number) => (paperUnit === 'in' ? Number((mm / 25.4).toFixed(2)) : mm);
  const paperName = (sz: PaperSizeName) => (paperUnit === 'in' && sz === 'ANSI B' ? 'ANSI B / Tabloid' : sz);
  const fmtInt = (n: number) => new Intl.NumberFormat(uiLang).format(n);
  const overlapCount = (d: CadDocument) => getPreExportCheck(d).find((c) => c.key === 'dimOverlap')?.count ?? 0;
  const overlapsNow = precheckAll.find((c) => c.key === 'dimOverlap')?.count ?? 0;

  // After 2D Nesting the dialog shows the Sheets only / Whole drawing choice (Sheets only first, as in Publish PDF and
  // Send as ZIP), and the warning, the preview and the empty-sheet check measure what that choice writes, not the
  // originals beside the sheets (User Test R1 F1, R2 N1). Download writes it without asking again.
  const nestInfo = useMemo(() => inspectNestExport(doc), [doc]);
  // Always starts on Sheets only: Whole drawing cuts every part twice and is for one file only (User Test R1 B4).
  const [nestSheetsOnly, setNestSheetsOnly] = usePanelState(true);
  const rememberSnapshot = useCallback(
    (sheetBase: LayoutConfig, currentCfg: LayoutConfig, currentScaleText: string, currentArea: PlotAreaChoice) => {
      const fields = pickPlotChoiceFields(currentCfg);
      // Tiling is a one-file choice and must never stick to the next Plot opening.
      delete fields.tiledPrint;
      // nybegynder-emne-01: an untouched sheet suggestion is not the user's choice. Leaving it out lets the next
      // opening suggest again for the drawing as it is then, and the sheet is not offered an update it never asked for.
      if (takesMetricSheetSuggestion(doc, sheetBase)) {
        const fresh = buildFreshCfg(sheetBase, false);
        if (currentCfg.paperSize === fresh.paperSize && currentCfg.orientation === fresh.orientation && currentCfg.scale === fresh.scale) {
          delete fields.paperSize;
          delete fields.orientation;
          delete fields.scale;
          if (fields.name === fresh.name) delete fields.name;
        }
      }
      memory?.remember(sheetBase, {
        fields,
        scaleText: currentScaleText,
        plotArea: currentArea.kind === 'extents' ? undefined : currentArea,
      });
    },
    [memory, doc, buildFreshCfg],
  );

  const latest = useRef({ sourceId, baseSheet, cfg, scaleText, plotArea });
  latest.current = { sourceId, baseSheet, cfg, scaleText, plotArea };
  useEffect(
    () => () => {
      const l = latest.current;
      rememberSnapshot(choiceBaseFor(l.sourceId, l.baseSheet), l.cfg, l.scaleText, l.plotArea);
      // Mounted once per opening; saves the active source's choices on close.
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const switchSource = (nextId: PlotSourceId) => {
    if (nextId === sourceId) return;
    // Preserve current source's choices in local drafts and PlotChoiceMemory without closing the dialog.
    draftsRef.current.set(sourceId, { cfg, scaleText, recall });
    rememberSnapshot(choiceBaseFor(sourceId, baseSheet), cfg, scaleText, plotArea);

    const cached = draftsRef.current.get(nextId);
    if (cached) {
      const mergedCfg = { ...cached.cfg, ...sessionOutputPatch };
      setSourceId(nextId);
      setCfg(mergedCfg);
      setScaleText(cached.scaleText);
      setRecall(cached.recall);
      startCfgRef.current = cached.cfg;
    } else {
      const next = initSourceState(nextId, false, sessionOutputPatch);
      setSourceId(nextId);
      setCfg(next.cfg);
      setScaleText(next.scaleText);
      setRecall(next.recall);
      startCfgRef.current = next.cfg;
    }
    setViewportFixedPrev(null);
  };

  const resetToDefaults = () => {
    memory?.forget(choiceBaseFor(sourceId, baseSheet));
    const c = buildFreshCfg(baseSheet, false);
    setCfg(c);
    setScaleText(formatPlotScaleText(c.scale));
    setPlotArea({ kind: 'extents' });
    setNestSheetsOnly(true);
    setRecall(null);
    setSessionOutputPatch({});
  };

  const plotSheetsOnly = nestInfo.ask && nestSheetsOnly;
  const plotDoc = useMemo(() => (plotSheetsOnly ? nestSheetsOnlyDoc(doc, '_sheets', { forPlot: true }) : doc), [doc, plotSheetsOnly]);
  const tableFormulaErrors = useMemo(
    () =>
      findDocumentTableFormulaErrors(plotDoc, {
        space: sourceId === MODEL_PLOT_SOURCE_ID ? 'model' : sourceId,
        printableOnly: true,
        includeModelForLayout: sourceId !== MODEL_PLOT_SOURCE_ID,
      }),
    [plotDoc, sourceId],
  );
  // When in Model mode, still flag genuinely broken (tiny/empty/off-paper) viewports on the drawing's sheet
  // so 1-click "Fit view to sheet" + Undo works without ever blocking healthy viewport sheets.
  const brokenSheetTarget = useMemo(() => {
    if (sourceId !== MODEL_PLOT_SOURCE_ID) return cfg;
    return doc.layouts.find((l) => inspectLayoutViewports(plotDoc, l).hasIssue) ?? null;
  }, [sourceId, cfg, doc.layouts, plotDoc]);
  const viewportCheck = useMemo(
    () => (brokenSheetTarget ? inspectLayoutViewports(plotDoc, brokenSheetTarget) : { hasIssue: false, allBad: false, reasons: [], badViewportIds: [], badCount: 0 }),
    [plotDoc, brokenSheetTarget],
  );
  const effectiveCfg = useMemo(() => {
    if (sourceId === MODEL_PLOT_SOURCE_ID) {
      const base = isPureModelLayout(cfg) ? { ...cfg, viewports: undefined, paperEntities: undefined } : resolveModelPlotLayout(plotDoc, cfg, true);
      // When plotting a Selection or Window from Model, never overlay sheet paper entities.
      if (plotArea.kind !== 'extents' && base.paperEntities?.length) {
        return { ...base, paperEntities: undefined };
      }
      return base;
    }
    return resolveModelPlotLayout(plotDoc, cfg, false);
  }, [plotDoc, cfg, sourceId, plotArea.kind]);
  const hasViewports = !effectiveCfg.tiledPrint && (effectiveCfg.viewports?.length ?? 0) > 0;
  const effectivePlotArea: PlotAreaChoice | undefined = hasViewports || plotArea.kind === 'extents' ? undefined : plotArea;
  const viewportScalesText = useMemo(() => viewportScalesSummary(effectiveCfg, uiLang), [effectiveCfg, uiLang]);
  // Printed size of dimension text/arrows at the chosen scale (ISO 3098-1 floor 1.8 mm).
  const { scale: cfgScale, paperSize: cfgPaper, orientation: cfgOrient, tiledPrint: cfgTiled, tileScale: cfgTileScale, viewports: cfgVps, showTitleBlock: cfgTb, pageMargin: cfgMargin } = effectiveCfg;
  const dimLayout = useMemo(
    () => ({ ...baseSheet, scale: cfgScale, paperSize: cfgPaper, orientation: cfgOrient, tiledPrint: cfgTiled, tileScale: cfgTileScale, viewports: cfgVps, showTitleBlock: cfgTb, pageMargin: cfgMargin }),
    [baseSheet, cfgScale, cfgPaper, cfgOrient, cfgTiled, cfgTileScale, cfgVps, cfgTb, cfgMargin],
  );
  // What this sheet prints: each viewport's own dimensions at its own scale, and those drawn on the sheet.
  const dimUses = useMemo(() => sheetDimUses(plotDoc, dimLayout, effectivePlotArea), [plotDoc, dimLayout, effectivePlotArea]);
  const dimCheck = useMemo(
    () => checkDimLegibility(plotDoc, dimLayout, effectivePlotArea, dimUses),
    [plotDoc, dimLayout, effectivePlotArea, dimUses],
  );
  const hasDimIssue = !!dimCheck?.checked;
  // A style is shared by every sheet that prints it: the fix is planned against all the other sheets.
  const otherSheetsDims = useMemo(
    () => (hasDimIssue ? otherSheetDims(plotDoc, plotDoc.layouts.filter((l) => !isPristineDefaultLayout(l)), fromModelSpace ? undefined : sourceId) : []),
    [plotDoc, hasDimIssue, fromModelSpace, sourceId],
  );
  const dimPlan = useMemo(
    () => planDimFix(plotDoc, dimUses, dimCheck, otherSheetsDims, fromModelSpace ? tUi('status.model', uiLang) : baseSheet.name),
    [plotDoc, dimUses, dimCheck, otherSheetsDims, fromModelSpace, uiLang, baseSheet.name],
  );
  const fitScale = useMemo(() => cfgScale === 0 && !hasViewports && !cfgTiled
    ? plotScalesForLayout(plotDoc, effectiveCfg, effectivePlotArea)[0]?.scale : undefined,
    [cfgScale, hasViewports, cfgTiled, plotDoc, effectiveCfg, effectivePlotArea]);
  const notes = dimCheck?.notes;
  const overlapsAfterFix = useMemo(
    () => (dimPlan && dimPlan.kind !== 'blocked' && dimCheck?.fixKind === 'scale' ? overlapCount(applyPlotFix(doc, dimPlan.patch)) : 0),
    [doc, dimPlan, dimCheck?.fixKind],
  );
  const dimScaleLabel = (scale: number, estimated: boolean) => `${estimated ? '≈' : ''}${formatDrawingScale(estimated ? roughScale(scale) : scale)}`;
  const fmtFactor = (f: number) => new Intl.NumberFormat(uiLang, { maximumFractionDigits: 3 }).format(f);
  const sheetList = (names: readonly string[]) => names.map((n) => `»${n}«`).join(', ');
  const dimEffectLine = (e: DimFixEffect) =>
    trFmt(e.what === 'arrows' ? '{sheet} ({scale}): arrows {before} → {after} mm' : '{sheet} ({scale}): text {before} → {after} mm', {
      sheet: e.name,
      scale: dimScaleLabel(e.scale, e.estimated),
      before: fmtMm(e.beforeMm),
      after: fmtMm(e.afterMm),
    });
  // Said before the click: which other sheets the fix changes, and how high their dimensions print then.
  const dimEffectsNote = (effects: readonly DimFixEffect[]) =>
    effects.length === 0 ? null : (
      <span className="plot-dim-effects" data-testid="plot-dim-effects">
        {trFmt(effects.length === 1 ? 'Also changes 1 other sheet: {list}.' : 'Also changes {count} other sheets: {list}.', {
          count: effects.length,
          list: effects.slice(0, 3).map(dimEffectLine).join('; '),
        })}
        {effects.length > 3 && (
          <details className="plot-dim-effects-more" data-testid="plot-dim-effects-more">
            <summary>{trFmt('+{count} more sheets', { count: effects.length - 3 })}</summary>
            <ul>{effects.slice(3).map((e) => <li key={e.layoutId}>{dimEffectLine(e)}</li>)}</ul>
          </details>
        )}
      </span>
    );
  const renderDimFix = (check: NonNullable<typeof dimCheck>, fixPlan: DimFixPlan | null, apply: NonNullable<typeof onFixDimScale>) => {
    const scaleStr = dimScaleLabel(check.scale, check.estimated);
    const undoHint = <span style={{ fontSize: 11, opacity: 0.85 }}>{tr('Updates the drawing (Ctrl+Z undoes).')}</span>;
    const row = (children: React.ReactNode) => (
      <span className="plot-dim-fix-row" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>{children}</span>
    );
    // A sheet-only action must never rescale shared notes or a shared dimension style.
    if (!fixPlan || fixPlan.kind === 'style' || fixPlan.kind === 'common') {
      const plan = fixPlan;
      const factor = plan?.factor;
      const fixNotes = (custom: boolean) => {
        if (!notes) return;
        const patch = plan?.patch ?? { styles: [], entities: new Map<string, number>() };
        // Fit can change as the extents of the lettering change.
        const fixed = applyPlotFix(doc, patch, notes, custom);
        const fitted = fitScale && plotScalesForLayout(plotSheetsOnly ? nestSheetsOnlyDoc(fixed, '_sheets', { forPlot: true }) : fixed, effectiveCfg, effectivePlotArea)[0];
        const scale = fitted ? '≈' + plotRatio(fitted.scale) : (notes.estimated ? '≈' : '') + plotRatio(notes.scale);
        apply(patch, trFmt('Print sizes adjusted for {scale}.', { scale }), notes, custom);
        setDimFixed({ kind: 'notes', scale, at: sourceId, step: panelStep() + 1 });
      };
      return (
        <>
          {row(
            <>
              {notes?.automatic ? (
                <button type="button" className="mini-btn accent" data-testid="plot-dim-fix-btn" data-dim-fix={plan?.kind} onClick={() => fixNotes(false)}>
                  {tr('Adjust dimensions and standard text')}
                </button>
              ) : plan && <button
                type="button"
                className="mini-btn accent"
                data-testid="plot-dim-fix-btn"
                data-dim-fix={plan.kind}
                onClick={() => {
                  if (plan.fixKind === 'arrows') {
                    apply(plan.patch, trFmt('PLOT: Dimension arrows enlarged for {scale}. Undo restores them.', { scale: scaleStr }));
                    setDimFixed({ kind: 'arrows', at: sourceId, step: panelStep() + 1 });
                  } else if (factor != null) {
                    apply(
                      plan.patch,
                      plan.kind === 'common'
                        ? trFmt('PLOT: Dimension scale set to {factor} so dimensions print legibly on all sheets. Undo restores it.', { factor })
                        : trFmt('PLOT: Dimension scale set to {factor} so dimensions print legibly at {scale}. Undo restores it.', { factor, scale: scaleStr }),
                    );
                    setDimFixed({ kind: 'scale', factor, at: sourceId, step: panelStep() + 1 });
                  }
                }}
              >
                {plan.fixKind === 'arrows'
                  ? tr('Enlarge arrows')
                  : trFmt(plan.kind === 'common' ? 'Set dimension scale to {factor} on all sheets' : 'Set drawing dimension scale to {factor}', { factor: fmtFactor(factor ?? 1) })}
              </button>}
              {!!notes?.custom && (
                <button type="button" className="mini-btn" data-testid="plot-custom-fix-btn" onClick={() => fixNotes(true)}>
                  {tr('Adjust including custom heights')}
                </button>
              )}
              {undoHint}
            </>,
          )}
          {plan && dimEffectsNote(plan.effects)}
        </>
      );
    }
    const plan = fixPlan as Exclude<DimFixPlan, { kind: 'style' | 'common' }>;
    const conflict = plan.conflict && (
      <span className="plot-dim-conflict" data-testid="plot-dim-conflict">
        {trFmt(plan.conflict.what === 'arrows'
          ? 'One dimension scale cannot suit every sheet: on {sheet} ({scale}) the arrows would be {size} mm.'
          : 'One dimension scale cannot suit every sheet: on {sheet} ({scale}) the text would be {size} mm.', {
          sheet: `»${plan.conflict.name}«`,
          scale: dimScaleLabel(plan.conflict.scale, plan.conflict.estimated),
          size: fmtMm(plan.conflict.afterMm),
        })}
      </span>
    );
    const skipped = (
      <>
        {plan.shared.count > 0 && (
          <span className="plot-dim-shared" data-testid="plot-dim-shared">
            {plan.kind === 'blocked'
              ? `${trFmt('The same dimensions are also printed on {sheets}, so nothing is changed here.', { sheets: sheetList(plan.shared.sheets) })} ${trFmt(
                  'To make them readable on this sheet, change its viewport scale ({button}) or add dimensions on the sheet itself.',
                  { button: `»${tr('Edit viewports…')}«` },
                )}`
              : trFmt(plan.shared.count === 1 ? '1 dimension also shown on {sheets} stays unchanged.' : '{count} dimensions also shown on {sheets} stay unchanged.', {
                  count: plan.shared.count,
                  sheets: sheetList(plan.shared.sheets),
                })}
          </span>
        )}
        {plan.locked > 0 && (
          <span className="plot-dim-locked" data-testid="plot-dim-locked">
            {trFmt(plan.locked === 1 ? '1 dimension on a locked layer stays unchanged.' : '{count} dimensions on locked layers stay unchanged.', { count: plan.locked })}
          </span>
        )}
      </>
    );
    if (plan.kind === 'blocked') return <>{conflict}{skipped}</>;
    const factorText = plan.factorMin === plan.factorMax ? fmtFactor(plan.factorMin) : `${fmtFactor(plan.factorMin)}–${fmtFactor(plan.factorMax)}`;
    return (
      <>
        {conflict}
        {row(
          <>
            <button
              type="button"
              className="mini-btn accent"
              data-testid="plot-dim-fix-btn"
              data-dim-fix="sheetOnly"
              onClick={() => {
                apply(
                  plan.patch,
                  trFmt('PLOT: Dimension scale {factor} set on {count} dimensions that print only on this sheet. Undo restores them.', {
                    factor: factorText,
                    count: plan.count,
                  }),
                );
                setDimFixed({ kind: 'sheetOnly', factor: factorText, count: plan.count, at: sourceId, step: panelStep() + 1 });
              }}
            >
              {trFmt(plan.count === 1 ? 'Only the 1 dimension on this sheet: dimension scale {factor}' : 'Only the {count} dimensions on this sheet: dimension scale {factor}', {
                count: plan.count,
                factor: factorText,
              })}
            </button>
            {undoHint}
          </>,
        )}
        {skipped}
      </>
    );
  };
  const plotExtents = useMemo(() => (effectivePlotArea ? undefined : modelPlotExtents(plotDoc)), [plotDoc, effectivePlotArea]);
  const sheetFit = useMemo(
    () => checkSheetFit(plotDoc, { paperSize: cfgPaper, orientation: cfgOrient, showTitleBlock: cfgTb, scale: cfgScale, tiledPrint: cfgTiled, viewports: cfgVps, pageMargin: cfgMargin }, plotExtents, effectivePlotArea),
    [plotDoc, plotExtents, cfgPaper, cfgOrient, cfgTb, cfgScale, cfgTiled, cfgVps, cfgMargin, effectivePlotArea],
  );
  // A fixed viewport may be an intentional detail. Ask once for this exact
  // plot, also when the fit advice has scrolled out of view.
  const cropped = useMemo(() => Boolean(sheetFit || (hasViewports && cfgVps?.some(v => clippedView(plotDoc, v)))),
    [sheetFit, hasViewports, cfgVps, plotDoc]);
  const [acceptedCrop, setAcceptedCrop] = useState(false);
  useEffect(() => setAcceptedCrop(false), [effectiveCfg, effectivePlotArea, plotDoc, sourceId]);

  // pdf-vindue-ark: a sheet made from a picked window gets one viewport showing exactly that window at the chosen scale.
  // Without a window (or for a tiled print) the sheet is saved as before.
  const sheetWithPlotWindow = (): LayoutConfig => {
    const windowBox = effectivePlotArea?.kind === 'window' && !cfg.tiledPrint ? resolvePlotArea(plotDoc, effectivePlotArea).windowBox : undefined;
    return windowBox ? { ...cfg, viewports: [windowSheetViewport(plotDoc, cfg, windowBox)] } : cfg;
  };
  const { paperEntities: cfgPaperEntities } = effectiveCfg;
  const printsNothing = useMemo(
    () => sheetPrintsNothing(plotDoc, { viewports: cfgVps, paperEntities: cfgPaperEntities, tiledPrint: cfgTiled }, effectivePlotArea),
    [plotDoc, cfgVps, cfgPaperEntities, cfgTiled, effectivePlotArea],
  );
  const openPreExportCheck = (focusKey?: string) => {
    if (!onOpenPreExportCheck) return;
    onClose();
    onOpenPreExportCheck(focusKey, true, sourceId);
  };
  const scaleInvalid = !hasViewports && !cfg.tiledPrint && parsePlotScaleText(scaleText) === null;

  const tileGrid = useMemo(
    () =>
      cfg.tiledPrint
        ? computeTiledPdfGrid(plotDoc, {
            paperSize: cfg.paperSize,
            orientation: cfg.orientation,
            scale: cfg.tileScale && cfg.tileScale > 0 ? cfg.tileScale : 1,
            overlapMm: cfg.tileOverlapMm ?? 10,
            plotArea: effectivePlotArea,
          })
        : null,
    [plotDoc, cfg.tiledPrint, cfg.paperSize, cfg.orientation, cfg.tileScale, cfg.tileOverlapMm, effectivePlotArea],
  );
  const tiledWarning = useMemo(
    () => assessTiledSheetGrid(plotDoc, effectiveCfg, tileGrid),
    [plotDoc, effectiveCfg, tileGrid],
  );

  const rasterImageRev = useSyncExternalStore(subscribeRasterImageReady, getRasterImageReadyRev);

  // The sheets-only copy has a download suffix. Freeze the dialog title for preview and output,
  // keeping automatic titles live in the saved page setup.
  const printCfg = useMemo(() => plotSheetsOnly ? { ...effectiveCfg, autoTitle: undefined } : effectiveCfg, [effectiveCfg, plotSheetsOnly]);
  const drawPreview = useCallback((ctx: CanvasRenderingContext2D, cssW: number, cssH: number) => {
    renderPlotPreview(
      ctx,
      cssW,
      cssH,
      plotDoc,
      printCfg,
      tileGrid
        ? {
            cols: tileGrid.cols,
            rows: tileGrid.rows,
            totalSheets: tileGrid.totalSheets,
            sheetW: tileGrid.sheetWidthMm,
            sheetH: tileGrid.sheetHeightMm,
            overlapMm: tileGrid.overlapMm,
            scale: tileGrid.scale,
          }
        : null,
      effectivePlotArea,
    );
  }, [plotDoc, printCfg, tileGrid, effectivePlotArea, rasterImageRev]);

  const paperDim = PAPER_SIZES_MM[cfg.paperSize];
  const sheetDimText =
    cfg.orientation === 'landscape'
      ? `${paperNum(Math.max(paperDim.width, paperDim.height))} × ${paperNum(Math.min(paperDim.width, paperDim.height))} ${paperUnit}`
      : `${paperNum(Math.min(paperDim.width, paperDim.height))} × ${paperNum(Math.max(paperDim.width, paperDim.height))} ${paperUnit}`;

  const stbCount = doc.plotStyleMode === 'stb' ? (doc.stbTable?.length ?? 0) : 0;
  const ctbCount = doc.plotStyleMode !== 'stb' ? (doc.ctbTable?.length ?? 0) : 0;
  const hasPenRules = stbCount > 0 || ctbCount > 0;
  const penTableDisabled = (cfg.plotStyleName ?? '').toLowerCase().startsWith('none');
  const penTableSelectValue = !hasPenRules || penTableDisabled ? 'none' : 'active';
  const activePenTableLabel = (() => {
    if (stbCount > 0) {
      return doc.activePlotStyleTableName
        ? `${doc.activePlotStyleTableName} (${stbCount})`
        : trFmt('Drawing STB ({count})', { count: stbCount });
    }
    if (ctbCount > 0) {
      return doc.activePlotStyleTableName
        ? `${doc.activePlotStyleTableName} (${ctbCount})`
        : trFmt('Drawing CTB ({count})', { count: ctbCount });
    }
    return tr('None (no CTB/STB rules)');
  })();

  const areaPreviewBadge =
    !hasViewports && plotArea.kind === 'selection'
      ? ` · ${trFmt('Selection ({count})', { count: plotArea.ids.length })}`
      : !hasViewports && plotArea.kind === 'window'
        ? ` · ${tr('Window')}`
        : '';

  return (
    <>
      <div className="modal-header" onDoubleClick={studio.onDoubleClick}>
        <h3>{tr("Plot & Export Vector PDF")}</h3>
        {studio.button}
        <button type="button" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
      </div>
      <div className="modal-body plot-modal-split">
        <div className="plot-modal-controls grid-2">
          {doc.layouts.length > 0 && (
            <div className="span-2 plot-source-bar" data-testid="plot-source-group" role="radiogroup" aria-label={tr('Print source')}>
              <span className="plot-source-label">{tr('Print source')}</span>
              <div className="plot-source-pills">
                <button
                  type="button"
                  role="radio"
                  aria-checked={sourceId === MODEL_PLOT_SOURCE_ID}
                  className={`mini-btn ${sourceId === MODEL_PLOT_SOURCE_ID ? 'accent' : ''}`}
                  data-testid="plot-source-model"
                  onClick={() => switchSource(MODEL_PLOT_SOURCE_ID)}
                >
                  {tr('Model')}
                </button>
                {doc.layouts.map((l) => (
                  <button
                    key={l.id}
                    type="button"
                    role="radio"
                    aria-checked={sourceId === l.id}
                    className={`mini-btn ${sourceId === l.id ? 'accent' : ''}`}
                    data-testid={`plot-source-${l.id}`}
                    onClick={() => switchSource(l.id)}
                  >
                    {l.name}
                  </button>
                ))}
              </div>
            </div>
          )}
          {nestInfo.ask && (
            <div className="span-2">
              <NestExportChoice info={nestInfo} uiLang={uiLang} sheetsOnly={nestSheetsOnly} onChange={setNestSheetsOnly} name="plot-nest" />
            </div>
          )}
          {recall?.from === 'file' && (
            // Opened again: the choices may come from another drawing with the same name, so say so (one click back).
            <div className="plot-precheck-chip span-2" data-testid="plot-choices-recalled" role="status">
              <span>{trFmt('The choices from your last PDF of “{file}” are back.', { file: recall.fileName ?? doc.name })}</span>
              <button type="button" className="mini-btn" data-testid="plot-choices-defaults" onClick={resetToDefaults}>
                {tr('Use the defaults')}
              </button>
            </div>
          )}
          {viewportCheck.hasIssue && brokenSheetTarget && (
            <div className="plot-precheck-chip plot-viewport-issue span-2 has-issues" data-testid="plot-viewport-issue" role="alert">
              <span>
                {'⚠ ' +
                  (fromModelSpace && viewportCheck.allBad
                    ? tr("The sheet's viewport is too small, empty or outside the paper. Preview shows Model space.")
                    : tr("The sheet's viewport is too small, empty or outside the paper."))}
              </span>
              {onFitSheetViewports && (
                <button
                  type="button"
                  className="mini-btn accent"
                  data-testid="plot-fit-viewport-btn"
                  onClick={() => {
                    const fixed = fitSheetViewportsToPaper(plotDoc, brokenSheetTarget);
                    if (fixed === brokenSheetTarget) return;
                    setViewportFixedPrev(brokenSheetTarget);
                    if (brokenSheetTarget.id === cfg.id) setCfg(fixed);
                    onFitSheetViewports(
                      fixed,
                      trFmt('PLOT: Fitted viewport to sheet "{name}". Undo (Ctrl+Z) restores it.', { name: fixed.name }),
                    );
                  }}
                >
                  {tr('Fit view to sheet')}
                </button>
              )}
            </div>
          )}
          {viewportFixedPrev && !viewportCheck.hasIssue && (
            <div className="plot-precheck-chip is-clean plot-dim-fixed span-2" data-testid="plot-viewport-fixed" role="status">
              <span>{tr('View fitted to sheet.')}</span>
              {onUndo && (
                <button
                  type="button"
                  className="mini-btn"
                  data-testid="plot-viewport-undo-btn"
                  onClick={onUndo}
                >
                  {tr('Undo')}
                </button>
              )}
            </div>
          )}
          {printsNothing && (
            <div className="plot-precheck-chip plot-nothing-to-print span-2 has-issues" data-testid="plot-nothing-to-print" role="alert">
              <span>{'⚠ ' + nothingToPrintText(uiLang)}</span>
              {onOpenLayers && (
                <span className="plot-sheet-fit-fixes">
                  <button type="button" className="mini-btn accent" data-testid="plot-open-layers" onClick={() => { onClose(); onOpenLayers(); }}>
                    {openLayersLabel(uiLang)}
                  </button>
                </span>
              )}
            </div>
          )}
          {tiledWarning && (
            <div className="plot-precheck-chip plot-tiled-warning span-2 has-issues" data-testid="plot-tiled-warning" role="alert">
              <span>
                {'⚠ ' +
                  (tiledWarning.exceedsHardLimit
                    ? trFmt(
                        '1:1 tiled print would need {cols} × {rows} = {total} {paper} sheets (maximum is {max}). Choose a scale that fits on 1 sheet.',
                        {
                          cols: tiledWarning.cols,
                          rows: tiledWarning.rows,
                          total: fmtInt(tiledWarning.totalSheets),
                          paper: cfg.paperSize,
                          max: tiledWarning.hardLimit,
                        },
                      )
                    : trFmt(
                        '1:1 tiled print needs {cols} × {rows} = {total} {paper} sheets. Did you mean to fit this on 1 sheet instead?',
                        {
                          cols: tiledWarning.cols,
                          rows: tiledWarning.rows,
                          total: fmtInt(tiledWarning.totalSheets),
                          paper: cfg.paperSize,
                        },
                      ))}
              </span>
              <span className="plot-sheet-fit-fixes">
                <button
                  type="button"
                  className="mini-btn accent"
                  data-testid="plot-tiled-fit-one-sheet"
                  onClick={() => {
                    if (isViewportSheet(cfg)) {
                      setCfg({ ...cfg, tiledPrint: false });
                    } else {
                      setCfg({ ...cfg, tiledPrint: false, scale: tiledWarning.singleSheetScale });
                      setScaleText(formatPlotScaleText(tiledWarning.singleSheetScale));
                    }
                  }}
                >
                  {isViewportSheet(cfg)
                    ? tr('Return to 1 sheet')
                    : trFmt('Fit on 1 sheet (1:{scale})', { scale: tiledWarning.singleSheetScale })}
                </button>
              </span>
            </div>
          )}
          {tableFormulaErrors.length > 0 && (
            <div className="plot-precheck-chip plot-table-errors span-2 has-issues" data-testid="plot-table-errors" role="alert">
              <span>
                {'⚠ ' +
                  trFmt(
                    tableFormulaErrors.length === 1
                      ? '1 table cell has a formula error ({codes}).'
                      : '{count} table cells have formula errors ({codes}).',
                    {
                      count: tableFormulaErrors.length,
                      codes: [...new Set(tableFormulaErrors.map((e) => e.code))].join(', '),
                    },
                  )}
              </span>
              {onJumpToTableError && (
                <span className="plot-sheet-fit-fixes">
                  {tableFormulaErrors.slice(0, 3).map((errHit, idx) => (
                    <button
                      key={`${errHit.entityId}:${errHit.row},${errHit.col}`}
                      type="button"
                      className={`mini-btn${idx === 0 ? ' accent' : ''}`}
                      data-testid={idx === 0 ? 'plot-jump-table-error-btn' : `plot-jump-table-error-btn-${idx}`}
                      onClick={() => {
                        onClose();
                        onJumpToTableError(errHit);
                      }}
                    >
                      {trFmt('Go to cell {cell}', { cell: errHit.ref })}
                    </button>
                  ))}
                </span>
              )}
            </div>
          )}
          {(precheckIssues.length > 0 || (!dimCheck && !sheetFit && !printsNothing && !viewportCheck.hasIssue && !tiledWarning && tableFormulaErrors.length === 0)) && (
          <div
            className={`plot-precheck-chip span-2 ${precheckIssues.length > 0 ? 'has-issues' : precheckQuiet.length > 0 ? 'is-neutral' : 'is-clean'}`}
            data-testid="plot-precheck-chip"
          >
            <span>
              {precheckIssues.length > 0
                ? '⚠ ' + trFmt(precheckIssues.length === 1 ? '{count} item to check before export' : '{count} items to check before export', { count: precheckIssues.length })
                : precheckQuiet.length > 0
                  ? tr("Loose line ends or double paths found. This only matters if the drawing is to be cut.")
                  : tr("✓ Drawing passed pre-export check")}
            </span>
            {precheckIssues.length === 0 && precheckQuiet.length > 0 && onOpenPreExportCheck && (
              <button type="button" className="mini-btn" data-testid="plot-precheck-quiet-open" onClick={() => openPreExportCheck(precheckQuiet[0].key)}>
                {tr("Pre-Export Check →")}
              </button>
            )}
            {precheckIssues.length > 0 && (
              // Name every item. Each opens the check on that item; the way back keeps these choices.
              <span className="plot-precheck-items" data-testid="plot-precheck-items">
                {precheckIssues.map((c) =>
                  onOpenPreExportCheck ? (
                    <button key={c.key} type="button" className="mini-btn" data-testid={`plot-precheck-item-${c.key}`} onClick={() => openPreExportCheck(c.key)}>
                      {`${tr(c.title)} (${c.count})`}
                    </button>
                  ) : (
                    <span key={c.key} data-testid={`plot-precheck-item-${c.key}`}>{`${tr(c.title)} (${c.count})`}</span>
                  ),
                )}
              </span>
            )}
            {precheckIssues.length > 0 && onOpenPreExportCheck && (
              <button
                type="button"
                className="mini-btn accent"
                data-testid="plot-open-precheck-btn"
                onClick={() => openPreExportCheck(precheckIssues[0].key)}
              >
                {tr("Pre-Export Check →")}
              </button>
            )}
          </div>
          )}
          {sheetFit && (
            <div className="plot-precheck-chip plot-sheet-fit span-2 has-issues" data-testid="plot-sheet-fit" role="alert">
              <span>
                {'⚠ ' +
                  trFmt(sheetFit.empty
                    ? 'At {scale} the drawing needs {need} {unit}, but the sheet has room for {free} {unit}. At this scale nothing of the drawing falls on the sheet, so the page would be empty.'
                    : 'At {scale} the drawing needs {need} {unit}, but the sheet has room for {free} {unit}. Part of it would be cut off at the sheet edge or under the title block.', {
                    scale: formatDrawingScale(cfg.scale),
                    need: `${fmtLen(sheetFit.needMm.width)} × ${fmtLen(sheetFit.needMm.height)}`,
                    free: `${fmtLen(sheetFit.freeMm.width)} × ${fmtLen(sheetFit.freeMm.height)}`,
                    unit: paperUnit,
                  })}
              </span>
              <span className="plot-sheet-fit-fixes">
                {sheetFit.fullPage && (
                  <button
                    type="button"
                    className="mini-btn accent"
                    data-testid="plot-fit-full-page"
                    onClick={() => setCfg({ ...cfg, pageMargin: 'full' })}
                  >
                    {trFmt('Full page ({size} margin)', { size: `${fmtLen(0)} ${paperUnit}` })}
                  </button>
                )}
                {sheetFit.turn && (
                  <button type="button" className="mini-btn accent" data-testid="plot-fit-turn" onClick={() => setCfg({ ...cfg, orientation: sheetFit.turn! })}>
                    {tr(sheetFit.turn === 'portrait' ? 'Portrait sheet' : 'Landscape sheet')}
                  </button>
                )}
                {sheetFit.larger && (
                  <button
                    type="button"
                    className="mini-btn accent"
                    data-testid="plot-fit-larger"
                    onClick={() => {
                      const { paperSize, orientation } = sheetFit.larger!;
                      setCfg({ ...cfg, paperSize, orientation, name: isPureModelLayout(baseSheet) ? cfg.name : resizedSheetName(baseSheet, paperSize, doc.layouts) });
                    }}
                  >
                    {trFmt('Larger sheet: {paper}', {
                      paper: sheetFit.larger.orientation === cfg.orientation
                        ? paperName(sheetFit.larger.paperSize)
                        : `${paperName(sheetFit.larger.paperSize)} ${tr(sheetFit.larger.orientation === 'portrait' ? 'Portrait' : 'Landscape')}`,
                    })}
                  </button>
                )}
                <button
                  type="button"
                  className="mini-btn accent"
                  data-testid="plot-fit-scale"
                  onClick={() => {
                    setCfg({ ...cfg, scale: sheetFit.scale });
                    setScaleText(formatPlotScaleText(sheetFit.scale));
                  }}
                >
                  {trFmt('Smaller scale: {scale}', { scale: formatPlotScaleText(sheetFit.scale) })}
                </button>
              </span>
            </div>
          )}
          {/* The confirmation and its Undo belong to the sheet the fix was made on, not to the next sheet picked. */}
          {dimFixed !== null && dimFixed.at === sourceId && (!dimCheck || dimFixed.kind === 'sheetOnly') && (
            <div className="plot-precheck-chip is-clean plot-dim-fixed span-2" data-testid="plot-dim-fixed" role="status">
              <span>
                {dimFixed.kind === 'notes' ? trFmt('Print sizes adjusted for {scale}.', { scale: dimFixed.scale })
                  : dimFixed.kind === 'arrows'
                  ? tr('Dimension arrows enlarged.')
                  : dimFixed.kind === 'sheetOnly'
                    ? trFmt(dimFixed.count === 1 ? 'Dimension scale {factor} set on 1 dimension on this sheet.' : 'Dimension scale {factor} set on {count} dimensions on this sheet.', {
                        factor: dimFixed.factor,
                        count: dimFixed.count,
                      })
                    : trFmt('Dimension scale set to {factor}.', {
                        factor: new Intl.NumberFormat(uiLang, { maximumFractionDigits: 3 }).format(dimFixed.factor),
                      })}
                {dimFixed.kind === 'scale' && overlapsNow > 0 &&
                  ' ' + trFmt('Overlapping dimension texts now: {count}. The Pre-Export Check can space them out.', { count: overlapsNow })}
              </span>
              {onUndo && (!plotPanel || panelStep() <= dimFixed.step) && (
                <button
                  type="button"
                  className="mini-btn"
                  data-testid="plot-dim-undo-btn"
                  onClick={onUndo}
                >
                  {tr('Undo')}
                </button>
              )}
            </div>
          )}
          {dimCheck && (
            <div
              className="plot-precheck-chip plot-dim-legibility span-2 has-issues"
              data-testid="plot-dim-legibility"
              data-dim-status={dimCheck.status}
              role="alert"
              title={!dimCheck.checked ? undefined :
                dimCheck.status === 'tooLarge'
                  ? trFmt('Dimension text prints larger than {max} {unit} on paper. The fix sets the overall dimension scale so text prints about {target} {unit} high.', {
                      max: fmtLen(MAX_PRINTED_DIM_TEXT_MM),
                      target: fmtLen(TARGET_PRINTED_DIM_TEXT_MM),
                      unit: paperUnit,
                    })
                  : trFmt('ISO 3098-1: the smallest lettering height is {min} {unit}. The fix sets the overall dimension scale so text prints about {target} {unit} high.', {
                      min: fmtLen(MIN_PRINTED_DIM_TEXT_MM),
                      target: fmtLen(TARGET_PRINTED_DIM_TEXT_MM),
                      unit: paperUnit,
                    })
              }
            >
              <span>
                ⚠ {dimCheck.checked > 0 &&
                  (dimCheck.status === 'tooLarge'
                    ? trFmt('Dimensions print too large at {scale}: text {text} {unit}, arrows {arrow} {unit} (maximum {max} {unit}).', {
                        scale: `${dimCheck.estimated ? '≈' : ''}${formatDrawingScale(dimCheck.estimated ? roughScale(dimCheck.scale) : dimCheck.scale)}`,
                        text: fmtLen(dimCheck.textMm),
                        arrow: fmtLen(dimCheck.arrowMm),
                        max: fmtLen(MAX_PRINTED_DIM_TEXT_MM),
                        unit: paperUnit,
                      })
                    : dimCheck.fixKind === 'arrows'
                      ? trFmt('Dimension arrows print too small at {scale}: {arrow} {unit} (minimum {min} {unit}).', {
                          scale: `${dimCheck.estimated ? '≈' : ''}${formatDrawingScale(dimCheck.estimated ? roughScale(dimCheck.scale) : dimCheck.scale)}`,
                          arrow: fmtLen(dimCheck.arrowMm),
                          min: fmtLen(MIN_PRINTED_DIM_TEXT_MM),
                          unit: paperUnit,
                        })
                      : trFmt('Dimensions print too small at {scale}: text {text} {unit}, arrows {arrow} {unit} (minimum {min} {unit}).', {
                          scale: `${dimCheck.estimated ? '≈' : ''}${formatDrawingScale(dimCheck.estimated ? roughScale(dimCheck.scale) : dimCheck.scale)}`,
                          text: fmtLen(dimCheck.textMm),
                          arrow: fmtLen(dimCheck.arrowMm),
                          min: fmtLen(MIN_PRINTED_DIM_TEXT_MM),
                          unit: paperUnit,
                        }))}
                {notes && ' ' + trFmt('Text on paper at {scale} — too small: {small}, too large: {large}.', {
                  scale: (notes.estimated ? '≈' : '') + plotRatio(notes.scale), small: notes.small, large: notes.large,
                })}
                {!!notes?.custom && ' ' + trFmt('Custom heights kept: {count}.', { count: notes.custom })}
                {notes && !notes.ids.size && ' ' + tr('Check the paper height or annotation scale.')}
                {onFixDimScale && dimCheck.fixKind === 'scale' && dimCheck.fixFactor !== null && overlapsAfterFix > overlapsNow && (
                  <span className="plot-dim-overlap-note" data-testid="plot-dim-overlap-note">
                    {' ' + trFmt('Overlapping dimension texts after the fix: {count}. The Pre-Export Check can space them out afterwards.', { count: overlapsAfterFix })}
                  </span>
                )}
              </span>
              {onFixDimScale && (dimPlan || !!notes?.automatic || !!notes?.custom) && (
                <div className="plot-dim-fix">{renderDimFix(dimCheck, dimPlan, onFixDimScale)}</div>
              )}
            </div>
          )}
          {publishSheetCount > 1 && onOpenPublish && (
            <div className="plot-precheck-chip span-2" data-testid="plot-publish-all">
              <span>{trFmt('This drawing has {count} sheets. Plot makes a PDF of this sheet only.', { count: publishSheetCount })}</span>
              <button type="button" className="mini-btn accent" data-testid="plot-publish-all-btn" disabled={scaleInvalid} onClick={openPublish}>
                {tr('All sheets in one PDF →')}
              </button>
            </div>
          )}
          {!hasViewports && (
            <div className="span-2" data-testid="plot-area-group" role="radiogroup" aria-label={tr('Plot area')} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>{tr('Plot area')}</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={plotArea.kind === 'extents'}
                  className={`mini-btn ${plotArea.kind === 'extents' ? 'accent' : ''}`}
                  data-testid="plot-area-extents"
                  style={{ flex: '0 0 auto' }}
                  onClick={() => setPlotArea({ kind: 'extents' })}
                >
                  {tr('Whole drawing')}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={plotArea.kind === 'selection'}
                  disabled={validSelectedIds.length === 0 && plotArea.kind !== 'selection'}
                  className={`mini-btn ${plotArea.kind === 'selection' ? 'accent' : ''}`}
                  data-testid="plot-area-selection"
                  style={{ flex: '0 0 auto' }}
                  onClick={() => {
                    if (validSelectedIds.length > 0) setPlotArea({ kind: 'selection', ids: validSelectedIds });
                  }}
                >
                  {plotArea.kind === 'selection'
                    ? trFmt('Selection ({count})', { count: plotArea.ids.length })
                    : validSelectedIds.length > 0
                      ? trFmt('Selection ({count})', { count: validSelectedIds.length })
                      : tr('Selection (none selected)')}
                </button>
                {onStartPlotWindowPick && (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={plotArea.kind === 'window'}
                    className={`mini-btn ${plotArea.kind === 'window' ? 'accent' : ''}`}
                    data-testid="plot-area-pick-window"
                    style={{ flex: '0 0 auto' }}
                    onClick={() => {
                      onClose();
                      onStartPlotWindowPick(cfg.tiledPrint ? `tiled:${sourceId}` : `source:${sourceId}`);
                    }}
                  >
                    {plotArea.kind === 'window' ? tr('Repick window →') : tr('Pick window on canvas →')}
                  </button>
                )}
                {plotArea.kind === 'window' && (
                  <span className="prop-hint" data-testid="plot-area-window-size" style={{ margin: 0 }}>
                    {`${fmtMm(plotArea.box.maxX - plotArea.box.minX)} × ${fmtMm(plotArea.box.maxY - plotArea.box.minY)} ${doc.settings.units}`}
                  </span>
                )}
              </div>
            </div>
          )}
          <label>
            {tr("Paper Size")}
            <select
              value={cfg.paperSize}
              onChange={(e) => {
                const paperSize = e.target.value as PaperSizeName;
                setCfg({ ...cfg, paperSize, name: isPureModelLayout(baseSheet) ? cfg.name : resizedSheetName(baseSheet, paperSize, doc.layouts) });
              }}
            >
              {(Object.keys(PAPER_SIZES_MM) as PaperSizeName[]).map((sz) => (
                <option key={sz} value={sz}>
                  {paperName(sz)} ({paperNum(PAPER_SIZES_MM[sz].width)} × {paperNum(PAPER_SIZES_MM[sz].height)} {paperUnit === 'in' ? 'in)' : tr("mm)")}
                </option>
              ))}
            </select>
          </label>
          <label>
            {tr("Orientation")}
            <select value={cfg.orientation} onChange={(e) => setCfg({ ...cfg, orientation: e.target.value as 'landscape' | 'portrait' })}>
              <option value="landscape">{tr("Landscape")}</option>
              <option value="portrait">{tr("Portrait")}</option>
            </select>
          </label>
          {hasViewports ? (
            <div className="span-2" data-testid="plot-viewport-scales" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
              <span>{trFmt('Scale is set per viewport ({scales}).', { scales: viewportScalesText })}</span>
              {onOpenViewports && (
                <button
                  type="button"
                  className="mini-btn"
                  data-testid="plot-edit-viewports"
                  style={{ flex: '0 0 auto' }}
                  onClick={() => {
                    onClose();
                    onOpenViewports();
                  }}
                >
                  {tr('Edit viewports…')}
                </button>
              )}
            </div>
          ) : !cfg.tiledPrint ? (
            <>
              <label>
                {tr("Plot Scale (0 = Fit, 50 = 1:50, 5:1 enlarges)")}
                <input
                  type="text"
                  inputMode="decimal"
                  value={scaleText}
                  aria-invalid={scaleInvalid || undefined}
                  data-number-invalid={scaleInvalid ? '' : undefined}
                  title={scaleInvalid ? tr('Type the scale as 50, 1:50 or 5:1 (0 = Fit to paper).') : undefined}
                  onChange={(e) => {
                    setScaleText(e.target.value);
                    const n = parsePlotScaleText(e.target.value);
                    if (n !== null) setCfg({ ...cfg, scale: n });
                  }}
                  onBlur={() => setScaleText(normalizePlotScaleText(scaleText))}
                />
                {scaleInvalid && (
                  <span className="field-error" data-testid="plot-scale-invalid">
                    {tr('Type the scale as 50, 1:50 or 5:1 (0 = Fit to paper).')}
                  </span>
                )}
              </label>
              <label>
                {tr('Margins')}
                <select
                  data-testid="plot-page-margin"
                  value={cfg.pageMargin ?? 'standard'}
                  onChange={(e) => setCfg({ ...cfg, pageMargin: e.target.value as 'standard' | 'full' })}
                >
                  <option value="standard">{trFmt('Standard ({size})', { size: `${fmtLen(10)} ${paperUnit}` })}</option>
                  <option value="full">{trFmt('Full page ({size})', { size: `${fmtLen(0)} ${paperUnit}` })}</option>
                </select>
              </label>
              <label>
                {/* The shared list (also in Page Setup and the viewport); it shows the scale the typed text gives. */}
                {tr("Scale")}
                <select
                  data-testid="plot-scale-preset"
                  value={cfg.scale}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    setCfg({ ...cfg, scale: n });
                    setScaleText(formatPlotScaleText(n));
                  }}
                >
                  {drawingScaleOptions(cfg.scale).map((s) => (
                    <option key={s} value={s}>{formatDrawingScale(s, tr('Fit'))}</option>
                  ))}
                </select>
              </label>
              <div className="span-2 plot-scale-presets" data-testid="plot-scale-presets" role="group" aria-label={tr("Plot scale presets")}>
                {PLOT_SCALE_PRESETS.map((preset) => {
                  const active = !scaleInvalid && cfg.scale === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      className={`mini-btn${active ? ' accent' : ''}`}
                      data-testid={`plot-scale-preset-${preset}`}
                      aria-pressed={active}
                      onClick={() => {
                        setCfg({ ...cfg, scale: preset });
                        setScaleText(formatPlotScaleText(preset));
                      }}
                    >
                      {preset === 0 ? tr('Fit') : formatPlotScaleText(preset)}
                    </button>
                  );
                })}
              </div>
            </>
          ) : null}
          <div className="span-2 plot-pen-table-row" data-testid="plot-pen-table-row">
            <label className="plot-pen-table-label">
              {tr('Pen table (CTB/STB)')}
              <select
                data-testid="plot-pen-table-select"
                value={penTableSelectValue}
                disabled={!hasPenRules}
                onChange={(e) => {
                  const next = e.target.value;
                  if (next === 'none') {
                    updateOutputChoice({ plotStyleName: 'none' });
                  } else {
                    const keepGray = (cfg.plotStyleName ?? '').toLowerCase().startsWith('grayscale');
                    updateOutputChoice({ plotStyleName: keepGray ? 'grayscale.ctb' : undefined });
                  }
                }}
              >
                {hasPenRules ? (
                  <>
                    <option value="active">{activePenTableLabel}</option>
                    <option value="none">{tr('None (drawing colors)')}</option>
                  </>
                ) : (
                  <option value="none">{tr('None (no CTB/STB rules)')}</option>
                )}
              </select>
            </label>
            {onOpenPlotStyles && (
              <button
                type="button"
                className="mini-btn"
                data-testid="plot-open-plotstyle"
                onClick={() => {
                  onClose();
                  onOpenPlotStyles(sourceId);
                }}
              >
                {tr('Plot Styles (pen table) →')}
              </button>
            )}
          </div>
          <label>
            {tr("Drawing Title")}
            <input type="text" value={cfg.title} onChange={(e) => setCfg({ ...cfg, ...typedSheetTitle(e.target.value) })} />
          </label>
          <label>
            {tr("Drawing Number")}
            <input type="text" value={cfg.drawingNumber} onChange={(e) => setCfg({ ...cfg, drawingNumber: e.target.value })} />
          </label>
          <label>
            {tr("Author / Designer")}
            <input type="text" value={cfg.author} onChange={(e) => setCfg({ ...cfg, author: e.target.value })} />
          </label>
          <label>
            {tr("Revision")}
            <input type="text" placeholder={tr("e.g. A")} value={cfg.revision} onChange={(e) => setCfg({ ...cfg, revision: e.target.value })} />
          </label>
          <label>
            {tr("Material")}
            <input
              type="text"
              data-testid="plot-material"
              placeholder={tr("e.g. S235JR, 3 mm")}
              value={cfg.material ?? ''}
              onChange={(e) => setCfg({ ...cfg, material: e.target.value || undefined })}
            />
          </label>
          <div className="modal-checks span-2">
            <label className="check-inline">
              <input
                type="checkbox"
                checked={cfg.monochrome}
                onChange={(e) => {
                  const checked = e.target.checked;
                  const wasGray = (cfg.plotStyleName ?? '').toLowerCase().startsWith('grayscale');
                  updateOutputChoice({ monochrome: checked, ...(checked && wasGray ? { plotStyleName: undefined } : {}) });
                }}
              />
              {tr("Monochrome (Black & White CTB)")}
            </label>
            <label className="check-inline">
              <input
                type="checkbox"
                data-testid="plot-grayscale"
                checked={!cfg.monochrome && (cfg.plotStyleName ?? '').toLowerCase().startsWith('grayscale')}
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateOutputChoice({
                    monochrome: checked ? false : cfg.monochrome,
                    plotStyleName: checked ? 'grayscale.ctb' : (cfg.plotStyleName ?? '').toLowerCase().startsWith('grayscale') ? undefined : cfg.plotStyleName,
                  });
                }}
              />
              {tr('Grayscale')}
            </label>
            {(() => {
              // Said before the export: the drawing's other sheets print the other way, so a PDF of all would mix.
              const other = otherPrintedSheets.filter((l) => Boolean(l.monochrome) !== Boolean(cfg.monochrome));
              if (other.length === 0) return null;
              const names = other.map((l) => l.name).join(', ');
              return (
                <span className="prop-hint span-2" role="status" data-testid="plot-mixed-colour">
                  {cfg.monochrome
                    ? trFmt('Other sheets in this drawing print in colour ({names}), so a PDF of all sheets would mix colour and black and white.', { names })
                    : trFmt('Other sheets in this drawing print in black and white ({names}), so a PDF of all sheets would mix colour and black and white.', { names })}
                </span>
              );
            })()}
            <label className="check-inline" title={cfg.monochrome ? tr('Already black & white in Monochrome mode') : tr('Darkens yellow, cyan, and pale lines and text on white paper (solid fills keep their lightness)')}>
              <input
                type="checkbox"
                data-testid="plot-auto-darken"
                disabled={cfg.monochrome}
                checked={cfg.autoDarkenLightColors !== false}
                onChange={(e) => updateOutputChoice({ autoDarkenLightColors: e.target.checked })}
              />
              {tr("Auto-darken light colors on white paper")}
              {paleColorCount > 0 && !cfg.monochrome && (
                <span className="plot-pale-badge">({paleColorCount})</span>
              )}
            </label>
            <label className="check-inline">
              <input
                type="checkbox"
                data-testid="plot-title-block"
                checked={cfg.showTitleBlock}
                onChange={(e) => setCfg({ ...cfg, showTitleBlock: e.target.checked })}
              />
              {tr("Include Engineering Title Block")}
            </label>
            <OwnTitleBlockHint finding={ownTitle} on={cfg.showTitleBlock} testId="plot-own-title-block" />
            <label className="check-inline">
              <input
                type="checkbox"
                data-testid="plot-sheet-border"
                disabled={cfg.tiledPrint || cfg.pageMargin === 'full'}
                checked={!cfg.tiledPrint && sheetPrintsBorder(plotDoc, effectiveCfg)}
                onChange={(e) => setCfg({ ...cfg, showSheetBorder: e.target.checked })}
              />
              {tr("Print sheet border")}
            </label>
            <label className="check-inline">
              <input type="checkbox" checked={Boolean(cfg.includeLayers)} onChange={(e) => updateOutputChoice({ includeLayers: e.target.checked })} />
              {tr("Include Toggleable CAD Layers (PDF OCG)")}
            </label>
            <label className="check-inline">
              <input type="checkbox" checked={Boolean(cfg.pdfA)} onChange={(e) => updateOutputChoice({ pdfA: e.target.checked })} />
              {tr("Archival XMP + Embedded sRGB ICC Metadata (unembedded Base14 fonts)")}
            </label>
            <label className="check-inline">
              <input type="checkbox" checked={Boolean(cfg.tiledPrint)} onChange={(e) => setCfg({ ...cfg, tiledPrint: e.target.checked })} />
              {tr("1:1 Tiled / Poster Print (multi-sheet)")}
            </label>
          </div>
          {cfg.tiledPrint && (
            <>
              <label>
                {tr("Tiled Scale (1:N, 1 = true 1:1)")}
                <NumberInput
                  min={0.1}
                  step={0.5}
                  value={cfg.tileScale ?? 1}
                  onChange={(e) => setCfg({ ...cfg, tileScale: Math.max(0.1, parseFloat(e.target.value) || 1) })}
                />
              </label>
              <label>
                {trFmt('Tile Overlap ({unit})', { unit: paperUnit })}
                <NumberInput
                  min={0}
                  max={paperNum(40)}
                  step={paperUnit === 'in' ? 0.05 : 1}
                  value={paperNum(cfg.tileOverlapMm ?? 10)}
                  onChange={(e) => {
                    const v = (parseFloat(e.target.value) || 0) * (paperUnit === 'in' ? 25.4 : 1);
                    setCfg({ ...cfg, tileOverlapMm: Math.max(0, Math.min(40, v)) });
                  }}
                />
              </label>
              <label className="check-inline span-2">
                <input type="checkbox" checked={cfg.tileCropMarks ?? true} onChange={(e) => setCfg({ ...cfg, tileCropMarks: e.target.checked })} />
                {tr("Print Registration Crosshairs, Cut Marks & Tile Labels")}
              </label>
              {tileGrid && (
                <div className="span-2" data-testid="plot-tiled-grid-summary" style={{ fontSize: 12 }}>
                  {tr("Tiled Poster Grid:")} <strong>{tileGrid.cols} × {tileGrid.rows} = {fmtInt(tileGrid.totalSheets)} {cfg.paperSize} {tileGrid.totalSheets === 1 ? tr('paper sheet') : tr('paper sheets')}</strong> ({formatDrawingScale(tileGrid.scale)}{tr(", overlap")} {paperUnit === 'in' ? `${fmtLen(tileGrid.overlapMm)} in).` : <>{tileGrid.overlapMm} {tr("mm).")}</>}
                </div>
              )}
            </>
          )}
        </div>

        <div className="plot-modal-preview-pane">
          <div className="plot-preview-header">
            <strong>{tr("Live Page Preview")}</strong>
            <span data-testid="plot-preview-meta">
              {cfg.tiledPrint && tileGrid
                ? `${tileGrid.cols}×${tileGrid.rows} = ${fmtInt(tileGrid.totalSheets)} ${cfg.paperSize} (${formatDrawingScale(tileGrid.scale)})${areaPreviewBadge}`
                : `${cfg.paperSize} ${cfg.orientation === 'landscape' ? tr('Landscape') : tr('Portrait')} · ${formatPlotScaleLabel(effectiveCfg, uiLang)}${fitScale && fitScale < 1 ? ` ≈${plotRatio(fitScale)}` : ''}${areaPreviewBadge}`}
            </span>
          </div>
          <PlotPreview draw={drawPreview} paper={effectiveCfg} poster={tileGrid ? {
            width: tileGrid.sheetWidthMm + (tileGrid.cols - 1) * Math.max(10, tileGrid.sheetWidthMm - tileGrid.overlapMm),
            height: tileGrid.sheetHeightMm + (tileGrid.rows - 1) * Math.max(10, tileGrid.sheetHeightMm - tileGrid.overlapMm),
          } : undefined} />
          <div className="plot-preview-caption">
            <span data-testid="plot-preview-size">{sheetDimText}</span>
            <span data-testid="plot-preview-style">
              {(() => {
                const styleName = (cfg.plotStyleName ?? '').toLowerCase();
                const isMono = cfg.monochrome || styleName.startsWith('monochrome');
                const isGray = !isMono && styleName.startsWith('grayscale');
                const modeLabel = isMono
                  ? tr('Monochrome')
                  : isGray
                    ? tr('Grayscale')
                    : cfg.autoDarkenLightColors !== false
                      ? tr("Color (auto-darkened)")
                      : tr("Color (raw)");
                if (styleName.startsWith('none')) return modeLabel;
                const stbActive = doc.plotStyleMode === 'stb' && (doc.stbTable?.length ?? 0) > 0;
                const ctbActive = doc.plotStyleMode !== 'stb' && (doc.ctbTable?.length ?? 0) > 0;
                if (stbActive) {
                  return `${modeLabel} · ${trFmt('STB ({count})', { count: doc.stbTable!.length })}`;
                }
                if (ctbActive) {
                  return `${modeLabel} · ${trFmt('CTB ({count})', { count: doc.ctbTable!.length })}`;
                }
                return modeLabel;
              })()}
            </span>
          </div>
        </div>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>
          {tr("Cancel")}
        </button>
        {!isPureModelLayout(baseSheet) && (
          <button type="button" className="btn-secondary" data-commit="" disabled={scaleInvalid} onClick={() => { saveSheet(sheetWithPlotWindow()); onClose(); }}>
            {doc.layouts.length ? tr('Update Layout Sheet') : tr('Add Layout Sheet')}
          </button>
        )}
        {cropped && !printsNothing && (
          <label className="plot-crop-consent">
            <input type="checkbox" data-testid="plot-crop-consent" checked={acceptedCrop}
              onChange={e => setAcceptedCrop(e.target.checked)} />
            {tr('Include only the visible part in the PDF. The rest will be cut off.')}
          </label>
        )}
        <PdfExportButton source={doc} lang={uiLang} disabled={scaleInvalid || (cropped && !acceptedCrop) || printsNothing || Boolean(tiledWarning?.exceedsHardLimit)} onExport={() => {
          // Downloading remembers choices without silently rewriting the sheet; for a real sheet with changed settings,
          // pass `update` so App offers the one-click "Update sheet" receipt. Pure Model never prompts to overwrite a sheet.
          const update =
            doc.layouts.length && !isPureModelLayout(baseSheet) && effectiveCfg === cfg
              ? sheetUpdateForPlot({ ...cfg, tiledPrint: baseSheet.tiledPrint }, buildFreshCfg(baseSheet, false))
              : undefined;
          const names = fromModelSpace ? { footer: tr('Model') } : { fileSheet: baseSheet.name };
          onExportPdf(printCfg, nestInfo.ask ? (nestSheetsOnly ? 'sheets' : 'whole') : undefined, effectivePlotArea, update, names);
          onClose();
        }}>
          {cfg.tiledPrint ? tr('Download Tiled PDF') : tr('Download Vector PDF')}
        </PdfExportButton>
      </div>
    </>
  );
};

const ArrayModal: React.FC<{
  doc: CadDocument;
  selectedIds: Set<string>;
  selectedCount: number;
  defaultCenter: Point2D;
  onClose: () => void;
  onRect: (rows: number, cols: number, rowSp: number, colSp: number) => void;
  onPolar: (center: Point2D, count: number, fillDeg: number, rotateItems: boolean) => void;
  onPath: (pathEntityId: string, mode: 'count' | 'distance', value: number, align: boolean) => void;
  editArrayId?: string;
  onUpdate?: (arrayId: string, patch: Partial<AssociativeArrayMeta>) => void;
}> = ({ doc, selectedIds, selectedCount, defaultCenter, onClose, onRect, onPolar, onPath, editArrayId, onUpdate }) => {
  const { tr } = useUiI18n();
  const editMembers = editArrayId ? doc.entities.filter((e) => e.arrayMeta?.arrayId === editArrayId) : [];
  const editMeta = editMembers[0]?.arrayMeta;
  const defaultArrSp =
    doc.settings.units === 'in'
      ? 2
      : doc.settings.units === 'ft'
        ? 2
        : doc.settings.units === 'm'
          ? 0.5
          : doc.settings.units === 'cm'
            ? 5
            : 50;
  const [mode, setMode] = useState<'rect' | 'polar' | 'path'>(editMeta?.kind ?? 'rect');
  const [rows, setRows] = useState(editMeta?.rows ?? 3);
  const [cols, setCols] = useState(editMeta?.cols ?? 4);
  const [rowSp, setRowSp] = useState(editMeta?.rowSpacing ?? defaultArrSp);
  const [colSp, setColSp] = useState(editMeta?.colSpacing ?? defaultArrSp);
  // Editing keeps the stored center at full precision, so an unchanged Update never shifts the array.
  // A polar array moved as a whole starts from its real (re-fitted) center; Cancel leaves the drawing untouched.
  const [startCenter] = useState(() =>
    editArrayId && editMeta?.kind === 'polar' ? (updateAssociativeArray(doc, editArrayId, {}).movedCenter ?? editMeta.center) : editMeta?.center,
  );
  const [cx, setCx] = useState(startCenter ? startCenter.x : Number(defaultCenter.x.toFixed(2)));
  const [cy, setCy] = useState(startCenter ? startCenter.y : Number(defaultCenter.y.toFixed(2)));
  // The fields show a rounded draft; what the user types is shown verbatim and used as typed.
  const [cxText, setCxText] = useState(() => String(Number(cx.toFixed(4))));
  const [cyText, setCyText] = useState(() => String(Number(cy.toFixed(4))));
  // Number fields keep what the user typed; a blank or invalid field disables Generate/Update (never a silent 0 or 1).
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const fieldChecks: boolean[] = [];
  const centerOk = (t: string) => t.trim() !== '' && Number.isFinite(Number(t));
  const numField = (key: string, value: number, set: (n: number) => void, ok: (n: number) => boolean = () => true) => {
    const raw = drafts[key];
    const valid = raw === undefined || (raw.trim() !== '' && Number.isFinite(Number(raw)) && ok(Number(raw)));
    fieldChecks.push(valid);
    return {
      value: raw ?? String(value),
      'aria-invalid': valid ? undefined : true,
      onChange: (e: { target: { value: string } }) => {
        const v = e.target.value;
        setDrafts((d) => ({ ...d, [key]: v }));
        const n = Number(v);
        if (v.trim() !== '' && Number.isFinite(n) && ok(n)) set(n);
      },
    };
  };
  const [count, setCount] = useState(editMeta?.count ?? 6);
  const [fillDeg, setFillDeg] = useState(editMeta?.fillAngleDeg ?? 360);
  const [rotateItems, setRotateItems] = useState(editMeta?.rotateItems ?? true);
  const editing = Boolean(editMeta && editArrayId && onUpdate);

  const pathCandidates = doc.entities.filter(
    (e) =>
      !selectedIds.has(e.id) &&
      (e.type === 'line' || e.type === 'polyline' || e.type === 'arc' || e.type === 'circle' || e.type === 'spline'),
  );
  const [pathId, setPathId] = useState(pathCandidates[0]?.id ?? '');
  const [pathMode, setPathMode] = useState<'count' | 'distance'>('count');
  const editByDistance = editMeta?.kind === 'path' && editMeta.pathMode === 'distance';
  const [pathVal, setPathVal] = useState(editMeta?.kind === 'path' ? (editByDistance ? editMeta.pathSpacing ?? 10 : editMeta.count ?? 8) : 8);
  const editPathMissing = editMeta?.kind === 'path' && !doc.entities.some((e) => e.id === editMeta.pathEntityId);
  const [pathAlign, setPathAlign] = useState(editMeta?.rotateItems ?? true);

  return (
    <>
      <div className="modal-header">
        <h3>
          {editing
            ? `Edit Array (${editMembers.length} items)`
            : `Array (${selectedCount} selected object${selectedCount === 1 ? '' : 's'})`}
        </h3>
        <button type="button" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
      </div>
      <div className="modal-tabs">
        <button type="button" className={mode === 'rect' ? 'active' : ''} disabled={editing && mode !== 'rect'} onClick={() => setMode('rect')}>
          {tr("Rectangular")}
        </button>
        <button type="button" className={mode === 'polar' ? 'active' : ''} disabled={editing && mode !== 'polar'} onClick={() => setMode('polar')}>
          {tr("Polar")}
        </button>
        <button type="button" className={mode === 'path' ? 'active' : ''} disabled={editing && mode !== 'path'} onClick={() => setMode('path')}>
          {tr("Path Array")}
        </button>
      </div>
      {mode === 'rect' ? (
        <div className="modal-body grid-2">
          <label>{tr("Rows")}<NumberInput min={1} max={100} {...numField('rows', rows, setRows, (n) => Number.isInteger(n) && n >= 1 && n <= 100)} /></label>
          <label>{tr("Columns")}<NumberInput min={1} max={100} {...numField('cols', cols, setCols, (n) => Number.isInteger(n) && n >= 1 && n <= 100)} /></label>
          <label>{tr("Row Spacing (ΔY)")}<NumberInput step="any" {...numField('rowSp', rowSp, setRowSp)} /></label>
          <label>{tr("Column Spacing (ΔX)")}<NumberInput step="any" {...numField('colSp', colSp, setColSp)} /></label>
        </div>
      ) : mode === 'polar' ? (
        <div className="modal-body grid-2">
          {/* Shown rounded; the exact stored center is kept until the user edits the field. */}
          <label>{tr("Center X")}<NumberInput step="any" aria-invalid={centerOk(cxText) ? undefined : true} value={cxText} onChange={(e) => { setCxText(e.target.value); setCx(Number(e.target.value)); }} /></label>
          <label>{tr("Center Y")}<NumberInput step="any" aria-invalid={centerOk(cyText) ? undefined : true} value={cyText} onChange={(e) => { setCyText(e.target.value); setCy(Number(e.target.value)); }} /></label>
          <label>{tr("Total Items")}<NumberInput min={2} max={360} {...numField('count', count, setCount, (n) => Number.isInteger(n) && n >= 2 && n <= 360)} /></label>
          <label>{tr("Fill Angle (°)")}<NumberInput angle step="any" {...numField('fill', fillDeg, setFillDeg, (n) => n !== 0)} /></label>
          <label className="check-inline">
            <input type="checkbox" checked={rotateItems} onChange={(e) => setRotateItems(e.target.checked)} />
            {tr("Rotate items as copied")}
          </label>
        </div>
      ) : editing ? (
        // Editing a path array: only what Update Array can change (path and spacing mode stay as created).
        <div className="modal-body grid-2">
          {editPathMissing && (
            <p className="span-2" role="alert" style={{ color: "var(--danger, #f87171)", margin: 0 }}>
              {tr("The path curve of this array was erased, so it cannot be updated. Undo the erase, or use Array again on the objects to make a new array.")}
            </p>
          )}
          <label>
            {editByDistance ? 'Spacing distance' : 'Items per object (incl. the original)'}
            <NumberInput min={editByDistance ? undefined : 2} step={editByDistance ? 'any' : 1} {...numField('pathVal', pathVal, setPathVal, (n) => (editByDistance ? n > 0 : Number.isInteger(n) && n >= 2))} />
          </label>
          <label className="check-inline span-2">
            <input type="checkbox" checked={pathAlign} onChange={(e) => setPathAlign(e.target.checked)} />
            {tr("Align items tangent to path curve")}
          </label>
        </div>
      ) : (
        <div className="modal-body grid-2">
          <label className="span-2">
            {tr("Path Curve (Line / Polyline / Arc / Circle / Spline)")}
            <select value={pathId} onChange={(e) => setPathId(e.target.value)}>
              {pathCandidates.length === 0 && <option value="">{tr("No unselected curve in drawing")}</option>}
              {pathCandidates.map((c) => (
                <option key={c.id} value={c.id}>{c.type.toUpperCase()} ({c.id}{tr(") — Layer")} {c.layer}</option>
              ))}
            </select>
          </label>
          <label>
            {tr("Distribution Mode")}
            <select value={pathMode} onChange={(e) => setPathMode(e.target.value as any)}>
              <option value="count">{tr("Divide (Total Items)")}</option>
              <option value="distance">{tr("Measure (Fixed Spacing)")}</option>
            </select>
          </label>
          <label>
            {pathMode === 'count' ? 'Item Count' : 'Spacing Distance'}
            <NumberInput min={pathMode === 'count' ? 1 : 0.001} step="any" {...numField('pathVal', pathVal, setPathVal, (n) => n > 0)} />
          </label>
          <label className="check-inline span-2">
            <input type="checkbox" checked={pathAlign} onChange={(e) => setPathAlign(e.target.checked)} />
            {tr("Align items tangent to path curve")}
          </label>
        </div>
      )}
      {(fieldChecks.some((v) => !v) || (mode === 'polar' && !(centerOk(cxText) && centerOk(cyText)))) && (
        <p role="alert" style={{ color: 'var(--danger, #f87171)', margin: '0 16px' }}>
          {tr("Enter a valid number in every field: Rows/Columns a whole number 1–100, Total Items a whole number 2–360, items per object a whole number of at least 2, spacing above 0, Center X/Y a number, Fill Angle not 0.")}
        </p>
      )}
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>{tr("Cancel")}</button>
        <button
          type="button"
          className="btn-primary"
          disabled={
            fieldChecks.some((v) => !v) ||
            (!editing && mode === 'path' && !pathId) ||
            (editing && editPathMissing) ||
            (mode === 'polar' && !(cxText.trim() !== '' && Number.isFinite(Number(cxText)) && cyText.trim() !== '' && Number.isFinite(Number(cyText))))
          }
          onClick={() => {
            if (editing && editArrayId && onUpdate) {
              if (mode === 'rect') onUpdate(editArrayId, { rows: Math.max(1, Math.round(rows)), cols: Math.max(1, Math.round(cols)), rowSpacing: rowSp, colSpacing: colSp });
              else if (mode === 'polar') onUpdate(editArrayId, { center: { x: cx, y: cy }, count: Math.max(2, Math.round(count)), fillAngleDeg: fillDeg, rotateItems });
              else if (editByDistance) onUpdate(editArrayId, { pathSpacing: pathVal, rotateItems: pathAlign }); // exactly as shown (validated > 0)
              else onUpdate(editArrayId, { count: Math.max(2, Math.round(pathVal)), rotateItems: pathAlign });
              onClose();
              return;
            }
            if (mode === 'rect') onRect(rows, cols, rowSp, colSp);
            else if (mode === 'polar') onPolar({ x: cx, y: cy }, count, fillDeg, rotateItems);
            else if (pathId) onPath(pathId, pathMode, pathVal, pathAlign);
            onClose();
          }}
        >
          {editing ? 'Update Array' : 'Generate Array'}
        </button>
      </div>
    </>
  );
};

// Use drawing coordinates, without the padding used when zooming to a selection.
function selectionBase(doc: CadDocument, ids: ReadonlySet<string>): Point2D {
  let x = Infinity, y = Infinity;
  for (const entity of doc.entities) {
    if (!ids.has(entity.id)) continue;
    const { minX, minY } = entityBBox(entity, doc);
    if (!Number.isFinite(minX) || !Number.isFinite(minY)) continue;
    x = Math.min(x, minX);
    y = Math.min(y, minY);
  }
  return Number.isFinite(x) ? { x, y } : { x: 0, y: 0 };
}

/** The first free default block name in the user's language: BLOK_1, BLOK_2 … in Danish, BLOCK_1 … otherwise. */
export function defaultBlockName(existing: readonly string[], da: boolean): string {
  const taken = new Set(existing.map(tableNameKey));
  const prefix = da ? 'BLOK_' : 'BLOCK_';
  let i = 1;
  while (taken.has(prefix + i)) i++;
  return prefix + i;
}

export const BlockCreateModal: React.FC<{
  selectedCount: number;
  defaultBase: () => Point2D;
  existingBlockNames: string[];
  initialDraft?: BlockCreateDraft | null;
  onClose: () => void;
  onCreate: (name: string, desc: string, base: Point2D, convert: boolean, allowRedefine?: boolean) => void;
  onStartPick?: (draft: BlockCreateDraft) => void;
  onStartPickBase?: (draft: BlockCreateDraft) => void;
}> = ({ selectedCount, defaultBase, existingBlockNames, initialDraft, onClose, onCreate, onStartPick, onStartPickBase }) => {
  const { tr, trFmt, lang } = useUiI18n();
  const da = lang === 'da';
  const action = useRef<HTMLButtonElement>(null);
  const [name, setName] = useState(() => initialDraft?.name || defaultBlockName(existingBlockNames, da));
  const [desc, setDesc] = useState(initialDraft?.desc ?? '');
  const [base, setBase] = usePanelState(() => initialDraft?.explicitBase
    ? { x: initialDraft.bx, y: initialDraft.by, explicit: true }
    : { ...defaultBase(), explicit: false });
  const { x: bx, y: by } = base;
  const [convert, setConvert] = usePanelState(initialDraft?.convert ?? true);
  const [confirmRedefine, setConfirmRedefine] = usePanelState(false);

  // The name is kept as typed ("Manometr"). A name that already exists in another letter case is that block.
  const { name: normalizedName, existing: alreadyExists } = resolveNewTableName(existingBlockNames, name);
  const nameError = !normalizedName
    ? tr('Enter a block name.')
    : /[<>/\\":;?*|,=]/.test(normalizedName) && !alreadyExists
      ? tr('Use a name without reserved characters, e.g. BRACKET_1.')
      : '';

  return (
    <>
      <div className="modal-header">
        <h3>{tr("Create Block Definition (BLOCK)")}</h3>
        <button type="button" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
      </div>
      <div className="modal-body grid-2">
        {selectedCount === 0 && (
          <p className="span-2 prop-hint" style={{ margin: 0 }}>
            {tr("No objects selected yet. Click")} <strong>{tr("Select Objects on Canvas")}</strong> {tr("below to pick geometry directly on your drawing.")}
          </p>
        )}
        <label className="span-2">
          {tr("Block Name")}
          <input
            type="text"
            value={name}
            aria-invalid={Boolean(nameError)}
            aria-describedby={nameError ? 'block-name-error' : undefined}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
              e.preventDefault();
              e.stopPropagation();
              // Reuse button validation, including number fields and overwrite confirmation.
              if (!e.repeat && !nameError) action.current?.click();
            }}
            onChange={(e) => {
              setName(e.target.value);
              setConfirmRedefine(false);
            }}
          />
        </label>
        {nameError && <span id="block-name-error" role="alert" className="span-2">{nameError}</span>}
        {alreadyExists && (
          <label className="check-inline span-2" style={{ color: 'var(--amber)' }}>
            <input
              type="checkbox"
              checked={confirmRedefine}
              onChange={(e) => setConfirmRedefine(e.target.checked)}
            />
            {tr("Block \"")}{normalizedName}{tr("\" already exists — confirm to redefine it")}
          </label>
        )}
        <label className="span-2">
          {tr("Description")}
          <input type="text" value={desc} onChange={(e) => setDesc(e.target.value)} placeholder={tr("Optional notes...")} />
        </label>
        <label>{tr("Base Point X")}<NumberInput step="any" value={bx} onChange={(e) => setBase({ ...base, x: Number(e.target.value), explicit: true })} /></label>
        <label>{tr("Base Point Y")}<NumberInput step="any" value={by} onChange={(e) => setBase({ ...base, y: Number(e.target.value), explicit: true })} /></label>
        <p className="span-2 prop-hint" style={{ margin: 0 }}>
          {base.explicit ? tr('Custom base point') : tr('Automatic base point at the lower left of the selection')}
          {' · '}{tr('The ring marks the insertion point.')}
        </p>
        {onStartPickBase && (
          <button
            type="button"
            className="mini-btn span-2"
            data-testid="block-pick-base-btn"
            onClick={() => {
              onClose();
              onStartPickBase({ name, desc, bx, by, convert, explicitBase: base.explicit });
            }}
          >
            {tr("⌖ Pick Base Point on Canvas →")}
          </button>
        )}
        <label className="check-inline span-2">
          <input type="checkbox" checked={convert} onChange={(e) => setConvert(e.target.checked)} />
          {selectedCount === 1
            ? tr('Turn the selected object into a block insert')
            : trFmt('Turn the {count} selected objects into a block insert', { count: selectedCount })}
        </label>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>{tr("Cancel")}</button>
        {selectedCount === 0 && onStartPick ? (
          <button
            type="button"
            ref={action}
            data-testid="block-pick-objects-btn"
            className="btn-primary"
            onClick={() => {
              onClose();
              onStartPick({ name, desc, bx, by, convert, explicitBase: base.explicit });
            }}
          >
            {tr("Select Objects on Canvas →")}
          </button>
        ) : (
          <button
            type="button"
            className="btn-primary"
            ref={action}
            disabled={selectedCount === 0 || Boolean(nameError) || (alreadyExists && !confirmRedefine)}
            onClick={() => {
              onCreate(normalizedName, desc, { x: bx, y: by }, convert, alreadyExists && confirmRedefine);
              onClose();
            }}
          >
            {tr(alreadyExists ? 'Redefine Block' : 'Create Block')} ({selectedCount === 1 ? tr('1 object', 'blockDialog') : trFmt('{count} objects', { count: selectedCount }, 'blockDialog')})
          </button>
        )}
      </div>
    </>
  );
};

const BlockInsertModal: React.FC<{
  doc: CadDocument;
  defaultPos: Point2D;
  activeBeditBlock: string | null;
  onClose: () => void;
  onInsert: (name: string, pos: Point2D, sx: number, sy: number, rotDeg: number, fieldValues?: Record<string, string>) => void;
  onStartPlace?: (name: string, sx: number, sy: number, rotDeg: number, fieldEntry?: { values: Record<string, string>; ask: boolean }) => void;
  onStartPlaceMyBlock?: (entryId: string, sx: number, sy: number, rotDeg: number) => void;
  onOpenSymbolLibrary?: () => void;
  onReadBlockFile?: (file: File) => Promise<CadDocument>;
  onFetchBlocks?: (source: CadDocument, names: readonly string[], choice: 'replace' | 'keep', fileName: string) => { roots: string[]; inner: string[] } | null;
}> = ({ doc, defaultPos, activeBeditBlock, onClose, onInsert, onStartPlace, onStartPlaceMyBlock, onOpenSymbolLibrary, onReadBlockFile, onFetchBlocks }) => {
  const { tr, trFmt, lang } = useUiI18n();
  // mine-blokke-valg-01: fetch blocks from a DWG, DXF or .f2d into this drawing, in this dialog (no new tab).
  const canFetch = Boolean(onReadBlockFile && onFetchBlocks) && !activeBeditBlock;
  const fileRef = useRef<HTMLInputElement>(null);
  type FetchState =
    | { kind: 'idle' }
    | { kind: 'reading'; file: string }
    | { kind: 'error'; text: string }
    | { kind: 'choose'; file: string; source: CadDocument; names: string[]; checked: Set<string>; choice: 'keep' | 'replace' };
  const [fetchState, setFetchState] = useState<FetchState>({ kind: 'idle' });
  const [fetchedNote, setFetchedNote] = useState<string | null>(null);
  const readSeq = useRef(0);
  const readFile = async (file: File) => {
    if (!onReadBlockFile) return;
    const seq = ++readSeq.current;
    setFetchedNote(null);
    setFetchState({ kind: 'reading', file: file.name });
    let source: CadDocument;
    try {
      source = await onReadBlockFile(file);
    } catch {
      if (seq !== readSeq.current) return;
      setFetchState({ kind: 'error', text: formatUi(tr('Desk2D could not read “{file}”. It may be damaged, or it is not a DWG, DXF or .f2d drawing. Choose another file.', MB), { file: file.name }) });
      return;
    }
    if (seq !== readSeq.current) return;
    const found = blocksToFetch(source);
    if (found.length === 0) {
      setFetchState({ kind: 'error', text: formatUi(tr('“{file}” has no named blocks to fetch. Choose another file, or open the Symbol Library.', MB), { file: file.name }) });
      return;
    }
    setFetchState({ kind: 'choose', file: file.name, source, names: found, checked: new Set(found.length === 1 ? found : []), choice: 'keep' });
  };
  const choosing = fetchState.kind === 'choose' ? fetchState : null;
  const fetchUnit = useMemo(() => (choosing ? fetchUnits(doc, choosing.source) : null), [choosing?.source, doc.settings]); // eslint-disable-line react-hooks/exhaustive-deps
  const fetchStatus = useMemo(
    () => (choosing && fetchUnit ? importStatusOf(doc, choosing.source, choosing.names, fetchUnit.factor) : {}),
    [choosing?.source, choosing?.names, doc.blocks, fetchUnit], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const ticked = choosing ? choosing.names.filter((n) => choosing.checked.has(n) && fetchStatus[n] !== 'same') : [];
  const tickedClash = ticked.some((n) => fetchStatus[n] === 'different');
  const pickFile = () => fileRef.current?.click();
  const fileInput = canFetch ? (
    <input
      ref={fileRef}
      type="file"
      accept=".dwg,.dxf,.f2d"
      hidden
      data-testid="insert-fetch-file-input"
      onChange={(e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) void readFile(file);
      }}
    />
  ) : null;
  // Exclude the active BEDIT block (and any block transitively referencing it) so self-referencing cycles cannot be created!
  const names = Object.keys(doc.blocks).filter(
    (n) => !activeBeditBlock || !blockReferencesTarget(doc.blocks, n, activeBeditBlock),
  );
  // My Blocks (kept on this computer, in every drawing): placed on the canvas; values start with MY.
  const allMyBlocks = useMyBlocks();
  const myBlocks = onStartPlaceMyBlock ? allMyBlocks : [];
  const MY = ':my:';
  const [selected, setSelected] = usePanelState(names[0] ?? (myBlocks[0] ? `${MY}${myBlocks[0].id}` : ''));
  const myId = selected.startsWith(MY) ? selected.slice(MY.length) : null;
  const [px, setPx] = usePanelState(Number(defaultPos.x.toFixed(2)));
  const [py, setPy] = usePanelState(Number(defaultPos.y.toFixed(2)));
  // indsaet-tommer-rest-01: a block drawn in its own unit (a standard part or symbol in mm) is proposed at the scale
  // that gives its real size here. A scale the user types is kept; other blocks start at 1 as before.
  const units = doc.settings.units;
  const proposedScale = (name: string) => (name.startsWith(MY) ? 1 : surfaceScale(doc.blocks[name], doc.dimStyle) ?? blockInsertScale(doc.blocks[name], units));
  const [sx, setSx] = usePanelState(() => proposedScale(selected));
  const [sy, setSy] = usePanelState(() => proposedScale(selected));
  const choose = (name: string) => {
    const before = proposedScale(selected);
    const next = proposedScale(name);
    if (sx === before) setSx(next);
    if (sy === before) setSy(next);
    setSelected(name);
  };
  const [rot, setRot] = usePanelState(0);
  // insert-feltvaerdier-01: the block's fields, filled in before placing (constant ones are shown, not asked).
  const blk = selected ? doc.blocks[selected] : undefined;
  // A standard part from before blocks kept their unit: the scale stays 1, and the note says what is known for sure
  // (the scale its copies here already have; else the scale a part drawn in mm needs). Its size is never guessed from.
  const unknownUnit = Boolean(blk && !blk.units && isStandardPartBlockName(selected));
  const copyScale = unknownUnit ? sharedCopyScale(doc.entities, selected) : undefined;
  const fields = askedBlockFields(blk);
  const constantFields = (blk?.attDefs ?? []).filter((a) => a.constant);
  const [typed, setTyped] = usePanelState<Record<string, Record<string, string>>>({});
  const [askEachCopy, setAskEachCopy] = usePanelState(readAskEachCopy);
  const valuesFor = (name: string) => {
    const own = typed[name] ?? {};
    return Object.fromEntries(askedBlockFields(doc.blocks[name]).map((f) => [f.key, own[f.key] ?? f.defaultValue]));
  };

  return (
    <>
      <div className="modal-header">
        <h3>{tr("Insert Block Reference (INSERT)")}</h3>
        <button type="button" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
      </div>
      <div className="modal-body grid-2">
        {fileInput}
        {choosing ? (
          <div className="span-2 insert-fetch" data-testid="insert-fetch-panel">
            <p className="prop-hint" style={{ margin: 0 }}>
              {formatUi(tr('Blocks in “{file}”. Tick the ones to fetch into this drawing. Nothing is placed yet.', MB), { file: choosing.file })}
            </p>
            {fetchUnit?.kind === 'scaled' && (
              <p className="prop-hint" style={{ margin: 0 }} data-testid="insert-fetch-units">
                {formatUi(tr('Unit of the file: {from}. Unit of this drawing: {to}. The fetched blocks get the right size here.', MB), { from: tr(UNIT_NAMES[fetchUnit.from], 'app.history'), to: tr(UNIT_NAMES[fetchUnit.to], 'app.history') })}
              </p>
            )}
            {fetchUnit?.kind === 'undeclared' && (
              <p className="prop-hint" style={{ margin: 0 }} data-testid="insert-fetch-units">
                {tr('The file or this drawing does not say which unit it uses, so the blocks keep their numbers.', MB)}
              </p>
            )}
            <BlockChecklist
              names={choosing.names}
              blocks={choosing.source.blocks}
              unit={choosing.source.settings.units}
              checked={choosing.checked}
              onChange={(next) => setFetchState({ ...choosing, checked: next })}
              isDisabled={(n) => fetchStatus[n] === 'same'}
              note={(n) =>
                fetchStatus[n] === 'same'
                  ? { text: tr('Already in this drawing', MB) }
                  : fetchStatus[n] === 'different'
                    ? { text: tr('This drawing has a different block with this name', MB), tone: 'warn' }
                    : null}
              legend={tr('Tick the blocks to fetch', MB)}
              testId="insert-fetch-list"
            />
            {tickedClash && (
              <fieldset className="insert-fetch-choice" data-testid="insert-fetch-choice">
                <legend>{tr('A ticked block has the same name as a different block in this drawing:', MB)}</legend>
                <label className="check-inline">
                  <input type="radio" name="insert-fetch-choice" checked={choosing.choice === 'keep'} onChange={() => setFetchState({ ...choosing, choice: 'keep' })} />
                  {tr('Keep both: the fetched block gets a new name, such as FRAME_2', MB)}
                </label>
                <label className="check-inline">
                  <input type="radio" name="insert-fetch-choice" checked={choosing.choice === 'replace'} onChange={() => setFetchState({ ...choosing, choice: 'replace' })} />
                  {tr('Replace: every copy of that block in this drawing changes', MB)}
                </label>
              </fieldset>
            )}
          </div>
        ) : (<>
        {fetchState.kind === 'reading' && (
          <p className="span-2 prop-hint" role="status" data-testid="insert-fetch-reading">
            {formatUi(tr('Reading “{file}”…', MB), { file: fetchState.file })}
          </p>
        )}
        {fetchState.kind === 'error' && (
          <p className="span-2 symlib-my-error" role="alert" data-testid="insert-fetch-error">
            {fetchState.text}
          </p>
        )}
        {fetchedNote && (
          <p className="span-2 prop-hint" role="status" data-testid="insert-fetch-done">
            {fetchedNote}
          </p>
        )}
        {names.length === 0 && myBlocks.length === 0 ? (
          <p className="span-2 prop-hint" data-testid="insert-empty-hint">
            {activeBeditBlock
              ? formatUi(tr('No other blocks can be inserted in “{name}”. A block cannot hold itself.', MB), { name: activeBeditBlock })
              : canFetch
                ? tr('This drawing has no blocks yet. To use blocks from another drawing, choose Fetch blocks from a file… and pick a DWG, DXF or .f2d file. You can also place a symbol from the Symbol Library or make a block with Create Block.', MB)
                : tr('This drawing has no blocks yet. Place a symbol from the Symbol Library or make a block with Create Block.', MB)}
          </p>
        ) : (
          <>
            <label className="span-2">
              {tr("Select Block")}
              <select value={selected} onChange={(e) => choose(e.target.value)}>
                {names.map((n) => (
                  <option key={n} value={n}>
                    {n} ({describeBlockContents(doc.blocks[n], lang)}){doc.blocks[n].description ? ` — ${doc.blocks[n].description}` : ''}
                  </option>
                ))}
                {myBlocks.length > 0 && (
                  <optgroup label={tr('My Blocks', 'tekstfejl')}>
                    {myBlocks.map((e) => (
                      <option key={e.id} value={`${MY}${e.id}`}>
                        {e.name} ({describeBlockContents(e.block, lang)} · {e.unit})
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </label>
            <label>{tr("Insert X (for X,Y mode)")}<NumberInput value={px} onChange={(e) => setPx(Number(e.target.value))} /></label>
            <label>{tr("Insert Y (for X,Y mode)")}<NumberInput value={py} onChange={(e) => setPy(Number(e.target.value))} /></label>
            <label>{tr("Scale X")}<NumberInput step={0.1} value={sx} onChange={(e) => setSx(Number(e.target.value))} /></label>
            <label>{tr("Scale Y")}<NumberInput step={0.1} value={sy} onChange={(e) => setSy(Number(e.target.value))} /></label>
            {blk?.units && blk.units !== units ? (
              <p className="span-2 prop-hint" data-testid="insert-unit-scale">
                {trFmt('Drawn in {unit}: scale {scale} gives its real size in this drawing.', { unit: blk.units, scale: Number(proposedScale(selected).toPrecision(6)) })}
              </p>
            ) : unknownUnit && copyScale !== undefined && copyScale !== 1 ? (
              <p className="span-2 prop-hint" data-testid="insert-unit-unknown">
                {trFmt('This block does not say which unit it is drawn in. Copies already in this drawing use scale {scale}.', { scale: Number(copyScale.toPrecision(6)) })}
              </p>
            ) : unknownUnit && units !== 'mm' ? (
              <p className="span-2 prop-hint" data-testid="insert-unit-unknown">
                {trFmt('This block does not say which unit it is drawn in. Check its size: a standard part drawn in mm needs scale {scale} here.', { scale: Number(symbolUnitScale('mm', units).toPrecision(6)) })}
              </p>
            ) : null}
            <label className="span-2">{tr("Rotation (degrees)")}<NumberInput angle step={15} value={rot} onChange={(e) => setRot(Number(e.target.value))} /></label>
            {(fields.length > 0 || constantFields.length > 0) && (
              <fieldset className="span-2 insert-fields" data-testid="insert-fields">
                <legend>{tr("Field values of the new copy")}</legend>
                {fields.map((f) => (
                  <label key={f.key} className="insert-field-row">
                    <span>
                      {f.prompt}
                      {f.prompt !== f.tag && <code className="insert-field-tag"> {f.tag}</code>}
                      {f.invisible && <em className="insert-field-note"> · {tr("hidden on the drawing", "insert-field")}</em>}
                    </span>
                    <input
                      type="text"
                      data-testid={`insert-field-${f.key}`}
                      value={valuesFor(selected)[f.key] ?? ''}
                      placeholder={f.defaultValue}
                      onChange={(e) => setTyped((t) => ({ ...t, [selected]: { ...(t[selected] ?? {}), [f.key]: e.target.value } }))}
                    />
                  </label>
                ))}
                {constantFields.map((a) => (
                  <div key={`c:${a.tag}`} className="insert-field-row insert-field-fixed">
                    <span>{a.tag}</span>
                    <span>{a.defaultValue} <em className="insert-field-note">· {tr("fixed value", "insert-field")}</em></span>
                  </div>
                ))}
                {fields.length > 0 && onStartPlace && (
                  <label className="check-inline">
                    <input type="checkbox" data-testid="insert-ask-each-copy" checked={askEachCopy} onChange={(e) => setAskEachCopy(e.target.checked)} />
                    {tr("Ask for the values at each further copy (Enter keeps the last values)")}
                  </label>
                )}
              </fieldset>
            )}
          </>
        )}
        </>)}
      </div>
      <div className="modal-footer">
        {choosing ? (
          <>
            <button type="button" className="btn-secondary" data-testid="insert-fetch-cancel" onClick={() => setFetchState({ kind: 'idle' })}>{tr("Cancel")}</button>
            <button
              type="button"
              className="btn-primary"
              data-testid="insert-fetch-confirm"
              disabled={ticked.length === 0}
              onClick={() => {
                const fetched = onFetchBlocks?.(choosing.source, ticked, choosing.choice, choosing.file) ?? null;
                setFetchState({ kind: 'idle' });
                if (!fetched || fetched.roots.length === 0) return;
                const { roots, inner } = fetched;
                setSelected(roots[0]);
                const main = roots.length === 1
                  ? formatUi(tr('Fetched “{name}” into this drawing. Choose Place on Canvas to place it.', MB), { name: roots[0] })
                  : formatUi(tr('Fetched {count} blocks into this drawing. “{name}” is chosen: choose Place on Canvas to place it.', MB), { count: roots.length, name: roots[0] });
                setFetchedNote(inner.length === 0 ? main : `${main} ${formatUi(tr('The blocks inside came along too: {names}.', MB), { names: inner.join(', ') })}`);
              }}
            >
              {ticked.length === 0 ? tr('Fetch ticked blocks', MB) : ticked.length === 1 ? tr('Fetch 1 block', MB) : formatUi(tr('Fetch {count} blocks', MB), { count: ticked.length })}
            </button>
          </>
        ) : (<>
        <button type="button" className="btn-secondary" onClick={onClose}>{tr("Cancel")}</button>
        {canFetch && (
          <button
            type="button"
            data-testid="insert-fetch-btn"
            className={names.length === 0 && myBlocks.length === 0 ? 'btn-primary' : 'btn-secondary'}
            disabled={fetchState.kind === 'reading'}
            onClick={pickFile}
          >
            {fetchState.kind === 'error' ? tr('Choose another file…', MB) : tr('Fetch blocks from a file…', MB)}
          </button>
        )}
        {names.length === 0 && myBlocks.length === 0 && onOpenSymbolLibrary ? (
          <button
            type="button"
            data-testid="insert-browse-symbols-btn"
            className={canFetch ? 'btn-secondary' : 'btn-primary'}
            onClick={() => {
              onClose();
              onOpenSymbolLibrary();
            }}
          >
            {tr("Browse Symbol Library →")}
          </button>
        ) : (
          <>
            {onOpenSymbolLibrary && (
              <button
                type="button"
                data-testid="insert-browse-symbols-btn"
                className="btn-secondary"
                style={{ marginRight: 'auto' }}
                onClick={() => {
                  onClose();
                  onOpenSymbolLibrary();
                }}
              >
                {tr("Symbol Library →")}
              </button>
            )}
            {selected && onStartPlace && !myId && (
              <button
                type="button"
                className="btn-secondary"
                data-commit=""
                onClick={() => {
                  onInsert(selected, { x: px, y: py }, sx || 1, sy || 1, rot, fields.length ? valuesFor(selected) : undefined);
                  onClose();
                }}
              >
                {tr("Insert Block at X,Y")}
              </button>
            )}
            <button
              type="button"
              className="btn-primary"
              disabled={!selected}
              onClick={() => {
                const values = fields.length ? valuesFor(selected) : undefined;
                if (myId && onStartPlaceMyBlock) {
                  onStartPlaceMyBlock(myId, sx || 1, sy || 1, rot);
                } else if (onStartPlace && selected) {
                  onStartPlace(selected, sx || 1, sy || 1, rot, values ? { values, ask: askEachCopy } : undefined);
                } else {
                  onInsert(selected, { x: px, y: py }, sx || 1, sy || 1, rot, values);
                }
                onClose();
              }}
            >
              {onStartPlace || myId ? tr("Place on Canvas →") : tr("Insert Block")}
            </button>
          </>
        )}
        </>)}
      </div>
    </>
  );
};

/**
 * skravering-maal-i-mm-01: the real size of the pattern at this scale, in the drawing's unit, so the scale is no longer
 * a number without a unit. Patterns without one size say so instead of showing a wrong number.
 */
function hatchSizeText(
  { tr, trFmt }: Pick<UiI18nContextValue, 'tr' | 'trFmt'>,
  pattern: HatchPatternName,
  scale: number,
  settings: DrawingSettings,
  withScale: boolean,
): string {
  const ps = hatchPatternSize(pattern);
  const size = formatHatchPatternSize(pattern, scale, settings.unsupportedSourceUnits ? null : settings.units);
  if (!ps) return tr('This pattern has no single size. Use the scale.');
  if (size === null) return '';
  let text: string;
  if (ps.kind === 'module') text = trFmt('Pattern repeat {size}', { size });
  else if (ps.kind === 'spacing') text = trFmt('Lines {size} apart', { size });
  else if (ps.kind === 'repeat') text = trFmt('Line pairs every {size}', { size });
  else if (ps.kind === 'square') text = trFmt('Squares {size}', { size });
  else if (ps.kind === 'dots') text = trFmt('Dots {size} apart', { size });
  else text = trFmt('Bricks {size}', { size });
  // Typed as a size: the scale it gives (the value saved in the drawing and in DXF/DWG).
  return withScale ? `${text} · ${trFmt('Pattern scale {scale}', { scale: formatHatchNumber(scale) })}` : text;
}

const HatchSizeReadout: React.FC<{ pattern: HatchPatternName; scale: number; settings: DrawingSettings; withScale?: boolean }> = ({
  pattern,
  scale,
  settings,
  withScale = false,
}) => {
  const i18n = useUiI18n();
  if (pattern === 'SOLID') return null;
  const text = hatchSizeText(i18n, pattern, scale, settings, withScale);
  return (
    <span className="hatch-size-readout" data-testid="hatch-size-readout" aria-live="polite">
      {text}
    </span>
  );
};

/** The outline size of the hatch the running HATCH command made last, if it still exists. */
function lastHatchArea(doc: CadDocument, id: string | null | undefined): HatchArea | null {
  if (!id) return null;
  const hatch = doc.entities.find((e) => e.id === id);
  return hatch?.type === 'hatch' ? hatchAreaOf([hatch]) : null;
}

/** How the hatch size is typed: as the pattern scale, as a size in the drawing, or as a size on paper at 1:N. */
export type HatchSizeMode = 'scale' | 'drawing' | 'paper';
/** The last way of typing and sheet scale, kept for the next time the dialog opens in this session. */
const hatchSizeMemory: { mode: HatchSizeMode; paperScale: number | null } = { mode: 'scale', paperScale: null };

export const HatchModal: React.FC<{
  settings: DrawingSettings;
  initialTab?: 'pattern' | 'gradient';
  showGradient?: boolean;
  /** The drawing's own sheet scale 1:N (annotation scale), first choice for "Size on paper". */
  sheetScale?: number;
  initialSizeMode?: HatchSizeMode;
  /** The area just hatched in this HATCH run, or selected hatches: a readable scale is suggested for it. */
  area?: HatchArea | null;
  onClose: () => void;
  onSave: (p: Partial<DrawingSettings>) => void;
}> = ({ settings, initialTab = 'pattern', showGradient = false, sheetScale, initialSizeMode, area = null, onClose, onSave }) => {
  const i18n = useUiI18n();
  const { tr, trFmt } = i18n;
  const [tab, setTab] = usePanelState<'pattern' | 'gradient'>(showGradient ? initialTab : 'pattern');
  const patternLabel = usePatternLabel();
  const [pattern, setPattern] = usePanelState<HatchPatternName>(settings.hatchPattern);
  const [scale, setScale] = usePanelState(settings.hatchScale);
  const [angle, setAngle] = usePanelState(settings.hatchAngle);
  const [gapTolerance, setGapTolerance] = usePanelState(settings.hatchGapTolerance ?? 0);
  const [previousScale, rememberScale] = usePanelState(isMaterial(settings.hatchPattern) || settings.hatchPattern === 'AR-BRICK'
    ? createDefaultSettings(settings.units).hatchScale : settings.hatchScale);
  const choosePattern = (next: HatchPatternName) => {
    if (next === pattern) return;
    const fromBuilding = isMaterial(pattern) || pattern === 'AR-BRICK';
    if (!fromBuilding) rememberScale(scale);
    if (isMaterial(next)) setScale(materialUnitScale(settings.units));
    else if (next === 'AR-BRICK') setScale(22 * materialUnitScale(settings.units));
    else if (fromBuilding) setScale(previousScale);
    setPattern(next);
  };
  const [gStyle, setGStyle] = usePanelState(settings.gradientStyle ?? 'linear');
  const [gColor1, setGColor1] = usePanelState(settings.gradientColor1 ?? '#0ea5e9');
  const [gColor2, setGColor2] = usePanelState(settings.gradientColor2 ?? '#1e3a8a');
  const [gAngle, setGAngle] = usePanelState(settings.gradientAngle ?? 45);
  const [gOpacity, setGOpacity] = usePanelState(Math.round((settings.gradientOpacity ?? 0.65) * 100));
  // skravering-maal-i-mm-01: one field, typed as scale, as a size in the drawing or as a size on paper at 1:N.
  // The scale stays the one value; the size is only another way to type and read it.
  const ownSheetScale = sheetScale !== undefined && Number.isFinite(sheetScale) && sheetScale > 0 ? sheetScale : 1;
  const [sizeMode, setSizeMode] = usePanelState<HatchSizeMode>(initialSizeMode ?? hatchSizeMemory.mode);
  const paperScales = hatchPaperScales(settings.units, ownSheetScale);
  const [chosenPaperScale, setPaperScale] = usePanelState<number>(hatchSizeMemory.paperScale ?? ownSheetScale);
  // A sheet scale remembered from a drawing in other units (1:200 from a metre plan) is not offered for inches:
  // the field then uses this drawing's own sheet scale, the one the list shows (User Test r2 B1).
  const paperScale = paperScales.includes(chosenPaperScale) ? chosenPaperScale : ownSheetScale;
  const patternSize = hatchPatternSize(pattern);
  const unitsKnown = !settings.unsupportedSourceUnits;
  const mode: HatchSizeMode = !patternSize || (sizeMode === 'paper' && !unitsKnown) ? 'scale' : sizeMode;
  const paperUnit = hatchPaperUnit(settings.units);
  const drawingSize = patternSize && Number.isFinite(scale) ? patternSize.size * scale : NaN;
  const fieldValue =
    mode === 'drawing' ? hatchFieldNumber(drawingSize)
      : mode === 'paper' ? hatchFieldNumber(hatchDrawingToPaper(drawingSize, paperScale, settings.units))
        : scale;
  // 0, a negative number or an empty field never becomes the scale (it used to end as 0.001, an almost solid
  // fill): the last valid value is kept, the field says so, and it shows that value again when left.
  const [fieldRejected, setFieldRejected] = useState(false);
  const setFromField = (v: number) => {
    if (!Number.isFinite(v) || !(v > 0)) return setFieldRejected(true);
    setFieldRejected(false);
    if (mode === 'scale') return setScale(v);
    const size = mode === 'paper' ? hatchPaperToDrawing(v, paperScale, settings.units) : v;
    setScale(hatchScaleForSize(pattern, size) ?? scale);
  };
  // A size larger than the area just hatched, or a huge scale, is allowed but may draw few or no lines.
  const tooLarge =
    scale > 10000 || (area !== null && patternSize !== null && Number.isFinite(drawingSize) && drawingSize > Math.max(area.w, area.h));
  const modeLabel = mode === 'drawing' ? tr('Size in the drawing') : mode === 'paper' ? tr('Size on paper') : tr('Pattern Scale');
  const fieldUnit = mode === 'drawing' ? (unitsKnown ? settings.units : '') : mode === 'paper' ? paperUnit : '';
  // A readable scale for the chosen area, only while the scale is still the drawing unit's default and nobody has
  // typed one here. It is offered as a button: a number the user wrote is never changed by it.
  const scaleIsDefault =
    scale === settings.hatchScale && Math.abs(settings.hatchScale - createDefaultSettings(settings.units).hatchScale) < 1e-12;
  const suggestion = area && scaleIsDefault ? suggestHatchScale(pattern, area, scale) : null;
  const areaUnit = unitsKnown ? ` ${settings.units}` : '';

  return (
    <>
      <div className="modal-header">
        <h3>{showGradient ? tr('Hatch & Gradient Settings (HATCH / GRADIENT)') : tr('Hatch Pattern Settings (HATCH)')}</h3>
        <button type="button" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
      </div>
      {showGradient && (
        <div className="modal-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'pattern'} className={tab === 'pattern' ? 'active' : ''} onClick={() => setTab('pattern')}>
            {tr("Pattern (HATCH)")}
          </button>
          <button type="button" role="tab" aria-selected={tab === 'gradient'} className={tab === 'gradient' ? 'active' : ''} onClick={() => setTab('gradient')}>
            {tr("Gradient (GRADIENT)")}
          </button>
        </div>
      )}
      {tab === 'pattern' ? (
        <div className="modal-body">
          <HatchGallery value={pattern} onChange={choosePattern} />
          <small>{tr('Import .PAT files in SECTIONSTYLE.')}</small>
          <div className="hatch-live-preview" data-testid="hatch-live-preview">
            <div className="hatch-live-preview-meta">
              <strong>{patternLabel(pattern)}</strong>
              <span>{tr("Pattern Scale")} {Number.isFinite(scale) ? formatHatchNumber(scale) : 1} · {Number.isFinite(angle) ? angle : 0}°</span>
            </div>
            <HatchPatternSvg pattern={pattern} width={220} height={46} angleDeg={angle} scale={isMaterial(pattern) ? scale / materialUnitScale(settings.units) : scale} />
          </div>
          <div className="grid-2" style={{ marginTop: 10 }}>
            <div className="hatch-size-field" role="group" aria-label={tr('Hatch size')}>
              <div className="hatch-size-mode-row">
                <select
                  data-testid="hatch-size-mode"
                  aria-label={tr('Type the hatch size as')}
                  title={patternSize ? undefined : tr('This pattern has no single size. Use the scale.')}
                  value={mode}
                  disabled={!patternSize}
                  onChange={(e) => setSizeMode(e.target.value as HatchSizeMode)}
                >
                  <option value="scale">{tr('Pattern Scale')}</option>
                  <option value="drawing">{tr('Size in the drawing')}</option>
                  <option value="paper" disabled={!unitsKnown}>{tr('Size on paper')}</option>
                </select>
                {mode === 'paper' && (
                  <select
                    data-testid="hatch-paper-scale"
                    aria-label={tr('Sheet scale')}
                    value={paperScale}
                    onChange={(e) => setPaperScale(Number(e.target.value))}
                  >
                    {paperScales.map((n) => (
                      <option key={n} value={n}>{formatDrawingScale(n)}</option>
                    ))}
                  </select>
                )}
              </div>
              <span className="hatch-size-input-row">
                <NumberInput
                  step="any"
                  min={0.001}
                  value={fieldValue}
                  onChange={(e) => setFromField(Number(e.target.value))}
                  onDraftChange={(t) => setFieldRejected(t.trim() === '' || /^\s*-/.test(t))}
                  onBlur={() => setFieldRejected(false)}
                  aria-label={modeLabel}
                  data-testid="hatch-size-input"
                />
                {fieldUnit && <span className="hatch-size-unit">{fieldUnit}</span>}
              </span>
              {fieldRejected ? (
                <span className="hatch-size-problem" role="alert" data-testid="hatch-size-problem">
                  {trFmt('Type a number above 0. {value} is kept.', {
                    value: mode === 'scale' ? formatHatchNumber(scale) : `${formatHatchNumber(fieldValue)}${fieldUnit ? ` ${fieldUnit}` : ''}`,
                  })}
                </span>
              ) : (
                <HatchSizeReadout pattern={pattern} scale={scale} settings={settings} withScale={mode !== 'scale'} />
              )}
              {!fieldRejected && tooLarge && (
                <span className="hatch-size-problem" data-testid="hatch-size-large">{tr('Very large: the hatch may show few or no lines.')}</span>
              )}
            </div>
            <label>{tr("Pattern Angle (°)")}<NumberInput angle step={15} value={angle} onChange={(e) => setAngle(Number(e.target.value))} /></label>
          </div>
          <label>
            {tr('Gap tolerance')}{unitsKnown ? ' (' + settings.units + ')' : ''} · HPGAPTOL
            <NumberInput data-testid="hatch-gap-tolerance" min={0} step={0.1} value={gapTolerance} aria-invalid={gapTolerance < 0}
              onChange={(e) => setGapTolerance(Number(e.target.value))} />
            {gapTolerance < 0 && (
              <span className="hatch-size-problem" role="alert">{tr('HPGAPTOL: Enter a non-negative number.', 'cmd.history')}</span>
            )}
          </label>
          {suggestion !== null && area && (
            <div className="hatch-scale-suggestion" data-testid="hatch-scale-suggestion">
              <span>
                {trFmt('Suggested for the area you hatched ({area}): {result}', {
                  area: `${formatHatchNumber(area.w)} × ${formatHatchNumber(area.h)}${areaUnit}`,
                  result: hatchPatternSize(pattern)
                    ? hatchSizeText(i18n, pattern, suggestion, settings, true)
                    : trFmt('Pattern scale {scale}', { scale: formatHatchNumber(suggestion) }),
                })}
              </span>
              <button type="button" className="btn-secondary" data-testid="hatch-scale-suggestion-use" onClick={() => setScale(suggestion)}>
                {tr('Use suggestion')}
              </button>
              <small>{tr('Settings apply to the next hatches you make. To change a hatch you have made, select it and set its scale in Properties.')}</small>
            </div>
          )}
        </div>
      ) : (
        <div className="modal-body">
          <p className="prop-hint" style={{ marginTop: 0 }}>
            {tr("Used by the next GRADIENT fills. Both commands find the area the same way: click inside it, holes are kept, and the fill follows its outline when the shape is edited.")}
          </p>
          <div
            aria-hidden="true"
            style={{
              height: 36,
              borderRadius: 6,
              opacity: Math.max(0.15, gOpacity / 100),
              background:
                gStyle === 'radial'
                  ? `radial-gradient(circle, ${gColor1}, ${gColor2})`
                  : gStyle === 'cylindrical'
                    ? `linear-gradient(${90 - gAngle}deg, ${gColor2}, ${gColor1}, ${gColor2})`
                    : `linear-gradient(${90 - gAngle}deg, ${gColor1}, ${gColor2})`,
            }}
          />
          <div className="grid-2" style={{ marginTop: 12 }}>
            <label>
              {tr("Style")}
              <select value={gStyle} onChange={(e) => setGStyle(e.target.value as typeof gStyle)}>
                <option value="linear">{tr("Linear")}</option>
                <option value="radial">{tr("Radial")}</option>
                <option value="cylindrical">{tr("Cylindrical")}</option>
              </select>
            </label>
            <label>{tr("Angle (°)")}<NumberInput angle step={15} value={gAngle} onChange={(e) => setGAngle(Number(e.target.value))} onDraftChange={(t) => t.trim() === '' && setGAngle(0)} /></label>
            <label>{tr("Colour 1")}<input type="color" value={gColor1} onChange={(e) => setGColor1(e.target.value)} /></label>
            <label>{tr("Colour 2")}<input type="color" value={gColor2} onChange={(e) => setGColor2(e.target.value)} /></label>
            <label>{tr("Opacity (%)")}<NumberInput min={5} max={100} step={5} value={gOpacity} onChange={(e) => setGOpacity(Number(e.target.value))} onDraftChange={(t) => t.trim() === '' && setGOpacity(0)} /></label>
          </div>
        </div>
      )}
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>{tr("Cancel")}</button>
        <button
          type="button"
          className="btn-primary"
          disabled={gapTolerance < 0}
          title={gapTolerance < 0 ? tr('HPGAPTOL: Enter a non-negative number.', 'cmd.history') : undefined}
          onClick={() => {
            // Save both tabs: edits on the tab not shown are never lost.
            if (patternSize) hatchSizeMemory.mode = sizeMode;
            hatchSizeMemory.paperScale = paperScale;
            onSave({
              hatchPattern: pattern,
              hatchScale: Math.max(0.001, scale),
              hatchAngle: angle,
              hatchGapTolerance: gapTolerance,
              ...(showGradient
                ? {
                    gradientStyle: gStyle,
                    gradientColor1: gColor1,
                    gradientColor2: gColor2,
                    gradientAngle: Number.isFinite(gAngle) ? gAngle : 45,
                    gradientOpacity: Math.min(1, Math.max(0.05, (Number.isFinite(gOpacity) ? gOpacity : 65) / 100)),
                  }
                : {}),
            });
            onClose();
          }}
        >
          {showGradient ? tr('Apply') : tr('Apply Hatch Settings')}
        </button>
      </div>
    </>
  );
};

const FileAssociationChecklist: React.FC<{
  status: FileAssociationStatusResponse | null;
  selected: Set<CadAssociationExt>;
  disabled?: boolean;
  /** Status-only list (no checkboxes) — used when Windows Settings is the only way to change defaults. */
  readOnly?: boolean;
  onToggle: (ext: CadAssociationExt) => void;
}> = ({ status, selected, disabled, readOnly = false, onToggle }) => {
  const { tr, lang } = useUiI18n();
  const da = lang === 'da';
  const items =
    status && status.items.length > 0
      ? status.items
      : CAD_FILE_ASSOCIATION_DEFAULTS.map((d) => ({
          ext: d.ext,
          progId: `Desk2D.${d.ext.slice(1)}`,
          label: d.label,
          description: d.description,
          registered: false,
          isDefault: false,
          currentHandler: '',
          userChoiceLocked: false,
          available: true,
        }));

  return (
    <div className="file-assoc-list" data-testid="file-assoc-list">
      {items.map((item) => {
        const badge = describeFileAssociationItem(item, da);
        const description = da ? {
          '.dwg': 'Binær 2D-tegning (.dwg)',
          '.dxf': 'ASCII-tegning (.dxf)',
          '.f2d': 'Desk2D-projekt (.f2d)',
          '.dwt': 'Tegningsskabelon (.dwt)',
        }[item.ext] : item.description;
        const badgeClass =
          badge.tone === 'ok'
            ? 'file-assoc-badge active'
            : badge.tone === 'warn'
              ? 'file-assoc-badge locked'
              : 'file-assoc-badge';
        const unavailable = item.available === false;
        return (
          <div
            key={item.ext}
            className={`file-assoc-row${unavailable ? ' is-unavailable' : ''}`}
            data-testid={`file-assoc-row-${item.ext.slice(1)}`}
          >
            {readOnly ? (
              <span className="file-assoc-label">
                <span className="file-assoc-ext">{item.ext}</span>
                <span className="file-assoc-desc">{description}</span>
              </span>
            ) : (
              <label>
                <input
                  type="checkbox"
                  checked={!unavailable && selected.has(item.ext)}
                  disabled={disabled || unavailable}
                  onChange={() => onToggle(item.ext)}
                />
                <span className="file-assoc-ext">{item.ext}</span>
                <span className="file-assoc-desc">{description}</span>
              </label>
            )}
            <span className={badgeClass} title={badge.title}>
              {badge.text}
            </span>
            {badge.showHint && <small className="file-assoc-guidance">{badge.title}</small>}
          </div>
        );
      })}
      {items.some((it) => it.available === false) && (
        <p className="file-assoc-unavailable-note" data-testid="file-assoc-unavailable-note">
          {items
            .filter((it) => it.available === false)
            .map((it) => it.ext)
            .join(', ')}
          {tr(": this Microsoft Store version of Desk2D can&apos;t be chosen for these yet. Update Desk2D in Microsoft Store (Library → Get updates) to add them; until then, open these files with")} <strong>{tr("File → Open")}</strong> {tr("in Desk2D.")}{' '}
          <button
            type="button"
            className="link-btn"
            data-testid="file-assoc-open-store"
            onClick={() => {
              void openAllowedUpdateUrl(DESK2D_MS_STORE_APP_URL);
            }}
          >
            {tr("Open Microsoft Store")}
          </button>
        </p>
      )}
    </div>
  );
};

/** Numbered "what happens / what to click" guide shared by the Default App dialog and Settings. */
const FileAssociationSteps: React.FC<{
  settingsOnly: boolean;
  /** Opens Windows Settings on the right page for the current state (same target as the footer button). */
  onOpenWindowsSettings: () => void;
  /** Unticked types Windows still opens in Desk2D after the last apply (only Windows Settings can change them). */
  keptExts?: readonly string[];
  disabled?: boolean;
}> = ({ settingsOnly, onOpenWindowsSettings, keptExts = [], disabled }) => {
  const { tr } = useUiI18n();
  return ((
  <div className="file-assoc-steps" data-testid="file-assoc-steps">
    <strong className="file-assoc-steps-title">{tr("How it works")}</strong>
    {settingsOnly ? (
      <ol>
        <li>
          {tr("Click")} <strong>{tr("Open Windows Settings")}</strong>{tr(". It opens on Desk2D&apos;s own")} <em>{tr("Default apps")}</em> {tr("page.")}
        </li>
        <li>
          {tr("Click a file type listed there, choose")} <strong>Desk2D</strong>{tr(", then click")}{' '}
          <strong>{tr("Set default")}</strong>{tr(". Repeat for each type you want.")}
        </li>
        <li>{tr("Come back to Desk2D — the status above turns green by itself.")}</li>
      </ol>
    ) : (
      <ol>
        <li>
          {tr("Click")} <strong>{tr("Set as default")}</strong>{tr(". Desk2D registers the ticked file types (no administrator rights needed). An unticked type that opens in Desk2D today goes back to the program it used before — unless you picked Desk2D for it in Windows Settings; then change it there.")}
        </li>
        {keptExts.length > 0 ? (
          <li data-testid="file-assoc-kept-step">
            {tr("Windows still opens")} {keptExts.join(', ')} {tr("in Desk2D. In Windows Settings →")} <em>{tr("Default apps")}</em>{tr(", type it under")} <strong>{tr("Set a default for a file type")}</strong> {tr("and choose the program you want.")}{' '}
            <button type="button" className="link-btn" disabled={disabled} onClick={onOpenWindowsSettings}>
              {tr("Open Windows Settings")}
            </button>
          </li>
        ) : (
          <li>
            {tr("If Windows asks you to confirm, Settings opens on Desk2D&apos;s page: click each file type, choose")}{' '}
            <strong>Desk2D</strong>{tr(", then")} <strong>{tr("Set default")}</strong>.{' '}
            <button type="button" className="link-btn" disabled={disabled} onClick={onOpenWindowsSettings}>
              {tr("Open Windows Settings")}
            </button>
          </li>
        )}
        <li>{tr("Come back to Desk2D — the status above turns green by itself.")}</li>
      </ol>
    )}
    {settingsOnly && (
      <p className="file-assoc-steps-note">
        {tr("Desk2D is installed from Microsoft Store, so Windows only lets")} <em>{tr("you")}</em> {tr("pick default apps — Desk2D can&apos;t change them for you.")}
      </p>
    )}
  </div>
));
};

const DefaultAppsModal: React.FC<{
  onOpenFile?: () => void;
  fileAssocStatus: FileAssociationStatusResponse | null;
  fileAssocLoading: boolean;
  fileAssocBusy: boolean;
  fileAssocMessage: string | null;
  suppressDefaultAppPrompt: boolean;
  onClose: () => void;
  onRefreshFileAssociations: () => void;
  onApplyFileAssociations: (
    extensions: CadAssociationExt[],
    openWindowsSettingsOnLock?: boolean,
  ) => Promise<FileAssociationStatusResponse | null>;
  onOpenWindowsDefaultApps: (keptExts?: readonly string[], pendingExts?: readonly string[]) => void;
  onSaveSuppressDefaultAppPrompt: (suppressed: boolean) => void;
}> = ({
  onOpenFile,
  fileAssocStatus,
  fileAssocLoading,
  fileAssocBusy,
  fileAssocMessage,
  suppressDefaultAppPrompt,
  onClose,
  onRefreshFileAssociations,
  onApplyFileAssociations,
  onOpenWindowsDefaultApps,
  onSaveSuppressDefaultAppPrompt,
}) => {
  const { tr } = useUiI18n();
  // Start from the user's last applied choice (so a type they handed back is not re-ticked) PLUS every type
  // that opens in Desk2D right now (so the dialog never offers to hand back what the user wants).
  const [storedSelection, setStoredSelection] = useState<CadAssociationExt[] | null>(() => readFileAssocSelection());
  const [selected, setSelected] = useState<Set<CadAssociationExt>>(
    () => new Set<CadAssociationExt>(storedSelection ?? CAD_FILE_ASSOCIATION_DEFAULTS.map((d) => d.ext)),
  );
  const selectionTouchedRef = useRef(false);
  // The result of an apply that handed types back stays visible even when everything left is green.
  const [lastApplyHandedBack, setLastApplyHandedBack] = useState(false);
  // The last result/guidance message belongs to the last apply or Windows Settings visit: once the user edits the
  // ticks again it is stale (e.g. "Windows Settings is open…" after Clear) until the next action.
  const [messageStale, setMessageStale] = useState(false);
  // Selection that matches what is saved/applied; a different selection must go through an apply before "Done".
  const [baselineKey, setBaselineKey] = useState<string | null>(null);
  // Types opening in Desk2D at the previous status: a type that turns green later (chosen in Windows Settings while
  // the ticks were edited) is ticked too, so the dialog never offers to hand back what the user just chose.
  const prevDefaultsRef = useRef<Set<string> | null>(null);
  // Unticked types Windows kept in Desk2D at the last apply (only Windows Settings can change them).
  const keptAtApplyRef = useRef<Set<string>>(new Set());
  const [dontAskAgain, setDontAskAgain] = useState<boolean>(suppressDefaultAppPrompt);
  // Selection (sorted list) at the last "Set as default"; a different selection needs a new apply.
  const [appliedKey, setAppliedKey] = useState<string | null>(null);

  const supported = Boolean(fileAssocStatus?.supported);
  const settingsOnly = Boolean(fileAssocStatus?.settingsOnly);
  const items = fileAssocStatus?.items ?? [];
  const offerable = items.filter((it) => it.available !== false);
  // Store builds: Windows Settings is the only way, so every offerable type counts as "wanted".
  const wanted = settingsOnly ? offerable : offerable.filter((it) => selected.has(it.ext));
  const pending = wanted.filter((it) => !it.isDefault);
  // Unticking a type that opens in Desk2D today hands it back to the previous program (needs an apply).
  const released = settingsOnly ? [] : offerable.filter((it) => it.isDefault && !selected.has(it.ext));
  const selectionKey = Array.from(selected).sort().join(',');
  useEffect(() => {
    if (!fileAssocStatus?.supported) return;
    const merged = new Set<CadAssociationExt>(storedSelection ?? CAD_FILE_ASSOCIATION_DEFAULTS.map((d) => d.ext));
    for (const it of fileAssocStatus.items) {
      if (it.available !== false && it.isDefault) merged.add(it.ext);
    }
    const mergedKey = Array.from(merged).sort().join(',');
    // The baseline is always known once the first status arrives; the ticks follow it only until the user edits them.
    // Types that just turned green (chosen in Windows) are done: they join the ticks AND the baseline.
    const newly = newlyDesk2DTypes(prevDefaultsRef.current, fileAssocStatus.items);
    const touched = selectionTouchedRef.current;
    setBaselineKey((prev) =>
      prev === null || !touched ? mergedKey : selectionKeyWith(prev, newly),
    );
    if (!touched) setSelected(merged);
    else if (newly.length > 0) setSelected((prev) => withTypes(prev, newly));
    // Keep "applied this selection" true after the merge, so kept-type guidance survives (Sol R8).
    if (newly.length > 0) setAppliedKey((prev) => (prev === null ? prev : selectionKeyWith(prev, newly)));
    // An unticked (handed-back) type chosen in Windows again makes the hand-back result outdated.
    if (newly.some((ext) => !selected.has(ext))) {
      setLastApplyHandedBack(false);
      setMessageStale(true); // the old result names that type as handed back (Sol R9)
    }
    // A type Windows kept in Desk2D at the last apply now opens elsewhere: "Windows still opens … in Desk2D" is outdated.
    // (A type that left Desk2D because of the apply itself is the expected hand-back and keeps its result.)
    const leftKept = leftDesk2DTypes(prevDefaultsRef.current, fileAssocStatus.items).filter((ext) =>
      keptAtApplyRef.current.has(ext),
    );
    if (leftKept.length > 0) {
      // Stop tracking only the types that left; other kept types stay tracked (Sol R10).
      for (const ext of leftKept) keptAtApplyRef.current.delete(ext);
      setLastApplyHandedBack(false);
      setMessageStale(true);
    }
    prevDefaultsRef.current = desk2DTypeSet(fileAssocStatus.items);
  }, [fileAssocStatus, storedSelection]);
  const selectionChanged = !settingsOnly && baselineKey !== null && selectionKey !== baselineKey;
  const applied = appliedKey !== null;
  const appliedThisSelection = appliedKey === selectionKey;
  const allDone =
    supported &&
    items.length > 0 &&
    pending.length === 0 &&
    released.length === 0 &&
    // A changed selection is saved through an apply first (otherwise "Done" would silently drop it).
    !selectionChanged &&
    // Nothing ticked is only "done" once that (empty) selection was applied/saved.
    (wanted.length > 0 || appliedThisSelection || (storedSelection !== null && storedSelection.length === 0));
  const selectedCount = offerable.filter((it) => selected.has(it.ext)).length;
  // After applying this exact selection, anything still pending (or still opening in Desk2D although
  // unticked, because Windows kept the user's own choice) can only be changed in Windows Settings.
  const needsSettingsOnly = settingsOnly || (appliedThisSelection && (pending.length > 0 || released.length > 0));
  // One Windows Settings target for every button/link: after applying this selection, types Windows still
  // keeps in Desk2D need the generic Default apps page (with both lists in the guidance).
  const keptAfterApply = appliedThisSelection ? released.map((it) => it.ext) : [];
  const openWindowsSettingsForState = () => {
    setLastApplyHandedBack(false);
    setMessageStale(false);
    return keptAfterApply.length > 0
      ? onOpenWindowsDefaultApps(
          keptAfterApply,
          pending.map((it) => it.ext),
        )
      : onOpenWindowsDefaultApps();
  };

  const toggleExt = (ext: CadAssociationExt) => {
    selectionTouchedRef.current = true;
    setMessageStale(true);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(ext)) next.delete(ext);
      else next.add(ext);
      return next;
    });
  };

  const persistDontAsk = () => {
    if (dontAskAgain !== suppressDefaultAppPrompt) {
      onSaveSuppressDefaultAppPrompt(dontAskAgain);
    }
  };

  const handleDismiss = () => {
    persistDontAsk();
    onClose();
  };

  const handlePrimary = async () => {
    persistDontAsk();
    if (allDone) {
      onClose();
      return;
    }
    if (needsSettingsOnly) {
      // Store builds (or a second click after registering this selection): Windows Settings is the next step.
      // Unticked types Windows still opens in Desk2D need the generic page (Desk2D's page no longer lists them).
      openWindowsSettingsForState();
      setAppliedKey(selectionKey);
      return;
    }
    setMessageStale(false);
    const res = await onApplyFileAssociations(Array.from(selected), true);
    if (res && res.supported) {
      setBaselineKey(selectionKey);
      setStoredSelection(Array.from(selected));
      setLastApplyHandedBack(released.length > 0);
      const stillPending = res.items.filter(
        (it) => selected.has(it.ext) && it.available !== false && !it.isDefault,
      );
      const stillDesk2D = res.items.filter(
        (it) => !selected.has(it.ext) && it.available !== false && it.isDefault,
      );
      keptAtApplyRef.current = new Set(stillDesk2D.map((it) => it.ext));
      // Keep the dialog open when types were handed back, so the result message is visible.
      if (stillPending.length === 0 && stillDesk2D.length === 0 && released.length === 0) {
        onClose();
      } else {
        setAppliedKey(selectionKey);
      }
    }
  };

  if (!supported) {
    return (
      <>
        <div className="modal-header">
          <h3 id="desk2d-modal-title">{tr("Open CAD Files with Desk2D")}</h3>
          <button type="button" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
        </div>
        <div className="modal-body" data-testid="default-apps-dialog" role="status">
          {fileAssocStatus ? tr("Only the desktop version of Desk2D can set which CAD files open in Desk2D by default. In the browser, open a file here.") : tr("Loading…")}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn-secondary" onClick={onClose}>{tr("Close dialog")}</button>
          {fileAssocStatus && onOpenFile && (
            <button type="button" className="btn-primary" onClick={() => { onClose(); onOpenFile(); }}>
              {tr("Open file…")}
            </button>
          )}
        </div>
      </>
    );
  }

  const primaryLabel = fileAssocBusy
    ? 'Working…'
    : allDone
      ? 'Done'
      : needsSettingsOnly
        ? 'Open Windows Settings'
        : selectedCount === 0 || released.length > 0 || pending.length === 0
          ? 'Apply changes'
          : `Set as default (${selectedCount})`;

  return (
    <>
      <div className="modal-header">
        <h3 id="desk2d-modal-title">{tr("Open CAD Files with Desk2D")}</h3>
        <button type="button" onClick={handleDismiss} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
      </div>
      <div className="modal-body" data-testid="default-apps-dialog">
        <p className="prop-hint" style={{ marginTop: 0, marginBottom: 10 }}>
          {settingsOnly
            ? 'Make CAD files open in Desk2D when you double-click them in File Explorer. Windows asks you to choose Desk2D once per file type in Windows Settings.'
            : 'Choose which file types open in Desk2D when you double-click them in File Explorer. Your other CAD programs stay installed, and you can switch back anytime in Windows Settings.'}
        </p>

        <div className="file-assoc-toolbar">
          <span className="file-assoc-toolbar-label" role="status" aria-live="polite">
            {fileAssocLoading
              ? 'Checking Windows…'
              : settingsOnly
                ? 'Current program for each file type:'
                : 'File types (current program on the right):'}
          </span>
          <div className="file-assoc-toolbar-btns">
            {!settingsOnly && (
              <>
                <button
                  type="button"
                  className="mini-btn"
                  disabled={fileAssocBusy}
                  onClick={() => {
                    selectionTouchedRef.current = true;
                    setMessageStale(true);
                    setSelected(new Set(CAD_FILE_ASSOCIATION_DEFAULTS.map((d) => d.ext)));
                  }}
                >
                  {tr("Select all")}
                </button>
                <button
                  type="button"
                  className="mini-btn"
                  disabled={fileAssocBusy}
                  onClick={() => {
                    selectionTouchedRef.current = true;
                    setMessageStale(true);
                    setSelected(new Set());
                  }}
                >
                  {tr("Clear")}
                </button>
              </>
            )}
            <button
              type="button"
              className="mini-btn"
              data-testid="file-assoc-check-again"
              disabled={fileAssocBusy || fileAssocLoading}
              onClick={onRefreshFileAssociations}
            >
              {tr("↻ Check again")}
            </button>
          </div>
        </div>
        <FileAssociationChecklist
          status={fileAssocStatus}
          selected={selected}
          disabled={fileAssocBusy}
          readOnly={settingsOnly}
          onToggle={toggleExt}
        />
        {allDone ? (
          <div className="file-assoc-banner is-ok" role="status" data-testid="file-assoc-all-done">
            {wanted.length === 0
              ? '✓ Done — no CAD file types are set to open in Desk2D.'
              : `✓ ${wanted.map((it) => it.ext).join(', ')} ${wanted.length === 1 ? 'opens' : 'open'} in Desk2D${offerable.length === items.length ? ' — all set.' : '.'}`}
          </div>
        ) : (
          <FileAssociationSteps
            settingsOnly={settingsOnly}
            disabled={fileAssocBusy}
            keptExts={keptAfterApply}
            onOpenWindowsSettings={openWindowsSettingsForState}
          />
        )}

        {fileAssocMessage && !messageStale && (!allDone || lastApplyHandedBack) && (
          <div className="file-assoc-banner" role="status" aria-live="polite" data-testid="file-assoc-message">
            {fileAssocMessage}
          </div>
        )}

        <label className="check-inline" style={{ marginTop: 12 }}>
          <input
            type="checkbox"
            checked={dontAskAgain}
            onChange={(e) => {
              const checked = e.target.checked;
              setDontAskAgain(checked);
              onSaveSuppressDefaultAppPrompt(checked);
            }}
          />
          <span>{tr("Don&apos;t ask again on startup (you can always change this in Settings)")}</span>
        </label>
      </div>
      <div className="modal-footer">
        {!allDone && (
          <button type="button" className="btn-secondary" disabled={fileAssocBusy} onClick={handleDismiss}>
            {applied ? 'Close' : 'Not now'}
          </button>
        )}
        {supported && (
          <button
            type="button"
            className="btn-primary"
            data-testid="default-apps-primary"
            disabled={
              fileAssocBusy ||
              (!allDone && !needsSettingsOnly && !selectionChanged && selectedCount === 0 && released.length === 0)
            }
            onClick={() => void handlePrimary()}
          >
            {primaryLabel}
          </button>
        )}
      </div>
    </>
  );
};

const desk2DTypeSet = (items: FileAssociationStatusResponse['items']) =>
  new Set<string>(items.filter((it) => it.available !== false && it.isDefault).map((it) => it.ext));
// Keep the user's edited ticks, but tick types that turned green since the previous status.
const withTypes = (prev: Set<CadAssociationExt>, added: CadAssociationExt[]): Set<CadAssociationExt> => {
  if (added.every((ext) => prev.has(ext))) return prev;
  const next = new Set(prev);
  for (const ext of added) next.add(ext);
  return next;
};
// Settings file associations start from the saved choice (all types until the user applied one; types the user asked
// for, even if Windows still waits for confirmation) + types that open in Desk2D now — the same rule as the
// "Open CAD Files with Desk2D" dialog, so Settings never claims "all set" while the startup prompt still asks.
const assocSeed = (items: FileAssociationStatusResponse['items']) =>
  new Set<CadAssociationExt>([
    ...(readFileAssocSelection() ?? CAD_FILE_ASSOCIATION_DEFAULTS.map((d) => d.ext)),
    ...items.filter((it) => it.isDefault).map((it) => it.ext),
  ]);

const UnitsModal: React.FC<{
  focusUnits?: boolean;
  settings: DrawingSettings;
  dimStyle: DimStyle;
  startup?: StartupPreferences;
  onSaveStartup?: (prefs: StartupPreferences) => void;
  defaultDrawingFormat: DefaultDrawingFormat;
  showPreviewFeatures: boolean;
  hiddenRibbonTabs: readonly RibbonTabId[];
  commandLearningHints: boolean;
  commandComma?: TypedCommaMode | null;
  onSaveCommandComma?: (mode: TypedCommaMode) => void;
  academyMode?: boolean;
  onSaveAcademyMode?: (enabled: boolean) => void;
  appUpdate?: AppUpdateState;
  updateTelemetryConsent: boolean;
  usageCounterEnabled: boolean;
  uiLang: AppLanguage;
  fileAssocStatus: FileAssociationStatusResponse | null;
  fileAssocLoading: boolean;
  fileAssocBusy: boolean;
  fileAssocMessage: string | null;
  suppressDefaultAppPrompt: boolean;
  onClose: () => void;
  onSaveDefaultDrawingFormat: (format: DefaultDrawingFormat) => void;
  onSaveShowPreviewFeatures: (enabled: boolean) => void;
  onSaveHiddenRibbonTabs: (hiddenTabs: RibbonTabId[]) => void;
  onSaveCommandLearningHints: (enabled: boolean) => void;
  onSaveAppUpdateMode?: (mode: AppUpdateMode) => void;
  onSaveUpdateTelemetryConsent?: (enabled: boolean) => void;
  onSaveUsageCounterEnabled?: (enabled: boolean) => void;
  onOpenUpdateDialog?: () => void;
  onRefreshFileAssociations: () => void;
  onApplyFileAssociations: (
    extensions: CadAssociationExt[],
    openWindowsSettingsOnLock?: boolean,
  ) => Promise<FileAssociationStatusResponse | null>;
  onOpenWindowsDefaultApps: (keptExts?: readonly string[], pendingExts?: readonly string[]) => void;
  onSaveSuppressDefaultAppPrompt: (suppressed: boolean) => void;
  onSaveSettings: (p: Partial<DrawingSettings>, opts?: UnitChangeOptions) => void;
  onOpenDimStyles?: () => void;
  isEmptyDrawing?: boolean;
  hasExistingDims?: boolean;
  hasReferences?: boolean;
}> = ({
  settings,
  dimStyle,
  isEmptyDrawing = false,
  hasExistingDims = false,
  hasReferences = false,
  defaultDrawingFormat, startup, onSaveStartup, focusUnits,
  showPreviewFeatures,
  hiddenRibbonTabs,
  commandLearningHints,
  commandComma = null,
  onSaveCommandComma,
  academyMode = false,
  onSaveAcademyMode,
  appUpdate,
  updateTelemetryConsent,
  usageCounterEnabled,
  uiLang,
  fileAssocStatus,
  fileAssocLoading,
  fileAssocBusy,
  fileAssocMessage,
  suppressDefaultAppPrompt,
  onClose,
  onSaveDefaultDrawingFormat,
  onSaveShowPreviewFeatures,
  onSaveHiddenRibbonTabs,
  onSaveCommandLearningHints,
  onSaveAppUpdateMode,
  onSaveUpdateTelemetryConsent,
  onSaveUsageCounterEnabled,
  onOpenUpdateDialog,
  onRefreshFileAssociations,
  onApplyFileAssociations,
  onOpenWindowsDefaultApps,
  onSaveSuppressDefaultAppPrompt,
  onSaveSettings,
  onOpenDimStyles,
}) => {
  const { tr: __tr, lang } = useUiI18n();
  const da = lang === 'da';
  const [s, setS] = useState<DrawingSettings>({ ...settings });
  const [adaptUnitSizes, setAdaptUnitSizes] = useState(false);
  const [convertDrawing, setConvertDrawing] = useState<boolean | undefined>(false);
  const imperialSwitch = !isEmptyDrawing && settings.units !== s.units && isImperialUnits(settings.units) && isImperialUnits(s.units);
  const [convertedGrid, setConvertedGrid] = useState<NonNullable<UnitChangeOptions['convertedGrid']>>({});
  const pendingChoice = imperialSwitch && convertDrawing === undefined;
  const showConverted = imperialSwitch && convertDrawing === true;
  const gridValue = (key: 'gridSpacing' | 'snapSpacing') => showConverted
    ? convertedGrid[key] ?? (settings.units === 'in' ? s[key] / 12 : s[key] * 12)
    : s[key];
  const gridField = (key: 'gridSpacing' | 'snapSpacing', label: string) => {
    return <label>{label} ({pendingChoice ? settings.units : s.units})
      <NumberInput disabled={pendingChoice} min={0.001} max={1e9} step="any"
        value={gridValue(key)} displayDigits={isImperialUnits(s.units) ? 8 : undefined} onChange={e => {
          const n = Number(e.target.value);
          if (!Number.isFinite(n)) return;
          const spacing = Math.max(0.001, Math.min(1e9, n));
          if (showConverted) setConvertedGrid(previous => ({ ...previous, [key]: spacing }));
          else setS(previous => ({ ...previous, [key]: spacing }));
        }} />
    </label>;
  };
  const unitsRef = useRef<HTMLSelectElement>(null);
  const conversionRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (imperialSwitch) unitsRef.current?.scrollIntoView({ block: 'center' });
  }, [imperialSwitch]);
  const [startupDraft, setStartupDraft] = useState(startup);
  useEffect(() => {
    if (focusUnits) unitsRef.current?.scrollIntoView({block:'center'});
  }, [focusUnits]);
  const [newFileFormat, setNewFileFormat] = useState<DefaultDrawingFormat>(defaultDrawingFormat);
  const [previewEnabled, setPreviewEnabled] = useState<boolean>(showPreviewFeatures);
  const [stagedHiddenTabs, setStagedHiddenTabs] = useState<RibbonTabId[]>(() => [...hiddenRibbonTabs]);
  const [hintsEnabled, setHintsEnabled] = useState<boolean>(commandLearningHints);
  // null = not chosen yet: no radio is checked, and Desk2D still asks the first time (#252).
  const [commaDraft, setCommaDraft] = useState<TypedCommaMode | null>(commandComma ?? null);
  const pickComma = (mode: TypedCommaMode) => setCommaDraft(mode);
  const [academyEnabled, setAcademyEnabled] = useState<boolean>(academyMode);
  // Quick Bar (Preview): kept in its own local store, so Settings, the band and View → Quick Bar always agree.
  const quickBandPrefs = useSyncExternalStore(subscribeQuickBand, getQuickBandPrefs, getQuickBandPrefs);
  const [quickBandVisibleDraft, setQuickBandVisibleDraft] = useState<boolean>(quickBandPrefs.visible);
  const [quickBandSuggestionsDraft, setQuickBandSuggestionsDraft] = useState<boolean>(quickBandPrefs.suggestions);
  const [quickBandCleared, setQuickBandCleared] = useState(false);
  const [updateMode, setUpdateMode] = useState<AppUpdateMode>(appUpdate?.mode ?? 'auto');
  const [telemetryConsent, setTelemetryConsent] = useState<boolean>(updateTelemetryConsent);
  const [suppressPrompt, setSuppressPrompt] = useState<boolean>(suppressDefaultAppPrompt);
  // Download-only installs (MSI) never use update statistics; keep the switch only so an earlier opt-in can be undone.
  const [hadUpdateConsentOnOpen] = useState<boolean>(updateTelemetryConsent);

  useEffect(() => {
    if (appUpdate?.mode) {
      setUpdateMode(appUpdate.mode);
    }
  }, [appUpdate?.mode]);
  useEffect(() => {
    setTelemetryConsent(updateTelemetryConsent);
  }, [updateTelemetryConsent]);
  const graduationSummary = useMemo(() => getFeatureGraduationSummary(), []);
  const settingsAvailableTabs = useMemo(() => getVisibleRibbonTabs(previewEnabled), [previewEnabled]);
  const settingsVisibleTabs = useMemo(
    () => filterVisibleRibbonTabs(settingsAvailableTabs, stagedHiddenTabs),
    [settingsAvailableTabs, stagedHiddenTabs],
  );
  const settingsVisibleTabSet = useMemo(() => new Set<RibbonTabId>(settingsVisibleTabs), [settingsVisibleTabs]);
  const settingsHiddenAvailableCount = settingsAvailableTabs.length - settingsVisibleTabs.length;
  const [assocSelected, setAssocSelected] = useState<Set<CadAssociationExt>>(
    () => assocSeed(fileAssocStatus?.items ?? []),
  );
  const assocSelectionKey = Array.from(assocSelected).sort().join(',');
  // Same selection already applied and only "hand back" changes remain: Windows kept its own choice
  // (UserChoice) — only Windows Settings can change it, so applying again would do nothing.
  const [assocLastAppliedKey, setAssocLastAppliedKey] = useState<string | null>(null);
  // Selection Settings started from (saved choice + types in Desk2D), or the last applied one: a different selection
  // can be applied even when Windows defaults would not change (e.g. dropping a type Windows never confirmed).
  const [assocBaselineKey, setAssocBaselineKey] = useState<string | null>(() =>
    fileAssocStatus?.items ? Array.from(assocSeed(fileAssocStatus.items)).sort().join(',') : null,
  );
  const {
    adds: assocAdds,
    releases: assocReleases,
    hasChanges: assocHasChanges,
    applyLabel: assocApplyLabel,
    onlyStuckReleases: assocOnlyStuckReleases,
    keptAfterApply: assocKeptAfterApply,
    pendingExts: assocPendingExts,
    desk2DExts: assocDesk2DExts,
    allSet: assocAllSet,
  } = settingsFileAssocView(fileAssocStatus, assocSelected, assocLastAppliedKey, assocBaselineKey);
  const assocTouchedRef = useRef(false);
  const assocAction = da && assocApplyLabel === 'Apply changes' ? 'Anvend ændringer' : __tr(assocApplyLabel);
  const [assocLastApplyHandedBack, setAssocLastApplyHandedBack] = useState(false);
  // Same rule as the dialog: editing the ticks makes the last result/guidance message stale until the next action.
  const [assocMessageStale, setAssocMessageStale] = useState(false);

  const assocPrevDefaultsRef = useRef<Set<string> | null>(null);
  const assocKeptAtApplyRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!fileAssocStatus?.items) return;
    const newly = newlyDesk2DTypes(assocPrevDefaultsRef.current, fileAssocStatus.items);
    // An unticked (handed-back) type chosen in Windows again makes the hand-back result outdated
    // (also after "Check again", which reseeds the ticks).
    if (newly.some((ext) => !assocSelected.has(ext))) {
      setAssocLastApplyHandedBack(false);
      setAssocMessageStale(true); // the old result names that type as handed back (Sol R9)
    }
    // A type Windows kept in Desk2D at the last apply now opens elsewhere: "Windows still opens … in Desk2D" is outdated.
    // (A type that left Desk2D because of the apply itself is the expected hand-back and keeps its result.)
    const assocLeftKept = leftDesk2DTypes(assocPrevDefaultsRef.current, fileAssocStatus.items).filter((ext) =>
      assocKeptAtApplyRef.current.has(ext),
    );
    if (assocLeftKept.length > 0) {
      // Stop tracking only the types that left; other kept types stay tracked (Sol R10).
      for (const ext of assocLeftKept) assocKeptAtApplyRef.current.delete(ext);
      setAssocLastApplyHandedBack(false);
      setAssocMessageStale(true);
    }
    if (!assocTouchedRef.current) {
      const seed = assocSeed(fileAssocStatus.items);
      setAssocSelected(seed);
      setAssocBaselineKey(Array.from(seed).sort().join(','));
    } else if (newly.length > 0) {
      setAssocSelected((prev) => withTypes(prev, newly));
      setAssocBaselineKey((prev) => (prev === null ? prev : selectionKeyWith(prev, newly)));
      setAssocLastAppliedKey((prev) => (prev === null ? prev : selectionKeyWith(prev, newly)));
    }
    assocPrevDefaultsRef.current = desk2DTypeSet(fileAssocStatus.items);
  }, [fileAssocStatus]);

  const toggleAssocExt = (ext: CadAssociationExt) => {
    assocTouchedRef.current = true;
    setAssocMessageStale(true);
    setAssocSelected((prev) => {
      const next = new Set(prev);
      if (next.has(ext)) next.delete(ext);
      else next.add(ext);
      return next;
    });
  };

  const commitAllSettings = () => {
    // Relabelling inches as feet makes a drawing twelve times larger. Don't guess which change was intended.
    if (imperialSwitch && convertDrawing === undefined) {
      conversionRef.current?.focus();
      conversionRef.current?.scrollIntoView({ block: 'center' });
      return false;
    }
    const safeS = {
      ...s,
      precision: Number.isFinite(s.precision) ? Math.max(0, Math.min(6, Math.round(s.precision))) : 2,
      gridSpacing: s.gridSpacing === settings.gridSpacing && isImperialUnits(settings.units) ? s.gridSpacing : Number.isFinite(s.gridSpacing) ? Math.max(0.001, Math.min(1e9, s.gridSpacing)) : 10,
      snapSpacing: s.snapSpacing === settings.snapSpacing && isImperialUnits(settings.units) ? s.snapSpacing : Number.isFinite(s.snapSpacing) ? Math.max(0.001, Math.min(1e9, s.snapSpacing)) : 5,
      ltscale: Number.isFinite(s.ltscale) ? Math.max(0.001, Math.min(1e6, s.ltscale)) : 1,
      pdmode: Number.isFinite(s.pdmode) ? Math.max(0, Math.min(100, Math.round(s.pdmode))) : 34,
      pdsize: Number.isFinite(s.pdsize) ? s.pdsize : 0,
    };
    if (newFileFormat !== defaultDrawingFormat) {
      onSaveDefaultDrawingFormat(newFileFormat);
    }
    if (previewEnabled !== showPreviewFeatures) {
      onSaveShowPreviewFeatures(previewEnabled);
    }
    if (JSON.stringify(stagedHiddenTabs) !== JSON.stringify(hiddenRibbonTabs)) {
      onSaveHiddenRibbonTabs(stagedHiddenTabs);
    }
    if (hintsEnabled !== commandLearningHints) {
      onSaveCommandLearningHints(hintsEnabled);
    }
    if (commaDraft !== null && commaDraft !== (commandComma ?? null)) {
      onSaveCommandComma?.(commaDraft);
    }
    if (academyEnabled !== academyMode) {
      onSaveAcademyMode?.(academyEnabled);
    }
    if (previewEnabled && quickBandVisibleDraft !== quickBandPrefs.visible) setQuickBandVisible(quickBandVisibleDraft);
    if (previewEnabled && quickBandSuggestionsDraft !== quickBandPrefs.suggestions) setQuickBandSuggestions(quickBandSuggestionsDraft);
    if (telemetryConsent !== updateTelemetryConsent) {
      onSaveUpdateTelemetryConsent?.(telemetryConsent);
    }
    if (appUpdate && updateMode !== appUpdate.mode) {
      onSaveAppUpdateMode?.(updateMode);
    }
    if (suppressPrompt !== suppressDefaultAppPrompt) {
      onSaveSuppressDefaultAppPrompt(suppressPrompt);
    }
    if (startupDraft && startupDraft !== startup) onSaveStartup?.(startupDraft);
    onSaveSettings(safeS, convertDrawing ? {
      convertDrawing: true,
      ...(showConverted ? { convertedGrid: {
        gridSpacing: gridValue('gridSpacing'),
        snapSpacing: gridValue('snapSpacing'),
      } } : {}),
    } : adaptUnitSizes ? { adaptSizes: true } : undefined);
    return true;
  };

  return (
    <>
      <div className="modal-header">
        <h3>{__tr("Settings — File Associations, Format, Units & Dimension Style")}</h3>
        <button type="button" onClick={onClose} aria-label={__tr("Close dialog")} title={__tr("Close (Esc)")}>✕</button>
      </div>
      <div className="modal-body grid-2">
        {startupDraft && <details className="span-2 startup-defaults">
          <summary>{__tr("Startup & defaults · Welcome screen")}</summary>
          <StartupFields value={startupDraft} onChange={setStartupDraft}/>
        </details>}
        <ProgressSettings
          lang={uiLang}
          basic={usageCounterEnabled}
          onChangeBasic={onSaveUsageCounterEnabled}
        />
        <div className="span-2 prop-section-title">{__tr("New Drawing & File Defaults")}</div>
        <label className="span-2">
          {__tr("Default New Drawing File Type (Ctrl+N / + New / Save)")}
          <select
            value={newFileFormat}
            onChange={(e) => setNewFileFormat(e.target.value as DefaultDrawingFormat)}
          >
            <option value="dwg">{__tr("DWG (.dwg) — Binary CAD Drawing")}</option>
            <option value="dxf">{__tr("DXF (.dxf) — ASCII DXF Drawing")}</option>
            <option value="f2d">{__tr("F2D (.f2d) — Desk2D Native Project")}</option>
          </select>
        </label>
        <p className="span-2 prop-hint" style={{ marginTop: -4, marginBottom: 4 }}>
          {__tr("Ctrl+N (Desktop App) and Alt+N (Web Browser) open a new blank drawing in this format. Ctrl+S saves each tab in its active format.")}
        </p>

        <div className="span-2 prop-section-title" style={{ marginTop: 6 }}>{__tr("Workspace &amp; Preview Features")}</div>
        <div className="span-2 feature-gate-box">
          <label className="check-inline">
            <input
              type="checkbox"
              data-testid="settings-command-hints-toggle"
              checked={hintsEnabled}
              onChange={(e) => setHintsEnabled(e.target.checked)}
            />
            <span>
              <strong>{tUi('settings.commandHints.title', uiLang)}</strong>
            </span>
          </label>
          <p className="prop-hint" style={{ margin: '4px 0 8px' }}>
            {tUi('settings.commandHints.desc', uiLang)}
          </p>
          <fieldset className="settings-comma-choice" data-testid="settings-command-comma">
            <legend><strong>{__tr("Comma on the command line")}</strong></legend>
            <label className="check-inline">
              <input
                type="radio"
                name="settings-command-comma"
                value="separator"
                data-testid="settings-command-comma-separator"
                checked={commaDraft === 'separator'}
                onChange={() => pickComma('separator')}
              />
              <span>{__tr("Separates x and y (as in most CAD programs)")}</span>
            </label>
            <label className="check-inline">
              <input
                type="radio"
                name="settings-command-comma"
                value="decimal"
                data-testid="settings-command-comma-decimal"
                checked={commaDraft === 'decimal'}
                onChange={() => pickComma('decimal')}
              />
              <span>{__tr("Decimal mark (12,5)")}</span>
            </label>
            {commaDraft === null && (
              <p className="prop-hint" data-testid="settings-command-comma-unset" style={{ margin: '2px 0 0' }}>
                {__tr("Not chosen yet. Desk2D asks the first time you type a number such as 12,5 where one number is expected.")}
              </p>
            )}
            <p className="prop-hint" style={{ margin: '2px 0 0' }}>
              {__tr("For what you type on the command line and in the field at the cursor. With the decimal mark, type a point as 10,5;20. @ and < work with both. Scripts, LISP and AI commands always read a comma as x,y.")}
            </p>
          </fieldset>
          <label className="check-inline">
            <input
              type="checkbox"
              data-testid="settings-preview-features-toggle"
              checked={previewEnabled}
              onChange={(e) => setPreviewEnabled(e.target.checked)}
            />
            <span>
              <strong>{__tr("Show Preview / Experimental Features")}</strong>{' '}
              <span className="preview-badge">
                {graduationSummary.pendingPreviewGroups}{' '}
                {graduationSummary.pendingPreviewGroups === 1 ? __tr('preview group') : __tr('preview groups')}
              </span>
            </span>
          </label>
          <p className="prop-hint" style={{ margin: '4px 0 6px' }}>
            {__tr("By default Desk2D shows all verified Core and graduated 2D CAD tools. Enable Preview Features to reveal CNC/CAM, Split Parts &amp; Tables/GD&amp;T while their workflows are finalized. Existing DWG/DXF drawings always open and save normally.")}
          </p>
          {previewEnabled && (
            <p className="prop-hint" style={{ margin: '0 0 6px' }} data-testid="settings-preview-laser-heal">
              {__tr("Laser-Heal requires Preview. Click Output → Laser-Heal (under Export DXF) for the kerf-based action plan in Laser Studio.")}
            </p>
          )}
          {onSaveAcademyMode && (
            <div data-testid="settings-academy-mode">
              <label className="check-inline">
                <input
                  type="checkbox"
                  data-testid="settings-academy-mode-toggle"
                  checked={academyEnabled}
                  onChange={(e) => setAcademyEnabled(e.target.checked)}
                />
                <strong>{trBi('Academy Mode', 'Academy Mode', uiLang)}</strong>
              </label>
              <p className="prop-hint" style={{ margin: '4px 0 6px' }}>
                {trBi(
                  'When you start a command from the Ribbon or the command line, a slim column beside the drawing shows its short guide video (for example the LINE video for LINE). Only the poster is shown; YouTube opens in your browser when you click Play. Esc in the drawing folds it away (with Always it stays open). ✕, or Esc inside the column, closes it and turns Academy Mode off; View → Academy turns it on again.',
                  'Når du starter en kommando fra båndet eller kommandolinjen, viser en smal kolonne ved siden af tegningen kommandoens korte film (fx LINE-filmen ved LINE). Kun plakaten vises; YouTube åbner i din browser, når du klikker Afspil. Esc i tegningen folder den sammen (med Altid bliver den åben). ✕ eller Esc inde i kolonnen lukker den og slår Academy Mode fra; Visning → Academy slår den til igen.',
                  uiLang,
                )}
              </p>
            </div>
          )}
          {previewEnabled && isFeatureEnabled('quick_band', true) && (
            <div className="settings-preview-sub" data-testid="settings-quick-band">
              <label className="check-inline">
                <input
                  type="checkbox"
                  data-testid="settings-quick-band-toggle"
                  checked={quickBandVisibleDraft}
                  onChange={(e) => setQuickBandVisibleDraft(e.target.checked)}
                />
                <span>
                  <strong>{trBi('Show the Quick Bar', 'Vis hurtigbåndet', uiLang)}</strong>{' '}
                  <span className="preview-badge">{trBi('Preview', 'Preview', uiLang)}</span>
                </span>
              </label>
              <label className="check-inline" style={{ marginLeft: 22 }}>
                <input
                  type="checkbox"
                  data-testid="settings-quick-band-suggestions"
                  checked={quickBandSuggestionsDraft}
                  disabled={!quickBandVisibleDraft}
                  onChange={(e) => setQuickBandSuggestionsDraft(e.target.checked)}
                />
                <span>{trBi('Show Suggested next', 'Vis Forslag til næste', uiLang)}</span>
              </label>
              <p className="prop-hint" style={{ margin: '4px 0 6px' }}>
                {trBi(
                  'A row of icon buttons right below the Ribbon: Recently used, Most used and Suggested next. Point at a button to see its name. The history of your commands stays on this computer only; it is never sent and is not part of the usage statistics.',
                  'En række ikonknapper lige under båndet: Senest brugte, Mest brugte og Forslag til næste. Peg på en knap for at se dens navn. Historikken over dine kommandoer bliver kun på denne computer; den sendes aldrig og er ikke en del af brugsstatistikken.',
                  uiLang,
                )}
              </p>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn-secondary"
                  data-testid="settings-quick-band-clear"
                  onClick={() => {
                    clearQuickBandHistory();
                    setQuickBandCleared(true);
                  }}
                >
                  {trBi('Clear history', 'Ryd historik', uiLang)}
                </button>
                {quickBandCleared && (
                  <span className="prop-hint" role="status" data-testid="settings-quick-band-cleared">
                    {trBi('The Quick Bar history is cleared on this computer.', 'Hurtigbåndets historik er ryddet på denne computer.', uiLang)}
                  </span>
                )}
              </div>
            </div>
          )}
          {(__FREE2DCAD_ENABLE_AI__ || (__DESK2D_ENABLE_MCP__ && Boolean(getTauriInvoke()))) && (
            <p className="prop-hint" data-testid="settings-preview-ai">
              {__tr("AI Chat is experimental. Enable Preview, then choose AI on the top bar. Your chosen AI client may receive messages, images and drawing data.")}
            </p>
          )}
          <div className="settings-ribbon-tabs-section">
            <div className="settings-ribbon-tabs-header">
              <strong>{tUi('settings.ribbonTabs.title', uiLang)}</strong>
              <button
                type="button"
                className="mini-btn"
                data-testid="settings-ribbon-tabs-show-all"
                disabled={settingsHiddenAvailableCount === 0}
                onClick={() => setStagedHiddenTabs([])}
              >
                {tUi('ribbon.customize.showAll', uiLang)}
              </button>
            </div>
            <p className="prop-hint" style={{ margin: '3px 0 6px' }}>
              {tUi('settings.ribbonTabs.desc', uiLang)}
            </p>
            <div className="settings-ribbon-tabs-grid" data-testid="settings-ribbon-tabs-grid">
              {settingsAvailableTabs.map((t) => {
                const isVisible = settingsVisibleTabSet.has(t);
                const isLastVisible = isVisible && settingsVisibleTabs.length <= 1;
                return (
                  <label
                    key={t}
                    className={`settings-ribbon-tab-chip ${isVisible ? 'is-on' : 'is-off'} ${isLastVisible ? 'is-locked' : ''}`}
                    title={isLastVisible ? tUi('ribbon.customize.lastTabHint', uiLang) : undefined}
                  >
                    <input
                      type="checkbox"
                      data-testid={`settings-ribbon-tab-${t}`}
                      checked={isVisible}
                      disabled={isLastVisible}
                      onChange={(e) => {
                        setStagedHiddenTabs((prev) =>
                          setRibbonTabVisibility(prev, t, e.target.checked, settingsAvailableTabs),
                        );
                      }}
                    />
                    <span>{getRibbonTabLabel(t, uiLang)}</span>
                  </label>
                );
              })}
            </div>
          </div>
          <details className="feature-gate-details">
            <summary>
              {__tr("Core &amp; Preview feature availability")}
            </summary>
            <table className="help-table feature-gate-table">
              <thead>
                <tr>
                  <th>{__tr("Feature Group")}</th>
                  <th>{__tr("Status")}</th>
                  <th>{__tr("Verified")}</th>
                  <th>{__tr("Released")}</th>
                </tr>
              </thead>
              <tbody>
                {FEATURE_REGISTRY.map((spec) => {
                  const graduated = isFeatureGraduated(spec);
                  return (
                    <tr key={spec.id}>
                      <td>
                        <strong>{getFeatureGroupLabel(spec, uiLang)}</strong>
                      </td>
                      <td>
                        {spec.tier === 'core' ? (
                          <span className="gate-status core">{__tr("Core")}</span>
                        ) : graduated ? (
                          <span className="gate-status core">{__tr("Approved")}</span>
                        ) : (
                          <span className="gate-status preview">{__tr("Preview")}</span>
                        )}
                      </td>
                      <td>{spec.l3TestLabVerified ? '✓' : '—'}</td>
                      <td>{spec.ownerApproved ? '✓' : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </details>
        </div>

        <div className="span-2 prop-section-title" style={{ marginTop: 6 }}>{tUi('settings.updates.section', uiLang)}</div>
        <div className="span-2 feature-gate-box">
          {(() => {
            const isMsixStore = appUpdate?.bundleKind === 'msix';
            // Installs that cannot update themselves inside Desk2D (e.g. MSI): no Automatic, no stats opt-in.
            const isManualOnly =
              !isMsixStore &&
              appUpdate?.runtime === 'tauri' &&
              appUpdate.bundleKind !== 'unknown' &&
              !appUpdate.nativeInstallSupported;
            // Automatic updates do not depend on update statistics; MSI installs only notify.
            const effectiveMode: AppUpdateMode = isManualOnly
              ? updateMode === 'off'
                ? 'off'
                : 'notify'
              : updateMode;
            return (
              <>
                <div className="settings-update-row">
                  <label style={{ flex: 1, minWidth: 220 }}>
                    {isMsixStore || isManualOnly
                      ? tUi('settings.updates.modeLabelStore', uiLang)
                      : tUi('settings.updates.modeLabel', uiLang)}
                    <select
                      data-testid="settings-update-mode"
                      value={effectiveMode}
                      onChange={(e) => {
                        setUpdateMode(e.target.value as AppUpdateMode);
                      }}
                    >
                      {!isManualOnly && (
                        <option value="auto">{isMsixStore
                          ? (__tr("Automatic on close"))
                          : tUi('settings.updates.modeAuto', uiLang)}</option>
                      )}
                      <option value="notify">
                        {isMsixStore || isManualOnly
                          ? tUi('settings.updates.modeNotifyStore', uiLang)
                          : tUi('settings.updates.modeNotify', uiLang)}
                      </option>
                      <option value="off">{tUi('settings.updates.modeOff', uiLang)}</option>
                    </select>
                  </label>
                  {onOpenUpdateDialog && (
                    <button
                      type="button"
                      className="mini-btn accent"
                      data-testid="settings-check-updates-btn"
                      onClick={() => {
                        if (!commitAllSettings()) return;
                        onOpenUpdateDialog();
                      }}
                    >
                      {tUi('settings.updates.checkBtn', uiLang)}
                    </button>
                  )}
                </div>
                {isMsixStore && (
                  <div className="settings-store-auto" data-testid="settings-store-managed-hint">
                    <span className="settings-store-auto-icon" aria-hidden="true">✓</span>
                    <div className="settings-store-auto-copy">
                      <strong>{tUi('settings.updates.storeAutoTitle', uiLang)}</strong>
                      <span>{tUi('settings.updates.storeManagedHint', uiLang)}</span>
                    </div>
                    {(appUpdate?.status === 'error' || appUpdate?.storeReceipt === 'unchanged') && <button
                      type="button"
                      className="mini-btn"
                      data-testid="settings-open-store-btn"
                      onClick={() => {
                        void openAllowedUpdateUrl(DESK2D_MS_STORE_APP_URL);
                      }}
                    >
                      {tUi('update.dialog.openMicrosoftStore', uiLang)} ↗
                    </button>}
                  </div>
                )}
                <>
                  {isManualOnly && (
                    <div className="settings-store-auto is-manual" data-testid="settings-manual-only-hint">
                      <span className="settings-store-auto-icon" aria-hidden="true">i</span>
                      <div className="settings-store-auto-copy">
                        <strong>{tUi('settings.updates.manualOnlyTitle', uiLang)}</strong>
                        <span>
                          {tUi(
                            appUpdate?.bundleKind === 'msi'
                              ? 'settings.updates.manualOnlyHint'
                              : 'settings.updates.manualOnlyHintGeneric',
                            uiLang,
                          )}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="mini-btn"
                        data-testid="settings-open-download-btn"
                        onClick={() => {
                          void openAllowedUpdateUrl(getManualDownloadSectionUrl(uiLang));
                        }}
                      >
                        {__tr("desk2d.com/#download")} ↗
                      </button>
                    </div>
                  )}
                  {((!isManualOnly && !isMsixStore) || hadUpdateConsentOnOpen) && (
                    <>
                      <label className="check-inline" style={{ marginTop: 8 }}>
                        <input
                          type="checkbox"
                          data-testid="settings-update-telemetry-toggle"
                          checked={telemetryConsent}
                          onChange={(e) => {
                            setTelemetryConsent(e.target.checked);
                          }}
                        />
                        <span>
                          <strong>{tUi('settings.updates.telemetryToggle', uiLang)}</strong>
                        </span>
                      </label>
                      <p className="prop-hint" style={{ margin: '4px 0 0' }}>
                        {tUi('settings.updates.telemetryDesc', uiLang)}
                      </p>
                      {(isManualOnly || isMsixStore) && telemetryConsent && (
                        <p className="prop-hint" data-testid="settings-manual-stats-optout" style={{ margin: '4px 0 0' }}>
                          {tUi('settings.updates.manualOnlyStatsHint', uiLang)}
                        </p>
                      )}
                    </>
                  )}
                </>
              </>
            );
          })()}
          <p className="prop-hint" style={{ margin: '6px 0 0' }}>
            {appUpdate ? `Desk2D v${appUpdate.currentVersion} · ` : ''}
            {tUi('settings.updates.privacyHint', uiLang)}
          </p>
        </div>

        <div className="span-2 prop-section-title" style={{ marginTop: 6 }}>{__tr("Windows Default App & File Associations")}</div>
        <div className="span-2">
          {fileAssocStatus?.supported ? (
            <>
              <FileAssociationChecklist
                status={fileAssocStatus}
                selected={assocSelected}
                disabled={fileAssocBusy}
                readOnly={Boolean(fileAssocStatus.settingsOnly)}
                onToggle={toggleAssocExt}
              />
              <div className="file-assoc-actions">
                {fileAssocStatus.settingsOnly ? (
                  <button
                    type="button"
                    className={assocAllSet ? 'mini-btn' : 'mini-btn accent'}
                    data-testid="settings-file-assoc-open-windows"
                    disabled={fileAssocBusy}
                    onClick={() => {
                      setAssocMessageStale(false);
                      onOpenWindowsDefaultApps();
                    }}
                  >
                    {__tr("Open Windows Settings")}
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="mini-btn accent"
                      data-testid="settings-file-assoc-apply"
                      disabled={fileAssocBusy || !assocHasChanges || assocOnlyStuckReleases}
                      title={
                        assocOnlyStuckReleases
                          ? da ? 'Kun Windows-indstillinger kan ændre, at disse filtyper åbnes i Desk2D.' : 'Windows still opens these types in Desk2D — only Windows Settings can change that.'
                          : assocHasChanges
                            ? undefined
                            : assocSelected.size === 0
                              ? da ? 'Markér filtyperne, eller vælg alle.' : 'Tick the file types you want, or use Select all.'
                              : da ? 'De markerede filtyper åbnes allerede i Desk2D. Markér en type, eller fjern markeringen for at ændre valget.' : 'The ticked types already open in Desk2D — tick or untick a type to change it.'
                      }
                      onClick={() => {
                        if (suppressPrompt !== suppressDefaultAppPrompt) {
                          onSaveSuppressDefaultAppPrompt(suppressPrompt);
                        }
                        // Keep the requested selection through the readback, so a type Windows keeps in Desk2D
                        // stays unticked and the guard below can explain it.
                        assocTouchedRef.current = true;
                        const key = assocSelectionKey;
                        const handsBack = assocReleases > 0;
                        setAssocMessageStale(false);
                        const requested = new Set<string>(assocSelected);
                        void onApplyFileAssociations(Array.from(assocSelected), true).then((res) => {
                          if (res?.supported) {
                            assocKeptAtApplyRef.current = new Set(
                              res.items
                                .filter((it) => !requested.has(it.ext) && it.available !== false && it.isDefault)
                                .map((it) => it.ext),
                            );
                            setAssocLastAppliedKey(key);
                            setAssocBaselineKey(key);
                            setAssocLastApplyHandedBack(handsBack);
                          }
                        });
                      }}
                    >
                      {fileAssocBusy ? (da ? 'Anvender…' : __tr('Applying…'))
                        : assocAction}
                    </button>
                    {!fileAssocBusy && assocHasChanges && !assocOnlyStuckReleases && assocAdds === 0 && assocReleases === 0 && (
                      <span className="file-assoc-apply-hint" data-testid="settings-file-assoc-apply-hint">
                        {__tr("Saves your choice — no Windows default changes.")}
                      </span>
                    )}
                    {!fileAssocBusy && (!assocHasChanges || assocOnlyStuckReleases) && (
                      <span className="file-assoc-apply-hint" data-testid="settings-file-assoc-apply-hint">
                        {assocOnlyStuckReleases
                          ? da ? 'Disse filtyper åbnes stadig i Desk2D. Skift standardapp i Windows-indstillinger.' : 'Windows still opens these types in Desk2D — change them in Windows Settings.'
                          : assocSelected.size === 0
                            ? da ? 'Markér først en filtype, eller vælg alle.' : 'Nothing to change — tick a file type (or Select all) first.'
                            : da ? 'De markerede filtyper åbnes allerede i Desk2D. Markér en type, eller fjern markeringen for at ændre valget.' : 'The ticked types already open in Desk2D — tick or untick a type to change it.'}
                      </span>
                    )}
                    <button
                      type="button"
                      className="mini-btn"
                      disabled={fileAssocBusy}
                      onClick={() => {
                        assocTouchedRef.current = true;
                        setAssocMessageStale(true);
                        setAssocSelected(new Set(CAD_FILE_ASSOCIATION_DEFAULTS.map((d) => d.ext)));
                      }}
                    >
                      {__tr("Select all")}
                    </button>
                    <button
                      type="button"
                      className="mini-btn"
                      disabled={fileAssocBusy}
                      onClick={() => {
                        setAssocLastApplyHandedBack(false);
                        setAssocMessageStale(false);
                        if (assocKeptAfterApply.length > 0) {
                          onOpenWindowsDefaultApps(assocKeptAfterApply, assocPendingExts);
                        } else {
                          onOpenWindowsDefaultApps();
                        }
                      }}
                      title={
                        assocKeptAfterApply.length > 0
                          ? da ? 'Åbn Standardapps i Windows-indstillinger og søg efter filtypen.' : 'Open Windows Settings → Default apps (search a file type there)'
                          : da ? 'Åbn Desk2D under Standardapps i Windows-indstillinger.' : "Open Windows Settings → Default apps on Desk2D's page"
                      }
                    >
                      {__tr("Open Windows Settings")}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="mini-btn"
                  disabled={fileAssocBusy || fileAssocLoading}
                  onClick={() => {
                    assocTouchedRef.current = false;
                    onRefreshFileAssociations();
                  }}
                >
                  {__tr("↻ Check again")}
                </button>
              </div>
              <p className="prop-hint" style={{ margin: '6px 0 0' }}>
                {fileAssocStatus.settingsOnly
                  ? assocAllSet
                    ? da ? 'Du kan ændre standardappen senere via “Åbn Windows Indstillinger”.' : 'Installed from Microsoft Store: to change a default app later, use "Open Windows Settings".'
                    : da ? 'Du har installeret Desk2D fra Microsoft Store. Vælg “Åbn Windows Indstillinger”, vælg en filtype og derefter Desk2D som standardapp. Status opdateres, når du vender tilbage.' : 'Installed from Microsoft Store: Windows lets only you choose default apps. Click "Open Windows Settings", click a file type Desk2D offers, choose Desk2D, then "Set default". The status updates when you come back.'
                  : da ? `Markér de filtyper, som Desk2D skal åbne. Klik på “${assocAction}”. Valget gælder straks, også hvis du senere klikker på Annuller. Hvis Windows beder om bekræftelse, skal du vælge Desk2D for hver filtype. Status opdateres, når du vender tilbage.` : `Tick the types to open in Desk2D and click "${assocAction}" (applies right away — Save/Cancel below do not change it). If Windows asks you to confirm, choose Desk2D for each type in the Settings window that opens. The status updates when you come back.`}
              </p>
              {/* Once everything is set, earlier "Windows Settings is open…" guidance is stale: show the result instead. */}
              {fileAssocMessage && !assocMessageStale && (!assocAllSet || assocLastApplyHandedBack) && (
                <div className="file-assoc-banner" role="status" aria-live="polite" data-testid="settings-file-assoc-message">
                  {fileAssocMessage}
                </div>
              )}
              {assocAllSet && (
                <div className="file-assoc-banner is-ok" role="status" data-testid="settings-file-assoc-all-set">
                  ✓ {assocDesk2DExts.join(', ')} {da ? 'åbnes' : assocDesk2DExts.length === 1 ? 'opens' : 'open'} {__tr("in Desk2D — all set.")}
                </div>
              )}
            </>
          ) : (
            <p className="prop-hint" style={{ margin: '2px 0 6px' }}>
              {fileAssocLoading
                ? da ? 'Kontrollerer filtilknytninger i Windows…' : 'Checking Windows file association service…'
                : __tr("Only the desktop version of Desk2D can set which CAD files open in Desk2D by default.")}
            </p>
          )}
          {fileAssocStatus?.supported && (
            <label className="check-inline" style={{ marginTop: 8 }}>
              <input
                type="checkbox"
                checked={!suppressPrompt}
                onChange={(e) => setSuppressPrompt(!e.target.checked)}
              />
              <span>{__tr("Ask on startup until the chosen CAD file types open in Desk2D")}</span>
            </label>
          )}
        </div>

        <div className="span-2 prop-section-title" style={{ marginTop: 6 }}>{__tr("Drawing Units & Drafting Aids")}</div>
        <label>
          {__tr("Units")}
          <select
            data-autofocus={focusUnits ? 'true' : undefined}
            data-testid="settings-units-select"
            ref={unitsRef}
            value={s.units}
            onChange={(e) => {
              const nextUnit = e.target.value as CadUnit;
              if (isEmptyDrawing && nextUnit !== s.units) {
                const defs = createDefaultSettings(nextUnit);
                setS({
                  ...s,
                  units: nextUnit,
                  precision: defs.precision,
                  gridSpacing: defs.gridSpacing,
                  snapSpacing: defs.snapSpacing,
                });
              } else {
                setS({ ...s, units: nextUnit });
              }
              setAdaptUnitSizes(false);
              setConvertedGrid({});
              setConvertDrawing(!isEmptyDrawing && settings.units !== nextUnit &&
                isImperialUnits(settings.units) && isImperialUnits(nextUnit) ? undefined : false);
            }}
          >
            <option value="mm">{__tr("Millimeters (mm)")}</option>
            <option value="cm">{__tr("Centimeters (cm)")}</option>
            <option value="m">{__tr("Meters (m)")}</option>
            <option value="in">{__tr("Inches (in)")}</option>
            <option value="ft">{__tr("Feet (ft)")}</option>
          </select>
        </label>
        <label>{__tr("Display Precision (decimals)")}<NumberInput min={0} max={6} value={s.precision} onChange={(e) => { const v = Number(e.target.value); setS({ ...s, precision: Number.isFinite(v) ? Math.max(0, Math.min(6, Math.round(v))) : 2 }); }} /></label>
        {s.units !== settings.units && (() => {
          const unitToMm: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
          const unitDefs = createDefaultSettings(s.units);
          const typical = { grid: unitDefs.gridSpacing, snap: unitDefs.snapSpacing };
          const factor = unitToMm[settings.units] / unitToMm[s.units];
          const factorText = Number(factor.toPrecision(6)).toString();
          const matchesTypical = s.gridSpacing === typical.grid && s.snapSpacing === typical.snap;
          return (
            <div
              className="span-2"
              role="status"
              style={{
                background: 'var(--bg-chrome)',
                border: '1px solid var(--amber)',
                borderLeft: '3px solid var(--amber)',
                borderRadius: 4,
                padding: '8px 10px',
                fontSize: 12,
                lineHeight: 1.4,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              {imperialSwitch ? (
                <div role="radiogroup" aria-label={__tr("Choose how to change units")} className="unit-conversion-options">
                  <strong>{__tr("Choose how to change units")}</strong>
                  {[true, false].map(convert => {
                    const before = settings.units === 'in' ? 12 : 1;
                    const after = convert ? (s.units === 'in' ? 12 : 1) : before;
                    return (
                      <label key={String(convert)}>
                        <input type="radio" name="unit-conversion" required
                          ref={convert ? conversionRef : undefined}
                          data-testid={convert ? 'settings-convert-drawing' : 'settings-keep-coordinates'}
                          checked={convertDrawing === convert}
                          onChange={() => { setConvertDrawing(convert); setAdaptUnitSizes(false); }} />
                        <span>{convert ? __tr("Convert drawing and keep physical size") : __tr("Keep coordinates and change physical size")}</span>
                        <strong>{before} {settings.units} → {after} {s.units}</strong>
                      </label>
                    );
                  })}
                </div>
              ) : (
                <>
                  <div>
                    <strong>{settings.units} → {s.units}</strong> ·{' '}
                    {isEmptyDrawing
                      ? __tr("Empty drawing: dimension style, text height, grid and default lengths will match the new unit.")
                      : __tr("Coordinates stay unchanged unless you convert the whole drawing.")}
                  </div>
                  {!isEmptyDrawing && (
                    <label className="check-inline" style={{ margin: 0 }}>
                      <input type="checkbox" data-testid="settings-convert-drawing" checked={convertDrawing}
                        onChange={(e) => {
                          setConvertDrawing(e.target.checked);
                          if (e.target.checked) setAdaptUnitSizes(false);
                        }} />
                      <span>{__tr("Convert the whole drawing, including dimensions and tolerances")} (×{factorText})</span>
                    </label>
                  )}
                </>
              )}
              {hasReferences && <div>{__tr("Only the copies in this drawing change. Reference files stay unchanged.")}</div>}
              {hasExistingDims && convertDrawing === false && (
                <div>{__tr("SCALE leaves tolerances unchanged. Match converts them.")}</div>
              )}
              {!isEmptyDrawing && (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  {hasExistingDims && convertDrawing === false && (
                    <label className="check-inline" style={{ margin: 0, fontSize: 11 }}>
                      <input
                        type="checkbox"
                        data-testid="settings-adapt-unit-sizes"
                        checked={adaptUnitSizes}
                        onChange={(e) => setAdaptUnitSizes(e.target.checked)}
                      />
                      <span>{__tr("Match dimension styles, tolerances, text and grid only (after SCALE)")}</span>
                    </label>
                  )}
                  {!matchesTypical && !adaptUnitSizes && convertDrawing === false && (
                    <button
                      type="button"
                      className="btn-secondary"
                      style={{ padding: '3px 8px', fontSize: 11 }}
                      onClick={() => setS({ ...s, gridSpacing: typical.grid, snapSpacing: typical.snap })}
                    >
                      {__tr("Set typical grid")} ({typical.grid} / {typical.snap} {s.units})
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })()}
        {gridField('gridSpacing', __tr("Grid Spacing"))}
        {gridField('snapSpacing', __tr("Grid Snap Spacing"))}
        <label>{__tr("Global LTSCALE")}<NumberInput step="any" min={0.001} max={1000000} value={s.ltscale} onChange={(e) => { const v = Number(e.target.value); setS({ ...s, ltscale: Number.isFinite(v) ? Math.max(0.001, Math.min(1e6, v)) : s.ltscale }); }} /></label>
        <label>
          {__tr("Point Marker Style (PDMODE)")}
          <select value={s.pdmode} onChange={(e) => setS({ ...s, pdmode: Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0))) })}>
            <option value={0}>{__tr("Dot (0)")}</option>
            <option value={2}>{__tr("Cross + (2)")}</option>
            <option value={3}>{__tr("X Marker (3)")}</option>
            <option value={34}>{__tr("Circle + Cross (34)")}</option>
          </select>
        </label>
        <label>
          {__tr("Point size (PDSIZE)")}
          <NumberInput
            data-testid="settings-pdsize"
            step="any"
            min={-100}
            max={1000000000}
            value={s.pdsize ?? 0}
            onChange={(e) => { const v = Number(e.target.value); setS({ ...s, pdsize: Number.isFinite(v) ? v : s.pdsize }); }}
          />
          <span className="prop-hint" data-testid="settings-pdsize-hint">
            {__tr("0 is 5 % of the screen height, a minus number is that percent of the screen, and a plus number is a size in drawing units.")}
          </span>
        </label>
        <div className="span-2" data-testid="settings-selection-undo">
          <label className="check-inline">
            <input
              type="checkbox"
              data-testid="settings-persistsel"
              checked={Boolean(s.persistentSelection)}
              onChange={(e) => setS({ ...s, persistentSelection: e.target.checked })}
            />
            <span>{__tr("Keep objects selected after a command (PERSISTSEL)")}</span>
          </label>
          <p className="prop-hint" style={{ margin: '2px 0 6px' }} data-testid="settings-persistsel-hint">
            {__tr("Objects stay selected after Move, Scale and similar commands, so the next command can use them at once.")}
          </p>
          <label className="check-inline">
            <input
              type="checkbox"
              data-testid="settings-granularundo"
              checked={s.granularUndo ?? true}
              onChange={(e) => setS({ ...s, granularUndo: e.target.checked })}
            />
            <span>{__tr("Undo changes only the drawing (GRANULARUNDO)")}</span>
          </label>
          <p className="prop-hint" style={{ margin: '2px 0 6px' }} data-testid="settings-granularundo-hint">
            {__tr("When this is on, Undo and Redo keep your view, current layer and object snap as they are.")}
          </p>
        </div>

        <div className="span-2 prop-section-title" style={{ marginTop: 8 }}>{__tr("Dimension Style (")}{dimStyle.name})</div>
        <div
          className="span-2 layer-card"
          data-testid="settings-dimstyle-summary"
          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}
        >
          <div style={{ fontSize: 12 }}>
            <div>
              <strong>{dimStyle.name}</strong> · H={formatNumberForInput(dimStyle.textHeight, 6)} {__tr("· Arrow=")}{formatNumberForInput(dimStyle.arrowSize, 6)} · {da ? { arrow: 'pil', archtick: 'skråstreg', dot: 'punkt' }[dimStyle.tickStyle] : dimStyle.tickStyle} {__tr("· Prec=")}{dimensionPrecision(dimStyle)}
              {dimStyle.unitSuffix ? ` · ${da ? 'Endelse' : 'Suffix'}="${dimStyle.unitSuffix}"` : ''} {__tr("· Scale=")}{dimStyle.scale ?? 1}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 2 }}>
              {__tr("Dimension styles are edited in the live Text &amp; Dim Styles panel so you can see updates directly on the canvas.")}
            </div>
          </div>
          {onOpenDimStyles && (
            <button
              type="button"
              className="btn-secondary"
              data-testid="settings-open-dimstyle-btn"
              onClick={() => {
                if (!commitAllSettings()) return;
                onClose();
                onOpenDimStyles();
              }}
            >
              {__tr("Edit Dimension Styles →")}
            </button>
          )}
        </div>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>{__tr("Cancel")}</button>
        <button
          type="button"
          className="btn-primary"
          disabled={pendingChoice}
          onClick={() => {
            if (!commitAllSettings()) return;
            onClose();
          }}
        >
          {__tr("Save Settings")}
        </button>
      </div>
    </>
  );
};

const QSelectModal: React.FC<{
  doc: CadDocument;
  onClose: () => void;
  onSelect: (ids: Set<string>) => void;
}> = ({ doc, onClose, onSelect }) => {
  const { tr, lang } = useUiI18n();
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [layerFilter, setLayerFilter] = useState<string>('ALL');

  const matches = doc.entities.filter((e: CadEntity) => {
    if (typeFilter !== 'ALL' && e.type !== typeFilter) return false;
    if (layerFilter !== 'ALL' && e.layer !== layerFilter) return false;
    return true;
  });

  return (
    <>
      <div className="modal-header">
        <h3>{tr("Quick Select (QSELECT)")}</h3>
        <button type="button" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
      </div>
      <div className="modal-body grid-2">
        <label>
          {tr("Object Type")}
          <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
            <option value="ALL">{tr("All Object Types")}</option>
            {ENTITY_TYPES.map((t) => <option key={t} value={t}>{entityTypeLabel(t, lang)}</option>)}
          </select>
        </label>
        <label>
          {tr("Layer")}
          <select value={layerFilter} onChange={(e) => setLayerFilter(e.target.value)}>
            <option value="ALL">{tr("All Layers")}</option>
            {doc.layers.map((l) => <option key={l.name} value={l.name}>{l.name}</option>)}
          </select>
        </label>
        <p className="span-2 prop-hint">{tr("Matching objects in drawing:")} <strong>{matches.length}</strong></p>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>{tr("Cancel")}</button>
        <button
          type="button"
          className="btn-primary"
          onClick={() => {
            onSelect(new Set(matches.map((m) => m.id)));
            onClose();
          }}
        >
          {tr("Select")} {matches.length} {tr("Object(s)")}
        </button>
      </div>
    </>
  );
};

const MTextModal: React.FC<{
  doc: CadDocument;
  defaultPos: Point2D;
  defaultHeight: number;
  units: CadUnit;
  initialDraft?: MTextDraft | null;
  onClose: () => void;
  onSwitchToModel?: () => void;
  onCreate: (text: string, pos: Point2D, height: number, width: number, rotDeg: number, standard?: boolean) => void;
  onStartPickPoint?: (draft: MTextDraft) => void;
}> = ({ doc, defaultPos, defaultHeight, units, initialDraft, onClose, onSwitchToModel, onCreate, onStartPickPoint }) => {
  const { tr, lang } = useUiI18n();
  const stashed = useDialogDraft<MTextDraft>('MTEXT');
  const initH = defaultHeight > 0 ? defaultHeight : defaultTextHeightForUnits(units);
  const placeholder = trFmt('e.g. Note: All dimensions in {unit}', { unit: units }, lang);
  const [text, setText] = useState(initialDraft?.text ?? stashed.text ?? '');
  const textEditor = useFieldHistory(text, setText, false, true);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [px, setPx] = usePanelState(initialDraft?.px ?? stashed.px ?? Number(defaultPos.x.toFixed(3)));
  const [py, setPy] = usePanelState(initialDraft?.py ?? stashed.py ?? Number(defaultPos.y.toFixed(3)));
  const [explicitHeight, setExplicitHeight] = usePanelState(initialDraft?.explicitHeight ?? stashed.explicitHeight ?? false);
  const [height, setHeight] = usePanelState(initialDraft?.height ?? stashed.height ?? initH);
  const [width, setWidth] = usePanelState(initialDraft?.width ?? stashed.width ?? Number((initH * 15).toFixed(3)));
  const [rot, setRot] = usePanelState(initialDraft?.rot ?? stashed.rot ?? 0);
  const [placeBlock, setPlaceBlock] = useState<string | null>(null);
  useEffect(() => {
    if (!placementBlockedReason(doc)) setPlaceBlock(null);
  }, [doc]);

  const currentDraft = (): MTextDraft => ({ text, px, py, height, width, rot, explicitHeight });

  const wrapSelection = (before: string, after: string, fallbackInner: string) => {
    const el = textareaRef.current;
    if (!el) {
      setText((v) => `${v}${before}${fallbackInner}${after}`);
      return;
    }
    const start = el.selectionStart ?? text.length;
    const end = el.selectionEnd ?? text.length;
    const selected = text.slice(start, end);
    const inner = selected.length > 0 ? selected : fallbackInner;
    const next = `${text.slice(0, start)}${before}${inner}${after}${text.slice(end)}`;
    textEditor.edit(next);
    requestAnimationFrame(() => {
      el.focus();
      const caret = start + before.length + inner.length + after.length;
      el.setSelectionRange(caret, caret);
    });
  };

  return (
    <>
      <div className="modal-header">
        <h3>{tr("Multiline Text (MTEXT)")}</h3>
        <button type="button" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
      </div>
      <div className="modal-body grid-2">
        <div className="span-2" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <button type="button" className="mini-btn" onClick={() => wrapSelection('{\\fInter|b1;', '}', 'Bold')}><b>B</b> {tr("Bold")}</button>
          <button type="button" className="mini-btn" onClick={() => wrapSelection('{\\fInter|i1;', '}', 'Italic')}><i>I</i> {tr("Italic")}</button>
          <button type="button" className="mini-btn" onClick={() => wrapSelection('\\L', '\\l', 'Underlined')}><u>U</u> {tr("Underline")}</button>
          <button type="button" className="mini-btn" onClick={() => wrapSelection('\\S', ';', '1/2')}>{tr("½ Fraction")}</button>
          <button type="button" className="mini-btn" onClick={() => wrapSelection('\n- ', '', 'Bullet item')}>{tr("• Bullet")}</button>
        </div>
        <label className="span-2">
          {tr("Text Content (supports CAD \\L, \\f|b1|i1;, \\Snum/den; & bullets)")}
          <textarea
            ref={textareaRef}
            data-autofocus=""
            rows={4}
            value={text}
            placeholder={placeholder}
            {...textEditor.handlers}
          />
        </label>
        <label>{tr("Position X")}<NumberInput step="any" value={px} onChange={(e) => setPx(Number(e.target.value))} /></label>
        <label>{tr("Position Y")}<NumberInput step="any" value={py} onChange={(e) => setPy(Number(e.target.value))} /></label>
        {onStartPickPoint && (
          <button
            type="button"
            className="mini-btn span-2"
            data-testid="mtext-pick-point-btn"
            onClick={() => {
              const blocked = placementBlockedReason(doc);
              if (blocked) {
                stashDialogDraft('MTEXT', currentDraft());
                setPlaceBlock(blocked);
                return;
              }
              onClose();
              onStartPickPoint(currentDraft());
            }}
          >
            {tr("⌖ Pick Position on Canvas →")}
          </button>
        )}
        <label>{tr("Text Height")}<NumberInput min={0.001} step="any" value={height} onChange={(e) => { setExplicitHeight(true); setHeight(Number(e.target.value)); }} /></label>
        <label>{tr("Box Width")}<NumberInput min={0.001} step="any" value={width} onChange={(e) => setWidth(Number(e.target.value))} /></label>
        <label className="span-2">{tr("Rotation (°)")}<NumberInput angle step="any" value={rot} onChange={(e) => setRot(Number(e.target.value))} /></label>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>{tr("Cancel")}</button>
        {placeBlock && (
          <p className="prop-hint" role="alert" style={{ margin: 0, color: 'var(--red, #ef4444)' }}>
            {tr(placeBlock)}
          </p>
        )}
        {placeBlock && doc.activeSpace !== 'model' && onSwitchToModel && (
          <button
            type="button"
            className="btn-secondary"
            data-testid="mtext-switch-model-btn"
            onClick={() => {
              stashDialogDraft('MTEXT', currentDraft());
              onSwitchToModel();
              setPlaceBlock(null);
            }}
          >
            {trFmt('Switch to {tab}', { tab: tUi('status.model', lang) }, lang)}
          </button>
        )}
        <button
          type="button"
          className="btn-primary"
          onClick={() => {
            if (!text.trim()) {
              clearDialogDraft('MTEXT');
              onClose();
              return;
            }
            const blocked = placementBlockedReason(doc);
            if (blocked) {
              stashDialogDraft('MTEXT', currentDraft());
              setPlaceBlock(blocked);
              return;
            }
            clearDialogDraft('MTEXT');
            onCreate(text, { x: px, y: py }, Math.max(0.001, height), Math.max(0.001, width), rot, !explicitHeight && height === initH);
            onClose();
          }}
        >
          {tr("Place MText")}
        </button>
      </div>
    </>
  );
};

const HELP_APP_VERSION = typeof __FREE2DCAD_APP_VERSION__ !== 'undefined' ? __FREE2DCAD_APP_VERSION__ : '1.0.0';

type HelpTabId = 'functions' | 'guides' | 'videos' | 'commands' | 'shortcuts';
type HelpFnFilter = 'all' | 'menus' | 'status' | 'command' | `tab:${RibbonTabId}`;

function HelpPlayIcon() {
  return (
    <svg className="help-play-icon" width="22" height="16" viewBox="0 0 22 16" aria-hidden="true" focusable="false">
      <rect width="22" height="16" rx="4" fill="#ed0016" />
      <path d="M9 4.5v7L15 8z" fill="#fff" />
    </svg>
  );
}

/** Move keyboard focus between the function rows of the open list (↑/↓, Home/End). */
function moveHelpRowFocus(from: HTMLElement, key: string): boolean {
  const scope = from.closest('.help-fn-main');
  if (!scope) return false;
  const rows = Array.from(scope.querySelectorAll<HTMLElement>('.help-fn-row')).filter((r) => r.offsetParent !== null);
  const i = rows.indexOf(from);
  const next = key === 'ArrowDown' ? rows[i + 1] : key === 'ArrowUp' ? rows[i - 1] : key === 'Home' ? rows[0] : key === 'End' ? rows[rows.length - 1] : undefined;
  if (key === 'ArrowUp' && i === 0) {
    scope.closest('.modal-card')?.querySelector<HTMLInputElement>('.help-search')?.focus();
    return true;
  }
  if (!next) return false;
  next.focus();
  next.scrollIntoView({ block: 'nearest' });
  return true;
}

const COMMAND_CATEGORY_LABELS: Readonly<Record<string, string>> = {
  annotate: 'Annotate',
  blocks: 'Blocks',
  draw: 'Draw',
  express: 'Express',
  file: 'File',
  inquiry: 'Inquiry',
  layers: 'Layers',
  modify: 'Modify',
  parametric: 'Parametric',
  settings: 'Settings',
  view: 'View',
};

const HelpModal: React.FC<{
  showPreviewFeatures: boolean;
  hiddenRibbonTabs?: readonly RibbonTabId[];
  hasDrawingVersions?: boolean;
  hasAutosave?: boolean;
  onClose: () => void;
  onRunCommand?: (cmd: string) => void;
  onOpenFeedback?: (mode?: 'bug' | 'feature') => void;
  onEnablePreview?: () => void;
  /** Open with this guide expanded (e.g. from the Script Console's Help button). */
  initialArticleId?: string;
}> = ({
  showPreviewFeatures,
  hiddenRibbonTabs,
  hasDrawingVersions,
  hasAutosave,
  onClose,
  onRunCommand,
  onOpenFeedback,
  onEnablePreview,
  initialArticleId,
}) => {
  const { tr: __tr } = useUiI18n();
  const { lang: helpLang, localeRev: helpLocaleRev } = useUiI18n();
  useEffect(() => {
    void loadHelpLocale(helpLang);
  }, [helpLang]);
  const categoryLabels = useMemo(
    () => getLocalizedHelpCategoryLabels(helpLang),
    [helpLang, helpLocaleRev],
  );
  const quickTopics = useMemo(
    () => getLocalizedHelpQuickTopics(helpLang),
    [helpLang, helpLocaleRev],
  );
  const [q, setQ] = useState('');
  const [activeTab, setActiveTab] = useState<HelpTabId>(initialArticleId ? 'guides' : 'functions');
  const [guideCategory, setGuideCategory] = useState<'all' | HelpArticleCategory>(
    () => HELP_ARTICLES.find((a) => a.id === initialArticleId)?.category ?? 'all',
  );
  const [videoCategory, setVideoCategory] = useState<'all' | HelpArticleCategory>('all');
  const [cmdCategory, setCmdCategory] = useState<string>('all');
  const [expandedId, setExpandedId] = useState<string | null>(initialArticleId ?? null);
  const [fnFilter, setFnFilter] = useState<HelpFnFilter>('all');
  const [picked, setPicked] = useState<{ id: string; place?: HelpPlace } | null>(null);
  const showBtnRef = useRef<HTMLButtonElement>(null);
  const asideRef = useRef<HTMLElement>(null);
  // Do not inflate 'getting-started-overview' on generic F1 opens; record only explicit initialArticleId
  // opens, explicit user article expansions (re-armed on collapse), or search-result article interactions.
  const recordedInitialHelpRef = useRef<string | null>(null);
  useEffect(() => {
    if (initialArticleId && recordedInitialHelpRef.current !== initialArticleId) {
      recordedInitialHelpRef.current = initialArticleId;
      recordUsageHelpArticle(initialArticleId);
    }
  }, [initialArticleId]);

  // Functions with their buttons and places, ordered as the Ribbon (see helpButtons.ts).
  const narrow = useNarrowHelpRibbon();
  const placeCtx = useMemo<HelpPlaceContext>(
    () => ({
      lang: helpLang,
      showPreviewFeatures,
      hiddenTabs: hiddenRibbonTabs ?? [],
      narrow,
      hasDrawingVersions,
      hasAutosave,
    }),
    [helpLang, showPreviewFeatures, hiddenRibbonTabs, narrow, hasDrawingVersions, hasAutosave],
  );
  const functions = useMemo(() => getHelpFunctions(placeCtx), [placeCtx, helpLocaleRev]);
  const fnById = useMemo(() => new Map(functions.map((f) => [f.id, f])), [functions]);
  const sections = useMemo(() => groupHelpFunctions(functions, placeCtx), [functions, placeCtx]);

  const results = useMemo(
    () => searchHelpContent(q, COMMAND_CATALOG, showPreviewFeatures, helpLang),
    [q, showPreviewFeatures, helpLang, helpLocaleRev],
  );
  const isSearching = q.trim().length > 0;
  // Preview-only functions for checking exact Preview command/alias searches while Preview is off.
  const previewExtraFunctions = useMemo(() => {
    if (showPreviewFeatures) return [];
    const pctx = { ...placeCtx, showPreviewFeatures: true };
    return getHelpFunctions(pctx).filter((f) => !fnById.has(f.id));
  }, [showPreviewFeatures, placeCtx, fnById, helpLocaleRev]);
  const fnSearch = useMemo(
    () => searchHelpFunctionsWithPreview(q, functions, placeCtx, previewExtraFunctions),
    [q, functions, placeCtx, previewExtraFunctions],
  );
  const previewHits = fnSearch.previewHits;
  const allVideos = useMemo(() => getVisibleHelpVideos(showPreviewFeatures, helpLang), [showPreviewFeatures, helpLang, helpLocaleRev]);
  const videoFor = (id: string) => allVideos.find((v) => v.academyCommand === id) ?? allVideos.find((v) => v.relatedCommands[0] === id);

  const videoPath = (video: typeof allVideos[number]) => (
    <HelpVideoPath video={video} ctx={placeCtx} buttons={fnById} />
  );
  const videoLink = (video?: typeof allVideos[number]) => video && (
    <div key={video.slug} className="help-video-link-group">
      <a href={video.url} target="_blank" rel="noopener noreferrer" className="help-video-inline-link"
        onClick={(e) => handleExternalLinkClick(e, video.url)}
        aria-label={trFmt('Watch {title} on YouTube ({duration}, opens in browser)', { title: video.title, duration: video.duration }, helpLang)}>
        <HelpPlayIcon />
        <span>{video.title}</span>
        <span className="help-link-time">{video.duration} ↗</span>
      </a>
      {videoPath(video)}
    </div>
  );

  const visibleSections = useMemo(() => sections.filter((s) => {
    if (fnFilter === 'all') return true;
    if (fnFilter === 'menus') return s.at === 'qat' || s.at === 'file';
    if (fnFilter === 'status') return s.at === 'status' || s.at === 'context';
    if (fnFilter === 'command') return s.at === 'command';
    return s.at === 'ribbon' && `tab:${s.tab}` === fnFilter;
  }), [sections, fnFilter]);

  // On close, hand focus back to where it was, or else to the command line so keyboard users stay in the
  // drawing (as the Academy panel does), unless something else took it. Read during the first render: by the
  // time effects run, the search field already has focus.
  const [focusBefore] = useState<HTMLElement | null>(() =>
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null);
  useEffect(() => () => {
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body && document.activeElement !== null) return;
      const target = focusBefore?.isConnected ? focusBefore : document.querySelector<HTMLInputElement>('[data-testid="cli-input"]');
      target?.focus({ preventScroll: true });
    });
  }, [focusBefore]);
  // Open fast: draw the first Ribbon sections at once and the remaining ~300 functions one frame later.
  const [fullList, setFullList] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setFullList(true));
    return () => cancelAnimationFrame(id);
  }, []);
  const listedSections = fullList ? visibleSections : visibleSections.slice(0, 3);

  // The function shown in the answer card: the user's pick, else the top search answer, else the first in the list.
  const fallback = isSearching
    ? fnSearch.top?.fn
    : visibleSections[0]?.items[0]?.fn;
  const pickedFn = picked ? fnById.get(picked.id) ?? previewHits.find((h) => h.fn.id === picked.id)?.fn : undefined;
  const cardFnBase = pickedFn ?? fallback;
  const cardPlace = pickedFn ? picked?.place : (!isSearching ? visibleSections[0]?.items[0]?.place : undefined);
  const cardFn = cardFnBase && cardPlace && cardFnBase.places.includes(cardPlace)
    ? { ...cardFnBase, places: [cardPlace, ...cardFnBase.places.filter((p) => p !== cardPlace)] }
    : cardFnBase;
  const cardIsPreviewOnly = Boolean(cardFn && !fnById.has(cardFn.id));
  const cardCtx = cardIsPreviewOnly ? { ...placeCtx, showPreviewFeatures: true } : placeCtx;

  useEffect(() => {
    setPicked(null);
  }, [q]);

  const visibleArticles = useMemo(() => {
    const listed = guideCategory === 'all' || isSearching
      ? results.articles
      : results.articles.filter((a) => a.category === guideCategory);
    if (isSearching || !initialArticleId || listed.some((a) => a.id === initialArticleId)) return listed;
    const direct = HELP_ARTICLES.find((a) => a.id === initialArticleId);
    return direct && (guideCategory === 'all' || direct.category === guideCategory) ? [direct, ...listed] : listed;
  }, [results.articles, guideCategory, isSearching, initialArticleId]);

  const videoCategories = useMemo(() => {
    const present = new Set<HelpArticleCategory>(results.videos.map((v) => v.category));
    return (Object.keys(HELP_CATEGORY_LABELS) as HelpArticleCategory[]).filter((cat) => present.has(cat));
  }, [results.videos]);

  const visibleVideos = useMemo(
    () =>
      videoCategory === 'all' || isSearching
        ? results.videos
        : results.videos.filter((v) => v.category === videoCategory),
    [results.videos, videoCategory, isSearching],
  );

  const commandCategories = useMemo(() => {
    const set = new Set<string>();
    for (const c of COMMAND_CATALOG) {
      if (isCommandVisibleInUi(c.name, showPreviewFeatures)) set.add(c.category);
    }
    return Array.from(set).sort();
  }, [showPreviewFeatures]);

  const visibleCommands = useMemo(
    () =>
      cmdCategory === 'all' || isSearching
        ? results.commands
        : results.commands.filter((c) => c.category === cmdCategory),
    [results.commands, cmdCategory, isSearching],
  );

  const launchCmd = (cmdName: string) => {
    if (!onRunCommand) return;
    onClose();
    onRunCommand(cmdName);
  };

  const handleExternalLinkClick = (e: React.MouseEvent<HTMLAnchorElement>, url: string) => {
    trackActivity('guide');
    if (getTauriInvoke()) {
      e.preventDefault();
      void openExternalHelpUrl(url);
    }
  };

  /** Pick a function: the answer card shows it; from a guide or film it switches to the function list. */
  const pickFunction = (fn: HelpFunction, place?: HelpPlace) => {
    setPicked({ id: fn.id, place });
  };
  const pickCommand = (cmd: string, place?: HelpPlace) => {
    const fn = fnById.get(cmd.toUpperCase());
    if (!fn) return;
    setActiveTab('functions');
    setPicked({ id: fn.id, place });
    requestAnimationFrame(() => showBtnRef.current?.focus());
  };

  /** »Show on the Ribbon«: close Help, switch tab, open the slide-out or File menu, scroll and light the button. */
  const showOnRibbon = (fn: HelpFunction, place: HelpPlace) => {
    onClose();
    void requestRibbonReveal({
      cmd: place.cmd,
      place: place.at === 'context' ? 'ribbon' : place.at,
      tab: place.tab,
      slideout: narrow && place.narrowSlideId ? place.narrowSlideId : place.slideId,
    });
  };

  const onRowKey = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (moveHelpRowFocus(e.currentTarget, e.key)) {
      e.preventDefault();
      return;
    }
    if (e.key === 'Enter') {
      // Enter shows the answer and moves to »Show on the Ribbon«; it never starts a tool.
      e.preventDefault();
      e.currentTarget.click();
      requestAnimationFrame(() => (showBtnRef.current ?? asideRef.current)?.focus());
    }
  };

  const rowFor = (fn: HelpFunction, place?: HelpPlace, key?: React.Key) => (
    <HelpFunctionRow
      key={key ?? fn.id}
      fn={fn}
      place={place ?? fn.places[0]}
      ctx={!fnById.has(fn.id) ? { ...placeCtx, showPreviewFeatures: true } : placeCtx}
      selected={cardFn?.id === fn.id && (!place || !cardFn.places[0] || cardFn.places[0] === place)}
      onSelect={pickFunction}
      onKeyNav={onRowKey}
    />
  );

  /** Buttons for the commands a guide or film names: the button, its name and place; a click shows its card. */
  const relatedButtons = (cmds: readonly string[]) => {
    const fns = cmds.map((c) => fnById.get(c.toUpperCase())).filter((f): f is HelpFunction => Boolean(f));
    if (fns.length === 0) return null;
    return (
      <div className="help-rel-cmds help-rel-buttons">
        <span>{__tr("Buttons in this guide:")}</span>
        {fns.map((fn) => (
          <button key={fn.id} type="button" className="help-rel-button" data-cmd={fn.id} onClick={() => pickCommand(fn.id)}
            title={fn.places[0] ? placeSteps(fn.places[0], placeCtx, fn.name).join(' › ') : fn.id}>
            <HelpButtonFace place={fn.places[0]} fn={fn} lang={helpLang} />
            <span className="help-rel-button-text">
              <span className="help-rel-button-name">{fn.name}</span>
              {fn.places[0] && <HelpPlacePath steps={placeSteps(fn.places[0], placeCtx, fn.name)} className="help-fn-path" />}
            </span>
          </button>
        ))}
      </div>
    );
  };

  const renderArticle = (art: (typeof visibleArticles)[number]) => {
    const isOpen = expandedId === art.id;
    const artVideos = getVideosForHelpArticle(art.id, showPreviewFeatures, helpLang);
    return (
      <article key={art.id} className={`help-article-card ${isOpen ? 'open' : ''}`}>
        <button
          type="button"
          className="help-article-head"
          onClick={() => {
            const nextOpen = isOpen ? null : art.id;
            if (nextOpen) recordUsageHelpArticle(nextOpen);
            setExpandedId(nextOpen);
          }}
          aria-expanded={isOpen}
        >
          <div className="help-article-head-main">
            <span className="help-cat-badge">{art.categoryLabel}</span>
            <strong>{art.title}</strong>
          </div>
          <span className="help-article-chev">{isOpen ? '▾' : '▸'}</span>
        </button>
        <p className="help-article-summary">{art.summary}</p>
        {artVideos.length > 0 && (
          <div className="help-article-videos" role="group" aria-label={__tr("YouTube tutorials")}>
            {artVideos.map(videoLink)}
          </div>
        )}
        {isOpen && (
          <div className="help-article-details">
            <ol className="help-steps">
              {art.steps.map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ol>
            {art.tips && art.tips.length > 0 && (
              <div className="help-tip-box">
                {art.tips.map((tip, i) => (
                  <div key={i}><strong>{__tr("Tip:")}</strong> {tip}</div>
                ))}
              </div>
            )}
            {art.relatedCommands && art.relatedCommands.length > 0 && relatedButtons(art.relatedCommands)}
          </div>
        )}
      </article>
    );
  };

  const tabButton = (id: HelpTabId, label: React.ReactNode, count: number) => (
    <button
      type="button"
      role="tab"
      aria-selected={activeTab === id}
      data-help-tab={id}
      className={activeTab === id ? 'active' : ''}
      onClick={() => setActiveTab(id)}
    >
      {label}{count})
    </button>
  );

  const fnCount = isSearching
    ? (fnSearch.best ? 1 : 0) + fnSearch.alternatives.length + fnSearch.more.length + previewHits.length
    : functions.length;
  const liveText = isSearching
    ? fnSearch.best
      ? trFmt('Best answer: {name}. {where}', {
        name: withoutEndStop(fnSearch.best.fn.name),
        where: fnSearch.best.fn.places[0] ? placeSteps(fnSearch.best.fn.places[0], placeCtx, fnSearch.best.fn.name).join(' › ') : '',
      }, helpLang)
      : previewHits[0]
        ? trFmt('Only with Preview features: {name}. {where}', {
          name: withoutEndStop(previewHits[0].fn.name),
          where: previewHits[0].fn.places[0] ? placeSteps(previewHits[0].fn.places[0], { ...placeCtx, showPreviewFeatures: true }, previewHits[0].fn.name).join(' › ') : '',
        }, helpLang)
        : __tr("No function matched.")
    : '';
  const filters: Array<[HelpFnFilter, string]> = [
    ['all', __tr("All")],
    ...getVisibleRibbonTabs(showPreviewFeatures)
      .filter((t) => sections.some((s) => s.at === 'ribbon' && s.tab === t))
      .map((t): [HelpFnFilter, string] => [`tab:${t}`, getRibbonTabLabel(t, helpLang)]),
    ['menus', __tr("File menu & Quick Access")],
    ['status', __tr("Status bar & right-click")],
    ['command', __tr("Only as a command")],
  ];

  return (
    <>
      <div className="modal-header">
        <h3 id="help-modal-title">{__tr("Desk2D Help: every function, its button and where it sits")}</h3>
        <button type="button" onClick={onClose} aria-label={__tr("Close Help")} title={__tr("Close (Esc)")}>✕</button>
      </div>

      {/* Live Search Bar & Quick Topic Chips */}
      <div className="help-search-bar">
        <div className="help-search-input-wrap">
          <input
            type="text"
            className="help-search"
            placeholder={__tr("What do you want to do? E.g. round corners, save as dwg, dimension, layer…")}
            aria-label={__tr("Search Help")}
            aria-describedby="help-search-hint"
            value={q}
            onChange={(e) => {
              const next = e.target.value;
              if (next.trim().length > 0 && q.trim().length === 0) setActiveTab('functions');
              setQ(next);
            }}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowDown' && e.key !== 'Enter') return;
              // ↓ or Enter moves to the best answer. Enter never starts a tool.
              const first = (e.currentTarget.closest('.modal-card')?.querySelector<HTMLElement>('.help-fn-main .help-fn-row')) ?? null;
              if (!first) return;
              e.preventDefault();
              setActiveTab('functions');
              first.focus();
            }}
          />
          {q && (
            <button
              type="button"
              className="help-search-clear"
              onClick={() => {
                setQ('');
                setActiveTab('functions');
              }}
              title={__tr("Clear search")}
              aria-label={__tr("Clear search")}
            >
              ✕
            </button>
          )}
        </div>
        <div id="help-search-hint" className="help-sr-only">
          {__tr("Press the down arrow to go to the answers. Enter shows where the button is; it does not start the tool.")}
        </div>
        <div className="help-quick-chips">
          <span className="help-chip-label">{__tr("Quick topics:")}</span>
          {quickTopics.map((topic) => (
            <button
              key={topic.query}
              type="button"
              className={`help-chip ${q.toLowerCase() === topic.query.toLowerCase() ? 'active' : ''}`}
              onClick={() => {
                setQ(topic.query);
                setActiveTab('functions');
              }}
            >
              {topic.label}
            </button>
          ))}
        </div>
      </div>
      <div className="help-sr-only" aria-live="polite" data-testid="help-live">{liveText}</div>

      {/* Section Tabs with Live Match Counts */}
      <div className="modal-tabs help-tabs" role="tablist">
        {tabButton('functions', __tr("Buttons & functions ("), fnCount)}
        {tabButton('guides', __tr("Guides ("), results.articles.length)}
        {tabButton('videos', <><HelpPlayIcon /> {__tr("Videos (")}</>, results.videos.length)}
        {tabButton('commands', __tr("Commands ("), results.commands.length)}
        {tabButton('shortcuts', __tr("Shortcuts & Mouse ("), results.shortcuts.length)}
      </div>

      <div className="modal-body help-body">
        {/* BUTTONS & FUNCTIONS: ordered as the Ribbon, each with its button and place; the answer card on the right */}
        {activeTab === 'functions' && (
          <div className="help-fn-layout" data-testid="help-functions">
            <div className="help-fn-main">
              {!isSearching && (
                <div className="help-filter-row" role="group" aria-label={__tr("Show functions from")}>
                  {filters.map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      className={`help-filter-pill ${fnFilter === key ? 'active' : ''}`}
                      aria-pressed={fnFilter === key}
                      onClick={() => {
                        setFnFilter(key);
                        setPicked(null);
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
              {!isSearching && listedSections.map((sec) => (
                <section key={sec.key} className="help-fn-section" aria-label={sec.title}>
                  <h4 className="help-fn-section-title">{sec.title}</h4>
                  <div className="help-fn-list">
                    {sec.items.map((it, i) => rowFor(it.fn, it.place, `${it.fn.id}:${i}`))}
                  </div>
                </section>
              ))}
              {isSearching && (
                <>
                  {fnSearch.previewPromoted && previewHits.length > 0 && (
                    <section className="help-fn-section help-fn-best" aria-label={__tr("Only with Preview features (off now)")}>
                      <h4 className="help-section-heading">{__tr("Only with Preview features (off now)")}</h4>
                      <p className="help-card-note">{__tr("These tools are Preview features. Turn on Preview features in Settings to get their buttons.")}</p>
                      <div className="help-fn-list single">{previewHits.map((h) => rowFor(h.fn))}</div>
                    </section>
                  )}
                  {fnSearch.best ? (
                    <section className="help-fn-section help-fn-best" aria-label={__tr("Best answer")}>
                      <h4 className="help-section-heading">{__tr("Best answer")}</h4>
                      <div className="help-fn-list single">{rowFor(fnSearch.best.fn)}</div>
                    </section>
                  ) : previewHits.length === 0 && results.articles.length === 0 && (
                    <div className="help-empty">
                      <p>{trFmt('No function matched "{q}".', { q }, helpLang)}</p>
                      <p>{__tr("Try another word, e.g. what you want to do: round corners, measure distance, print.")}</p>
                    </div>
                  )}
                  {fnSearch.alternatives.length > 0 && (
                    <section className="help-fn-section" aria-label={__tr("Or did you mean")}>
                      <h4 className="help-section-heading">{__tr("Or did you mean")}</h4>
                      <div className="help-fn-list single">{fnSearch.alternatives.map((h) => rowFor(h.fn))}</div>
                    </section>
                  )}
                  {!fnSearch.previewPromoted && previewHits.length > 0 && (
                    <section className="help-fn-section" aria-label={__tr("Only with Preview features (off now)")}>
                      <h4 className="help-section-heading">{__tr("Only with Preview features (off now)")}</h4>
                      <p className="help-card-note">{__tr("These tools are Preview features. Turn on Preview features in Settings to get their buttons.")}</p>
                      <div className="help-fn-list single">{previewHits.map((h) => rowFor(h.fn))}</div>
                    </section>
                  )}
                  {fnSearch.more.length > 0 && (
                    <details className="help-fold">
                      <summary>{trFmt('More functions that match ({n})', { n: fnSearch.more.length }, helpLang)}</summary>
                      <div className="help-fn-list">{fnSearch.more.slice(0, 40).map((h) => rowFor(h.fn))}</div>
                    </details>
                  )}
                  {results.articles.length > 0 && (
                    <details
                      className="help-fold"
                      open={
                        !fnSearch.best ||
                        results.articles.length <= 3 ||
                        results.articles[0]?.title.toLowerCase().includes(q.trim().toLowerCase())
                          ? true
                          : undefined
                      }
                    >
                      <summary>{trFmt('Guides ({n})', { n: results.articles.length }, helpLang)}</summary>
                      <div className="help-article-list">{results.articles.map(renderArticle)}</div>
                    </details>
                  )}
                  {results.videos.length > 0 && (
                    <details className="help-fold">
                      <summary>{trFmt('Videos ({n})', { n: results.videos.length }, helpLang)}</summary>
                      <div className="help-article-videos help-fold-videos">
                        {results.videos.slice(0, 8).map(videoLink)}
                      </div>
                    </details>
                  )}
                  {results.shortcuts.length > 0 && (
                    <details className="help-fold">
                      <summary>{trFmt('Shortcuts ({n})', { n: results.shortcuts.length }, helpLang)}</summary>
                      <table className="help-table">
                        <tbody>
                          {results.shortcuts.slice(0, 8).map((sc) => (
                            <tr key={sc.keys}>
                              <td><kbd className="help-kbd">{sc.keys}</kbd></td>
                              <td>{sc.action}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </details>
                  )}
                </>
              )}
            </div>
            <aside className="help-fn-aside" ref={asideRef} tabIndex={-1} aria-label={__tr("Where the button is")}>
              {cardFn && (
                <HelpFunctionCard
                  fn={cardFn}
                  ctx={cardCtx}
                  badge={isSearching && !picked && fnSearch.best?.fn.id === cardFn.id ? __tr("Best answer") : undefined}
                  video={videoLink(videoFor(cardFn.id))}
                  canRun={Boolean(onRunCommand) && !cardIsPreviewOnly}
                  previewOff={cardIsPreviewOnly}
                  onEnablePreview={onEnablePreview}
                  onShow={showOnRibbon}
                  onRun={(fn) => fn.command && launchCmd(fn.command.name)}
                  showRef={showBtnRef}
                />
              )}
            </aside>
          </div>
        )}

        {/* GUIDES & WORKFLOWS */}
        {activeTab === 'guides' && (
          <section className="help-section">
            {!isSearching && (
              <div className="help-filter-row">
                <button
                  type="button"
                  className={`help-filter-pill ${guideCategory === 'all' ? 'active' : ''}`}
                  onClick={() => setGuideCategory('all')}
                >
                  {__tr("All Topics")}
                </button>
                {(Object.keys(HELP_CATEGORY_LABELS) as HelpArticleCategory[]).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={`help-filter-pill ${guideCategory === cat ? 'active' : ''}`}
                    onClick={() => setGuideCategory(cat)}
                  >
                    {categoryLabels[cat]}
                  </button>
                ))}
              </div>
            )}
            {visibleArticles.length === 0 && (
              <div className="help-empty"><p>{__tr("No help guides, commands, or shortcuts matched")} <strong>“{q}”</strong>.</p></div>
            )}
            <div className="help-article-list">{visibleArticles.map(renderArticle)}</div>
          </section>
        )}

        {/* YOUTUBE VIDEO TUTORIALS */}
        {activeTab === 'videos' && (
          <section className="help-section">
            <div className="help-video-banner">
              <span>
                {__tr("Short walkthroughs with multi-language audio &amp; subtitles. Links open YouTube in your browser.")}
              </span>
              <a
                href={HELP_VIDEO_CHANNEL_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="help-video-channel-link"
                onClick={(e) => handleExternalLinkClick(e, HELP_VIDEO_CHANNEL_URL)}
              >
                <HelpPlayIcon /> {__tr("Open YouTube Channel ↗")}
              </a>
            </div>
            {!isSearching && videoCategories.length > 1 && (
              <div className="help-filter-row">
                <button
                  type="button"
                  className={`help-filter-pill ${videoCategory === 'all' ? 'active' : ''}`}
                  onClick={() => setVideoCategory('all')}
                >
                  {__tr("All Videos (")}{results.videos.length})
                </button>
                {videoCategories.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={`help-filter-pill ${videoCategory === cat ? 'active' : ''}`}
                    onClick={() => setVideoCategory(cat)}
                  >
                    {categoryLabels[cat]}
                  </button>
                ))}
              </div>
            )}
            <div className="help-video-grid">
              {visibleVideos.map((vid) => (
                <article key={vid.slug} className={`help-video-card ${vid.featured ? 'featured' : ''}`}>
                  <div className="help-video-card-top">
                    <span className="help-cat-badge">{vid.categoryLabel}</span>
                    {vid.featured && <span className="help-video-start-badge">{__tr("Start here")}</span>}
                    <span className="help-video-duration">{vid.duration}</span>
                  </div>
                  <strong className="help-video-title">{vid.title}</strong>
                  <p className="help-video-summary">{vid.summary}</p>
                  {videoPath(vid)}
                  <div className="help-video-meta-row">
                    <span className="help-video-lang">{vid.langNote}</span>
                  </div>
                  <div className="help-video-card-foot">
                    <div className="help-rel-cmds">
                      {vid.relatedCommands.map((cmd) => (
                        <button
                          key={cmd}
                          type="button"
                          className="help-cmd-chip"
                          onClick={() => pickCommand(cmd, vid.academyButton ? undefined : helpVideoPath(vid, placeCtx, fnById)?.place)}
                          title={__tr("Show where the button is")}
                        >
                          {fnById.get(cmd)?.name ?? cmd}
                        </button>
                      ))}
                    </div>
                    <a
                      href={vid.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="help-video-watch-btn"
                      onClick={(e) => handleExternalLinkClick(e, vid.url)}
                      aria-label={trFmt('Watch {title} on YouTube ({duration}, opens in browser)', { title: vid.title, duration: vid.duration }, helpLang)}
                    >
                      <HelpPlayIcon /> {__tr("Watch on YouTube ↗")}
                    </a>
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}

        {/* COMMANDS & ALIASES */}
        {activeTab === 'commands' && (
          <section className="help-section">
            {!isSearching && (
              <div className="help-filter-row">
                <button
                  type="button"
                  className={`help-filter-pill ${cmdCategory === 'all' ? 'active' : ''}`}
                  onClick={() => setCmdCategory('all')}
                >
                  {__tr("All (")}{results.commands.length})
                </button>
                {commandCategories.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={`help-filter-pill ${cmdCategory === cat ? 'active' : ''}`}
                    onClick={() => setCmdCategory(cat)}
                  >
                    {__tr(COMMAND_CATEGORY_LABELS[cat] ?? cat)}
                  </button>
                ))}
              </div>
            )}
            <div className="help-table-wrap">
              <table className="help-table">
                <thead>
                  <tr>
                    <th>{__tr("Command")}</th>
                    <th>{__tr("Aliases")}</th>
                    <th>{__tr("Where:")}</th>
                    <th>{__tr("Description")}</th>
                    {onRunCommand && <th style={{ width: 58 }}>{__tr("Run")}</th>}
                  </tr>
                </thead>
                <tbody>
                  {visibleCommands.map((c) => {
                    const fn = fnById.get(c.name);
                    const where = fn?.places[0];
                    return (
                      <tr key={c.name}>
                        <td><code>{c.name}</code></td>
                        <td><code>{c.aliases.join(', ')}</code></td>
                        <td>
                          {where ? (
                            <button type="button" className="help-where-link" onClick={() => pickCommand(c.name)}>
                              <HelpPlacePath steps={placeSteps(where, placeCtx, fn.name)} />
                            </button>
                          ) : <span className="help-fn-path">{__tr("Only as a command")}</span>}
                        </td>
                        <td>{c.description}</td>
                        {onRunCommand && (
                          <td>
                            <button
                              type="button"
                              className="mini-btn"
                              onClick={() => launchCmd(c.name)}
                              title={`Run ${c.name}`}
                            >
                              {__tr("Run")}
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* KEYBOARD & MOUSE SHORTCUTS */}
        {activeTab === 'shortcuts' && (
          <section className="help-section">
            <div className="help-table-wrap">
              <table className="help-table">
                <thead>
                  <tr>
                    <th>{__tr("Shortcut / Input")}</th>
                    <th>{__tr("Action")}</th>
                    <th>{__tr("Context")}</th>
                  </tr>
                </thead>
                <tbody>
                  {results.shortcuts.map((sc) => (
                    <tr key={sc.keys}>
                      <td><kbd className="help-kbd">{sc.keys}</kbd></td>
                      <td>{sc.action}</td>
                      <td>{sc.context}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>

      <div className="modal-footer help-footer">
        <span className="help-version-meta">
          {__tr("Desk2D v")}{HELP_APP_VERSION} {__tr("· Strictly 2D CAD · Press F1 anytime")}
        </span>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <a
            href={HELP_VIDEO_CHANNEL_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-secondary help-footer-link"
            onClick={(e) => handleExternalLinkClick(e, HELP_VIDEO_CHANNEL_URL)}
            title={__tr("Open Desk2D learning videos on YouTube")}
          >
            <HelpPlayIcon /> {__tr("YouTube Tutorials ↗")}
          </a>
          {onOpenFeedback && (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => onOpenFeedback('bug')}
            >
              {__tr("⚑ Report Bug / Feature")}
            </button>
          )}
          <button type="button" className="btn-primary" onClick={onClose}>{__tr("Close")}</button>
        </div>
      </div>
    </>
  );
};

const TableModal: React.FC<{
  defaultPos: Point2D;
  defaultHeight: number;
  doc: CadDocument;
  uiLang: AppLanguage;
  onClose: () => void;
  onCreate: (table: Omit<TableEntity, 'id' | 'type' | 'layer' | 'color' | 'linetype' | 'lineweight' | 'ltscale'>) => void;
}> = ({ defaultPos, defaultHeight, doc, uiLang, onClose, onCreate }) => {
  const { tr: __tr } = useUiI18n();
  // Start from an empty parts list (header + numbered rows) instead of sample data that must be overwritten.
  const draft = useDialogDraft<{ title: string; rows: number; cols: number; th: number; explicitHeight?: boolean; cells: string[][] }>('TABLE');
  const [title, setTitle] = useState(draft.title ?? '');
  const [placeBlock, setPlaceBlock] = useState('');
  const [rows, setRows] = usePanelState(draft.rows ?? 4);
  const [cols, setCols] = usePanelState(draft.cols ?? 3);
  const px = Number(defaultPos.x.toFixed(3));
  const py = Number(defaultPos.y.toFixed(3));
  const initTh = defaultHeight > 0 ? Number((defaultHeight * 0.8).toFixed(4)) : Number((defaultTextHeightForUnits(doc.settings.units) * 0.8).toFixed(4));
  const [explicitHeight, setExplicitHeight] = usePanelState(draft.explicitHeight ?? false);
  const [th, setTh] = usePanelState(explicitHeight ? draft.th ?? initTh : initTh);
  // tekstfejl-samlekort-2 item 12: the default headers in the UI language (Danish keeps POS., BESKRIVELSE, ANTAL).
  const defaultHeaders = ['ITEM', 'DESCRIPTION', 'QTY'].map((h) => trUi(h, uiLang, 'tableHeader'));
  const prevDefaultHeadersRef = useRef<string[] | null>(draft.cells ? null : defaultHeaders);
  const [cells, setCells] = usePanelState<string[][]>(draft.cells ?? [
    defaultHeaders,
    ['1', '', ''],
    ['2', '', ''],
    ['3', '', ''],
  ]);
  useEffect(() => {
    const prevHeaders = prevDefaultHeadersRef.current;
    if (!prevHeaders) return;
    if (defaultHeaders.every((h, idx) => h === prevHeaders[idx])) return;
    prevDefaultHeadersRef.current = defaultHeaders;
    setCells((prev) => {
      if (!prev[0] || prev[0].length !== prevHeaders.length || !prev[0].every((v, idx) => v === prevHeaders[idx])) {
        return prev;
      }
      return [defaultHeaders, ...prev.slice(1)];
    });
  }, [uiLang]);
  const csvInput = useRef<HTMLInputElement>(null);

  const resizeCells = (r: number, c: number) => {
    const nr = Math.max(1, Math.min(20, r));
    const nc = Math.max(1, Math.min(10, c));
    setRows(nr);
    setCols(nc);
    setCells((prev) =>
      Array.from({ length: nr }, (_, ri) =>
        Array.from({ length: nc }, (_, ci) => prev[ri]?.[ci] ?? ''),
      ),
    );
  };

  return (
    <>
      <div className="modal-header">
        <h3>{__tr("Insert CAD Table (TABLE)")}</h3>
        <button type="button" onClick={onClose} aria-label={__tr("Close dialog")} title={__tr("Close (Esc)")}>✕</button>
      </div>
      <div className="modal-body grid-2">
        <label className="span-2">{__tr("Title (optional)")}<input type="text" placeholder={__tr("e.g. PARTS LIST")} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <label>{__tr("Rows")}<NumberInput min={1} max={20} value={rows} onChange={(e) => resizeCells(Number(e.target.value), cols)} /></label>
        <label>{__tr("Columns")}<NumberInput min={1} max={10} value={cols} onChange={(e) => resizeCells(rows, Number(e.target.value))} /></label>
        <div className="span-2 mini-row" style={{ alignItems: 'end' }}>
          <label>{__tr("Text Height")}<NumberInput min={0.001} step="any" style={{ width: 90 }} value={th} onChange={(e) => { setExplicitHeight(true); setTh(Number(e.target.value)); }} /></label>
          <button type="button" className="mini-btn" onClick={() => csvInput.current?.click()}>{__tr("Import CSV into this table")}</button>
          <input ref={csvInput} type="file" accept=".csv,.txt" hidden onChange={async (e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (!file) return;
            const parsed = parseCsvToTableData(await file.text());
            if (parsed.rows > 0 && parsed.cols > 0) {
              setRows(parsed.rows);
              setCols(parsed.cols);
              setCells(parsed.cells);
            }
          }} />
        </div>
        <p className="prop-hint span-2">{__tr("For a total, enter")} <code>=SUM(C2:C4)</code> {__tr("in a cell.")}</p>
        <div className="span-2" style={{ overflowX: 'auto' }}>
          <table className="help-table">
            <tbody>
              {cells.map((row, ri) => (
                <tr key={ri}>
                  {row.map((val, ci) => (
                    <td key={ci} style={{ padding: 2 }}>
                      <input
                        type="text"
                        aria-label={trFmt('Row {r}, Column {c}', { r: ri + 1, c: ci + 1 }, uiLang)}
                        style={{ width: '100%', padding: '3px 5px', fontSize: 11 }}
                        value={val}
                        onChange={(e) => {
                          const v = e.target.value;
                          setCells((prev) => prev.map((r, rIdx) => (rIdx === ri ? r.map((cell, cIdx) => (cIdx === ci ? v : cell)) : r)));
                        }}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>{__tr("Cancel")}</button>
        {placeBlock && (
          <p className="prop-hint" role="alert" style={{ margin: 0, color: 'var(--red, #ef4444)' }}>
            {placeBlock}
          </p>
        )}
        <button
          type="button"
          className="btn-primary"
          onClick={() => {
            // Placement needs the Model tab and no TRACE overlay: say so here and keep the dialog open.
            const blocked = placementBlockedReason(doc);
            if (blocked) {
              // Keep the values for when the dialog is opened again from the Model tab.
              stashDialogDraft('TABLE', { title, rows, cols, th, cells, explicitHeight });
              setPlaceBlock(blocked);
              return;
            }
            const effTh = Math.max(0.001, th);
            const trimmedTitle = title.trim() || undefined;
            const rawTbl = {
              id: 'tmp',
              type: 'table' as const,
              layer: '0',
              color: 'BYLAYER',
              linetype: 'BYLAYER' as const,
              lineweight: -1,
              ltscale: 1,
              position: { x: px, y: py },
              rows,
              cols,
              colWidths: Array(cols).fill(Number((effTh * 8).toFixed(4))),
              rowHeights: Array(rows).fill(Number((effTh * 2.2).toFixed(4))),
              cells,
              textHeight: effTh,
              title: trimmedTitle,
            };
            const evaluated = evaluateTableFormulas(rawTbl, {
              decimalSeparator: tableDefaultDecimalSeparator(doc.dimStyle?.decimalSeparator, uiLang),
            });
            const layout = computeTableLayout(evaluated.cells, effTh, {
              title: trimmedTitle,
              evaluateText: (raw) => evaluateFieldText(raw, doc),
            });
            stashDialogDraft('TABLE', { title, rows, cols, th, cells, explicitHeight });
            onCreate({
              position: { x: px, y: py },
              rows,
              cols,
              colWidths: layout.colWidths,
              rowHeights: layout.rowHeights,
              cells: evaluated.cells,
              formulas: evaluated.formulas,
              textHeight: effTh,
              ...(!explicitHeight ? { standardHeight: effTh } : {}),
              title: trimmedTitle,
            });
            onClose();
          }}
          title={__tr("Close the dialog and place the table on the canvas (ghost preview + OSNAP)")}
        >
          {__tr("Place on Canvas →")}
        </button>
      </div>
    </>
  );
};

const BlockEditorModal: React.FC<{
  doc: CadDocument;
  selectedIds: Set<string>;
  initialTab?: string;
  onCommitDoc: (patch: (d: CadDocument) => CadDocument, pushUndo?: boolean) => void;
  onLog: (lines: string[]) => void;
  onStartCommandState?: (state: ActiveCommandState) => void;
  activeBeditBlock?: string | null;
  onClose: () => void;
  onUpdate: (oldName: string, nextBlock: BlockDefinition) => void;
  onDelete: (name: string) => void;
  onEnterCanvasBedit: (name: string) => void;
  onOpenSymbolLibrary?: () => void;
  onOpenCreateBlock?: () => void;
  onSelectIds?: (ids: Set<string>) => void;
  onZoomWindow?: (p1: Point2D, p2: Point2D) => void;
  onUxOverlayChange?: (overlay: UxCanvasOverlay | null) => void;
}> = ({
  doc,
  selectedIds,
  initialTab,
  onCommitDoc,
  onLog,
  onStartCommandState,
  activeBeditBlock,
  onClose,
  onUpdate,
  onDelete,
  onEnterCanvasBedit,
  onOpenSymbolLibrary,
  onOpenCreateBlock,
  onSelectIds,
  onZoomWindow,
  onUxOverlayChange,
}) => {
  const { tr, lang } = useUiI18n();
  const names = Object.keys(doc.blocks);
  const namedBlocks = names.filter((n) => !n.startsWith('*'));
  const hasAnon = names.length !== namedBlocks.length;
  const selectedInsertBlock = doc.entities.find((e) => selectedIds.has(e.id) && e.type === 'insert');
  const initialBlock =
    selectedInsertBlock && selectedInsertBlock.type === 'insert' ? selectedInsertBlock.blockName : namedBlocks[0] ?? names[0] ?? '';
  const [tab, setTab] = useState<'block' | 'dynamic' | 'anon'>(
    initialTab === 'dynamic' ? 'dynamic' : initialTab === 'anon' && hasAnon ? 'anon' : 'block',
  );
  const [selected, setSelected] = useState(initialBlock);
  const blk = doc.blocks[selected];
  const [newName, setNewName] = useState(blk?.name ?? '');
  const [desc, setDesc] = useState(blk?.description ?? '');
  const [bx, setBx] = useState(blk?.basePoint.x ?? 0);
  const [by, setBy] = useState(blk?.basePoint.y ?? 0);

  const pick = (n: string) => {
    setSelected(n);
    const b = doc.blocks[n];
    if (b) {
      setNewName(b.name);
      setDesc(b.description ?? '');
      setBx(b.basePoint.x);
      setBy(b.basePoint.y);
    }
  };

  const insertEntities = doc.entities.filter((e) => e.type === 'insert' && e.blockName === selected);
  const insertCount = insertEntities.length;
  useEffect(() => {
    if (!onUxOverlayChange) return;
    if (insertEntities.length > 0) {
      onUxOverlayChange({ highlightIds: new Set(insertEntities.map((e) => e.id)) });
    } else {
      onUxOverlayChange(null);
    }
    return () => onUxOverlayChange(null);
  }, [selected, insertCount, onUxOverlayChange]);
  // The new name is kept as typed. Only another block with the same name in any letter case is a collision, so a
  // change of letter case only (MANOMETR → Manometr) is allowed.
  const normalizedNewName = newName.trim();
  const renameCollision =
    normalizedNewName.length > 0 && normalizedNewName !== selected &&
    Object.keys(doc.blocks).some((n) => n !== selected && sameTableName(n, normalizedNewName));
  const renameInvalid = normalizedNewName.length > 0 && normalizedNewName !== selected && !isValidTableName(normalizedNewName);
  const propsChanged =
    Boolean(blk) &&
    (normalizedNewName !== selected || desc !== (blk?.description ?? '') || bx !== blk?.basePoint.x || by !== blk?.basePoint.y);

  const blockPicker = (
    <label className="span-2">
      {tr("Block")}
      <select value={selected} onChange={(e) => pick(e.target.value)} data-testid="bedit-block-select">
        {names.map((n) => (
          <option key={n} value={n}>{n} ({describeBlockContents(doc.blocks[n], lang)})</option>
        ))}
      </select>
    </label>
  );

  return (
    <>
      <div className="modal-header">
        <h3>{tab === 'anon' ? 'Name Blocks (RENAMEANONBLOCKS)' : lang === 'da' ? 'Blokeditor (BEDIT)' : 'Block Editor (BEDIT)'}</h3>
        <button type="button" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
      </div>
      {names.length > 0 && (
        <div role="tablist" aria-label={tr("Block Editor sections")} style={{ display: 'flex', gap: 6, padding: '0 16px', flexWrap: 'wrap' }}>
          {(
            [
              ['block', tr('Block')],
              ['dynamic', `${lang === 'da' ? 'Dynamiske greb' : 'Dynamic Grips'}${blk?.dynamicParams?.length ? ` (${blk.dynamicParams.length})` : ''}`],
              ...(hasAnon ? [['anon', `${lang === 'da' ? 'Unavngivne blokke' : 'Unnamed Blocks'} (${names.length - namedBlocks.length})`]] : []),
            ] as Array<[string, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              data-testid={`bedit-tab-${id}`}
              className={`mini-btn ${tab === id ? 'accent' : ''}`}
              onClick={() => setTab(id as 'block' | 'dynamic' | 'anon')}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="modal-body grid-2">
        {names.length === 0 ? (
          <p className="span-2 prop-hint">{tr("No blocks defined in this drawing yet.")}</p>
        ) : tab === 'dynamic' ? (
          <>
            {blockPicker}
            <div className="span-2">
              <DynamicGripsSection
                doc={doc}
                blockName={selected}
                selectedIds={selectedIds}
                onCommitDoc={onCommitDoc}
                onLog={onLog}
                onStartCommandState={onStartCommandState}
                onClose={onClose}
              />
            </div>
          </>
        ) : tab === 'anon' ? (
          <div className="span-2">
            <AnonBlocksSection doc={doc} onCommitDoc={onCommitDoc} onLog={onLog} onClose={onClose} />
          </div>
        ) : (
          <>
            {blockPicker}
            <p className="span-2 prop-hint" style={{ margin: 0, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span>
                <strong>{tr("Edit Geometry in Canvas")}</strong>{' '}
                {lang === 'da'
                  ? 'viser kun denne blok. Gem blok (BSAVE) opdaterer blokken og alle dens kopier.'
                  : lang === 'en'
                    ? 'shows only this block. Save Block (BSAVE) updates the block and all its copies.'
                    : <>{tr("shows only this block so you can draw, move or erase its lines; Save Block (BSAVE) updates all")} <strong>{insertCount}</strong> {insertCount === 1 ? 'copy' : 'copies'}.</>}
              </span>
              {insertCount > 0 && onSelectIds && (
                <button
                  type="button"
                  className="mini-btn"
                  data-testid="bedit-locate-inserts"
                  onClick={() => {
                    const ids = insertEntities.map((e) => e.id);
                    onSelectIds(new Set(ids));
                    onUxOverlayChange?.({ highlightIds: new Set(ids) });
                  }}
                >
                  {lang === 'da'
                    ? `Vælg ${insertCount} ${insertCount === 1 ? 'blokreference' : 'blokreferencer'}`
                    : <>{tr("⌖ Select").replace(/^⌖\s*/, '')} {insertCount} {tr("insert")}{insertCount === 1 ? '' : 's'}</>}
                </button>
              )}
            </p>
            <label className="span-2">{tr("Rename Block")}<input type="text" value={newName} onChange={(e) => setNewName(e.target.value)} /></label>
            {renameCollision && (
              <p className="span-2 prop-hint" style={{ color: 'var(--red)' }}>
                {tr("A block named \"")}{normalizedNewName}{tr("\" already exists. Choose a unique name to avoid overwriting it.")}
              </p>
            )}
            {renameInvalid && (
              <p className="span-2 prop-hint" role="alert" style={{ color: 'var(--red)' }}>
                {tr("A name cannot start with * or contain < > / \\ \" : ; ? * | , = or `.")}
              </p>
            )}
            <label className="span-2">{tr("Description")}<input type="text" value={desc} onChange={(e) => setDesc(e.target.value)} /></label>
            <label>{tr("Base Point X")}<NumberInput value={bx} onChange={(e) => setBx(Number(e.target.value))} /></label>
            <label>{tr("Base Point Y")}<NumberInput value={by} onChange={(e) => setBy(Number(e.target.value))} /></label>
          </>
        )}
      </div>
      <div className="modal-footer">
        {blk && tab === 'block' && (
          <button
            type="button"
            className="btn-secondary"
            style={{ marginRight: 'auto', color: 'var(--red)' }}
            disabled={Boolean(activeBeditBlock)}
            title={activeBeditBlock ? 'Close active Block Editor session before deleting blocks' : undefined}
            onClick={() => {
              onDelete(selected);
              onClose();
            }}
          >
            {tr("Delete Block")}
          </button>
        )}
        <button type="button" className="btn-secondary" onClick={onClose}>{tr("Cancel")}</button>
        {names.length === 0 && onOpenCreateBlock && (
          <button
            type="button"
            className="btn-secondary"
            onClick={() => { onClose(); onOpenCreateBlock(); }}
          >
            {tr("Create Block →")}
          </button>
        )}
        {names.length === 0 && onOpenSymbolLibrary && (
          <button
            type="button"
            data-testid="bedit-browse-symbols-btn"
            className="btn-primary"
            onClick={() => { onClose(); onOpenSymbolLibrary(); }}
          >
            {tr("Browse Symbol Library →")}
          </button>
        )}
        {blk && tab === 'block' && (
          <>
            <button
              type="button"
              className="btn-secondary"
              data-testid="bedit-save-props-btn"
              disabled={!propsChanged || !normalizedNewName || renameCollision || renameInvalid}
              title={tr("Save the new name, description or base point")}
              onClick={() => {
                if (!blk || renameCollision || renameInvalid) return;
                onUpdate(selected, {
                  ...blk,
                  name: normalizedNewName,
                  description: desc,
                  basePoint: { x: bx, y: by },
                });
                onClose();
              }}
            >
              {tr("Save Block Changes")}
            </button>
            <button
              type="button"
              className="btn-primary"
              data-testid="bedit-edit-geometry-btn"
              onClick={() => {
                onEnterCanvasBedit(selected);
                onClose();
              }}
            >
              {tr("Edit Geometry in Canvas →")}
            </button>
          </>
        )}
      </div>
    </>
  );
};

const NamedViewsModal: React.FC<{
  views: NamedView[];
  onClose: () => void;
  onSave: (name: string) => void;
  onRestore: (cam: CameraState) => void;
  onDelete: (id: string) => void;
}> = ({ views, onClose, onSave, onRestore, onDelete }) => {
  const { tr } = useUiI18n();
  const [name, setName] = useState(`View_${views.length + 1}`);
  return (
    <>
      <div className="modal-header">
        <h3>{tr("Named Views Manager (VIEW)")}</h3>
        <button type="button" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
      </div>
      <div className="modal-body">
        <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
          <input type="text" style={{ flex: 1 }} value={name} onChange={(e) => setName(e.target.value)} placeholder={tr("Bookmark name...")} />
          <button
            type="button"
            className="btn-primary"
            disabled={!name.trim()}
            onClick={() => {
              onSave(name.trim());
              setName(`View_${views.length + 2}`);
            }}
          >
            {tr("+ Save Current View")}
          </button>
        </div>
        {views.length === 0 ? (
          <p className="prop-hint">{tr("No saved views yet. Save your current pan/zoom position for 1-click navigation.")}</p>
        ) : (
          <div className="layer-list">
            {views.map((v) => (
              <div key={v.id} className="layer-card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <strong>{v.name}</strong>
                  <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                    {tr("Center (")}{v.camera.x.toFixed(1)}, {v.camera.y.toFixed(1)}{tr(") · Zoom")} {Math.round(v.camera.zoom * 100)}%
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, flexShrink: 0, alignItems: 'center' }}>
                  <button type="button" className="mini-btn accent" style={{ whiteSpace: 'nowrap', flexShrink: 0 }} onClick={() => { onRestore(v.camera); onClose(); }}>{tr("Go To")}</button>
                  <button type="button" className="mini-btn" style={{ flexShrink: 0 }} onClick={() => onDelete(v.id)}>×</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-secondary" onClick={onClose}>{tr("Close")}</button>
      </div>
    </>
  );
};

const CalculatorModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { tr } = useUiI18n();
  const [expr, setExpr] = useState('25.4 * 12');
  const [uVal, setUVal] = useState(100);
  const [fromU, setFromU] = useState<CadUnit>('mm');
  const [toU, setToU] = useState<CadUnit>('in');

  const result = parseNumberExpr(expr);
  const toMm: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
  const converted = (uVal * toMm[fromU]) / toMm[toU];

  return (
    <>
      <div className="modal-header">
        <h3>{tr("CAD QuickCalc & Unit Converter (CAL)")}</h3>
        <button type="button" onClick={onClose} aria-label={tr("Close dialog")} title={tr("Close (Esc)")}>✕</button>
      </div>
      <div className="modal-body grid-2">
        <label className="span-2">
          {tr("Arithmetic Expression (e.g. 1250/4 + 32.5)")}
          <input type="text" value={expr} onChange={(e) => setExpr(e.target.value)} />
        </label>
        <div className="span-2 prop-kv" style={{ background: 'var(--bg-chrome)', padding: '8px 10px', borderRadius: 4 }}>
          <span>{tr("Result")}</span>
          <strong style={{ color: 'var(--green)', fontSize: 14 }}>
            {result !== null ? Number(result.toFixed(6)) : 'Invalid expression'}
          </strong>
        </div>

        <div className="span-2 prop-section-title" style={{ marginTop: 8 }}>{tr("Engineering Unit Converter")}</div>
        <label>{tr("Value")}<NumberInput value={uVal} onChange={(e) => setUVal(Number(e.target.value))} /></label>
        <label>
          {tr("From")}
          <select value={fromU} onChange={(e) => setFromU(e.target.value as CadUnit)}>
            <option value="mm">mm</option><option value="cm">cm</option><option value="m">m</option><option value="in">in</option><option value="ft">ft</option>
          </select>
        </label>
        <label>
          {tr("To")}
          <select value={toU} onChange={(e) => setToU(e.target.value as CadUnit)}>
            <option value="mm">mm</option><option value="cm">cm</option><option value="m">m</option><option value="in">in</option><option value="ft">ft</option>
          </select>
        </label>
        <div className="prop-kv" style={{ alignSelf: 'end', padding: '6px 8px', background: 'var(--bg-chrome)', borderRadius: 4 }}>
          <span>{tr("Converted")}</span>
          <strong style={{ color: 'var(--accent)' }}>{converted.toFixed(4)} {toU}</strong>
        </div>
      </div>
      <div className="modal-footer">
        <button type="button" className="btn-primary" onClick={onClose}>{tr("Close")}</button>
      </div>
    </>
  );
};
