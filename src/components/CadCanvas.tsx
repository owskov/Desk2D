import { isSurfaceFinish } from '@core/surfaceFinish';
import { collectCanvasOverlayObstacles, fitDockedCamera, keepWholeOnShrink } from '../libs/ui/fitAroundPanels';
import { fieldClearOfPanels } from '../libs/ui/fieldClearOfPanels';
import { clampModelZoom, extentsCamera, fitViewToBox } from '@core/viewLimits';
import { filletBannerSlot, type BannerSlot } from '../libs/ui/commandBannerSlot';
import { createPortal, flushSync } from 'react-dom';
import { commandHistoryLine, commandPrompt } from '@core/commandDisplay';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  bumpTestOverlayPaintRevision,
  bumpTestPaintRevision,
  isMutantActive,
  recordTestOverlayCommit,
  registerTestHookProviders,
  TEST_HOOKS_ENABLED,
} from '@core/testHooks';
import { BBox, bboxCenter, bboxFromRect, bboxSize, dist, isBBoxValid, nearestPolylineSegment, Point2D } from '@geom/index';
import {
  applyDynamicGripAction,
  applyEntityGripMove,
  BlockAttributeDef,
  boxSelectionCandidates,
  CadDocument,
  type CadEntity,
  CameraState,
  collectStretchPointsInBoxes,
  computeQuickMeasure,
  documentBBox,
  DwgCompareResult,
  EntityGrip,
  entityDistanceToPoint,
  entityMatchesBox,
  findStretchAffectedIds,
  getDynamicBlockGrips,
  getEntityById,
  getEntityGrips,
  isEntityLocked,
  isEntityVisible,
  isLargeDocumentForIndex,
  LineEntity,
  MAX_CAMERA_ZOOM,
  MIN_CAMERA_ZOOM,
  type CommaReading,
  type CommaRefuseReason,
  pickBestEntity,
  resolveSnap,
  snapApertureWorld,
  SnapResult,
  selectionUnitKey,
  tableCellAtWorldPoint,
  tableCellWorldRect,
  type TableEntity,
  type AppLanguage,
  type TypedCommaMode,
} from '@core/index';
import {
  diagnoseTableFormulas,
  formatTableFormulaDiagnostic,
  tableDefaultDecimalSeparator,
  type TableFormulaCellDiagnostic,
} from '@scripting/index';
import {
  computeApplicableConstraints,
  constraintKindHelp,
  constraintKindName,
  describeConstraint,
  getCachedParametricDof,
  inferLiveDrawingConstraints,
  isConstrainableEntity,
  measureDimensionInputValue,
  paramMsg,
  solveGripPreviewComponent,
  type ConstraintKind,
  type InferredConstraintPreview,
  type LiveInferenceResult,
  exactValueText,
  dimensionValueMustBePositive,
  isDrivenDimension,
  measureSketchTarget,
  sketchConflictBands,
  sketchDimensionConstraint,
  isAngularVertexSnap,
  pickAngularTarget,
  sketchDimensionGripTarget,
  sketchDimensionTextPoint,
  sketchTargetAwayPoint,
  sketchTargetFromDimension,
} from '@parametric/index';
import { sketchDimBoxLabelKey, sketchDimValueBoxInfo } from '../engine/sketchDimCommands';
import { pickClipTarget } from '../engine/blockXrefCommands';
import { SketchDimValueBox } from './SketchDimValueBox';
import { BlockFieldValueBox } from './BlockFieldValueBox';
import { perCopyBlockFields } from '@core/blockFieldEntry';
import {
  BADGE_FONT_SANS,
  computeTiledViewportRects,
  computeWheelZoomFactor,
  ConstraintBadgeHit,
  getCachedConstraintBadges,
  LassoMode,
  type StretchCommandOverlay,
  type UxCanvasOverlay,
  type UxSafeInsets,
  PaperViewTransform,
  type PaperViewportScreenTransform,
  paperSheetPlacement,
  resolvePaperViewportAtScreen,
  renderCadOverlay,
  renderCadScene,
  subscribeRasterImageReady,
  getRasterImageReadyRev,
  screenToWorld,
  SelectionBoxState,
  TiledPaneRect,
  worldToScreen,
} from '@renderer/index';
import {
  ActiveCommandState,
  centerLineFirstPick,
  CommandPointMeta,
  computeCommandPreview,
  curveEditPreview,
  isObjectPickStep,
  isPickingRotationReference,
  isRectSizeStep,
  isRotateAngleStep,
  inspectCommandDraft,
  rectSizeRotationRad,
  snapDocForCommandStep,
  cursorValueKind,
  formatScaleRefLength,
  scaleFactorFromDrag,
  PLACEBLOCK_FIELD_VALUES,
} from '../engine/commandRunner';
import {
  computeCommandPreviewInSpace,
  paperBoxSelection,
  paperClickSelection,
  paperGripGhost,
  paperGrips,
  pickPaperEntityAt,
  runsOnSheet,
} from '../engine/paperCommands';

/** A grip of a selected sheet object (paper mm). */
type PaperGrip = ReturnType<typeof paperGrips>[number];
/** Shown once, the first time a sheet is opened in this browser (papirrum-skriv trin 3). */
const SHEET_MOUSE_HINT_KEY = 'desk2d.sheetMouseHint.v1';
import { paperSpaceView } from '@core/paperSpaceView';
import type { LayoutConfig } from '@core/types';
import {
  cursorFieldEntry,
  cursorFieldDraft,
  formatRectReadout,
  inspectRectCursorComma,
  placeRectHud,
  rectLocalDelta,
} from '../engine/cursorEntry';
import { SheetViewContext, ViewOverlay } from './SheetViewport';
import { panView, updateView } from './sheetView';
import { viewAt, computePaperSheetTransform, normalizePaperRect, onDesk2dTitleBlock, paperMmToScreen, screenToPaperMm, snapPaperPoint, viewportOverlap } from '@core/paperSheet';
import { drawingScaleOptions, formatDrawingScale } from '@core/drawingScale';
import { useUiI18n } from './UiLanguageContext';
import { focusNewField } from './focusNewField';
import { selectedWireConnection, selectedWireNumbers } from '@niche/index';
import { trFmt } from '@core/i18n';
import { finishSidePanelEdit } from '../libs/ui/panelFieldCommit';

function ensureCanvasSize(
  canvas: HTMLCanvasElement,
  cssW: number,
  cssH: number,
  dpr: number,
): CanvasRenderingContext2D | null {
  const targetW = Math.max(1, Math.floor(cssW * dpr));
  const targetH = Math.max(1, Math.floor(cssH * dpr));
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const effDpr = typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M03_DPR_WRONG_DIVISOR') ? 1 : dpr;
  ctx.setTransform(effDpr, 0, 0, effDpr, 0, 0);
  return ctx;
}

interface ActiveGripState extends EntityGrip {
  label?: string;
  isDynamic?: boolean;
  dynKind?: 'stretch' | 'flip' | 'rotate' | 'visibility';
}

interface CadCanvasProps {
  drawingTabId: string;
  doc: CadDocument;
  selectedIds: Set<string>;
  activeCommand: ActiveCommandState | null;
  theme: 'dark' | 'light';
  /** True while a blocking modal dialog is open over the canvas (clears transient box selection). */
  modalOpen?: boolean;
  /** When a file card or dimension preview takes room, a drawing shown whole stays whole when the canvas gets lower. */
  keepDrawingWhole?: boolean;
  promptDock?: HTMLElement | null;
  quickMeasureActive?: boolean;
  compareOverlay?: DwgCompareResult | null;
  uxOverlay?: UxCanvasOverlay | null;
  uxSafeInsets?: UxSafeInsets;
  activeBeditBlock?: string | null;
  activeTraceName?: string | null;
  /** Non-blocking floating panels rendered over the viewport (e.g. the DWG Compare result card). */
  overlayPanels?: React.ReactNode;
  cancelToken?: number;
  gripCancelToken?: number;
  zoomSignal?: {
    id: number;
    kind: 'extents' | 'window';
    p1?: Point2D;
    p2?: Point2D;
    onlyIfClipped?: boolean;
    onFrame?: (camera: CameraState) => void;
    /** Paper Space only: p1/p2 are sheet millimetres (as stored on paper entities), not screen pixels. */
    sheetMm?: boolean;
  } | null;
  onActiveZoomChange?: (zoom: number) => void;
  /** A zoom stopped short because the coordinates allow no closer steady view here (viewLimits.ts). */
  onViewLimit?: () => void;
  onSaveBedit?: () => void;
  blockEditorFields?: ReadonlyMap<string, BlockAttributeDef>;
  onCloseBedit?: () => void;
  /** When set, the BEDIT bar asks "discard unsaved block changes?" in place (no browser dialog). */
  beditCloseConfirm?: boolean;
  onConfirmCloseBedit?: (discard: boolean) => void;
  onExitTrace?: () => void;
  onCameraChange: (cam: CameraState) => void;
  onSelectChange: (ids: Set<string>) => void;
  onCommandPoint: (worldPt: Point2D, pickTol: number, pointMeta?: CommandPointMeta) => void;
  onPowerTrim?: (strokePts: Point2D[], extendMode: boolean) => void;
  /** Freehand drag stroke for SKETCH (world points, world units per screen pixel). */
  onCommandStroke?: (strokePts: Point2D[], pixelSize: number) => void;
  draftSink?: React.MutableRefObject<((text: string) => void) | null>;
  commandCursor?: React.RefObject<Point2D>;
  commandTracking?: React.RefObject<CommandPointMeta['trackingAnchor']>;
  submitCommandDraft?: () => void;
  clearCommandDraft?: () => void;
  onLeaveReferenceAngle?: (value: string, backwards: boolean) => void;
  onCommandInput?: (input: string, inputMeta?: CommandPointMeta) => void;
  commaMode?: TypedCommaMode | null;
  onCursorCommaAsk?: (sampleRaw: string, acceptsPoint: boolean, onChosen: (mode: TypedCommaMode) => void) => void;
  onCursorCommaLog?: (readings: readonly CommaReading[]) => void;
  onCursorCommaRefuse?: (raw: string, reason?: CommaRefuseReason) => void;
  onFinishOrRepeat: () => void;
  onCancelCommand: () => void;
  /** INSERT's value box at the copy just placed: Enter (or the "ask" tick) writes the values (insert-feltvaerdier-01). */
  onPlaceFieldValues?: (values: Record<string, string>, stopAsking: boolean) => void;
  /** Values typed in that box but not yet confirmed, so a click that places the next copy keeps them. */
  onPlaceFieldDraft?: (values: Record<string, string> | null) => void;
  onGripCommit: (entityId: string, gripId: string, newPos: Point2D) => void;
  onDynamicGripCommit: (entityId: string, gripId: string, newPos: Point2D) => void;
  onUpdateConstraint?: (
    constraintId: string,
    patch: { expression?: string; targetValue?: number; parameterName?: string },
  ) => boolean | string | void;
  onDeleteConstraint?: (constraintId: string) => void;
  /**
   * SKETCHDIM (Preview, parametric group on): a double-clicked dimension on one line / polyline edge gets a value box
   * in its text; Enter calls this. `true` = applied, a string = the reason it could not be applied.
   */
  onSketchDimValue?: (dimId: string, expression: string) => boolean | string | { message: string; blockers?: string[] };
  /** SKETCHDIM: make the dimension in the value box a driven one in parentheses (offered on a conflict). */
  onSketchDimMakeDriven?: (dimId: string) => void;
  /**
   * A double-click (no command, no Shift/Ctrl) on an object at `at` (world units, or sheet millimetres on a layout),
   * `tol` in the same units: opens the edit that object already has (Properties field or ATTEDIT). `true` = handled.
   */
  onDoubleClickEdit?: (id: string, at: Point2D, tol: number) => boolean;
  /** A double-click on Desk2D's own title block on a sheet: open its fields (Page Setup) with the title ready to type. */
  onEditTitleBlock?: () => void;
  /** Select a constraint badge from outside (e.g. the Parameters list). `nonce` re-triggers the same id. */
  constraintFocusRequest?: { id: string; nonce: number } | null;
  /** Reports the constraint selected on the canvas (badge click / Esc / delete). */
  onSelectedConstraintChange?: (constraintId: string | null) => void;
  /** "+N" badge pill clicked: show these hidden constraints (Parameters panel, filtered; selection untouched). */
  onShowHiddenConstraints?: (constraintIds: string[]) => void;
  /** Currently focused table cell in Properties (keeps the on-canvas error callout anchored to it). */
  activeTableCell?: { entityId: string; row: number; col: number } | null;
  /** Jump to a table cell in Properties from the on-canvas error callout. */
  onFocusTableCell?: (entityId: string, row: number, col: number) => void;
  uiLang?: AppLanguage;
  onQuickApplyConstraint?: (
    category: 'geometric' | 'dimensional',
    kind: ConstraintKind,
    entityIds: string[],
    expression?: string,
  ) => boolean | string | void;
  onCursorMove: (worldPt: Point2D, snapRes?: SnapResult | null) => void;
  onZoomExtents: () => void;
  onCopyClip: () => void;
  onPasteClip: () => void;
  onEraseSelected: () => void;
  onRunCommand: (cmd: string) => void;
  canvasRefExternal: React.RefObject<HTMLCanvasElement | null>;
}

// The angle editor is offset beyond the usual snap and polar adjustments.
const angleHud = { width: 104, height: 34, gap: 48, margin: 8 };

function stripLeadingCommandName(cmdName: string, prompt: string): string {
  const esc = cmdName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return prompt.replace(new RegExp(`^${esc}\\s*[:：]?\\s*`, 'i'), '');
}

export const CadCanvas: React.FC<CadCanvasProps> = ({
  drawingTabId,
  doc,
  selectedIds,
  activeCommand,
  theme,
  modalOpen,
  keepDrawingWhole,
  promptDock,
  quickMeasureActive,
  compareOverlay,
  uxOverlay,
  uxSafeInsets,
  activeBeditBlock,
  activeTraceName,
  overlayPanels,
  cancelToken,
  gripCancelToken,
  zoomSignal,
  onActiveZoomChange,
  onViewLimit,
  onSaveBedit,
  blockEditorFields,
  onCloseBedit,
  beditCloseConfirm,
  onConfirmCloseBedit,
  onExitTrace,
  onCameraChange,
  onSelectChange,
  onCommandPoint,
  onPowerTrim,
  onCommandStroke,
  draftSink,
  commandCursor,
  commandTracking,
  submitCommandDraft,
  clearCommandDraft,
  onLeaveReferenceAngle,
  onCommandInput,
  commaMode,
  onCursorCommaAsk,
  onCursorCommaLog,
  onCursorCommaRefuse,
  onFinishOrRepeat,
  onCancelCommand,
  onPlaceFieldValues,
  onPlaceFieldDraft,
  onGripCommit,
  onDynamicGripCommit,
  onUpdateConstraint,
  onDeleteConstraint,
  onSketchDimValue,
  onDoubleClickEdit,
  onEditTitleBlock,
  onSketchDimMakeDriven,
  constraintFocusRequest,
  onSelectedConstraintChange,
  onShowHiddenConstraints,
  activeTableCell,
  onFocusTableCell,
  uiLang = 'en',
  onQuickApplyConstraint,
  onCursorMove,
  onZoomExtents,
  onCopyClip,
  onPasteClip,
  onEraseSelected,
  onRunCommand,
  canvasRefExternal,
}) => {
  const { tr: __tr, t, localeRev } = useUiI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sceneSnapshotRef = useRef<HTMLCanvasElement | null>(null);
  const sceneSnapshotMetaRef = useRef<{
    cam: CameraState;
    width: number;
    height: number;
    dpr: number;
    theme: 'dark' | 'light';
  } | null>(null);
  const liveCameraRef = useRef<CameraState | null>(null);
  const wheelSettleTimerRef = useRef<number | null>(null);
  const previewRafRef = useRef<number | null>(null);
  const overlayRafRef = useRef<number | null>(null);
  const mouseMoveRafRef = useRef<number | null>(null);
  const pendingMouseRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const [size, setSize] = useState({ width: 900, height: 600 });

  const [cursorScreen, setCursorScreen] = useState<Point2D | null>(null);
  const [cursorWorld, setCursorWorld] = useState<Point2D | null>(null);
  const [snap, setSnap] = useState<SnapResult | null>(null);
  const bannerStackRef = useRef<HTMLDivElement>(null);
  const [filletSlot, setFilletSlot] = useState<BannerSlot>('top');
  // FILLET and CHAMFER share the corner pick: its marking and the two places of the instruction (bank-f-049).
  const cornerTool = activeCommand?.name === 'FILLET' || activeCommand?.name === 'CHAMFER';
  const cornerFirstId = cornerTool ? activeCommand?.entityIds?.[0] : undefined;
  const cornerFirstClick = cornerTool ? activeCommand?.clickPoints?.[0] : undefined;
  /** The picked edge of a polyline (a Rect side) as a line, so only that edge is marked and kept clear. */
  const cornerPickEdge = useMemo((): CadEntity | null => {
    const first = cornerFirstId ? getEntityById(doc, cornerFirstId) : undefined;
    if (first?.type !== 'polyline' || !cornerFirstClick) return null;
    const k = nearestPolylineSegment(first.vertices, first.closed, cornerFirstClick);
    if (k < 0) return null;
    const a = first.vertices[k];
    const b = first.vertices[(k + 1) % first.vertices.length];
    const { vertices: _vertices, closed: _closed, ...style } = first;
    return { ...style, id: `${first.id}#edge`, type: 'line', p1: { x: a.x, y: a.y }, p2: { x: b.x, y: b.y } } as CadEntity;
  }, [cornerFirstId, cornerFirstClick, doc.entities]);
  const [osnapMenu, setOsnapMenu] = useState<{ x: number; y: number } | null>(null);
  // FR-017: True one-shot OSNAP override armed via Shift+Right-Click and consumed on next pick
  const [oneShotOsnap, setOneShotOsnap] = useState<{
    mode: keyof CadDocument['settings']['osnapModes'];
    label: string;
  } | null>(null);
  // FR-016: Interactive editable Dynamic Input (DYNMODE) HUD fields
  const [dynDist, setDynDist] = useState('');
  const [dynAng, setDynAng] = useState('');
  const [dynFieldFocused, setDynFieldFocused] = useState<'dist' | 'ang' | null>(null);
  const [angleOrigin, setAngleOrigin] = useState<Point2D | null>(null);
  const [dynAnchor, setDynAnchor] = useState<Point2D | null>(null);
  const dynDistRef = useRef<HTMLInputElement>(null);
  const dynAngRef = useRef<HTMLInputElement>(null);
  const dynHudRef = useRef<HTMLDivElement>(null);
  const cursorScreenRef = useRef<Point2D | null>(null);
  cursorScreenRef.current = cursorScreen;
  const lastPointerTypeRef = useRef<string>('mouse');
  // GAP-03: PowerTrim freehand drag stroke state during active TRIM command
  const powerTrimRef = useRef<{
    pts: Point2D[];
    screenPts: Point2D[];
    startScreen: Point2D;
    pickTol: number;
    extendMode: boolean;
    moved: boolean;
    paneId: number;
    /** 'sketch' = SKETCH freehand stroke (same drag plumbing as PowerTrim). */
    kind?: 'trim' | 'sketch';
  } | null>(null);
  const [powerTrimTrail, setPowerTrimTrail] = useState<{ screenPts: Point2D[]; extendMode: boolean; sketch?: boolean } | null>(null);
  const cameraRef = useRef<CameraState>(doc.camera);
  cameraRef.current = doc.camera;
  const onCameraChangeRef = useRef(onCameraChange);
  onCameraChangeRef.current = onCameraChange;
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const touchPanRef = useRef<{ lastMidX: number; lastMidY: number; lastDist: number } | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const curvePicker = useMemo(() =>
    hoveredId && activeCommand && doc.activeSpace === 'model'
      ? curveEditPreview(doc, activeCommand, hoveredId) : null,
    [doc, activeCommand, hoveredId]);
  const [hoveredTableError, setHoveredTableError] = useState<{ entityId: string; row: number; col: number } | null>(null);
  const [hoveredGrip, setHoveredGrip] = useState<ActiveGripState | null>(null);
  const lastGripCancel = useRef(gripCancelToken);
  const [activeGrip, setActiveGrip] = useState<ActiveGripState | null>(null);
  const blockGripPress = useRef<{ grip: ActiveGripState; screen: Point2D; pane: TiledPaneRect } | null>(null);
  /** The grip owner as it was when its grip became live: an edit of it elsewhere (Properties, Undo) drops the grip. */
  const gripOwnerRef = useRef<CadEntity | null>(null);
  /** The last left press selected an object (so a second press of the same double-click must not pick up its grip). */
  const pressSelectedRef = useRef(false);
  const [selectionBox, setSelectionBox] = useState<(SelectionBoxState & { secondPress?: Point2D }) | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);

  // Dynamic Constraint Workflow state: live inference preview, interactive canvas badge editing, and Quick-Constrain HUD
  const [liveInference, setLiveInference] = useState<LiveInferenceResult | null>(null);
  const [ctrlHeld, setCtrlHeld] = useState(false);
  const ctrlHeldRef = useRef(false);
  const [hoveredConstraintId, setHoveredConstraintId] = useState<string | null>(null);
  const [selectedConstraintHit, setSelectedConstraintHit] = useState<ConstraintBadgeHit | null>(null);
  const [badgeEditExpr, setBadgeEditExpr] = useState('');
  const [badgeEditError, setBadgeEditError] = useState<string | null>(null);
  const [quickDimPending, setQuickDimPending] = useState<{ kind: ConstraintKind; label: string; value: string; error?: string | null; shown?: string; exact?: string } | null>(null);
  const badgeInputRef = useRef<HTMLInputElement>(null);
  /** Where the cursor was before the value field took it (a row in the Parameters list). */
  const badgeReturnFocusRef = useRef<HTMLElement | null>(null);
  /** SKETCHDIM: the dimension whose value box is open after a double-click. */
  const [sketchDimEdit, setSketchDimEdit] = useState<{ dimId: string; error: string | null; blockers?: string[] } | null>(null);
  // The double-click that opened the edit selected the dimension. Closing the edit ends that selection too, so the
  // next plain click does not add to it (User Test R3).
  /** Screen box of the rules in a SKETCHDIM conflict (outlined in red), so the value box does not cover them. */
  const sketchConflictScreenRect = (ids: readonly string[] | undefined) => {
    if (!ids?.length) return null;
    const bands = sketchConflictBands(doc, ids);
    if (!bands.length) return null;
    const pane = getActivePane();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const b of bands) {
      for (const p of [b.p1, b.p2]) {
        const sp = paneWorldToScreen(p, pane);
        minX = Math.min(minX, sp.x); maxX = Math.max(maxX, sp.x);
        minY = Math.min(minY, sp.y); maxY = Math.max(maxY, sp.y);
      }
    }
    return { minX, minY, maxX, maxY };
  };
  const closeSketchDimEdit = () => {
    setSketchDimEdit(null);
    onSelectChange(new Set());
  };
  // A started command, a deleted dimension or a switched-off Preview closes the value box.
  const sketchDimEditGone =
    sketchDimEdit !== null && (Boolean(activeCommand) || !onSketchDimValue || !getEntityById(doc, sketchDimEdit.dimId));
  useEffect(() => {
    if (sketchDimEditGone) setSketchDimEdit(null);
  }, [sketchDimEditGone]);
  const quickDimInputRef = useRef<HTMLInputElement>(null);

  // Tiled Model Space VPORTS active pane + secondary pane cameras
  const [activePaneIdx, setActivePaneIdx] = useState(0);
  const [paneCameras, setPaneCameras] = useState<Record<number, CameraState>>({});
  // Interactive Paper Space sheet zoom/pan transform
  const [paperView, setPaperView] = useState<PaperViewTransform>({ panX: 0, panY: 0, zoom: 1 });

  // Refs for smooth drag interactions & proportional resize scaling
  const panState = useRef<{ paneIdx: number; startScreen: Point2D; startCam: CameraState } | null>(null);
  const paperPanState = useRef<{ startScreen: Point2D; startPanX: number; startPanY: number; moved?: boolean } | null>(null);
  // papirrum-skriv trin 3: a left press on the sheet: a grip of a selected sheet object (dragged, or taken with a click
  // and put down with the next click), a selection box on empty paper, or (command) the box of a "select objects" step.
  const paperDragRef = useRef<{ startScreen: Point2D; startMm: Point2D; grip: PaperGrip | null; moved: boolean; command?: boolean } | null>(null);
  const [paperGrip, setPaperGrip] = useState<{ grip: PaperGrip; at: Point2D; waiting: boolean } | null>(null);
  // Space held on a sheet: a drag pans; a tap without a drag still acts as Enter (repeat the last command).
  const spacePanRef = useRef<{ dragged: boolean } | null>(null);
  const replayingSpaceRef = useRef(false);
  const [sheetHint, setSheetHint] = useState(false);
  const sheetBanner = useRef<HTMLDivElement>(null);
  // A taken sheet grip lets go when the selection, the sheet or the command changes.
  useEffect(() => {
    setPaperGrip(null);
    paperDragRef.current = null;
  }, [selectedIds, doc.activeSpace, activeCommand]);
  // On a sheet without a command: Space + drag pans (a tap is still Enter), Esc lets go of a taken grip.
  useEffect(() => {
    if (doc.activeSpace === 'model' || activeCommand) {
      spacePanRef.current = null;
      return undefined;
    }
    const typing = (t: EventTarget | null) =>
      t instanceof HTMLElement &&
      (t.isContentEditable || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' ||
        (t.tagName === 'INPUT' && !(t.getAttribute('data-testid') === 'cli-input' && !(t as HTMLInputElement).value)));
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && paperGrip?.waiting) {
        e.stopPropagation();
        setPaperGrip(null);
        return;
      }
      if (e.key !== ' ' || replayingSpaceRef.current || e.ctrlKey || e.altKey || e.metaKey || typing(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!spacePanRef.current) spacePanRef.current = { dragged: false };
    };
    const up = (e: KeyboardEvent) => {
      if (e.key !== ' ' || !spacePanRef.current) return;
      const tap = !spacePanRef.current.dragged;
      spacePanRef.current = null;
      e.preventDefault();
      e.stopPropagation();
      if (!tap) return;
      // A tap without a drag: Space acts as Enter, as everywhere else (repeats the last command).
      replayingSpaceRef.current = true;
      try {
        (e.target instanceof HTMLElement ? e.target : document.body).dispatchEvent(
          new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }),
        );
      } finally {
        replayingSpaceRef.current = false;
      }
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
    };
  }, [doc.activeSpace, activeCommand, paperGrip?.waiting]);
  // The first time a sheet is opened in this browser, a short hint says how the mouse works there.
  useEffect(() => {
    if (doc.activeSpace === 'model') {
      setSheetHint(false);
      return undefined;
    }
    try {
      if (window.localStorage.getItem(SHEET_MOUSE_HINT_KEY)) return undefined;
      window.localStorage.setItem(SHEET_MOUSE_HINT_KEY, '1');
    } catch {
      return undefined;
    }
    setSheetHint(true);
    const timer = window.setTimeout(() => setSheetHint(false), 15000);
    return () => window.clearTimeout(timer);
  }, [doc.activeSpace]);
  const trackedPoints = useRef<Point2D[]>([]);
  const hoveredLineRef = useRef<LineEntity | null>(null);
  const lastMiddleClickTime = useRef<number>(0);
  const prevSizeRef = useRef<{ width: number; height: number } | null>(null);
  const camRef = useRef<CameraState>(doc.camera);
  camRef.current = doc.camera;
  const onCamChangeRef = useRef(onCameraChange);
  onCamChangeRef.current = onCameraChange;
  const onViewLimitRef = useRef(onViewLimit);
  onViewLimitRef.current = onViewLimit;
  const tiledVportsRef = useRef(doc.tiledVports);
  tiledVportsRef.current = doc.tiledVports;
  const docRef = useRef(doc);
  docRef.current = doc;
  const keepWholeRef = useRef<boolean | 'pan' | undefined>(keepDrawingWhole);
  keepWholeRef.current = activeCommand?.name === 'SMARTDIM' && activeCommand.pendingEntities?.length
    ? 'pan' : keepDrawingWhole;

  // Initialize & freeze secondary pane cameras once when switching tiled VPORTS mode so VP2 never shifts while drawing!
  useLayoutEffect(() => {
    setActivePaneIdx(0);
    if (!doc.tiledVports || doc.tiledVports === 'single') {
      setPaneCameras({});
      return;
    }
    const panes = computeTiledViewportRects(doc.tiledVports, size.width, size.height, doc);
    const frozen: Record<number, CameraState> = {};
    for (const p of panes) {
      if (p.index > 0) frozen[p.index] = { ...p.defaultCamera };
    }
    setPaneCameras(frozen);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id, doc.tiledVports]);

  // Reset Paper Space pan/zoom when switching layouts (before the zoomSignal useLayoutEffect below)
  useLayoutEffect(() => {
    setPaperView({ panX: 0, panY: 0, zoom: 1 });
    // The last cursor belongs to the other space (model units vs paper mm): drop it until the mouse moves here.
    setCursorWorld(null);
  }, [doc.id, doc.activeSpace]);

  // Keep StatusBar zoom readout synced to the currently active pane (or Paper Space sheet zoom)!
  useEffect(() => {
    if (!onActiveZoomChange) return;
    if (doc.activeSpace !== 'model') {
      onActiveZoomChange(paperView.zoom);
      return;
    }
    const panes = computeTiledViewportRects(doc.tiledVports, size.width, size.height, doc);
    const active = panes[Math.min(activePaneIdx, panes.length - 1)] ?? panes[0];
    const cam = active.index === 0 ? doc.camera : (paneCameras[active.index] ?? active.defaultCamera);
    onActiveZoomChange(cam.zoom);
  }, [doc, activePaneIdx, paneCameras, paperView.zoom, size.width, size.height, onActiveZoomChange]);

  // Handle Zoom Extents / Zoom Window against the ACTIVE pane's exact dimensions (and supports ZW in Paper Space!)
  const lastZoomSignalRef = useRef<number>(0);
  useLayoutEffect(() => {
    if (!zoomSignal || zoomSignal.id === lastZoomSignalRef.current) return;
    lastZoomSignalRef.current = zoomSignal.id;
    if (doc.activeSpace !== 'model') {
      if (zoomSignal.kind === 'window' && zoomSignal.p1 && zoomSignal.p2 && zoomSignal.sheetMm) {
        // Sheet millimetres → screen pixels against the view the zoom starts from. Runs as an updater so a
        // layout switch in the same render (which resets the view first) is taken into account.
        const layout = doc.layouts?.find((l) => l.id === doc.activeSpace);
        if (!layout) return;
        const a = zoomSignal.p1;
        const b = zoomSignal.p2;
        setPaperView((prev) => {
          const pl = paperSheetPlacement(size.width, size.height, layout, prev);
          const toScreen = (p: Point2D) => ({ x: pl.sx + p.x * pl.pxPerMm, y: pl.sy + pl.sheetH - p.y * pl.pxPerMm });
          const s1 = toScreen(a);
          const s2 = toScreen(b);
          const bw = Math.max(1, Math.abs(s2.x - s1.x));
          const bh = Math.max(1, Math.abs(s2.y - s1.y));
          const cx = (s1.x + s2.x) * 0.5;
          const cy = (s1.y + s2.y) * 0.5;
          const factor = Math.min(size.width / bw, size.height / bh) * 0.9;
          const nextZoom = Math.max(0.35, Math.min(8, prev.zoom * factor));
          const actualScale = nextZoom / prev.zoom;
          // The sheet is centred in the area between the top and bottom pads, not on the canvas middle.
          const midX = pl.sx + pl.sheetW * 0.5 - prev.panX;
          const midY = pl.sy + pl.sheetH * 0.5 - prev.panY;
          return {
            zoom: nextZoom,
            panX: (prev.panX - (cx - midX)) * actualScale,
            panY: (prev.panY - (cy - midY)) * actualScale,
          };
        });
        return;
      }
      if (zoomSignal.kind === 'window' && zoomSignal.p1 && zoomSignal.p2) {
        const bw = Math.abs(zoomSignal.p2.x - zoomSignal.p1.x);
        const bh = Math.abs(zoomSignal.p2.y - zoomSignal.p1.y);
        if (bw > 8 && bh > 8) {
          const cx = (zoomSignal.p1.x + zoomSignal.p2.x) * 0.5;
          const cy = (zoomSignal.p1.y + zoomSignal.p2.y) * 0.5;
          const factor = Math.min(size.width / bw, size.height / bh) * 0.9;
          setPaperView((prev) => {
            const nextZoom = Math.max(0.35, Math.min(8, prev.zoom * factor));
            const actualScale = nextZoom / prev.zoom;
            return {
              zoom: nextZoom,
              panX: (prev.panX - (cx - size.width * 0.5)) * actualScale,
              panY: (prev.panY - (cy - size.height * 0.5)) * actualScale,
            };
          });
        }
        return;
      }
      setPaperView({ panX: 0, panY: 0, zoom: 1 });
      return;
    }
    const panes = computeTiledViewportRects(doc.tiledVports, size.width, size.height, doc);
    const pane = zoomSignal.onFrame ? panes[0] : panes[Math.min(activePaneIdx, panes.length - 1)] ?? panes[0];
    if (zoomSignal.kind === 'window' && zoomSignal.p1 && zoomSignal.p2) {
      const bb = bboxFromRect(zoomSignal.p1, zoomSignal.p2);
      // One rule for every window (ZOOM W, ZOOM O, framed results): fit it, at most as close as the coordinates allow.
      const fitted = isBBoxValid(bb) ? fitViewToBox(bb, pane.w, pane.h, 0.92) : null;
      if (!fitted) return;
      if (zoomSignal.onlyIfClipped) {
        const cam = pane.index === 0 ? doc.camera : (paneCameras[pane.index] ?? pane.defaultCamera);
        const topLeft = worldToScreen({ x: bb.minX, y: bb.maxY }, cam, pane.w, pane.h);
        const bottomRight = worldToScreen({ x: bb.maxX, y: bb.minY }, cam, pane.w, pane.h);
        if (topLeft.x >= 2 && topLeft.y >= 2 && bottomRight.x <= pane.w - 2 && bottomRight.y <= pane.h - 2) return;
      }
      const { zoom } = fitted;
      const c = { x: fitted.x, y: fitted.y };
      if (fitted.limited) onViewLimitRef.current?.();
      if (pane.index === 0) {
        const camera = { x: c.x, y: c.y, zoom };
        if (zoomSignal.onFrame) {
          setActivePaneIdx(0);
          zoomSignal.onFrame(camera);
        }
        onCamChangeRef.current(camera);
      }
      else setPaneCameras((prev) => ({ ...prev, [pane.index]: { x: c.x, y: c.y, zoom } }));
      return;
    }
    const bb = documentBBox(doc);
    let nextCam: CameraState = { x: 0, y: 0, zoom: 2 };
    if (isBBoxValid(bb)) {
      // beta.33 fitDockedCamera reframes between overlapping docks (also covers the candidate's flyout case).
      const fit = extentsCamera(bb, pane.w, pane.h);
      if (fit.limited) onViewLimitRef.current?.();
      nextCam = { x: fit.x, y: fit.y, zoom: fit.zoom };
      if (panes.length === 1) nextCam = fitDockedCamera(nextCam, canvasRefExternal.current);
    }
    if (pane.index === 0) onCamChangeRef.current(nextCam);
    else setPaneCameras((prev) => ({ ...prev, [pane.index]: nextCam }));
  }, [zoomSignal, doc, activePaneIdx, paneCameras, size.width, size.height]);

  // Canvas interaction belongs to the active editor session and ends when it is replaced or cancelled.
  useLayoutEffect(() => {
    powerTrimRef.current = null;
    setPowerTrimTrail(null);
    blockGripPress.current = null;
    setActiveGrip(null);
    setHoveredGrip(null);
    setSelectionBox(null);
    setContextMenu(null);
    setOsnapMenu(null);
    setSnap(null);
    setLiveInference(null);
    setSelectedConstraintHit(null);
    setQuickDimPending(null);
    trackedPoints.current = [];
  }, [cancelToken, blockEditorFields]);

  // An unconsumed override must not leak into a new command or another drawing.
  useLayoutEffect(() => {
    setOneShotOsnap(null);
  }, [cancelToken, blockEditorFields, doc.id, doc.activeSpace]);

  // A reopened F2D can have the same document id in a different tab.
  // Never leave a click-click selection box dangling across tab switches, space switches,
  // modal dialogs, zoom commands (ZE/ZW/Named Views), or non-SELECT commands.
  useLayoutEffect(() => {
    if (activeCommand?.mode === 'SELECT') return;
    setSelectionBox(null);
  }, [drawingTabId, doc.id, doc.activeSpace, modalOpen, zoomSignal, activeCommand?.name, activeCommand?.mode]);

  useLayoutEffect(() => {
    const cancelled = lastGripCancel.current !== gripCancelToken;
    lastGripCancel.current = gripCancelToken;
    if (!activeGrip) return;
    const { entityId } = activeGrip;
    const owner = getEntityById(doc, entityId);
    // A repeated command owns the next click even when the grip owner stays selected. A grip whose object was changed
    // by something else (an edit in Properties, Undo) no longer matches it: the next click must select, not move it.
    if (!cancelled && !activeCommand && selectedIds.has(entityId) && owner && (!gripOwnerRef.current || owner === gripOwnerRef.current)) return;
    blockGripPress.current = null;
    setActiveGrip(null);
    setHoveredGrip(null);
    setSnap(null);
    trackedPoints.current = [];
  }, [activeCommand, activeGrip, doc.entities, selectedIds, gripCancelToken]);

  // Track Ctrl key state for temporary live constraint inference suspension while drawing,
  // and handle capture-phase Delete/Escape on active constraint badges before App's global keydown runs!
  const ctrlRefreshRef = useRef<(held: boolean) => void>(() => {});
  ctrlRefreshRef.current = (held: boolean) => {
    if (!activeCommand || activeCommand.pointModifier || !doc.settings.inferConstraints || !cursorWorld) return;
    if (held) {
      setLiveInference(null);
      if (snap) onCursorMove(snap.point, snap);
      else onCursorMove(cursorWorld, null);
      return;
    }
    const panes = computeTiledViewportRects(doc.tiledVports, size.width, size.height, doc);
    const active = panes[Math.min(activePaneIdx, panes.length - 1)] ?? panes[0];
    const cam = active.index === 0 ? doc.camera : (paneCameras[active.index] ?? active.defaultCamera);
    const validHoveredLine =
      hoveredLineRef.current && getEntityById(doc, hoveredLineRef.current.id)
        ? hoveredLineRef.current
        : null;
    const inf = inferLiveDrawingConstraints({
      commandName: activeCommand.name,
      commandStep: activeCommand.step,
      commandMode: activeCommand.mode,
      commandNumbers: activeCommand.numbers,
      commandPoints: activeCommand.points,
      polyVerts: activeCommand.polyVerts,
      basePoint: activeCommand.basePoint ?? null,
      cursorWorld,
      snap,
      startSnap: activeCommand.startSnap ?? null,
      centerSnap: activeCommand.centerSnap ?? null,
      startWasTyped: Boolean(activeCommand.startWasTyped),
      centerWasTyped: Boolean(activeCommand.centerWasTyped),
      doc,
      zoom: cam.zoom,
      suppressed: false,
      suppressStartCoincident: Boolean(
        activeCommand.suppressedVertices?.includes(
          activeCommand.name === 'PLINE' && activeCommand.polyVerts && activeCommand.polyVerts.length > 0
            ? activeCommand.polyVerts.length - 1
            : 0,
        ),
      ),
      accumulatedPreviews: activeCommand.inferredPreviews,
      suppressedSegmentIndices: activeCommand.suppressedSegments,
      suppressedVertexIndices: activeCommand.suppressedVertices,
      hoveredLine: validHoveredLine,
    });
    setLiveInference(inf);
    onCursorMove(inf.point, snap);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Control' || e.key === 'Meta') {
        const held = e.type === 'keydown';
        if (ctrlHeldRef.current !== held) {
          ctrlHeldRef.current = held;
          setCtrlHeld(held);
          ctrlRefreshRef.current(held);
        }
        return;
      }
      if (e.type !== 'keydown') return;
      if (e.key === 'Escape' && (contextMenu || osnapMenu || selectedConstraintHit || quickDimPending)) {
        if (e.defaultPrevented || document.querySelector('.modal-backdrop:not(.modal-docked-host), [aria-modal="true"], .ribbon-slideout')) return;
        const copyConfirmation = document.querySelector('.compare-import-confirm');
        if (contextMenu || osnapMenu) {
          if (osnapMenu || copyConfirmation) {
            e.preventDefault();
            e.stopImmediatePropagation();
            setContextMenu(null);
            setOsnapMenu(null);
          }
          return;
        }
        const target = e.target;
        const inConstraintEditor = target instanceof Element && target.closest('.constraint-inline-popover, .quick-constrain-bar');
        if (!inConstraintEditor && copyConfirmation) return;
        const inPanelField = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
        if (inPanelField && target.closest('.modal-docked')) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        setSelectedConstraintHit(null);
        setBadgeEditError(null);
        setQuickDimPending(null);
        return;
      }
      if (e.key === 'Delete' && selectedConstraintHit && onDeleteConstraint) {
        const ae = document.activeElement as HTMLElement | null;
        // Delete removes the selected constraint (geometric or dimensional) unless focus is in a text field.
        // The only field that does not block it is the EMPTY command line (it holds focus by default).
        // Backspace never deletes a constraint, so clearing a panel field cannot remove one by accident.
        const NON_TEXT = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image']);
        const isTextField =
          (ae instanceof HTMLInputElement && !NON_TEXT.has((ae.type || 'text').toLowerCase())) ||
          ae instanceof HTMLTextAreaElement ||
          Boolean(ae?.isContentEditable);
        const isEmptyCli = ae instanceof HTMLInputElement && ae.classList.contains('cli-input') && ae.value.length === 0;
        if (!isTextField || isEmptyCli) {
          e.preventDefault();
          e.stopImmediatePropagation();
          onDeleteConstraint(selectedConstraintHit.constraint.id);
          setSelectedConstraintHit(null);
          setBadgeEditError(null);
        }
      }
    };
    const onBlur = () => {
      if (ctrlHeldRef.current) {
        ctrlHeldRef.current = false;
        setCtrlHeld(false);
        ctrlRefreshRef.current(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKey, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [contextMenu, osnapMenu, selectedConstraintHit, quickDimPending, onDeleteConstraint]);

  // Clear inline badge editor / quick dim when selection or command changes
  useEffect(() => {
    if (activeCommand || activeGrip) {
      setSelectedConstraintHit(null);
      setBadgeEditError(null);
      setHoveredConstraintId(null);
      setQuickDimPending(null);
    }
  }, [activeCommand, activeGrip]);

  useEffect(() => {
    setQuickDimPending(null);
  }, [selectedIds]);

  // Report the canvas-selected constraint (Parameters list highlights the same row)
  const selectedConstraintIdForReport = selectedConstraintHit?.constraint.id ?? null;
  useEffect(() => {
    onSelectedConstraintChange?.(selectedConstraintIdForReport);
  }, [selectedConstraintIdForReport, onSelectedConstraintChange]);

  // Select a constraint requested from outside (e.g. clicking a row in the Parameters list)
  useEffect(() => {
    if (!constraintFocusRequest) return;
    const target = doc.constraints?.find((c) => c.id === constraintFocusRequest.id);
    if (!target) return;
    const pane = getActivePane();
    const paneCam = getPaneCamera(pane);
    const hits = getCachedConstraintBadges(doc, paneCam, pane.w, pane.h, (p) => worldToScreen(p, paneCam, pane.w, pane.h));
    const hit =
      hits.find((h) => h.constraint.id === target.id && !h.overflowCount) ??
      hits.find((h) => h.constraint.id === target.id);
    const byId = new Map(doc.entities.map((e) => [e.id, e]));
    const ent = byId.get(target.entityIds[0]);
    const anchor =
      hit?.anchorWorld ??
      (ent?.type === 'line'
        ? { x: (ent.p1.x + ent.p2.x) / 2, y: (ent.p1.y + ent.p2.y) / 2 }
        : ent && 'center' in ent
          ? ent.center
          : ent?.type === 'polyline' && ent.vertices[0]
            ? ent.vertices[0]
            : { x: 0, y: 0 });
    setSelectedConstraintHit(
      hit ?? {
        constraint: target,
        text: constraintKindName(target.kind, uiLang),
        dimensional: target.category === 'dimensional',
        cx: 0,
        cy: 0,
        x: 0,
        y: 0,
        w: 0,
        h: 0,
        anchorWorld: anchor,
      },
    );
    setBadgeEditError(null);
    if (target.category === 'dimensional') {
      setBadgeEditExpr(
        target.expression?.trim() || target.parameterName?.trim() || (target.targetValue !== undefined ? String(target.targetValue) : ''),
      );
      // Chosen in the Parameters list: the cursor goes into the value field, and back to the list when it closes.
      const from = document.activeElement;
      badgeReturnFocusRef.current = from instanceof HTMLElement && from !== document.body ? from : null;
      return focusNewField(() => badgeInputRef.current, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [constraintFocusRequest]);

  // The value field opened from the Parameters list hands the cursor back to the list row when it closes.
  useEffect(() => {
    if (selectedConstraintHit) return;
    const back = badgeReturnFocusRef.current;
    badgeReturnFocusRef.current = null;
    const active = document.activeElement;
    if (back?.isConnected && (!active || active === document.body)) back.focus();
  }, [selectedConstraintHit]);

  // Keep selected constraint hit valid if doc constraints change
  useEffect(() => {
    if (!selectedConstraintHit) return;
    const latest = doc.constraints?.find((c) => c.id === selectedConstraintHit.constraint.id);
    if (!latest) {
      setSelectedConstraintHit(null);
      setBadgeEditError(null);
    } else if (
      latest.expression !== selectedConstraintHit.constraint.expression ||
      latest.targetValue !== selectedConstraintHit.constraint.targetValue ||
      latest.parameterName !== selectedConstraintHit.constraint.parameterName
    ) {
      // Changed elsewhere (the command-line one-click fix, the Parameters panel …): the old error no longer applies.
      setSelectedConstraintHit(null);
      setBadgeEditError(null);
    }
  }, [doc.constraints, selectedConstraintHit]);

  // Clear snap, OTrack points, and hovered parallel line reference when returning to idle or switching docs
  useEffect(() => {
    hoveredLineRef.current = null;
  }, [doc.id]);

  useEffect(() => {
    if (activeCommand?.pointModifier) {
      setLiveInference(null);
    }
  }, [activeCommand?.pointModifier]);

  // A box started in a "select objects" step of a command: drag-release (>12 px) OR click-click (second corner click).
  const commandBoxRef = useRef(false);
  const commandBoxPinnedRef = useRef(false);
  const commandBoxShiftRef = useRef(false);
  const startingPartWindow = activeCommand?.name === 'SMARTDIM' &&
    (activeCommand.mode === 'SELECT_W' || activeCommand.mode === 'SELECT_C') && !activeCommand.points.length;
  const startingStretchWindow =
    (activeCommand?.name === 'STRETCH' && activeCommand.points.length === 0) ||
    (activeCommand?.name === 'MSTRETCH' && activeCommand.mode === 'WINDOWS' && (activeCommand.clickPoints?.length ?? 0) % 2 === 0);
  useEffect(() => {
    // The command ended or moved on (Enter, Esc, chip) while a drag/click box was open: drop the box.
    if ((commandBoxRef.current || commandBoxPinnedRef.current) && activeCommand?.mode !== 'SELECT' && !startingPartWindow && !startingStretchWindow) {
      commandBoxRef.current = false;
      commandBoxPinnedRef.current = false;
      commandBoxShiftRef.current = false;
      setSelectionBox(null);
    }
  }, [activeCommand, startingPartWindow, startingStretchWindow]);
  useEffect(() => {
    // Clear an open click-click selection box when a CLI/chip pick (ALL/L/P) changes the selection set.
    if (commandBoxPinnedRef.current) {
      commandBoxPinnedRef.current = false;
      commandBoxShiftRef.current = false;
      setSelectionBox(null);
    }
  }, [activeCommand?.entityIds]);

  // Clear stuck PowerTrim drag if mouseup occurs outside the canvas
  useEffect(() => {
    const onWinMouseUp = () => {
      if (powerTrimRef.current) {
        powerTrimRef.current = null;
        setPowerTrimTrail(null);
      }
      // Released outside the canvas (canvas mouseup clears the ref first): cancel the command drag-box.
      if (commandBoxRef.current) {
        commandBoxRef.current = false;
        commandBoxShiftRef.current = false;
        setSelectionBox(null);
      }
    };
    window.addEventListener('mouseup', onWinMouseUp);
    return () => window.removeEventListener('mouseup', onWinMouseUp);
  }, []);

  const needsReferenceAngle = isPickingRotationReference(activeCommand);

  const scaleRefMode =
    activeCommand?.name === 'SCALE' &&
    activeCommand.step === 1 &&
    (activeCommand.mode === 'REF_BASE' ||
      activeCommand.mode === 'REF_SECOND' ||
      activeCommand.mode === 'REF_NEW' ||
      activeCommand.mode === 'REF_NEW_FIRST' ||
      activeCommand.mode === 'REF_NEW_SECOND')
      ? activeCommand.mode
      : null;
  const scaleRefLengthHud =
    scaleRefMode === 'REF_SECOND' || scaleRefMode === 'REF_NEW' || scaleRefMode === 'REF_NEW_SECOND';
  const scaleRefShown =
    scaleRefMode && (activeCommand?.numbers?.[0] ?? 0) > 0
      ? formatScaleRefLength(activeCommand!.numbers![0], doc.settings.precision)
      : null;

  // Clear stale snap and angle inputs when switching reference anchors.
  useEffect(() => {
    if ((!activeCommand && !activeGrip) || needsReferenceAngle) {
      setSnap(null);
      setLiveInference(null);
      trackedPoints.current = [];
      hoveredLineRef.current = null;
      setDynAnchor(null);
      setDynFieldFocused(null);
      setDynDist('');
      setDynAng('');
    }
  }, [activeCommand, activeGrip, needsReferenceAngle]);

  // Clear typed DYN length whenever SCALE Reference switches between sub-steps so stale digits never carry over.
  useEffect(() => {
    if (scaleRefMode) {
      setDynDist('');
      setDynAng('');
      setDynAnchor(null);
      setDynFieldFocused(null);
    }
  }, [scaleRefMode]);

  // A new reference direction takes an absolute angle. The engine subtracts the reference.
  const referenceDirection = activeCommand?.name === 'ROTATE' && activeCommand.mode === 'REF_NEW';
  const rotateDegrees = isRotateAngleStep(activeCommand);
  // A factor, angle, width or count step: one field, no distance or angle readout that does not apply.
  const cursorKind = rotateDegrees ? null : cursorValueKind(activeCommand);
  // Two-corner box steps (RECTANG, PDFCLIP, XCLIP, IMAGECLIP, ZOOM): Width and Height fields in drawing units.
  const rectSize = !rotateDegrees && !cursorKind && isRectSizeStep(activeCommand);

  useEffect(() => {
    if (!rotateDegrees) setAngleOrigin(null);
  }, [rotateDegrees]);

  const [commandDraft, setCommandDraft] = useState('');
  useLayoutEffect(() => {
    if (!draftSink) return;
    draftSink.current = setCommandDraft;
    return () => { draftSink.current = null; };
  }, [draftSink]);
  const fieldDraft = activeCommand?.basePoint && doc.settings.dynInput && (dynDist || dynAng)
    ? cursorFieldDraft(activeCommand, doc, liveInference?.point ?? snap?.point ?? cursorWorld ?? activeCommand.basePoint,
        dynDist, dynAng, commaMode ?? null)
    : '';
  const draft = commandDraft || fieldDraft;
  // Use one target for the cursor readout and the ghost. Paper commands resolve against the sheet view below.
  const editor = draft && activeCommand && doc.activeSpace === 'model'
    ? inspectCommandDraft(activeCommand, draft, doc, commandCursor?.current ?? cursorWorld, commaMode ?? null, commandTracking?.current) : undefined;
  const typedRotation = editor?.rotation ?? null;
  const cliAngle = commandDraft ? typedRotation : null;
  const typedReference = referenceDirection ? typedRotation : null;
  const typedFactor = editor?.scaleFactor ?? null;

  // FR-016: Capture Tab or numeric/sign keystrokes during base-point commands to focus Dynamic Input HUD directly
  useEffect(() => {
    const dynActive =
      !needsReferenceAngle &&
      doc.activeSpace === 'model' &&
      doc.settings.dynInput &&
      !doc.settings.suppressCursorBadges &&
      Boolean(activeCommand?.basePoint) &&
      Boolean(onCommandInput);
    if (!dynActive) return;

    const onKeyDownCapture = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const ae = document.activeElement;
      if (ae === dynDistRef.current || ae === dynAngRef.current) return;
      // Only capture when focus is on the document body or inside the canvas (never hijack buttons, panels, or inputs!)
      if (ae && ae !== document.body && !containerRef.current?.contains(ae)) return;
      // A text field on the drawing (the value box of a new block copy) keeps its own digits and Tab.
      if (ae instanceof HTMLInputElement || ae instanceof HTMLTextAreaElement || ae instanceof HTMLSelectElement || (ae instanceof HTMLElement && ae.isContentEditable)) return;
      const isTab = e.key === 'Tab';
      const isNumLead = e.key.length === 1 && /^[0-9.\-]$/.test(e.key);
      if (!isTab && !isNumLead) return;
      const field = rotateDegrees ? dynAngRef.current : dynDistRef.current;
      if (!field) return;

      e.preventDefault();
      e.stopPropagation();
      const anchor = cursorScreenRef.current ?? { x: sizeRef.current.width * 0.5, y: sizeRef.current.height * 0.5 };
      setDynAnchor((prev) => prev ?? anchor);
      if (isNumLead) {
        if (rotateDegrees) setDynAng(e.key);
        else setDynDist(e.key);
      }
      field.focus();
      if (isTab) field.select();
    };
    window.addEventListener('keydown', onKeyDownCapture, true);
    return () => window.removeEventListener('keydown', onKeyDownCapture, true);
  }, [needsReferenceAngle, doc.activeSpace, doc.settings.dynInput, doc.settings.suppressCursorBadges, activeCommand?.basePoint, onCommandInput, rotateDegrees]);

  // A click can arrive after layout changes but before ResizeObserver runs.
  // Share the observer's camera/size calculation with input, before hit testing.
  const syncViewport = useRef<((rect?: DOMRect) => void) | null>(null);
  const layoutSyncRef = useRef<(() => void) | null>(null);
  const pendingSizeSyncRef = useRef<{ width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    // The symbol palette is a placement tool: keep its full stamping area
    // reachable, then reverse only its own fit if the user hasn't zoomed.
    let paletteFit: { zoom: number; fitted: number } | undefined;
    // Anchor a series of resizes to the last user-selected view. Multiplying
    // adjacent aspect ratios would progressively shrink a round trip.
    let resizeBase: { width: number; height: number; zoom: number; applied: number } | undefined;
    let windowWidth = window.innerWidth;
    let windowHeight = window.innerHeight;
    // The Academy column (Preview) docks right of the canvas. Measured only when the canvas size changes.
    const academyDockWidth = () =>
      el.closest('.cad-workspace')?.querySelector<HTMLElement>(':scope > .academy-dock')?.offsetWidth ?? 0;
    let academyWidth = academyDockWidth();
    // Screen x of the canvas's left edge: a side panel on the left moves it when it opens or closes.
    let left = el.getBoundingClientRect().left;
    const update = (rect: DOMRect) => {
      const next = { width: Math.max(100, Math.floor(rect.width)), height: Math.max(100, Math.floor(rect.height)) };
      const prev = prevSizeRef.current;
      const windowResized = windowWidth !== window.innerWidth || windowHeight !== window.innerHeight;
      const nextAcademyWidth = prev ? academyDockWidth() : academyWidth;
      const academyResized = nextAcademyWidth !== academyWidth;
      academyWidth = nextAcademyWidth;
      // When the command dock wraps, keep the same world point at the top of the canvas.
      // Dock width changes only move the screen centre. Scaling on every shrink
      // loses zoom because the unchanged height caps the scale on expansion.
      if (prev && windowResized) {
        paletteFit = undefined;
        const cur = camRef.current;
        if (!resizeBase || cur.zoom !== resizeBase.applied) {
          // A responsive dock can reflow in a second observer callback. Only
          // window dimensions are stable across those separate layout passes.
          resizeBase = { width: windowWidth, height: windowHeight, zoom: cur.zoom, applied: cur.zoom };
        }
        const scale = Math.min(window.innerWidth / resizeBase.width, window.innerHeight / resizeBase.height);
        const zoom = clampModelZoom(resizeBase.zoom * scale, cur);
        if (Number.isFinite(zoom) && zoom !== cur.zoom) {
          resizeBase.applied = zoom;
          camRef.current = { ...cur, zoom };
          onCamChangeRef.current(camRef.current);
        }
      } else if (prev && !windowResized && next.width !== prev.width) {
        const cur = camRef.current;
        const placing = el.closest('.cad-workspace')?.querySelector(':scope > .symbol-palette');
        if (academyResized || (!placing && !paletteFit)) {
          // Opening, folding or closing a side panel (Layers, Properties, the Academy column …) keeps every point
          // of the drawing where it was on screen: the panel only covers or reveals an edge of the canvas, and
          // the view is not re-centred (bank-f-049 #4). A panel on the left also moves the canvas's left edge.
          // The main camera drives pane 0, which is half the width in the side-by-side layouts (computeTiledViewportRects).
          const half = tiledVportsRef.current === '2v' || tiledVportsRef.current === '4';
          const paneDelta = half ? Math.floor(next.width / 2) - Math.floor(prev.width / 2) : next.width - prev.width;
          const anchored = { ...cur, x: cur.x + (paneDelta / 2 + rect.left - left) / cur.zoom };
          camRef.current = anchored;
          onCamChangeRef.current(anchored);
        } else if (placing && !paletteFit && next.width < prev.width) {
          const fitted = Math.max(MIN_CAMERA_ZOOM, cur.zoom * next.width / prev.width);
          paletteFit = { zoom: cur.zoom, fitted };
          onCamChangeRef.current({ ...cur, zoom: fitted });
        } else if (!placing && paletteFit) {
          if (cur.zoom === paletteFit.fitted) onCamChangeRef.current({ ...cur, zoom: paletteFit.zoom });
          paletteFit = undefined;
        }
      } else if (prev && !windowResized && next.width === prev.width && next.height !== prev.height) {
        const cur = camRef.current;
        const anchored = { ...cur, y: cur.y + (prev.height - next.height) / (2 * cur.zoom) };
        const d = docRef.current;
        const bb = keepWholeRef.current && d.activeSpace === 'model' && (!d.tiledVports || d.tiledVports === 'single') ? documentBBox(d) : null;
        const kept = bb && isBBoxValid(bb) ? keepWholeOnShrink(bb, cur, anchored, prev, next) : null;
        // A longer Smart Dimension warning can take a row from an already dimensioned plate.
        // Keep the existing drawing in view when it fits, without changing the user's zoom.
        camRef.current = kept && keepWholeRef.current === 'pan' && bb
          ? (bb.maxY - bb.minY) * cur.zoom <= next.height ? { ...kept, zoom: cur.zoom } : anchored
          : kept ?? anchored;
        onCamChangeRef.current(camRef.current);
      }
      windowWidth = window.innerWidth;
      windowHeight = window.innerHeight;
      left = rect.left;
      // ResizeObserver also reports the initial measurement and fractional CSS changes.
      if (prev?.width === next.width && prev.height === next.height) return;
      prevSizeRef.current = next;
      setSize(next);
    };
    update(el.getBoundingClientRect());
    const sync = (rect = el.getBoundingClientRect()) => {
      const prev = prevSizeRef.current;
      if (windowWidth === window.innerWidth && windowHeight === window.innerHeight &&
          prev?.width === Math.max(100, Math.floor(rect.width)) &&
          prev.height === Math.max(100, Math.floor(rect.height))) return;
      // Publish both before React dispatches the placement event. Stable frames
      // take the fast path above without a state update or an extra render.
      flushSync(() => update(rect));
    };
    syncViewport.current = sync;
    layoutSyncRef.current = () => {
      const rect = el.getBoundingClientRect();
      const prev = prevSizeRef.current;
      const nextW = Math.max(100, Math.floor(rect.width));
      const nextH = Math.max(100, Math.floor(rect.height));
      if (
        windowWidth === window.innerWidth &&
        windowHeight === window.innerHeight &&
        prev?.width === nextW &&
        prev.height === nextH
      ) {
        return;
      }
      if (prev && (prev.width !== nextW || prev.height !== nextH)) {
        pendingSizeSyncRef.current = { width: nextW, height: nextH };
      }
      update(rect);
    };
    const ro = new ResizeObserver(() => sync());
    ro.observe(el);
    return () => {
      syncViewport.current = null;
      layoutSyncRef.current = null;
      ro.disconnect();
    };
  }, []);

  // Reconcile container size synchronously before PASS 1 paints when document changes mount/unmount bars
  // (e.g. toggling a layer shows/hides VisibilityStatus), avoiding a stale-size double scene paint.
  useLayoutEffect(() => {
    layoutSyncRef.current?.();
  }, [doc.layers, doc.entities, doc.activeSpace]);

  // Pane geometry helpers (identical coordinate system for Single & Split VPORTS!)
  const isHeavySingleModel =
    doc.activeSpace === 'model' &&
    (!doc.tiledVports || doc.tiledVports === 'single') &&
    isLargeDocumentForIndex(doc);

  const getPanes = (): TiledPaneRect[] => computeTiledViewportRects(doc.tiledVports, size.width, size.height, doc);

  const getPaneCamera = (pane: TiledPaneRect): CameraState => {
    if (pane.index === 0) return liveCameraRef.current ?? doc.camera;
    return paneCameras[pane.index] ?? pane.defaultCamera;
  };

  const getPaneAtScreen = (sp: Point2D): TiledPaneRect => {
    const panes = getPanes();
    const hit = panes.find((p) => sp.x >= p.x && sp.x <= p.x + p.w && sp.y >= p.y && sp.y <= p.y + p.h);
    return hit ?? panes[Math.min(activePaneIdx, panes.length - 1)] ?? panes[0];
  };

  const getActivePane = (): TiledPaneRect => {
    const panes = getPanes();
    return panes[Math.min(activePaneIdx, panes.length - 1)] ?? panes[0];
  };

  const paneScreenToWorld = (sp: Point2D, pane: TiledPaneRect): Point2D => {
    const scaleFix = typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M03_DPR_WRONG_DIVISOR') ? Math.max(window.devicePixelRatio || 1, 1.25) : 1;
    return screenToWorld(
      { x: (sp.x - pane.x) / scaleFix, y: (sp.y - pane.y) / scaleFix },
      getPaneCamera(pane),
      pane.w,
      pane.h,
    );
  };

  const paneWorldToScreen = (wp: Point2D, pane: TiledPaneRect): Point2D => {
    const local = worldToScreen(wp, getPaneCamera(pane), pane.w, pane.h);
    return { x: local.x + pane.x, y: local.y + pane.y };
  };

  // Post-commit test probe registration (stripped completely in production builds!)
  useLayoutEffect(() => {
    if (!TEST_HOOKS_ENABLED) return;
    recordTestOverlayCommit({
      snap: snap ? { kind: String(snap.kind ?? 'none'), point: { ...snap.point } } : null,
      selectionBox: selectionBox
        ? {
            startWorld: { ...selectionBox.startWorld },
            endWorld: { ...selectionBox.endWorld },
            crossing: selectionBox.crossing,
          }
        : null,
      activeGrip: activeGrip
        ? {
            entityId: activeGrip.entityId,
            gripIndex: Number(activeGrip.gripId) || 0,
            kind: activeGrip.isDynamic ? String(activeGrip.dynKind ?? 'dynamic') : 'standard',
            point: { ...activeGrip.point },
          }
        : null,
      hoveredId,
    });
  }, [snap, selectionBox, activeGrip, hoveredId]);

  useLayoutEffect(() => {
    if (!TEST_HOOKS_ENABLED) return;
    registerTestHookProviders({
      // Same sync as mouse input. A size change re-renders and re-registers these providers first.
      syncViewport: () => syncViewport.current?.(),
      worldToScreen: (wx: number, wy: number, paneIdx = 0) => {
        const panes = getPanes();
        const pane = panes.find((p) => p.index === paneIdx) ?? panes[0];
        if (!pane) return null;
        return paneWorldToScreen({ x: wx, y: wy }, pane);
      },
      screenToWorld: (sx: number, sy: number, paneIdx = 0) => {
        const panes = getPanes();
        const pane = panes.find((p) => p.index === paneIdx) ?? panes[0];
        if (!pane) return null;
        return paneScreenToWorld({ x: sx, y: sy }, pane);
      },
      paperToScreen: (mx: number, my: number) => {
        const layout = doc.activeSpace !== 'model' ? doc.layouts?.find((l) => l.id === doc.activeSpace) : undefined;
        if (!layout) return null;
        const pl = paperSheetPlacement(size.width, size.height, layout, paperView);
        return { x: pl.sx + mx * pl.pxPerMm, y: pl.sy + pl.sheetH - my * pl.pxPerMm, width: size.width, height: size.height };
      },
      getPaneRects: () => getPanes().map((p) => ({ index: p.index, x: p.x, y: p.y, w: p.w, h: p.h })),
      getConstraintBadges: () => {
        const pane = getActivePane();
        const paneCam = getPaneCamera(pane);
        // Same measured layout as drawing and hit-testing (estimated widths would place the boxes differently).
        const ctx = overlayCanvasRef.current?.getContext('2d');
        if (ctx) {
          ctx.save();
          ctx.font = BADGE_FONT_SANS;
        }
        const measured = getCachedConstraintBadges(
          doc,
          paneCam,
          pane.w,
          pane.h,
          (p) => worldToScreen(p, paneCam, pane.w, pane.h),
          ctx ? (t: string) => ctx.measureText(t).width : undefined,
        );
        if (ctx) ctx.restore();
        return measured.map((h) => ({
          constraintId: h.constraint.id,
          text: h.text,
          x: h.x + pane.x,
          y: h.y + pane.y,
          w: h.w,
          h: h.h,
          overflowCount: h.overflowCount,
        }));
      },
    });
  });

  // One solved preview feeds both the line and the length. The drawing stays untouched until the next click.
  const lineEnd = useMemo(() => {
    if (!activeGrip || activeCommand || activeGrip.isDynamic || doc.activeSpace !== 'model' ||
        (activeGrip.gripId !== 'p1' && activeGrip.gripId !== 'p2')) return null;
    const line = getEntityById(doc, activeGrip.entityId);
    if (line?.type !== 'line') return null;
    const moved = applyEntityGripMove(line, activeGrip.gripId, snap?.point ?? activeGrip.point);
    const entities = solveGripPreviewComponent(doc, line, moved);
    const preview = entities.find(e => e.id === line.id);
    return preview?.type === 'line' ? { entities, length: dist(preview.p1, preview.p2) } : null;
  }, [activeGrip, activeCommand, doc, snap, paperView, size.width, size.height]);

  // Model Space screen colours (black on the dark canvas, white on the light one) are set by the renderer itself
  // (`screenInkColor`), the same for the batched scene and the hover pass; the drawing keeps its colours.
  const sheetView = React.useContext(SheetViewContext);
  const viewDrag = useRef<Point2D | null>(null);
  const [panPreview, setPanPreview] = useState<CadDocument | null>(null);
  useEffect(() => {
    viewDrag.current = null;
    setPanPreview(null);
  }, [doc, sheetView?.inside]);
  const displayDoc = sheetView?.inside && panPreview ? panPreview : doc;

  // Overlay drawing helper — renders ONLY the lightweight interactive overlay canvas (< 0.3 ms!)
  const selectedWire = useMemo(() => selectedWireConnection(doc, selectedIds), [doc, selectedIds]);
  const wireNumbers = useMemo(() => selectedWireNumbers(doc, selectedIds), [doc, selectedIds]);
  const showWire = !modalOpen && !activeCommand && !selectionBox && doc.activeSpace === 'model';
  const wireOverlay = useMemo(() => showWire && selectedWire ? {
    markers: selectedWire.terminals.map(pin => ({ ...pin, terminal: true, kind: 'match' as const })),
  } : null, [showWire, selectedWire]);
  const drawOverlayRef = useRef<(camOverride?: CameraState | null) => void>(() => {});
  /** Pane under the mouse (index + zoom), updated on every pointer move */
  const hoverPaneRef = useRef<{ index: number; zoom: number } | null>(null);
  /** Active Paper Space viewport under the cursor when measuring through a sheet viewport. */
  const paperMeasureVpRef = useRef<PaperViewportScreenTransform | null>(null);
  const paperMeasureLockedVpIdRef = useRef<string | null>(null);
  const isPaperViewportMeasureCmd = (cmd: ActiveCommandState | null): boolean =>
    Boolean(cmd && (cmd.name === 'MEASUREGEOM' || cmd.name === 'DIST' || cmd.name === 'AREA' || cmd.name === 'ID'));
  const vpSnapDoc = (baseDoc: CadDocument, vp: PaperViewportScreenTransform): CadDocument => {
    if (!vp.frozenLayers.length) return baseDoc;
    const frozenSet = new Set(vp.frozenLayers.map((n) => n.toLowerCase()));
    return {
      ...baseDoc,
      layers: baseDoc.layers.map((l) => (frozenSet.has(l.name.toLowerCase()) ? { ...l, frozen: true } : l)),
    };
  };
  // a command started from the keyboard (no mouse move yet) never inherits the last session's pane
  useEffect(() => {
    hoverPaneRef.current = null;
    if (!isPaperViewportMeasureCmd(activeCommand)) {
      paperMeasureVpRef.current = null;
      paperMeasureLockedVpIdRef.current = null;
    } else if ((activeCommand?.points.length ?? 0) === 0) {
      paperMeasureLockedVpIdRef.current = null;
    }
  }, [activeCommand?.name, activeCommand?.mode, activeCommand?.points.length]);
  drawOverlayRef.current = (camOverride?: CameraState | null) => {
    const overlayCanvas = overlayCanvasRef.current;
    if (!overlayCanvas) return;
    const dpr = window.devicePixelRatio || 1;
    const ctx = ensureCanvasSize(overlayCanvas, size.width, size.height, dpr);
    if (!ctx) return;

    ctx.clearRect(0, 0, size.width, size.height);

    const activeCam = camOverride ?? liveCameraRef.current;
    const renderDoc = activeCam ? { ...displayDoc, camera: activeCam } : displayDoc;

    // Compute preview entities (active command OR active grip / dynamic block grip drag!)
    let previewEntities: typeof doc.entities = [];
    let typedPoint: Point2D | undefined;
    let rubberBands: { p1: Point2D; p2: Point2D; color?: string; dashed?: boolean }[] = [];

    const paperMeasureVp =
      doc.activeSpace !== 'model' && isPaperViewportMeasureCmd(activeCommand)
        ? paperMeasureVpRef.current
        : null;

    const effectiveCursor = doc.activeSpace !== 'model' ? ((sheetCommand || paperMeasureVp) && snap ? snap.point : cursorWorld) : liveInference ? liveInference.point : snap ? snap.point : cursorWorld;
    if (lineEnd) {
      previewEntities = lineEnd.entities;
    } else if (paperGrip && doc.activeSpace !== 'model') {
      const ghost = paperGripGhost(doc, paperGrip.grip.entityId, paperGrip.grip.gripId, paperGrip.at);
      if (ghost) previewEntities = [ghost];
    } else if (activeGrip && effectiveCursor) {
      const target = getEntityById(doc, activeGrip.entityId);
      if (target) {
        if (activeGrip.isDynamic && target.type === 'insert') {
          previewEntities = [applyDynamicGripAction(target, activeGrip.gripId, effectiveCursor, doc)];
        } else {
          const moved = applyEntityGripMove(target, activeGrip.gripId, effectiveCursor, doc);
          // Live parametric grip drag preview: component-scoped + compacted solve matching solveConstraintsSafe 1:1!
          previewEntities = solveGripPreviewComponent(doc, target, moved);
        }
        rubberBands = [{ p1: activeGrip.point, p2: effectiveCursor, color: '#f59e0b' }];
      }
    } else if (activeCommand && (doc.activeSpace === 'model' || paperPickCommand || sheetCommand || paperMeasureVp)) {
      // Sheet commands use paper millimetres. Measurements in a viewport use its model coordinates.
      // Null cursor (mouse over the command line): static previews stay visible (CALIBRATE's confirm ghost,
      // ARCTEXT/STROKEFONT/DIMAUTOSPACE options).
      // Pin highlight (WIRECONNECT) uses the same pick box as a click in the view under the cursor
      let viewZoom: number | undefined;
      if (effectiveCursor && activeCommand.name === 'WIRECONNECT' && doc.activeSpace === 'model') {
        const hp = hoverPaneRef.current;
        // live camera (zoom/pan in progress) for the main view, current pane camera for split views
        if (hp) viewZoom = hp.index === 0 ? (activeCam ?? doc.camera).zoom : (paneCameras[hp.index]?.zoom ?? hp.zoom);
        else if (activePaneIdx === 0) viewZoom = (activeCam ?? doc.camera).zoom;
        else {
          const panes = computeTiledViewportRects(doc.tiledVports, size.width, size.height, doc);
          const active = panes[Math.min(activePaneIdx, panes.length - 1)] ?? panes[0];
          viewZoom = (active.index === 0 ? (activeCam ?? doc.camera) : (paneCameras[active.index] ?? active.defaultCamera)).zoom;
        }
      }
      const prev = computeCommandPreviewInSpace(activeCommand, effectiveCursor, doc, viewZoom,
        editor ? { target: editor } : draft && sheetCommand ? { draft, commaMode, draftCursor: commandCursor?.current }
          : activeCommand.name === 'PLACEBLOCK' && cursorWorld ? { pointer: cursorWorld } : undefined);
      typedPoint = prev.typedPoint;
      previewEntities = prev.entities;
      rubberBands = prev.rubberBands;
    } else if (sketchDimEdit?.blockers?.length && doc.activeSpace === 'model') {
      // SKETCHDIM value box on a placed dimension: outline the dimension or rule in the way in red.
      rubberBands = sketchConflictBands(doc, sketchDimEdit.blockers);
    }

    const qmOverlay =
      quickMeasureActive && cursorWorld && cursorScreen && doc.activeSpace === 'model'
        ? computeQuickMeasure(cursorWorld, doc)
        : quickMeasureActive && cursorWorld && cursorScreen && paperMeasureVp
          ? computeQuickMeasure(cursorWorld, vpSnapDoc(doc, paperMeasureVp))
          : null;

    let lassoOrFence: { points: Point2D[]; mode: LassoMode } | null = null;
    if (
      activeCommand &&
      (activeCommand.name === 'LASSO' || activeCommand.name === 'FENCE') &&
      activeCommand.points.length >= 1
    ) {
      const pts = effectiveCursor ? [...activeCommand.points, effectiveCursor] : activeCommand.points;
      const lMode: LassoMode =
        activeCommand.name === 'FENCE' ? 'fence' : activeCommand.mode === 'window' ? 'lasso-window' : 'lasso-crossing';
      lassoOrFence = { points: pts, mode: lMode };
    }

    const ghostBlocks =
      activeCommand?.pendingBlockDef && activeCommand.pendingText && !renderDoc.blocks[activeCommand.pendingText]
        ? { ...renderDoc.blocks, [activeCommand.pendingText]: activeCommand.pendingBlockDef }
        : renderDoc.blocks;
    // A My Blocks entry also brings the blocks it holds (ghost shows them before the first stamp writes them).
    const overlayDoc =
      activeCommand?.pendingBlockDefs || ghostBlocks !== renderDoc.blocks
        ? { ...renderDoc, blocks: { ...ghostBlocks, ...(activeCommand?.pendingBlockDefs ?? {}) } }
        : renderDoc;

    let effectiveSelectionBox = selectionBox;
    let stretchOverlay: StretchCommandOverlay | null = null;
    if (activeCommand && doc.activeSpace === 'model') {
      if (activeCommand.name === 'STRETCH') {
        const boxes: BBox[] = [];
        let showLiveEntities = false;
        let showVertices = false;
        if (activeCommand.points.length === 0 && selectionBox && commandBoxRef.current) {
          boxes.push(bboxFromRect(selectionBox.startWorld, selectionBox.endWorld));
          showLiveEntities = true;
          showVertices = true;
        } else if (activeCommand.points.length === 1 && effectiveCursor) {
          effectiveSelectionBox = { startWorld: activeCommand.points[0], endWorld: effectiveCursor, crossing: true };
          boxes.push(bboxFromRect(activeCommand.points[0], effectiveCursor));
          showLiveEntities = true;
          showVertices = true;
        } else if (activeCommand.points.length === 2) {
          boxes.push(bboxFromRect(activeCommand.points[0], activeCommand.points[1]));
          showVertices = true;
        }
        if (boxes.length > 0) {
          const liveIds = showLiveEntities ? new Set(findStretchAffectedIds(doc, boxes)) : undefined;
          const vertices: Point2D[] = [];
          if (showVertices) {
            const targetSet = liveIds ?? (activeCommand.entityIds ? new Set(activeCommand.entityIds) : null);
            for (const e of doc.entities) {
              if (targetSet && !targetSet.has(e.id)) continue;
              if (!isEntityVisible(e, doc) || isEntityLocked(e, doc)) continue;
              collectStretchPointsInBoxes(e, boxes, vertices, 120);
              if (vertices.length >= 120) break;
            }
          }
          if ((liveIds && liveIds.size > 0) || vertices.length > 0) {
            stretchOverlay = { liveEntityIds: liveIds, vertices };
          }
        }
      } else if (activeCommand.name === 'MSTRETCH') {
        const clicks = activeCommand.clickPoints ?? [];
        const boxes: BBox[] = [];
        for (let i = 0; i + 1 < clicks.length; i += 2) {
          boxes.push(bboxFromRect(clicks[i], clicks[i + 1]));
        }
        let showLiveEntities = false;
        let showVertices = false;
        if (activeCommand.mode === 'WINDOWS') {
          showVertices = true;
          if (clicks.length % 2 === 0 && selectionBox && commandBoxRef.current) {
            boxes.push(bboxFromRect(selectionBox.startWorld, selectionBox.endWorld));
            showLiveEntities = true;
          } else if (clicks.length % 2 === 1 && effectiveCursor) {
            effectiveSelectionBox = { startWorld: clicks[clicks.length - 1], endWorld: effectiveCursor, crossing: true };
            boxes.push(bboxFromRect(clicks[clicks.length - 1], effectiveCursor));
            showLiveEntities = true;
          }
        } else if (activeCommand.mode === 'MOVE' && activeCommand.step === 0) {
          showVertices = true;
        }
        if (boxes.length > 0 && (showLiveEntities || showVertices)) {
          const liveIds = showLiveEntities ? new Set(findStretchAffectedIds(doc, boxes)) : undefined;
          const vertices: Point2D[] = [];
          if (showVertices) {
            const targetSet = liveIds ?? (activeCommand.entityIds ? new Set(activeCommand.entityIds) : null);
            for (const e of doc.entities) {
              if (targetSet && !targetSet.has(e.id)) continue;
              if (!isEntityVisible(e, doc) || isEntityLocked(e, doc)) continue;
              collectStretchPointsInBoxes(e, boxes, vertices, 120);
              if (vertices.length >= 120) break;
            }
          }
          if ((liveIds && liveIds.size > 0) || vertices.length > 0) {
            stretchOverlay = { liveEntityIds: liveIds, vertices };
          }
        }
      }
    }
    // FILLET / CHAMFER: show the first picked line (or only the picked edge of a polyline) as selected while the user
    // aims for the second. TRIM / EXTEND (Boundary): highlight the chosen boundary edge.
    if (!stretchOverlay && cornerTool && activeCommand?.entityIds?.length) {
      stretchOverlay = cornerPickEdge
        ? { extraEntities: [cornerPickEdge] }
        : { liveEntityIds: new Set(activeCommand.entityIds) };
    } else if (
      !stretchOverlay &&
      activeCommand &&
      (activeCommand.name === 'TRIM' || activeCommand.name === 'EXTEND') &&
      activeCommand.mode === 'LIMITED' &&
      activeCommand.entityIds?.length
    ) {
      stretchOverlay = { liveEntityIds: new Set(activeCommand.entityIds) };
    }
    // CENTERLINE: the same marking for the first picked line while the user aims for the second.
    if (!stretchOverlay) {
      const firstLine = centerLineFirstPick(activeCommand, doc);
      if (firstLine) stretchOverlay = { extraEntities: [firstLine] };
    }

    const edit = curvePicker && cursorWorld && !powerTrimRef.current ? curvePicker(cursorWorld) : null;
    renderCadOverlay(ctx, size.width, size.height, overlayDoc, {
      selectedIds,
      hoveredId: edit ? null : hoveredId,
      curveEdit: edit,
      hoveredGrip,
      activeGrip,
      previewEntities,
      referenceDirection,
      referenceAngleRad: typedReference === null ? undefined : typedReference * Math.PI / 180,
      previewDimStyles: activeCommand?.previewDimStyles,
      rubberBands,
      selectionBox: effectiveSelectionBox,
      // The typed target supersedes the cursor direction until the draft is cleared.
      typedPoint,
      snap: typedPoint ? null : snap,
      snapLabel: snap?.label ? __tr(snap.label, 'snap') : undefined,
      gripLabel: (name) => __tr(name, 'dynamicParam'),
      uiLang,
      cursorScreen,
      cursorWorld,
      basePoint: activeGrip ? activeGrip.point : activeCommand?.basePoint ?? null,
      activeCommand: activeCommand?.name ?? null,
      theme,
      showCrosshair: doc.activeSpace === 'model' && !panState.current && activeCommand?.name !== 'PAN',
      suppressCanvasDynHud: Boolean(onCommandInput && !doc.settings.suppressCursorBadges),
      quickMeasure: qmOverlay,
      paperMeasureVp,
      compareOverlay: compareOverlay ?? null,
      uxOverlay: uxOverlay ?? wireOverlay,
      uxSafeInsets,
      stretchOverlay,
      lassoOrFence,
      activePaneIdx,
      paneCameras,
      paperView,
      paperDrawing: sheetCommand && !!activeCommand && !isObjectPickStep(activeCommand),
      paperGrips: doc.activeSpace !== 'model' && !activeCommand
        ? paperGrips(doc, selectedIds).map((g) => ({
          point: g.point,
          hot: !!paperGrip && paperGrip.grip.entityId === g.entityId && paperGrip.grip.gripId === g.gripId,
        }))
        : undefined,
      inferredConstraints: typedPoint ? undefined : liveInference?.inferred,
      hoveredConstraintId,
      selectedConstraintId: selectedConstraintHit?.constraint.id ?? null,
    });

    // Screen-only visual markers on table cells with formula errors (never printed or exported).
    const tableDecimalSep = tableDefaultDecimalSeparator(doc.dimStyle?.decimalSeparator, uiLang);
    const activeEntities =
      doc.activeSpace === 'model'
        ? doc.entities
        : (doc.layouts?.find((l) => l.id === doc.activeSpace)?.paperEntities ?? []);
    const activeLayout = doc.activeSpace !== 'model' ? doc.layouts?.find((l) => l.id === doc.activeSpace) : undefined;
    const paperPl = activeLayout ? paperSheetPlacement(size.width, size.height, activeLayout, paperView) : null;
    const activePane = getActivePane();
    const cellCornerToScreen = (pt: Point2D): Point2D => {
      if (paperPl) {
        return { x: paperPl.sx + pt.x * paperPl.pxPerMm, y: paperPl.sy + paperPl.sheetH - pt.y * paperPl.pxPerMm };
      }
      const cam = activePane.index === 0 && activeCam ? activeCam : getPaneCamera(activePane);
      const local = worldToScreen(pt, cam, activePane.w, activePane.h);
      return { x: local.x + activePane.x, y: local.y + activePane.y };
    };
    for (const ent of activeEntities) {
      if (ent.type !== 'table' || !isEntityVisible(ent, doc)) continue;
      const diags = diagnoseTableFormulas(ent, { decimalSeparator: tableDecimalSep });
      if (diags.size === 0) continue;
      const isSelectedTable = selectedIds.has(ent.id);
      const isHoveredTable = hoveredTableError?.entityId === ent.id;
      ctx.save();
      for (const d of diags.values()) {
        const rect = tableCellWorldRect(ent, d.row, d.col);
        const tl = cellCornerToScreen({ x: rect.minX, y: rect.maxY });
        const br = cellCornerToScreen({ x: rect.maxX, y: rect.minY });
        const w = br.x - tl.x;
        const h = br.y - tl.y;
        if (w < 4 || h < 4) continue;
        // Subtle top-right red corner indicator on screen only
        const tri = Math.min(8, Math.max(4, Math.min(w, h) * 0.35));
        ctx.fillStyle = theme === 'dark' ? '#f87171' : '#dc2626';
        ctx.beginPath();
        ctx.moveTo(br.x - tri, tl.y);
        ctx.lineTo(br.x, tl.y);
        ctx.lineTo(br.x, tl.y + tri);
        ctx.closePath();
        ctx.fill();

        const isFocusedErr =
          (isHoveredTable && hoveredTableError?.row === d.row && hoveredTableError?.col === d.col) ||
          (isSelectedTable &&
            ((activeTableCell?.entityId === ent.id && activeTableCell.row === d.row && activeTableCell.col === d.col) ||
              (!activeTableCell && d === diags.values().next().value)));
        if (isSelectedTable || isFocusedErr) {
          ctx.strokeStyle = theme === 'dark' ? '#f87171' : '#dc2626';
          ctx.lineWidth = isFocusedErr ? 1.75 : 1;
          ctx.setLineDash([]);
          ctx.strokeRect(tl.x + 0.5, tl.y + 0.5, w - 1, h - 1);
        }
        if (isFocusedErr && d.causeCell && (d.causeCell.row !== d.row || d.causeCell.col !== d.col)) {
          const cRect = tableCellWorldRect(ent, d.causeCell.row, d.causeCell.col);
          const ctl = cellCornerToScreen({ x: cRect.minX, y: cRect.maxY });
          const cbr = cellCornerToScreen({ x: cRect.maxX, y: cRect.minY });
          ctx.strokeStyle = theme === 'dark' ? '#fbbf24' : '#d97706';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([4, 3]);
          ctx.strokeRect(ctl.x + 0.5, ctl.y + 0.5, cbr.x - ctl.x - 1, cbr.y - ctl.y - 1);
        }
      }
      ctx.restore();
    }
  };

  // Instant 120 FPS bitmap preview blit during pan drag & rapid wheel zoom on heavy drawings.
  // Plain per-render functions on purpose: a useCallback with rarely-changing deps keeps the whole render it was
  // created in alive (V8 shares one closure context per render), and with it that render's props. After closing
  // drawings, that kept every closed drawing in memory until the canvas was resized again.
  const paintFastScenePreview = (nextCam: CameraState) => {
    const canvas = canvasRefExternal.current;
    const snapCanvas = sceneSnapshotRef.current;
    const meta = sceneSnapshotMetaRef.current;
    if (!canvas || !snapCanvas || !meta || meta.width !== size.width || meta.height !== size.height) return;
    const dpr = window.devicePixelRatio || 1;
    const ctx = ensureCanvasSize(canvas, size.width, size.height, dpr);
    if (!ctx) return;

    ctx.fillStyle = theme === 'dark' ? '#12151c' : '#f8fafc';
    ctx.fillRect(0, 0, size.width, size.height);

    const scale = nextCam.zoom / meta.cam.zoom;
    const dx = (meta.cam.x - nextCam.x) * nextCam.zoom;
    const dy = -(meta.cam.y - nextCam.y) * nextCam.zoom;
    ctx.save();
    ctx.translate(size.width * 0.5 + dx, size.height * 0.5 + dy);
    ctx.scale(scale, scale);
    ctx.translate(-size.width * 0.5, -size.height * 0.5);
    ctx.drawImage(snapCanvas, 0, 0, size.width, size.height);
    ctx.restore();

    drawOverlayRef.current(nextCam);
  };

  const scheduleInteractivePreview = (nextCam: CameraState) => {
    liveCameraRef.current = nextCam;
    if (previewRafRef.current === null) {
      previewRafRef.current = window.requestAnimationFrame(() => {
        previewRafRef.current = null;
        if (liveCameraRef.current) {
          paintFastScenePreview(liveCameraRef.current);
        }
      });
    }
  };

  const commitLiveCamera = useCallback(() => {
    if (wheelSettleTimerRef.current !== null) {
      window.clearTimeout(wheelSettleTimerRef.current);
      wheelSettleTimerRef.current = null;
    }
    if (previewRafRef.current !== null) {
      window.cancelAnimationFrame(previewRafRef.current);
      previewRafRef.current = null;
    }
    const finalCam = liveCameraRef.current;
    if (finalCam) {
      liveCameraRef.current = null;
      onCamChangeRef.current(finalCam);
    }
  }, []);

  // Cleanup any pending RAFs / wheel settle timers on unmount
  useEffect(() => {
    return () => {
      if (wheelSettleTimerRef.current !== null) window.clearTimeout(wheelSettleTimerRef.current);
      if (previewRafRef.current !== null) window.cancelAnimationFrame(previewRafRef.current);
      if (overlayRafRef.current !== null) window.cancelAnimationFrame(overlayRafRef.current);
      if (mouseMoveRafRef.current !== null) window.cancelAnimationFrame(mouseMoveRafRef.current);
    };
  }, []);

  const updatePaneCamera = (paneIdx: number, cam: CameraState, interactive = false) => {
    if (paneIdx === 0) {
      if (interactive && isHeavySingleModel && sceneSnapshotRef.current && sceneSnapshotMetaRef.current) {
        scheduleInteractivePreview(cam);
        return;
      }
      liveCameraRef.current = null;
      onCameraChange(cam);
    } else {
      setPaneCameras((prev) => ({ ...prev, [paneIdx]: cam }));
    }
  };

  const previewBaseCount = activeCommand?.previewBaseCount;
  const rasterImageRev = useSyncExternalStore(subscribeRasterImageReady, getRasterImageReadyRev);
  // PASS 1: Scene Layer Render Effect — ONLY runs when geometry, camera, selection, theme, or viewport layout changes!
  // Moving the cursor, hovering, snapping, or drawing rubberbands NEVER triggers this pass!
  useEffect(() => {
    const pendingSize = pendingSizeSyncRef.current;
    if (pendingSize) {
      if (pendingSize.width !== size.width || pendingSize.height !== size.height) {
        return;
      }
      pendingSizeSyncRef.current = null;
    }
    const canvas = canvasRefExternal.current;
    if (!canvas) return;
    liveCameraRef.current = null;
    const dpr = window.devicePixelRatio || 1;
    const ctx = ensureCanvasSize(canvas, size.width, size.height, dpr);
    if (!ctx) return;

    const sceneDoc = previewBaseCount === undefined ? displayDoc : { ...displayDoc, entities: doc.entities.slice(0, previewBaseCount) };
    renderCadScene(ctx, size.width, size.height, sceneDoc, {
      selectedIds,
      hoveredId: null,
      hoveredGrip: null,
      activeGrip: null,
      previewEntities: [],
      rubberBands: [],
      selectionBox: null,
      snap: null,
      cursorScreen: null,
      cursorWorld: null,
      basePoint: null,
      activeCommand: null,
      theme,
      showCrosshair: false,
      quickMeasure: null,
      compareOverlay: compareOverlay ?? null,
      lassoOrFence: null,
      activePaneIdx,
      paneCameras,
      paperView,
      uiLang,
    });

    // Capture crisp bitmap snapshot for instant 120 FPS pan/zoom preview on large drawings
    if (isHeavySingleModel && typeof document !== 'undefined') {
      let snapCanvas = sceneSnapshotRef.current;
      if (!snapCanvas) {
        snapCanvas = document.createElement('canvas');
        sceneSnapshotRef.current = snapCanvas;
      }
      if (snapCanvas.width !== canvas.width || snapCanvas.height !== canvas.height) {
        snapCanvas.width = canvas.width;
        snapCanvas.height = canvas.height;
      }
      const snapCtx = snapCanvas.getContext('2d');
      if (snapCtx) {
        snapCtx.setTransform(1, 0, 0, 1, 0, 0);
        snapCtx.clearRect(0, 0, snapCanvas.width, snapCanvas.height);
        snapCtx.drawImage(canvas, 0, 0);
        sceneSnapshotMetaRef.current = {
          cam: { ...doc.camera },
          width: size.width,
          height: size.height,
          dpr,
          theme,
        };
      }
    } else {
      sceneSnapshotMetaRef.current = null;
    }
    if (TEST_HOOKS_ENABLED) {
      bumpTestPaintRevision(activePaneIdx);
    }
  }, [
    size,
    doc,
    previewBaseCount,
    selectedIds,
    theme,
    displayDoc,
    compareOverlay,
    activePaneIdx,
    paneCameras,
    paperView,
    canvasRefExternal,
    isHeavySingleModel,
    uiLang,
    localeRev, // a lazily loaded language redraws the PDF underlay labels once its texts arrive
    rasterImageRev, // newly decoded raster image data URLs redraw immediately without waiting for user input
  ]);

  // PASS 2: Lightweight Overlay Render Effect (RAF-coalesced) — crosshair, hover, grips, snap, rubberband, box select
  useEffect(() => {
    if (overlayRafRef.current !== null) {
      window.cancelAnimationFrame(overlayRafRef.current);
    }
    overlayRafRef.current = window.requestAnimationFrame(() => {
      overlayRafRef.current = null;
      drawOverlayRef.current();
      if (TEST_HOOKS_ENABLED) {
        bumpTestOverlayPaintRevision();
      }
    });
  }, [
    size,
    doc,
    selectedIds,
    hoveredId,
    hoveredTableError,
    activeTableCell,
    hoveredGrip,
    activeGrip,
    lineEnd,
    selectionBox,
    paperGrip,
    snap,
    __tr,
    cursorScreen,
    cursorWorld,
    draft,
    typedRotation,
    typedFactor,
    rectSize,
    dynDist,
    dynAng,
    commaMode,
    referenceDirection,
    activeCommand,
    theme,
    displayDoc,
    quickMeasureActive,
    activePaneIdx,
    paneCameras,
    paperView,
    liveInference,
    hoveredConstraintId,
    selectedConstraintHit,
    uxOverlay,
    uxSafeInsets,
    wireOverlay,
    sketchDimEdit,
  ]);

  // Smooth fade repaint loop ONLY while a transient post-action flash is active (< 1.5 s)
  useEffect(() => {
    const flash = uxOverlay?.flash;
    if (!flash) return;
    let rafId = 0;
    const tick = () => {
      drawOverlayRef.current();
      if (performance.now() - flash.startedAt < flash.durationMs + 50) {
        rafId = window.requestAnimationFrame(tick);
      }
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [uxOverlay?.flash]);

  const getLocalScreenPt = (e: React.MouseEvent): Point2D => {
    const rect = containerRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const findGripAtScreen = (sp: Point2D, pane: TiledPaneRect): ActiveGripState | null => {
    if (selectedIds.size === 0 || selectedIds.size > 40 || activeCommand) return null;
    for (const selId of selectedIds) {
      const e = getEntityById(doc, selId);
      if (!e || isEntityLocked(e, doc)) continue;
      // Check Dynamic Block grips FIRST (cyan diamonds/arrows/circles)
      if (e.type === 'insert') {
        for (const dg of getDynamicBlockGrips(e, doc)) {
          const gs = paneWorldToScreen(dg.point, pane);
          if (Math.hypot(gs.x - sp.x, gs.y - sp.y) <= 10) {
            return {
              entityId: dg.entityId,
              gripId: dg.gripId,
              point: dg.point,
              kind: 'vertex',
              label: dg.label,
              isDynamic: true,
              dynKind: dg.kind,
            };
          }
        }
      }
      // Take the nearest grip in reach, not the first: a dimension's value grip can sit close to its line grip.
      let best: ActiveGripState | null = null;
      let bestD = 8;
      for (const g of getEntityGrips(e, doc)) {
        const gs = paneWorldToScreen(g.point, pane);
        const d = Math.hypot(gs.x - sp.x, gs.y - sp.y);
        if (d <= bestD) {
          best = g;
          bestD = d;
        }
      }
      if (best) return best;
    }
    return null;
  };

  const selectHit = (hitId: string, shift: boolean) => {
    const clicked = getEntityById(doc, hitId);
    const unit = clicked ? selectionUnitKey(clicked) : undefined;
    const idsToToggle =
      unit
        ? doc.entities.filter((ent) => selectionUnitKey(ent) === unit).map((ent) => ent.id)
        : [hitId];
    // gruppe-navn-01: a group is picked whole; a second click on one of its objects, while the whole group is
    // selected, picks only that object (it stays in the group); other selected objects stay selected. Shift and Ctrl
    // clicks work as before.
    if (!shift && idsToToggle.length > 1 && idsToToggle.every((id) => selectedIds.has(id))) {
      const next = new Set(selectedIds);
      for (const id of idsToToggle) if (id !== hitId) next.delete(id);
      onSelectChange(next);
      return;
    }
    const next = new Set(selectedIds);
    if (shift) {
      const already = idsToToggle.every((id) => next.has(id));
      for (const id of idsToToggle) {
        if (already) next.delete(id);
        else next.add(id);
      }
    } else {
      for (const id of idsToToggle) next.add(id);
    }
    onSelectChange(next);
  };

  const findEntityAtWorld = (wp: Point2D, camZoom: number): string | null => {
    const zoom = Math.max(camZoom, MIN_CAMERA_ZOOM);
    return pickBestEntity(doc, wp, 8 / zoom, undefined, false, false, zoom)?.id ?? null;
  };

  /** Like findEntityAtWorld, but where a selected object lies exactly under the picked one (two objects on top of
   *  each other), Shift+click takes the selected one out instead of adding the other one. */
  const findShiftPickAtWorld = (wp: Point2D, camZoom: number): string | null => {
    const zoom = Math.max(camZoom, MIN_CAMERA_ZOOM);
    const best = pickBestEntity(doc, wp, 8 / zoom, undefined, false, false, zoom);
    if (!best || selectedIds.has(best.id)) return best?.id ?? null;
    const picked = pickBestEntity(doc, wp, 8 / zoom, (ent) => selectedIds.has(ent.id), false, false, zoom);
    const samePlace = picked &&
      Math.abs(entityDistanceToPoint(picked, wp, doc) - entityDistanceToPoint(best, wp, doc)) <= 1 / zoom;
    return samePlace ? picked.id : best.id;
  };

  // A sketch dimension's end grip drags the geometry it measures (App onGripCommit), so that geometry must not snap
  // to itself either. Worked out once per grip and drawing, not on every mouse move.
  const sketchGripExclude = useRef<{ doc: CadDocument; entityId: string; gripId: string; ids: Set<string> } | null>(null);
  const gripSnapExclude = (grip: ActiveGripState): Set<string> => {
    const c = sketchGripExclude.current;
    if (c && c.doc === doc && c.entityId === grip.entityId && c.gripId === grip.gripId) return c.ids;
    const via = sketchDimensionGripTarget(doc, grip.entityId, grip.gripId);
    const ids = via ? new Set([grip.entityId, via.entityId]) : new Set([grip.entityId]);
    sketchGripExclude.current = { doc, entityId: grip.entityId, gripId: grip.gripId, ids };
    return ids;
  };
  const gripSnap = (grip: ActiveGripState, wp: Point2D, zoom: number) =>
    resolveSnap(wp, buildSnapDoc(doc), zoom, grip.point,
      trackedPoints.current, gripSnapExclude(grip), hoveredLineRef.current);

  const finishGripMove = (grip: ActiveGripState, wp: Point2D, paneCam: CameraState) => {
    // Both click placement and drag-release use the event's pane/camera and a fresh snap.
    const freshGripSnap =
      typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M04_SNAP_DISABLED')
        ? { point: wp, kind: null }
        : gripSnap(grip, wp, paneCam.zoom);
    const rawTargetPt = freshGripSnap.point;
    const targetPt =
      typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M02_GRIP_DROP_OFFSET')
        ? { x: rawTargetPt.x + 25, y: rawTargetPt.y }
        : rawTargetPt;
    if (grip.isDynamic) onDynamicGripCommit(grip.entityId, grip.gripId, targetPt);
    else onGripCommit(grip.entityId, grip.gripId, targetPt);
    blockGripPress.current = null;
    setActiveGrip(null);
    setSnap(null);
    trackedPoints.current = [];
  };

  const findConstraintBadgeAtScreen = (sp: Point2D, pane: TiledPaneRect): ConstraintBadgeHit | null => {
    if (doc.settings.showConstraints === false || (doc.constraints?.length ?? 0) === 0) return null;
    const paneCam = getPaneCamera(pane);
    const localSp = { x: sp.x - pane.x, y: sp.y - pane.y };
    const ctx = overlayCanvasRef.current?.getContext('2d');
    let measureW: ((t: string) => number) | undefined;
    if (ctx) {
      ctx.save();
      ctx.font = BADGE_FONT_SANS;
      measureW = (t: string) => ctx.measureText(t).width;
    }
    // Always query badge cache in pane-local coordinates (matching renderModelPaneScene / renderModelPaneOverlay!)
    const hits = getCachedConstraintBadges(
      doc,
      paneCam,
      pane.w,
      pane.h,
      (p) => worldToScreen(p, paneCam, pane.w, pane.h),
      measureW,
    );
    if (ctx) ctx.restore();
    // A click inside a drawn badge always picks that badge; the 3 px tolerance only applies outside every badge and
    // then picks the nearest one, so a dense neighbour (or a "+N") can never steal the click.
    let near: ConstraintBadgeHit | null = null;
    let nearD = 3;
    for (let i = hits.length - 1; i >= 0; i--) {
      const h = hits[i];
      const dx = localSp.x < h.x ? h.x - localSp.x : localSp.x > h.x + h.w ? localSp.x - (h.x + h.w) : 0;
      const dy = localSp.y < h.y ? h.y - localSp.y : localSp.y > h.y + h.h ? localSp.y - (h.y + h.h) : 0;
      if (dx === 0 && dy === 0) return h;
      const d = Math.max(dx, dy);
      if (d < nearD || (near === null && d <= nearD)) {
        // Ties keep the badge found first (drawn on top).
        nearD = d;
        near = h;
      }
    }
    return near;
  };

  const applyBoxSelection = (box: BBox, crossing: boolean, shiftKey: boolean) => {
    const matched = new Set<string>(shiftKey ? Array.from(selectedIds) : []);
    const directIds = new Set<string>();
    const hitGroups = new Set<string>();
    const visitEnt = (ent: CadDocument['entities'][number], precomputedBBox?: BBox) => {
      if (!isEntityVisible(ent, doc)) return;
      if (entityMatchesBox(ent, box, crossing, doc, 0, precomputedBBox)) {
        const unit = selectionUnitKey(ent);
        if (unit) hitGroups.add(unit);
        else directIds.add(ent.id);
      }
    };
    // Large drawings: the index hits, plus every XLINE/RAY and block or XREF that draws one (reaching outside its box).
    boxSelectionCandidates(doc, box, visitEnt);
    for (const id of directIds) {
      if (shiftKey && selectedIds.has(id)) matched.delete(id);
      else matched.add(id);
    }
    for (const gid of hitGroups) {
      const members = doc.entities
        .filter((ent) => selectionUnitKey(ent) === gid && isEntityVisible(ent, doc))
        .map((ent) => ent.id);
      const allSelected = shiftKey && members.length > 0 && members.every((id) => selectedIds.has(id));
      for (const id of members) {
        if (allSelected) matched.delete(id);
        else matched.add(id);
      }
    }
    onSelectChange(matched);
  };

  const buildSnapDoc = (
    baseDoc: CadDocument,
    placingLeaderTip = false,
    cmd: ActiveCommandState | null = null,
  ): CadDocument => {
    // At the leader tip, snap to the contour by default. A deliberate one-shot snap still takes precedence.
    const mode = oneShotOsnap?.mode ?? (placingLeaderTip && baseDoc.settings.osnapEnabled ? 'nearest' : null);
    const withMode = mode
      ? {
          ...baseDoc,
          settings: {
            ...baseDoc.settings,
            osnapEnabled: true,
            osnapModes: {
              endpoint: mode === 'endpoint',
              midpoint: mode === 'midpoint',
              center: mode === 'center',
              geometricCenter: mode === 'geometricCenter',
              intersection: mode === 'intersection',
              quadrant: mode === 'quadrant',
              perpendicular: mode === 'perpendicular',
              tangent: mode === 'tangent',
              nearest: mode === 'nearest',
              node: mode === 'node',
              insertion: mode === 'insertion',
              extension: mode === 'extension',
              parallel: mode === 'parallel',
            },
          },
        }
      : baseDoc;
    return snapDocForCommandStep(withMode, cmd);
  };
  const placingLeaderTip = activeCommand?.name === 'PLACEENTITIES' && activeCommand.mode === 'LEADER' && activeCommand.step === 0;

  // ---- MVIEW: viewport placement directly on the Paper Space sheet (AGENTS.md §7.2) ----
  const paperLayout = doc.activeSpace === 'model' ? null : doc.layouts.find(l => l.id === doc.activeSpace) ?? null;
  const mviewLayout = activeCommand?.name === 'MVIEW' ? paperLayout : null;
  const newScale = activeCommand?.numbers?.[0] ?? 0;
  // VPLAYER step 0: click inside a viewport frame to choose it.
  const vplayerPickLayout =
    doc.activeSpace !== 'model' && activeCommand?.name === 'VPLAYER' && activeCommand.step === 0
      ? doc.layouts.find((l) => l.id === doc.activeSpace) ?? null
      : null;
  const paperPickAt = (screen: Point2D): { pt: Point2D; kind: string } | null => {
    if (!mviewLayout) return null;
    const tr = computePaperSheetTransform(size.width, size.height, mviewLayout, paperView);
    const raw = screenToPaperMm(screen, tr);
    const snap = snapPaperPoint(raw, mviewLayout, 8 / tr.pxPerMm);
    // Clamp to the sheet so the ghost shows exactly the point MVIEW will commit.
    const pt = { x: Math.min(tr.pw, Math.max(0, snap.point.x)), y: Math.min(tr.ph, Math.max(0, snap.point.y)) };
    return { pt, kind: snap.kind };
  };
  const paperGhost = (() => {
    if (!mviewLayout || !cursorScreen) return null;
    const tr = computePaperSheetTransform(size.width, size.height, mviewLayout, paperView);
    const pick = paperPickAt(cursorScreen);
    if (!pick) return null;
    const cur = paperMmToScreen(pick.pt, tr);
    const first = activeCommand?.points?.[0];
    let rect: { x: number; y: number; w: number; h: number } | null = null;
    let label = `${pick.pt.x.toFixed(0)}, ${pick.pt.y.toFixed(0)} mm`;
    if (first) {
      const a = paperMmToScreen(first, tr);
      rect = { x: Math.min(a.x, cur.x), y: Math.min(a.y, cur.y), w: Math.abs(cur.x - a.x), h: Math.abs(cur.y - a.y) };
      label = `${Math.abs(pick.pt.x - first.x).toFixed(0)} × ${Math.abs(pick.pt.y - first.y).toFixed(0)} mm`;
    }
    const frame = first && normalizePaperRect(first, pick.pt, mviewLayout);
    return { cursor: cur, rect, label, snapKind: pick.kind, overlap: frame && viewportOverlap(mviewLayout, frame) };
  })();

  const lastPointer = useRef<{ clientX: number; clientY: number } | null>(null);
  const processMouseMoveRef = useRef<(clientX: number, clientY: number, rect: DOMRect, resize?: boolean) => void>(() => {});
  processMouseMoveRef.current = (clientX, clientY, rect, resize = false) => {
    const sp: Point2D = { x: clientX - rect.left, y: clientY - rect.top };
    setCursorScreen(sp);
    // Reveal truncated instructions without making their text intercept drawing clicks.
    const banner = sheetBanner.current;
    if (banner && (sp.y < 60 || banner.hasAttribute('data-peek'))) {
      const box = banner.firstElementChild?.getBoundingClientRect();
      const bounds = banner.getBoundingClientRect();
      banner.toggleAttribute('data-peek', !!box && clientX >= box.left && clientX <= box.right &&
        clientY >= bounds.top && clientY <= bounds.bottom);
    }
    if (rotateDegrees && !referenceDirection && doc.settings.dynInput) {
      // The live angle follows drafting motion, but leave a clear path to its
      // editor. Hold only the HUD, never the snap point or the rotation preview.
      setAngleOrigin(prev => {
        if (!prev || resize) return sp;
        const { width, height, gap, margin } = angleHud;
        const dx = (sp.x - prev.x) * (prev.x + gap + width <= rect.width - margin ? 1 : -1);
        const dy = (sp.y - prev.y) * (prev.y + gap + height <= rect.height - margin ? 1 : -1);
        return dx >= -3 && dx <= gap + width && dy >= -3 && dy <= gap + height ? prev : sp;
      });
    }

    if (doc.activeSpace !== 'model') {
      const drag = paperDragRef.current;
      const dragLayout = drag || paperGrip ? doc.layouts?.find((l) => l.id === doc.activeSpace) : undefined;
      if ((drag || paperGrip) && dragLayout) {
        const pl = paperSheetPlacement(size.width, size.height, dragLayout, paperView);
        const mm = { x: (sp.x - pl.sx) / pl.pxPerMm, y: (pl.sy + pl.sheetH - sp.y) / pl.pxPerMm };
        setCursorWorld(mm);
        if (drag && Math.hypot(sp.x - drag.startScreen.x, sp.y - drag.startScreen.y) >= 4) drag.moved = true;
        const grip = drag ? drag.grip : paperGrip!.grip;
        if (grip) {
          // The grip follows the cursor and snaps to the sheet's other objects.
          const res = snapOnSheet(mm, dragLayout, pl.pxPerMm, new Set([grip.entityId]));
          setSnap(res);
          setPaperGrip({ grip, at: res.point, waiting: !drag });
          onCursorMove(res.point);
        } else if (drag?.moved) {
          // Left to right: window (wholly inside); right to left: crossing (touched), as in Model Space.
          setSelectionBox({ startWorld: drag.startMm, endWorld: mm, crossing: mm.x < drag.startMm.x });
          onCursorMove(mm);
        }
        return;
      }
      const pan = paperPanState.current;
      if (pan) {
        // Once the pointer has travelled, this is a pan — even if it comes back to where it started.
        if (Math.hypot(sp.x - pan.startScreen.x, sp.y - pan.startScreen.y) >= 4) pan.moved = true;
        // Compute now: the mouse may be released (ref cleared) before React runs the updater.
        const panX = pan.startPanX + (sp.x - pan.startScreen.x);
        const panY = pan.startPanY + (sp.y - pan.startScreen.y);
        setPaperView((prev) => ({ ...prev, panX, panY }));
      } else if (isPaperViewportMeasureCmd(activeCommand)) {
        const layout = doc.layouts?.find((l) => l.id === doc.activeSpace);
        if (layout) {
          const vp = resolvePaperViewportAtScreen(
            sp,
            size.width,
            size.height,
            doc,
            layout,
            paperView,
            paperMeasureLockedVpIdRef.current,
          );
          paperMeasureVpRef.current = vp;
          if (vp) {
            const wp = vp.toModel(sp);
            setCursorWorld(wp);
            onCursorMove(wp);
            const useOsnap =
              activeCommand &&
              !isObjectPickStep(activeCommand) &&
              !(activeCommand.name === 'MEASUREGEOM' && activeCommand.mode === 'QUICK');
            if (useOsnap) {
              const sdoc = vpSnapDoc(doc, vp);
              setSnap(resolveSnap(wp, sdoc, vp.zoom, activeCommand.basePoint ?? null, trackedPoints.current, undefined, null));
            } else {
              setSnap(null);
            }
          } else {
            setSnap(null);
          }
        }
      } else {
        // The cursor in paper millimetres: live ghosts of commands on the sheet and the X/Y of the status bar.
        const layout = doc.layouts?.find((l) => l.id === doc.activeSpace);
        if (layout) {
          const pl = paperSheetPlacement(size.width, size.height, layout, paperView);
          const mm = { x: (sp.x - pl.sx) / pl.pxPerMm, y: (pl.sy + pl.sheetH - sp.y) / pl.pxPerMm };
          setCursorWorld(mm);
          // A command drawing on the sheet snaps to the sheet's objects (OSNAP), else to its margin, title block and
          // viewport frames, all in paper millimetres.
          const res = sheetCommand && activeCommand && !isObjectPickStep(activeCommand) ? snapOnSheet(mm, layout, pl.pxPerMm) : null;
          setSnap(res);
          onCursorMove(res?.point ?? mm);
        }
      }
      return;
    }

    // Active pan drag (on whichever pane initiated the pan!)
    if (panState.current) {
      const dx = (sp.x - panState.current.startScreen.x) / panState.current.startCam.zoom;
      const dy = (sp.y - panState.current.startScreen.y) / panState.current.startCam.zoom;
      updatePaneCamera(
        panState.current.paneIdx,
        {
          ...panState.current.startCam,
          x: panState.current.startCam.x - dx,
          y: panState.current.startCam.y + dy,
        },
        true,
      );
      return;
    }

    // Always use the pane actually under the cursor during active commands so cross-pane VPORTS picks stay exact!
    const pane = activeGrip || selectionBox ? getActivePane() : getPaneAtScreen(sp);
    const paneCam = getPaneCamera(pane);
    const wp = paneScreenToWorld(sp, pane);
    // the view under the cursor: the pin highlight (WIRECONNECT) uses its zoom, exactly like a click there
    if (activeCommand?.name === 'WIRECONNECT') {
      const hp = hoverPaneRef.current;
      if (hp) {
        hp.index = pane.index;
        hp.zoom = paneCam.zoom;
      } else hoverPaneRef.current = { index: pane.index, zoom: paneCam.zoom };
    } else if (hoverPaneRef.current) hoverPaneRef.current = null; // a new WIRECONNECT never starts on a stale pane
    setCursorWorld(wp);

    // GAP-03: PowerTrim freehand drag stroke update during TRIM (locked to initial viewport pane)
    if (powerTrimRef.current) {
      const st = powerTrimRef.current;
      const allPanes = computeTiledViewportRects(doc.tiledVports, size.width, size.height, doc);
      const lockedPane = allPanes.find((p) => p.index === st.paneId) ?? getActivePane();
      const lockedWp = paneScreenToWorld(sp, lockedPane);
      const lastSp = st.screenPts[st.screenPts.length - 1];
      if (!st.moved && Math.hypot(sp.x - st.startScreen.x, sp.y - st.startScreen.y) >= 6) {
        st.moved = true;
      }
      const sampleStep = st.kind === 'sketch' ? 1.5 : 3;
      if (st.moved && Math.hypot(sp.x - lastSp.x, sp.y - lastSp.y) >= sampleStep) {
        st.pts.push(lockedWp);
        st.screenPts.push(sp);
        setPowerTrimTrail({ screenPts: [...st.screenPts], extendMode: st.extendMode, sketch: st.kind === 'sketch' });
      }
      onCursorMove(lockedWp, null);
      return;
    }

    // Selection box drag update
    if (selectionBox) {
      // A fresh drag supersedes a pending click-click box, including its direction.
      const { secondPress } = selectionBox;
      const restart = secondPress && dist(sp, paneWorldToScreen(secondPress, pane)) > 12;
      const startWorld = restart ? secondPress : selectionBox.startWorld;
      const startSp = paneWorldToScreen(startWorld, pane);
      const crossing = startingPartWindow
        ? activeCommand.mode === 'SELECT_C'
        : startingStretchWindow
          ? true
          : sp.x < startSp.x;
      setSelectionBox({ startWorld, endWorld: wp, crossing, secondPress: restart ? undefined : secondPress });
      onCursorMove(wp, null);
      return;
    }

    // Object-pick command steps (TRIM, OFFSET pick, DIMRADIUS, CENTERMARK, verb-noun SELECT, etc.)
    // and MEASUREGEOM Quick mode: bypass OSNAP / Polar / Ortho / Grid so hover & rim picks stay exact!
    if (
      activeCommand &&
      (isObjectPickStep(activeCommand) ||
        activeCommand.name === 'ZOOM' ||
        (activeCommand.name === 'MEASUREGEOM' && activeCommand.mode === 'QUICK'))
    ) {
      // ZOOM window corners are raw screen picks: OSNAP must not pull both corners onto one far-away point.
      setSnap(null);
      onCursorMove(wp, null);
      setHoveredGrip(null);
      const draggingStretchBox =
        (activeCommand.name === 'STRETCH' && activeCommand.points.length === 1) ||
        (activeCommand.name === 'MSTRETCH' && activeCommand.mode === 'WINDOWS' && (activeCommand.clickPoints?.length ?? 0) % 2 === 1);
      const curvePick = activeCommand.name === 'TRIM' || activeCommand.name === 'EXTEND';
      const clipPickTarget =
        activeCommand.blockXref?.kind === 'pick' && (activeCommand.name === 'XCLIP' || activeCommand.name === 'IMAGECLIP')
          ? activeCommand.name
          : null;
      setHoveredId(
        draggingStretchBox
          ? null
          : clipPickTarget
            ? (pickClipTarget(doc, wp, 8 / Math.max(paneCam.zoom, MIN_CAMERA_ZOOM), clipPickTarget)?.id ?? null)
            : curvePick
              ? pickBestEntity(doc, wp, 10 / Math.max(paneCam.zoom, MIN_CAMERA_ZOOM))?.id ?? null
              : findEntityAtWorld(wp, paneCam.zoom),
      );
      return;
    }

    // Acquire hovered line reference ONLY during active LINE/PLINE (live inference) or active PAR OSNAP
    const wantParallelRef =
      (Boolean(activeCommand) &&
        (activeCommand!.name === 'LINE' || activeCommand!.name === 'PLINE') &&
        Boolean(doc.settings.inferConstraints)) ||
      (Boolean(activeCommand || activeGrip) && doc.settings.osnapEnabled && doc.settings.osnapModes.parallel);
    if (wantParallelRef && !resize) {
      const hitId = findEntityAtWorld(wp, paneCam.zoom);
      if (hitId) {
        const hitEnt = getEntityById(doc, hitId);
        if (hitEnt && hitEnt.type === 'line') {
          hoveredLineRef.current = hitEnt;
        }
      }
      if (hoveredLineRef.current && !getEntityById(doc, hoveredLineRef.current.id)) {
        hoveredLineRef.current = null;
      }
    }

    // Active command or active grip -> run full OSNAP/Extended/Isoplane/Polar/Ortho/OTrack + Live Constraint Inference!
    if (activeCommand || activeGrip) {
      let res = activeGrip
        ? gripSnap(activeGrip, wp, paneCam.zoom)
        : resolveSnap(wp, buildSnapDoc(doc, placingLeaderTip, activeCommand), paneCam.zoom, activeCommand?.basePoint ?? null,
            trackedPoints.current, undefined, hoveredLineRef.current);
      // DIMANGULAR step 0: keep corner/vertex snaps (Endpoint, Intersection, direct Center) visible for 3-point mode,
      // but hide non-vertex snaps (Midpoint, Nearest, indirect arc-rim Center) when hovering a line or arc body.
      if (
        !activeGrip &&
        activeCommand?.name === 'DIMANGULAR' &&
        activeCommand.step === 0 &&
        activeCommand.mode !== 'VERTEX'
      ) {
        const angTol = 10 / Math.max(paneCam.zoom, MIN_CAMERA_ZOOM);
        if (!isAngularVertexSnap(res, wp, doc, angTol) && pickAngularTarget(doc, wp, angTol).kind !== 'none') {
          res = { point: wp, kind: null, label: '', guides: [] };
        }
      }
      setSnap(res);

      let effPoint = res.point;
      if (activeCommand && !activeCommand.pointModifier && doc.settings.inferConstraints) {
        const inf = inferLiveDrawingConstraints({
          commandName: activeCommand.name,
          commandStep: activeCommand.step,
          commandMode: activeCommand.mode,
          commandNumbers: activeCommand.numbers,
          commandPoints: activeCommand.points,
          polyVerts: activeCommand.polyVerts,
          basePoint: activeCommand.basePoint ?? null,
          cursorWorld: wp,
          snap: res,
          startSnap: activeCommand.startSnap ?? null,
          centerSnap: activeCommand.centerSnap ?? null,
          startWasTyped: Boolean(activeCommand.startWasTyped),
          centerWasTyped: Boolean(activeCommand.centerWasTyped),
          doc,
          zoom: paneCam.zoom,
          suppressed: ctrlHeldRef.current,
          suppressStartCoincident: Boolean(
            activeCommand.suppressedVertices?.includes(
              activeCommand.name === 'PLINE' && activeCommand.polyVerts && activeCommand.polyVerts.length > 0
                ? activeCommand.polyVerts.length - 1
                : 0,
            ),
          ),
          accumulatedPreviews: activeCommand.inferredPreviews,
          suppressedSegmentIndices: activeCommand.suppressedSegments,
          suppressedVertexIndices: activeCommand.suppressedVertices,
          hoveredLine: hoveredLineRef.current,
        });
        setLiveInference(inf);
        effPoint = inf.point;
      } else {
        setLiveInference(null);
      }

      onCursorMove(effPoint, res);

      // Acquire OTrack reference points when hovering strong OSNAP markers
      if (
        !resize && doc.settings.otrack &&
        res.kind &&
        ['endpoint', 'midpoint', 'center', 'quadrant', 'intersection', 'insertion'].includes(res.kind)
      ) {
        const list = trackedPoints.current;
        if (!list.some((p) => dist(p, res.point) < 1e-3)) {
          trackedPoints.current = [...list.slice(-3), res.point];
        }
      }
      setHoveredId(null);
      setHoveredTableError(null);
      setHoveredGrip(null);
      setHoveredConstraintId(null);
      return;
    }

    // Idle mode -> check constraint badges first, then grips & entity hover
    setSnap(null);
    setLiveInference(null);
    onCursorMove(wp, null);
    // A grip of a selected object wins over a constraint symbol drawn on top of it, so a corner stays reachable.
    const gripUnder = findGripAtScreen(sp, pane);
    const badgeHit = gripUnder ? null : findConstraintBadgeAtScreen(sp, pane);
    if (badgeHit) {
      setHoveredConstraintId(badgeHit.overflowCount ? null : badgeHit.constraint.id);
      setHoveredGrip(null);
      setHoveredId(null);
      setHoveredTableError(null);
      return;
    }
    setHoveredConstraintId(null);
    const grip = gripUnder;
    setHoveredGrip(grip);
    const nextHoverId = grip ? null : findEntityAtWorld(wp, paneCam.zoom);
    setHoveredId(nextHoverId);
    if (nextHoverId) {
      const ent = doc.entities.find((e) => e.id === nextHoverId);
      if (ent?.type === 'table') {
        const cell = tableCellAtWorldPoint(ent, wp);
        const diags = cell ? diagnoseTableFormulas(ent, { decimalSeparator: tableDefaultDecimalSeparator(doc.dimStyle?.decimalSeparator, uiLang) }) : null;
        if (cell && diags?.has(`${cell.row},${cell.col}`)) {
          setHoveredTableError((prev) =>
            prev && prev.entityId === ent.id && prev.row === cell.row && prev.col === cell.col
              ? prev
              : { entityId: ent.id, row: cell.row, col: cell.col },
          );
        } else {
          setHoveredTableError((prev) => (prev ? null : prev));
        }
      } else {
        setHoveredTableError((prev) => (prev ? null : prev));
      }
    } else {
      setHoveredTableError((prev) => (prev ? null : prev));
    }
  };

  // A stationary pointer emits no move when the canvas changes size. Reproject
  // the placement preview without adding tracking points or extending strokes.
  useLayoutEffect(() => {
    const pointer = lastPointer.current;
    if (!pointer || !containerRef.current || doc.activeSpace !== 'model' ||
        panState.current || powerTrimRef.current || selectionBox ||
        (!activeGrip && (!activeCommand || isObjectPickStep(activeCommand)))) return;
    const rect = containerRef.current.getBoundingClientRect();
    const { clientX, clientY } = pointer;
    if (clientX < rect.left || clientX >= rect.right || clientY < rect.top || clientY >= rect.bottom) return;
    processMouseMoveRef.current(clientX, clientY, rect, true);
  }, [size, lineEnd && doc.settings.ortho, lineEnd && doc.settings.osnapEnabled,
    lineEnd && doc.camera.zoom, lineEnd && doc.camera.x, lineEnd && doc.camera.y]);

  // Coalesce high-frequency (e.g. 1000 Hz) mousemove bursts to at most 1 hit-test / snap per display frame
  const dragView = (pt: Point2D) => {
    if (!viewDrag.current || !sheetView?.inside) return;
    const { pxPerMm } = computePaperSheetTransform(size.width, size.height, sheetView.layout, paperView);
    const dx = pt.x - viewDrag.current.x, dy = pt.y - viewDrag.current.y;
    if (Math.hypot(dx, dy) < 3) return;
    return panView(doc, sheetView.vp, { x: dx / pxPerMm, y: -dy / pxPerMm });
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (viewDrag.current && sheetView?.inside) {
      const next = dragView(getLocalScreenPt(e));
      setPanPreview(next ? updateView(doc, doc.activeSpace, next, true) : null);
      return;
    }
    const modHeld = e.ctrlKey || e.metaKey;
    if (ctrlHeldRef.current !== modHeld) {
      ctrlHeldRef.current = modHeld;
      setCtrlHeld(modHeld);
    }
    pendingMouseRef.current = { clientX: e.clientX, clientY: e.clientY };
    lastPointer.current = pendingMouseRef.current;
    if (mouseMoveRafRef.current === null) {
      mouseMoveRafRef.current = window.requestAnimationFrame(() => {
        mouseMoveRafRef.current = null;
        const pt = pendingMouseRef.current;
        pendingMouseRef.current = null;
        if (!pt || !containerRef.current) return;
        const rect = containerRef.current.getBoundingClientRect();
        syncViewport.current?.(rect);
        processMouseMoveRef.current(pt.clientX, pt.clientY, rect);
      });
    }
  };

  const paperPickCommand =
    doc.activeSpace !== 'model' &&
    !!activeCommand &&
    (((activeCommand.name === 'ATTEDIT' || activeCommand.name === 'WBLOCK') && activeCommand.blockXref?.kind === 'pick') ||
      activeCommand.blockXref?.kind === 'attdef' ||
      (activeCommand.name === 'LIST' && activeCommand.mode === 'SELECT'));
  // papirrum-skriv: a command that works on the sheet's own objects gets its clicks in paper millimetres.
  const sheetCommand = runsOnSheet(doc, activeCommand?.name) ||
    (doc.activeSpace !== 'model' && activeCommand?.name === 'UX_PICK' && activeCommand.mode === 'mtext-point');
  /** OSNAP on the sheet's objects, else the sheet's own corners, margin, title block and viewport frames. */
  const snapOnSheet = (mm: Point2D, layout: LayoutConfig, pxPerMm: number, exclude?: ReadonlySet<string>): SnapResult => {
    const view = paperSpaceView(doc);
    const res = resolveSnap(mm, buildSnapDoc(view ?? doc, false, activeCommand), pxPerMm, activeCommand?.basePoint ?? null,
      [], exclude, null);
    if (res.kind && res.kind !== 'grid') return res;
    if (!doc.settings.osnapEnabled) return res;
    const sheet = snapPaperPoint(mm, layout, 8 / pxPerMm);
    return sheet.kind === 'corner' ? { ...res, point: sheet.point, kind: 'endpoint' } : res;
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    // A field in Properties or another side panel still has the focus: save its value on the object it was typed for
    // before this press can select something else. The press is then a fresh click on the drawing, never the end of a
    // grip edit that was live before the user went to the panel (egenskaber-klik-flytter-01).
    const leftPanelField = e.button === 0 && finishSidePanelEdit(document.activeElement as HTMLElement | null);
    const selectedByLastPress = pressSelectedRef.current;
    if (e.button === 0) pressSelectedRef.current = false;
    // Shift+click only changes the selection (shift-klik-fravaelg-01): it never places a grip that is live, so a live
    // grip is dropped and the object keeps its shape.
    const shiftPick = e.button === 0 && e.shiftKey;
    const liveGrip = leftPanelField || shiftPick ? null : activeGrip;
    if (activeGrip && !liveGrip) {
      blockGripPress.current = null;
      setActiveGrip(null);
      setSnap(null);
      trackedPoints.current = [];
    }
    setContextMenu(null);
    setOsnapMenu(null);
    if (osnapMenu) return;
    // FR-018: Palm rejection — ignore single-finger touch drawing clicks when stylusOnlyDraw is enabled
    if (doc.settings.stylusOnlyDraw && lastPointerTypeRef.current === 'touch' && e.button === 0) {
      return;
    }
    const sp = getLocalScreenPt(e);

    // Paper Space interaction: route ZW (Zoom Window) clicks to the active ZOOM command; otherwise pan!
    if (doc.activeSpace !== 'model' && !(typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M14_PAPER_SPACE_ALLOW_DRAW'))) {
      if (sheetView?.inside && (e.button === 0 || e.button === 1)) {
        const tr = computePaperSheetTransform(size.width, size.height, sheetView.layout, paperView);
        const point = screenToPaperMm(sp, tr);
        if (viewAt([sheetView.vp], point)) {
          if (!sheetView.vp.locked) viewDrag.current = sp;
        } else if (e.detail >= 2 && e.button === 0) sheetView.leave();
        e.preventDefault();
        return;
      }
      if (e.button === 0 && activeCommand?.name === 'ZOOM') {
        onCommandPoint(sp, 1);
        return;
      }
      // MVIEW: click two corners directly on the sheet (sheet millimetres, snapped to margins/viewports)
      const paperPick = e.button === 0 ? paperPickAt(sp) : null;
      if (paperPick) {
        onCommandPoint(paperPick.pt, 1);
        return;
      }
      if (e.button === 0 && vplayerPickLayout) {
        const tr = computePaperSheetTransform(size.width, size.height, vplayerPickLayout, paperView);
        onCommandPoint(screenToPaperMm(sp, tr), 1);
        return;
      }
      // Inquiry commands on a sheet (MEASUREGEOM / DIST / AREA / ID): map click through the viewport into true model scale!
      if (e.button === 0 && isPaperViewportMeasureCmd(activeCommand)) {
        const layout = doc.layouts?.find((l) => l.id === doc.activeSpace);
        if (layout) {
          const vp = resolvePaperViewportAtScreen(
            sp,
            size.width,
            size.height,
            doc,
            layout,
            paperView,
            paperMeasureLockedVpIdRef.current,
          );
          paperMeasureVpRef.current = vp;
          if (vp) {
            if ((activeCommand!.points.length ?? 0) === 0 && activeCommand!.mode !== 'QUICK') {
              paperMeasureLockedVpIdRef.current = vp.id;
            }
            const rawModel = vp.toModel(sp);
            const useOsnap =
              !isObjectPickStep(activeCommand!) &&
              !(activeCommand!.name === 'MEASUREGEOM' && activeCommand!.mode === 'QUICK');
            const snapRes = useOsnap
              ? resolveSnap(rawModel, vpSnapDoc(doc, vp), vp.zoom, activeCommand!.basePoint ?? null, trackedPoints.current, undefined, null)
              : null;
            onCommandPoint(snapRes ? snapRes.point : rawModel, 10 / Math.max(vp.zoom, 1e-6));
          }
        }
        return;
      }
      // Block fields on a layout (title blocks live here): ATTEDIT picks and ATTDEF placement get the
      // click mapped to paper millimetres instead of starting a pan.
      if (e.button === 0 && (paperPickCommand || sheetCommand)) {
        const layout = doc.layouts?.find((l) => l.id === doc.activeSpace);
        if (layout) {
          const pl = paperSheetPlacement(size.width, size.height, layout, paperView);
          const mm = { x: (sp.x - pl.sx) / pl.pxPerMm, y: (pl.sy + pl.sheetH - sp.y) / pl.pxPerMm };
          // "Select objects" of a sheet command (MOVE, COPY, ROTATE, ERASE): a drag is a box, as in Model Space;
          // a click without moving picks at that point when the mouse is released.
          if (sheetCommand && activeCommand?.mode === 'SELECT' && isObjectPickStep(activeCommand)) {
            paperDragRef.current = { startScreen: sp, startMm: mm, grip: null, moved: false, command: true };
            return;
          }
          const snapped = sheetCommand && activeCommand && !isObjectPickStep(activeCommand) ? snapOnSheet(mm, layout, pl.pxPerMm) : null;
          onCommandPoint(snapped?.point ?? mm, 6 / pl.pxPerMm);
          return;
        }
      }
      setSheetHint(false);
      // papirrum-skriv trin 3: the middle button, Space + drag and PAN pan the sheet.
      if (e.button === 1 || (e.button === 0 && (spacePanRef.current || activeCommand?.name === 'PAN'))) {
        if (spacePanRef.current) spacePanRef.current.dragged = true;
        e.preventDefault();
        paperPanState.current = { startScreen: sp, startPanX: paperView.panX, startPanY: paperView.panY };
        return;
      }
      const sheetLayout = doc.layouts?.find((l) => l.id === doc.activeSpace);
      if (e.button === 0 && !activeCommand && sheetLayout) {
        const pl = paperSheetPlacement(size.width, size.height, sheetLayout, paperView);
        const mm = { x: (sp.x - pl.sx) / pl.pxPerMm, y: (pl.sy + pl.sheetH - sp.y) / pl.pxPerMm };
        // A grip taken with a click: this click puts it down.
        if (paperGrip?.waiting) {
          onGripCommit(paperGrip.grip.entityId, paperGrip.grip.gripId, paperGrip.at);
          setPaperGrip(null);
          setSnap(null);
          return;
        }
        let grip: PaperGrip | null = null;
        let bestD = 8;
        // Shift or Ctrl + click always adds or removes the object, even on one of its grips.
        const toggling = e.shiftKey || e.ctrlKey || e.metaKey;
        for (const g of toggling ? [] : paperGrips(doc, selectedIds)) {
          const d = Math.hypot(pl.sx + g.point.x * pl.pxPerMm - sp.x, pl.sy + pl.sheetH - g.point.y * pl.pxPerMm - sp.y);
          if (d <= bestD) {
            grip = g;
            bestD = d;
          }
        }
        paperDragRef.current = { startScreen: sp, startMm: mm, grip, moved: false };
        if (grip) setPaperGrip({ grip, at: grip.point, waiting: false });
        return;
      }
      if (e.button === 0) {
        // Another command waits (e.g. VIEW): a left drag still pans the sheet.
        paperPanState.current = { startScreen: sp, startPanX: paperView.panX, startPanY: paperView.panY };
      }
      return;
    }

    const clickedPane = getPaneAtScreen(sp);
    const pane = activeCommand || liveGrip || selectionBox ? getActivePane() : clickedPane;
    if (clickedPane.index !== activePaneIdx && !liveGrip && !selectionBox) {
      setActivePaneIdx(clickedPane.index);
    }
    const targetPane = !liveGrip && !selectionBox ? clickedPane : pane;
    const paneCam = getPaneCamera(targetPane);

    // Middle mouse button -> pan (or double-click middle mouse -> Zoom Extents!)
    if (e.button === 1 || (e.button === 0 && activeCommand?.name === 'PAN')) {
      e.preventDefault();
      if (e.button === 1) {
        const now = Date.now();
        if (now - lastMiddleClickTime.current < 320) {
          if (targetPane.index === 0) onZoomExtents();
          else setPaneCameras((prev) => { const n = { ...prev }; delete n[targetPane.index]; return n; });
          lastMiddleClickTime.current = 0;
          return;
        }
        lastMiddleClickTime.current = now;
      }
      panState.current = { paneIdx: targetPane.index, startScreen: sp, startCam: { ...paneCam } };
      return;
    }

    // Right click handled by onContextMenu / finish
    if (e.button === 2) return;

    const wp = paneScreenToWorld(sp, targetPane);
    const pickTol = 10 / Math.max(paneCam.zoom, MIN_CAMERA_ZOOM);
    if (liveCameraRef.current) commitLiveCamera();

    // Finish active grip move (standard OR Dynamic Block stretch/rotate!)
    if (liveGrip) {
      // SKETCHDIM: the first click of a double-click on a selected dimension picks its text grip; the second
      // click (no movement) opens the dimension's value box instead of committing an unchanged grip move.
      if (e.detail >= 2 && onSketchDimValue && doc.activeSpace === 'model' && !activeCommand) {
        const gripDim = getEntityById(doc, liveGrip.entityId);
        const gripSp = paneWorldToScreen(liveGrip.point, targetPane);
        if (gripDim?.type === 'dimension' && Math.hypot(gripSp.x - sp.x, gripSp.y - sp.y) <= 6 &&
            sketchTargetFromDimension(doc, gripDim)) {
          blockGripPress.current = null;
          setActiveGrip(null);
          setSnap(null);
          trackedPoints.current = [];
          setSelectedConstraintHit(null);
          setSketchDimEdit({ dimId: gripDim.id, error: null });
          return;
        }
      }
      // An object that was already selected: the first press of a double-click on its grip made the grip live. The
      // second press (no movement) opens the object's edit instead of finishing an unchanged grip move.
      if (e.detail >= 2 && e.button === 0 && !e.shiftKey && !e.ctrlKey && !e.metaKey && onDoubleClickEdit && !activeCommand) {
        const gripSp = paneWorldToScreen(liveGrip.point, targetPane);
        if (Math.hypot(gripSp.x - sp.x, gripSp.y - sp.y) <= 6 && onDoubleClickEdit(liveGrip.entityId, wp, pickTol)) {
          e.preventDefault();
          blockGripPress.current = null;
          setActiveGrip(null);
          setSnap(null);
          trackedPoints.current = [];
          return;
        }
      }
      finishGripMove(liveGrip, wp, paneCam);
      return;
    }

    // Active command click
    if (activeCommand) {
      // A reference draft still needs Enter. A click must not finish the
      // measurement and turn that draft into a target angle instead.
      if (needsReferenceAngle && commandDraft && e.button === 0) return;
      if (typedRotation !== null && e.button === 0) {
        if (cliAngle !== null) submitCommandDraft?.();
        else commitDynInput();
        return;
      }
      if ((cursorKind === 'factor' || scaleRefLengthHud) && typedFactor !== null && e.button === 0) {
        if (commandDraft) submitCommandDraft?.();
        else commitDynInput();
        return;
      }
      // SKETCH: hold the left button and drag to draw freehand; a plain click still adds a point.
      if (activeCommand.name === 'SKETCH' && !activeCommand.mode && onCommandStroke) {
        // The drag skips the normal snap update on mouse move. Release its last
        // snap now so the crosshair tracks the freehand stroke on screen.
        setSnap(null);
        setLiveInference(null);
        powerTrimRef.current = {
          pts: [wp],
          screenPts: [sp],
          startScreen: sp,
          pickTol,
          extendMode: false,
          moved: false,
          paneId: clickedPane.index,
          kind: 'sketch',
        };
        return;
      }
      // GAP-03: In TRIM (outside FENCE mode), arm PowerTrim drag so click trims single segment & drag trims continuously!
      if (activeCommand.name === 'TRIM' && !activeCommand.mode && onPowerTrim) {
        powerTrimRef.current = {
          pts: [wp],
          screenPts: [sp],
          startScreen: sp,
          pickTol,
          extendMode: e.shiftKey,
          moved: false,
          paneId: clickedPane.index,
        };
        return;
      }
      if (selectionBox && commandBoxPinnedRef.current && activeCommand.mode === 'SELECT') {
        commandBoxPinnedRef.current = false;
        const wasShift = e.shiftKey || commandBoxShiftRef.current;
        commandBoxShiftRef.current = false;
        const startSp = paneWorldToScreen(selectionBox.startWorld, targetPane);
        const meta: CommandPointMeta | undefined =
          Math.hypot(sp.x - startSp.x, sp.y - startSp.y) > 3
            ? {
                selectBoxTo: wp,
                selectBoxCrossing: sp.x < startSp.x,
                ...(wasShift ? { shiftKey: true } : {}),
              }
            : wasShift
              ? { shiftKey: true }
              : undefined;
        onCommandPoint(selectionBox.startWorld, pickTol, meta);
        setSelectionBox(null);
        return;
      }
      if (commandBoxRef.current) {
        commandBoxRef.current = false;
        commandBoxShiftRef.current = false;
        setSelectionBox(null);
      }
      if (startingPartWindow || startingStretchWindow || (activeCommand.mode === 'SELECT' && isObjectPickStep(activeCommand) && !findEntityAtWorld(wp, paneCam.zoom))) {
        // Empty spot in a "select objects" step (or STRETCH/MSTRETCH window corner): drag = box, plain click = click-click box or corner/pick.
        commandBoxRef.current = true;
        commandBoxShiftRef.current = e.shiftKey;
        setSelectionBox({ startWorld: wp, endWorld: wp, crossing: startingStretchWindow });
        return;
      }
      const modHeld = e.ctrlKey || e.metaKey;
      if (isObjectPickStep(activeCommand) || activeCommand.name === 'ZOOM') {
        // Object-pick step: pass raw world click coordinate so OSNAP never hijacks rim picks,
        // while preserving Ctrl/Cmd suppression for FILLET/CHAMFER corner inference and Shift for deselect!
        const pickMeta: CommandPointMeta | undefined =
          modHeld || e.shiftKey
            ? { ...(modHeld ? { suppressConstraints: true } : {}), ...(e.shiftKey ? { shiftKey: true } : {}) }
            : undefined;
        onCommandPoint(wp, pickTol, pickMeta);
      } else {
        // Point-entry step: resolve snap freshly against THIS clicked pane's camera & honor one-shot OSNAP override!
        const cmdSnapDoc = buildSnapDoc(doc, placingLeaderTip, activeCommand);
        const freshSnap: SnapResult =
          typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M04_SNAP_DISABLED')
            ? { point: wp, kind: null, label: '', guides: [] }
            : resolveSnap(
              wp,
              cmdSnapDoc,
              paneCam.zoom,
              activeCommand.basePoint ?? null,
              trackedPoints.current,
              undefined,
              hoveredLineRef.current,
            );
        let commitPt = freshSnap.point;
        let inferredPreviews: InferredConstraintPreview[] | undefined;
        if (doc.settings.inferConstraints && !modHeld && !activeCommand.pointModifier) {
          const validHoveredLine =
            hoveredLineRef.current && getEntityById(doc, hoveredLineRef.current.id)
              ? hoveredLineRef.current
              : null;
          const freshInf = inferLiveDrawingConstraints({
            commandName: activeCommand.name,
            commandStep: activeCommand.step,
            commandMode: activeCommand.mode,
            commandNumbers: activeCommand.numbers,
            commandPoints: activeCommand.points,
            polyVerts: activeCommand.polyVerts,
            basePoint: activeCommand.basePoint ?? null,
            cursorWorld: wp,
            snap: freshSnap,
            startSnap: activeCommand.startSnap ?? null,
            centerSnap: activeCommand.centerSnap ?? null,
            startWasTyped: Boolean(activeCommand.startWasTyped),
            centerWasTyped: Boolean(activeCommand.centerWasTyped),
            doc,
            zoom: paneCam.zoom,
            suppressed: false,
            suppressStartCoincident: Boolean(
              activeCommand.suppressedVertices?.includes(
                activeCommand.name === 'PLINE' && activeCommand.polyVerts && activeCommand.polyVerts.length > 0
                  ? activeCommand.polyVerts.length - 1
                  : 0,
              ),
            ),
            accumulatedPreviews: activeCommand.inferredPreviews,
            suppressedSegmentIndices: activeCommand.suppressedSegments,
            suppressedVertexIndices: activeCommand.suppressedVertices,
            hoveredLine: validHoveredLine,
          });
          commitPt = freshInf.point;
          inferredPreviews = freshInf.inferred;
        }
        onCommandPoint(commitPt, pickTol, {
          endSnap: freshSnap,
          rawWorldPt: wp,
          snapAperture: snapApertureWorld(paneCam.zoom),
          pointer: wp,
          inferredPreviews,
          suppressConstraints: modHeld,
        });
      }
      trackedPoints.current = [];
      return;
    }

    // Wait for release: this could be the second corner, a part pick or the start of a new drag.
    if (selectionBox) {
      setSelectionBox({ ...selectionBox, secondPress: wp });
      return;
    }

    // SKETCHDIM (Preview): double-click a dimension on one line / polyline edge to type its value in place.
    if (e.detail >= 2 && onSketchDimValue && doc.activeSpace === 'model') {
      const tol = 8 / Math.max(paneCam.zoom, MIN_CAMERA_ZOOM);
      const dimHit = pickBestEntity(doc, wp, tol, (x) => x.type === 'dimension' && isEntityVisible(x, doc), false, false, paneCam.zoom);
      if (dimHit?.type === 'dimension' && sketchTargetFromDimension(doc, dimHit)) {
        setSelectedConstraintHit(null);
        setSketchDimEdit({ dimId: dimHit.id, error: null });
        onSelectChange(new Set([dimHit.id]));
        return;
      }
    }
    setSketchDimEdit(null);

    // Interactive Constraint Badge click: edit dimensional value inline OR select/delete geometric constraint!
    // A grip of a selected object under the cursor wins over a constraint symbol drawn on top of it.
    const badgeHit = findGripAtScreen(sp, targetPane) ? null : findConstraintBadgeAtScreen(sp, targetPane);
    if (badgeHit) {
      if (badgeHit.overflowCount && badgeHit.overflowConstraintIds?.length && onShowHiddenConstraints) {
        setSelectedConstraintHit(null);
        onShowHiddenConstraints(badgeHit.overflowConstraintIds);
        return;
      }
      // Click = select the constraint (Delete removes it). Double-click a dimension (or click its field) to edit.
      const again = selectedConstraintHit?.constraint.id === badgeHit.constraint.id;
      setSelectedConstraintHit(badgeHit);
      setBadgeEditError(null);
      if (badgeHit.dimensional) {
        const c = badgeHit.constraint;
        setBadgeEditExpr(
          c.expression?.trim() ||
            c.parameterName?.trim() ||
            (c.targetValue !== undefined ? String(c.targetValue) : ''),
        );
        if (again || e.detail >= 2) focusNewField(() => badgeInputRef.current, true);
      }
      return;
    }
    setSelectedConstraintHit(null);
    setBadgeEditError(null);

    // The second press of a double-click on an object the first press just selected: the object is selected, and this
    // press must not pick up its grip (a short text or a block's insertion point lies right under the cursor). Two
    // separate clicks still make a grip live on purpose.
    // A double-click on a text, dimension, leader, table or block field opens the edit it already has (a field in
    // Properties or ATTEDIT). Shift/Ctrl keep adding to the selection. The press never reaches the grips below.
    // preventDefault keeps the browser from taking the focus back from that field.
    if (e.detail >= 2 && e.button === 0 && !e.shiftKey && !e.ctrlKey && !e.metaKey && onDoubleClickEdit) {
      const editId = findEntityAtWorld(wp, paneCam.zoom);
      if (editId && onDoubleClickEdit(editId, wp, pickTol)) {
        e.preventDefault();
        return;
      }
    }
    if (e.detail >= 2 && selectedByLastPress) {
      // A double-click on an object of a group: the first press picked the group, the second picks the object.
      const inGroup = e.button === 0 && !e.shiftKey ? findEntityAtWorld(wp, paneCam.zoom) : null;
      if (inGroup && getEntityById(doc, inGroup)?.groupId) selectHit(inGroup, false);
      return;
    }

    // Shift+click toggles the object under the cursor and never makes a grip live (shift-klik-fravaelg-01). On a grip
    // of a selected object that object is taken out, also where the grip lies off its outline (a circle's centre).
    if (shiftPick) {
      const shiftHit = findGripAtScreen(sp, targetPane)?.entityId ?? findShiftPickAtWorld(wp, paneCam.zoom);
      if (shiftHit) {
        pressSelectedRef.current = true;
        selectHit(shiftHit, true);
        return;
      }
    }

    // Check grip pick first (including Dynamic Block grips!)
    const grip = findGripAtScreen(sp, targetPane);
    if (grip) {
      if (grip.isDynamic && (grip.dynKind === 'flip' || grip.dynKind === 'visibility')) {
        // Flip & Visibility dynamic grips toggle immediately on a single click!
        onDynamicGripCommit(grip.entityId, grip.gripId, wp);
        return;
      }
      if (grip.isDynamic || blockEditorFields?.has(grip.entityId) || grip.gripId === 'text') {
        blockGripPress.current = { grip, screen: sp, pane: targetPane };
      }
      gripOwnerRef.current = getEntityById(doc, grip.entityId) ?? null;
      setActiveGrip(grip);
      return;
    }

    // Check direct entity click (auto-select entire GROUP if entity belongs to one!)
    const hitId = findEntityAtWorld(wp, paneCam.zoom);
    if (hitId) {
      if (e.button === 0) pressSelectedRef.current = true;
      selectHit(hitId, e.shiftKey);
      return;
    }

    // Empty space click -> begin Window (L->R blue) / Crossing (R->L green) selection box!
    setSelectionBox({ startWorld: wp, endWorld: wp, crossing: false });
  };

  const handleMouseUp = (e: React.MouseEvent) => {
    if (viewDrag.current) {
      const next = dragView(getLocalScreenPt(e));
      viewDrag.current = null;
      setPanPreview(null);
      if (next) sheetView?.pan(next);
      return;
    }
    if (e.button === 0 && blockGripPress.current) {
      const { grip, screen, pane: startPane } = blockGripPress.current;
      blockGripPress.current = null;
      const release = getLocalScreenPt(e);
      if ((activeGrip === grip || activeGrip === null) && dist(screen, release) >= 6) {
        const pane = getPanes().find(p => p.index === startPane.index) ?? getActivePane();
        finishGripMove(grip, paneScreenToWorld(release, pane), getPaneCamera(pane));
      }
      // Releasing at the grip keeps click-to-place active.
      return;
    }
    if (powerTrimRef.current && e.button === 0) {
      const st = powerTrimRef.current;
      powerTrimRef.current = null;
      setPowerTrimTrail(null);
      const sp = getLocalScreenPt(e);
      const allPanes = computeTiledViewportRects(doc.tiledVports, size.width, size.height, doc);
      const pane = allPanes.find((p) => p.index === st.paneId) ?? getActivePane();
      const wp = paneScreenToWorld(sp, pane);
      if (st.kind === 'sketch') {
        if (st.moved && onCommandStroke) onCommandStroke([...st.pts, wp], st.pickTol / 10);
        else onCommandPoint(st.pts[0], st.pickTol);
      } else if (st.moved && onPowerTrim) {
        onPowerTrim([...st.pts, wp], st.extendMode || e.shiftKey);
      } else {
        onCommandPoint(st.pts[0], st.pickTol);
      }
      return;
    }
    if (paperDragRef.current && e.button === 0) {
      const drag = paperDragRef.current;
      paperDragRef.current = null;
      const sp = getLocalScreenPt(e);
      const layout = doc.layouts?.find((l) => l.id === doc.activeSpace);
      if (!layout) return;
      const pl = paperSheetPlacement(size.width, size.height, layout, paperView);
      const mm = { x: (sp.x - pl.sx) / pl.pxPerMm, y: (pl.sy + pl.sheetH - sp.y) / pl.pxPerMm };
      if (drag.command) {
        const shift = e.shiftKey ? { shiftKey: true } : {};
        setSelectionBox(null);
        if (drag.moved) onCommandPoint(drag.startMm, 6 / pl.pxPerMm, { selectBoxTo: mm, selectBoxCrossing: mm.x < drag.startMm.x, ...shift });
        else onCommandPoint(drag.startMm, 6 / pl.pxPerMm, e.shiftKey ? shift : undefined);
        return;
      }
      if (drag.grip) {
        if (drag.moved) {
          const at = paperGrip?.grip === drag.grip ? paperGrip.at : mm;
          onGripCommit(drag.grip.entityId, drag.grip.gripId, at);
          setPaperGrip(null);
          setSnap(null);
        } else {
          // A click on a grip takes it: the next click puts it down (Esc lets go).
          setPaperGrip({ grip: drag.grip, at: drag.grip.point, waiting: true });
        }
        return;
      }
      if (drag.moved) {
        sheetView?.leave();
        setSelectionBox(null);
        onSelectChange(paperBoxSelection(doc, selectedIds, bboxFromRect(drag.startMm, mm), mm.x < drag.startMm.x, e.shiftKey || e.ctrlKey || e.metaKey));
        return;
      }
      {
        const hit = pickPaperEntityAt(doc, mm, 6 / pl.pxPerMm);
        // A double-click on an object of the sheet edits it: a field of a title block opens ATTEDIT on that field, a
        // text its contents in Properties.
        if (hit && e.detail >= 2 && !e.shiftKey && !e.ctrlKey && !e.metaKey && onDoubleClickEdit?.(hit.id, mm, 6 / pl.pxPerMm)) return;
        // Desk2D's own title block is not an object of the sheet: a double-click on it opens its fields.
        if (!hit && e.detail >= 2 && !e.shiftKey && !e.ctrlKey && !e.metaKey && onEditTitleBlock && onDesk2dTitleBlock(layout, mm)) {
          onEditTitleBlock();
          return;
        }
        if (!hit && !e.shiftKey && !e.ctrlKey && !e.metaKey && !onDesk2dTitleBlock(layout, mm)) {
          const hitView = sheetView && viewAt(sheetView.views, mm);
          if (hitView && e.detail >= 2) sheetView?.enter(hitView.id);
          else sheetView?.pick(hitView?.id ?? null);
        } else sheetView?.pick(null);
        // As in Model Space: a click adds the object, Shift+click (or Ctrl+click) adds or removes it, empty paper clears.
        onSelectChange(paperClickSelection(selectedIds, hit?.id ?? null, e.shiftKey || e.ctrlKey || e.metaKey));
      }
      return;
    }
    if (paperPanState.current) {
      paperPanState.current = null;
      return;
    }
    if (panState.current) {
      panState.current = null;
      commitLiveCamera();
      return;
    }
    if (selectionBox && e.button === 0 && (activeCommand?.mode === 'SELECT' || startingPartWindow || startingStretchWindow) && commandBoxRef.current) {
      commandBoxRef.current = false;
      const sp = getLocalScreenPt(e);
      const pane = getActivePane();
      const startSp = paneWorldToScreen(selectionBox.startWorld, pane);
      const paneCam = getPaneCamera(pane);
      const pickTol = 10 / Math.max(paneCam.zoom, 1e-6);
      const isShiftBox = e.shiftKey || commandBoxShiftRef.current;
      if (Math.hypot(sp.x - startSp.x, sp.y - startSp.y) > 12) {
        commandBoxShiftRef.current = false;
        onCommandPoint(selectionBox.startWorld, pickTol, {
          selectBoxTo: paneScreenToWorld(sp, pane),
          selectBoxCrossing: startingStretchWindow ? true : sp.x < startSp.x,
          ...(isShiftBox ? { shiftKey: true } : {}),
        });
        setSelectionBox(null);
      } else if (activeCommand?.mode === 'SELECT' && !startingPartWindow && !startingStretchWindow) {
        const block = pickBestEntity(doc, selectionBox.startWorld, 0, (ent) => ent.type === 'insert', true);
        if (block) {
          commandBoxShiftRef.current = false;
          onCommandPoint(selectionBox.startWorld, pickTol, isShiftBox ? { shiftKey: true } : undefined);
          setSelectionBox(null);
        } else {
          // Plain click on empty space in SELECT mode keeps the box open for click-click Window/Crossing selection.
          commandBoxPinnedRef.current = true;
        }
      } else {
        commandBoxShiftRef.current = false;
        onCommandPoint(selectionBox.startWorld, pickTol, isShiftBox ? { shiftKey: true } : undefined);
        setSelectionBox(null);
      }
      return;
    }
    // Also allow drag-release box selection if dragged > 12px!
    if (selectionBox && e.button === 0) {
      const sp = getLocalScreenPt(e);
      const pane = getActivePane();
      const press = selectionBox.secondPress ?? selectionBox.startWorld;
      const dragged = dist(sp, paneWorldToScreen(press, pane)) > 12;
      if (!dragged) {
        // A pick on a packed part must not complete a crossing box from a stray click on another sheet.
        const tol = selectionBox.secondPress ? 8 / Math.max(getPaneCamera(pane).zoom, MIN_CAMERA_ZOOM) : 0;
        const hit = pickBestEntity(doc, press, tol,
          (ent) => ent.nestCopy?.role === 'part' || (!selectionBox.secondPress && ent.type === 'insert'), true);
        if (hit) {
          selectHit(hit.id, e.shiftKey);
          setSelectionBox(null);
          return;
        }
      }
      if (dragged || selectionBox.secondPress) {
        const start = dragged ? press : selectionBox.startWorld;
        const end = dragged ? paneScreenToWorld(sp, pane) : press;
        const box = bboxFromRect(start, end);
        // Compute crossing freshly from release point so fast same-frame drags never read stale RAF state (fixes DEFECT-03!)
        const freshCrossing = end.x < start.x;
        const effCrossing = typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M01_CROSSING_INVERT') ? !freshCrossing : freshCrossing;
        applyBoxSelection(box, effCrossing, e.shiftKey);
        setSelectionBox(null);
      }
    }
  };

  // Attach a non-passive native wheel listener so Ctrl+wheel / trackpad pinch can reliably call preventDefault()!
  const wheelHandlerRef = useRef<(e: WheelEvent) => void>(() => {});
  wheelHandlerRef.current = (e: WheelEvent) => {
    if (e.target instanceof Element && e.target.closest('.compare-results-panel, .command-outcome-details')) return;
    e.preventDefault();
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const sp = { x: e.clientX - rect.left, y: e.clientY - rect.top };

    if (doc.activeSpace !== 'model') {
      if (sheetView?.inside) {
        if (!viewDrag.current && !sheetView.vp.locked) {
          const tr = computePaperSheetTransform(size.width, size.height, sheetView.layout, paperView);
          const k = (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? size.height : 1) / tr.pxPerMm;
          const dx = e.shiftKey ? -e.deltaY : -e.deltaX, dy = e.shiftKey ? 0 : e.deltaY;
          sheetView.pan(panView(doc, sheetView.vp, { x: dx * k * 0.3, y: dy * k * 0.3 }));
        }
        return;
      }
      const factor = computeWheelZoomFactor(e.deltaY, e.deltaX, e.deltaMode, 1.15);
      if (factor === null) return;
      setPaperView((prev) => ({
        ...prev,
        zoom: Math.max(0.35, Math.min(8, prev.zoom * factor)),
      }));
      return;
    }

    const factor = computeWheelZoomFactor(e.deltaY, e.deltaX, e.deltaMode, 1.18);
    if (factor === null) return;
    const pane = getPaneAtScreen(sp);
    const paneCam = getPaneCamera(pane);
    const beforeWorld = paneScreenToWorld(sp, pane);
    const nextZoom = clampModelZoom(paneCam.zoom * factor, beforeWorld);
    if (factor > 1 && nextZoom < paneCam.zoom * factor && nextZoom > MIN_CAMERA_ZOOM) onViewLimitRef.current?.();
    const localX = sp.x - pane.x;
    const localY = sp.y - pane.y;
    const nextX = beforeWorld.x - (localX - pane.w * 0.5) / nextZoom;
    const nextY = beforeWorld.y + (localY - pane.h * 0.5) / nextZoom;
    const nextCam: CameraState = { x: nextX, y: nextY, zoom: nextZoom };
    if (pane.index === 0 && isHeavySingleModel && sceneSnapshotRef.current && sceneSnapshotMetaRef.current) {
      updatePaneCamera(0, nextCam, true);
      if (wheelSettleTimerRef.current !== null) window.clearTimeout(wheelSettleTimerRef.current);
      wheelSettleTimerRef.current = window.setTimeout(() => {
        wheelSettleTimerRef.current = null;
        commitLiveCamera();
      }, 95);
    } else {
      updatePaneCamera(pane.index, nextCam);
    }
  };

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onNativeWheel = (e: WheelEvent) => wheelHandlerRef.current(e);
    el.addEventListener('wheel', onNativeWheel, { passive: false });

    // FR-018: Native 2-finger touch pan & midpoint-anchored pinch-zoom + palm rejection support
    const onTouchStart = (e: TouchEvent) => {
      if (e.target instanceof Element && e.target.closest('.compare-results-panel, .command-outcome-details')) return;
      if (e.touches.length === 2) {
        e.preventDefault();
        const t0 = e.touches[0], t1 = e.touches[1];
        touchPanRef.current = {
          lastMidX: (t0.clientX + t1.clientX) / 2,
          lastMidY: (t0.clientY + t1.clientY) / 2,
          lastDist: Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY),
        };
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && touchPanRef.current) {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        const t0 = e.touches[0], t1 = e.touches[1];
        const midX = (t0.clientX + t1.clientX) / 2;
        const midY = (t0.clientY + t1.clientY) / 2;
        const curDist = Math.max(1, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY));
        const prevLocalX = touchPanRef.current.lastMidX - rect.left;
        const prevLocalY = touchPanRef.current.lastMidY - rect.top;
        const curLocalX = midX - rect.left;
        const curLocalY = midY - rect.top;
        const ratio = curDist / Math.max(1, touchPanRef.current.lastDist);
        touchPanRef.current = { lastMidX: midX, lastMidY: midY, lastDist: curDist };

        const cam = liveCameraRef.current ?? cameraRef.current;
        const sz = sizeRef.current;
        // Keep the world point under the previous pinch midpoint anchored at the new pinch midpoint!
        const worldUnderPrev = screenToWorld({ x: prevLocalX, y: prevLocalY }, cam, sz.width, sz.height);
        const nextZoom = clampModelZoom(cam.zoom * ratio, worldUnderPrev);
        if (ratio > 1 && nextZoom < cam.zoom * ratio) onViewLimitRef.current?.();
        const nextCam: CameraState = {
          x: worldUnderPrev.x - (curLocalX - sz.width * 0.5) / nextZoom,
          y: worldUnderPrev.y + (curLocalY - sz.height * 0.5) / nextZoom,
          zoom: nextZoom,
        };
        onCameraChangeRef.current(nextCam);
      }
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) touchPanRef.current = null;
    };

    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);
    return () => {
      el.removeEventListener('wheel', onNativeWheel);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
    };
  }, []);

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    // FR-017: Shift + Right-Click opens instant OSNAP Override menu at cursor
    if (e.shiftKey) {
      const sp = getLocalScreenPt(e);
      setContextMenu(null);
      setOsnapMenu({ x: sp.x, y: sp.y });
      return;
    }
    setOsnapMenu(null);
    if (activeCommand) {
      if (commandBoxRef.current || commandBoxPinnedRef.current) {
        commandBoxRef.current = false;
        commandBoxPinnedRef.current = false;
        commandBoxShiftRef.current = false;
        setSelectionBox(null);
      }
      onFinishOrRepeat();
      return;
    }
    if (activeGrip) {
      blockGripPress.current = null;
      setActiveGrip(null);
      setSnap(null);
      trackedPoints.current = [];
      return;
    }
    if (selectionBox) {
      setSelectionBox(null);
      return;
    }
    const sp = getLocalScreenPt(e);
    // Right-clicking directly on a constraint badge selects it for instant edit/delete!
    if (doc.activeSpace === 'model') {
      const pane = getPaneAtScreen(sp);
      const badgeHit = findConstraintBadgeAtScreen(sp, pane);
      if (badgeHit) {
        // "+N" stands for several hidden rules: right-click opens the same list as a left click, never one hidden rule.
        if (badgeHit.overflowCount) {
          setSelectedConstraintHit(null);
          if (badgeHit.overflowConstraintIds?.length && onShowHiddenConstraints) onShowHiddenConstraints(badgeHit.overflowConstraintIds);
          return;
        }
        setSelectedConstraintHit(badgeHit);
        setBadgeEditError(null);
        if (badgeHit.dimensional) {
          const c = badgeHit.constraint;
          setBadgeEditExpr(
            c.expression?.trim() ||
              c.parameterName?.trim() ||
              (c.targetValue !== undefined ? String(c.targetValue) : ''),
          );
        }
        return;
      }
    }
    // FR-013: Classic AutoCAD right-click repeats last command immediately when enabled
    if (doc.settings.rightClickRepeat) {
      onFinishOrRepeat();
      return;
    }
    setContextMenu({ x: sp.x, y: sp.y });
  };

  const quickConstrainModel = useMemo(() => {
    if (
      !doc.settings.inferConstraints ||
      doc.activeSpace !== 'model' ||
      doc.activeTraceId ||
      activeBeditBlock ||
      activeCommand ||
      activeGrip ||
      selectedIds.size === 0 ||
      selectedIds.size > 3
    ) {
      return null;
    }
    const entityById = new Map(doc.entities.map((e) => [e.id, e]));
    // Preserve exact user pick order (crucial for 3-entity Symmetric!) and keep only constrainable geometry!
    const entities: CadDocument['entities'] = [];
    for (const id of selectedIds) {
      const e = entityById.get(id);
      if (!e || !isEntityVisible(e, doc) || isEntityLocked(e, doc)) continue;
      if (isConstrainableEntity(e)) {
        entities.push(e);
      }
    }
    if (entities.length === 0) return null;
    const options = computeApplicableConstraints(entities);
    if (options.length === 0) return null;
    const dof = (doc.constraints?.length ?? 0) > 0 ? getCachedParametricDof(doc) : null;
    let status: 'none' | 'under' | 'full' | 'over' = 'none';
    for (const e of entities) {
      const rep = dof?.entities[e.id];
      if (!rep) continue;
      if (rep.status === 'over') status = 'over';
      else if (status !== 'over' && rep.status === 'under') status = 'under';
      else if (status === 'none' && rep.status === 'full') status = 'full';
    }
    const entityIds = entities.map((e) => e.id);
    const remainingTotal = dof?.remainingForSelection(entityIds) ?? null;
    const entityIdSet = new Set(entityIds);
    const hasAnyConstraint = (doc.constraints ?? []).some((c) => c.entityIds.some((id) => entityIdSet.has(id)));
    return {
      entities,
      entityIds,
      options,
      status: status === 'full' && remainingTotal !== 0 ? 'under' : status,
      remainingTotal,
      hasAnyConstraint,
    };
    // Keyed on geometry/layers/constraints/parameters — never on `doc.camera`!
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    doc.entities,
    doc.layers,
    doc.constraints,
    doc.parameters,
    doc.settings.inferConstraints,
    doc.activeSpace,
    doc.activeTraceId,
    activeBeditBlock,
    activeCommand,
    activeGrip,
    selectedIds,
  ]);

  const commitBadgeEdit = () => {
    if (!selectedConstraintHit || !onUpdateConstraint) return;
    const expr = badgeEditExpr.trim();
    if (!expr) {
      setBadgeEditError(__tr("Enter a value or formula"));
      return;
    }
    const num = Number(expr);
    const isNumericLiteral = Number.isFinite(num);
    const kind = selectedConstraintHit.constraint.kind;
    if (isNumericLiteral && dimensionValueMustBePositive(kind) && num <= 0) {
      setBadgeEditError(paramMsg('mustBePositive', { what: constraintKindName(kind, uiLang), v: Number(num.toFixed(6)) }, uiLang));
      return;
    }
    const prevParam = selectedConstraintHit.constraint.parameterName?.trim();
    const result = onUpdateConstraint(selectedConstraintHit.constraint.id, {
      expression: expr,
      targetValue: isNumericLiteral ? num : undefined,
      // Only keep parameterName if the user kept the exact parameter reference; changing to a number or another formula clears stale labels!
      parameterName: prevParam && expr === prevParam ? prevParam : undefined,
    });
    if (typeof result === 'string') {
      // Plain-language reason; for a conflict the command line now offers "Remove … & apply" / a new value.
      setBadgeEditError(result);
      return;
    }
    if (result === false) {
      setBadgeEditError(__tr("Invalid or conflicting value"));
      return;
    }
    setBadgeEditError(null);
    setSelectedConstraintHit(null);
  };

  const commitQuickDim = () => {
    if (!quickDimPending || !quickConstrainModel || !onQuickApplyConstraint) return;
    const typed = quickDimPending.value.trim();
    const expr = quickDimPending.exact && typed === quickDimPending.shown ? quickDimPending.exact : typed;
    if (!expr) {
      setQuickDimPending({ ...quickDimPending, error: __tr("Enter a value") });
      return;
    }
    const res = onQuickApplyConstraint('dimensional', quickDimPending.kind, quickConstrainModel.entityIds, expr);
    if (typeof res === 'string') {
      setQuickDimPending({ ...quickDimPending, error: res });
      return;
    }
    if (res === false) {
      setQuickDimPending({ ...quickDimPending, error: __tr("Conflict — see the command line for a fix") });
      return;
    }
    setQuickDimPending(null);
  };

  const commitDynInput = (
    suppressConstraints = false,
    commaModeOverride?: TypedCommaMode,
    snapshot?: { dist: string; ang: string; livePt: Point2D },
  ) => {
    if (!activeCommand?.basePoint || !onCommandInput) return;
    const distVal = snapshot ? snapshot.dist : dynDist;
    const angVal = snapshot ? snapshot.ang : dynAng;
    const effectiveSuppress = suppressConstraints || ctrlHeld;
    const base = activeCommand.basePoint;
    const livePt = snapshot
      ? snapshot.livePt
      : liveInference ? liveInference.point : snap ? snap.point : cursorWorld ?? base;

    const clearDynFields = () => {
      setDynDist('');
      setDynAng('');
      setDynFieldFocused(null);
      setDynAnchor(null);
      dynDistRef.current?.blur();
      dynAngRef.current?.blur();
    };

    if (rectSize) {
      const activeCommaMode: TypedCommaMode | null = commaModeOverride !== undefined ? commaModeOverride : (commaMode ?? null);
      const commaCheck = inspectRectCursorComma(activeCommand, distVal, angVal, activeCommaMode, doc.settings.units);
      if (commaCheck.action === 'ask' && onCursorCommaAsk) {
        const captured = { dist: distVal, ang: angVal, livePt };
        onCursorCommaAsk(commaCheck.sampleRaw, commaCheck.acceptsPoint, (chosen) => {
          commitDynInput(suppressConstraints, chosen, captured);
        });
        return;
      }
      if (commaCheck.action === 'cli') {
        onCommandInput(commaCheck.raw, effectiveSuppress ? { suppressConstraints: true } : undefined);
        clearDynFields();
        return;
      }
      if (commaCheck.action === 'refuse') {
        onCursorCommaRefuse?.(commaCheck.raw, commaCheck.reason);
        return;
      }
      if (commaCheck.action === 'none' && commaCheck.readings.length > 0) {
        onCursorCommaLog?.(commaCheck.readings);
      }
    }

    const entry = cursorFieldEntry(activeCommand, doc, livePt, distVal, angVal,
      commaModeOverride !== undefined ? commaModeOverride : (commaMode ?? null));
    if (entry.kind === 'none') return;
    const lineLike = activeCommand.name === 'LINE' || (activeCommand.name === 'PLINE' && activeCommand.mode !== 'arc');
    const directional = () => liveInference?.inferred?.filter((p) => p.kind !== 'coincident');
    if (entry.kind === 'click') {
      const dynZoom = (liveCameraRef.current ?? doc.camera).zoom;
      const commitPt = effectiveSuppress ? (snap ? snap.point : (cursorWorld ?? livePt)) : livePt;
      onCommandPoint(commitPt, 10 / Math.max(dynZoom, MIN_CAMERA_ZOOM), {
        endSnap: snap,
        inferredPreviews: effectiveSuppress ? undefined : liveInference?.inferred,
        suppressConstraints: effectiveSuppress,
      });
    } else {
      let meta: CommandPointMeta | undefined;
      if (entry.meta === 'expression') {
        // Keep Ctrl suppression and the directional previews for LINE/PLINE expressions.
        const previews = !effectiveSuppress && !activeCommand.pointModifier && doc.settings.inferConstraints && lineLike
          ? directional() : undefined;
        meta = effectiveSuppress ? { suppressConstraints: true } : previews?.length ? { inferredPreviews: previews } : undefined;
      } else if (entry.meta === 'polar') {
        meta = !entry.typedDist || !entry.typedAng || effectiveSuppress
          ? {
              ...(!entry.typedDist ? { skipAutoDimLength: true } : {}),
              ...(!entry.typedAng ? { skipAutoDimAngle: true } : {}),
              ...(effectiveSuppress ? { suppressConstraints: true } : {}),
            }
          : undefined;
      } else if (entry.meta === 'rect' || entry.meta === 'direct') {
        meta = effectiveSuppress ? { suppressConstraints: true } : undefined;
      } else if (entry.meta === 'directional') {
        // Direct distance entry with the directional previews (H/V, hover-parallel), without ambient coincidences.
        const previews = effectiveSuppress ? undefined : directional();
        meta = effectiveSuppress ? { suppressConstraints: true } : previews?.length ? { inferredPreviews: previews } : undefined;
      }
      onCommandInput(entry.input, meta);
    }
    clearDynFields();
  };

  const splitView = doc.activeSpace === 'model' && doc.tiledVports && doc.tiledVports !== 'single';
  // FILLET / CHAMFER: the instruction has two fixed places, top (default) and bottom. It moves only when the
  // picked line, a constraint badge, the view or the text changes, never with the pointer (commandBannerSlot.ts).
  const filletPicked = cornerTool && !splitView && doc.activeSpace === 'model' ? (activeCommand?.entityIds ?? []) : undefined;
  const filletPickKey = filletPicked ? `${activeCommand?.name}:${filletPicked.join(',')}` : '';
  useLayoutEffect(() => {
    const stack = bannerStackRef.current;
    const pane = containerRef.current;
    if (!filletPicked || !stack || !pane) {
      setFilletSlot('top');
      return;
    }
    const s = stack.getBoundingClientRect();
    const p = pane.getBoundingClientRect();
    // The FILLET banner sits up to 8 px outside the stack (styles.css). Measure the top place.
    const y = s.top - p.top - 8;
    const h = s.height + 16;
    const top = { x: s.left - p.left, y: filletSlot === 'bottom' ? size.height - y - h : y, w: s.width, h };
    // A picked polyline counts only with its picked edge; the rest of a Rect may well run under the instruction.
    const pickDoc = cornerPickEdge ? { ...doc, entities: [cornerPickEdge] } : doc;
    const pickIds = cornerPickEdge ? [cornerPickEdge.id] : filletPicked;
    // Constraint badges, drawn with the same measured layout as on the canvas (bank-f-049 #6).
    let badges: { x: number; y: number; w: number; h: number }[] = [];
    if (doc.settings.showConstraints !== false && (doc.constraints?.length ?? 0) > 0) {
      const ctx = overlayCanvasRef.current?.getContext('2d');
      if (ctx) {
        ctx.save();
        ctx.font = BADGE_FONT_SANS;
      }
      badges = getCachedConstraintBadges(doc, doc.camera, size.width, size.height,
        (pt) => worldToScreen(pt, doc.camera, size.width, size.height),
        ctx ? (t: string) => ctx.measureText(t).width : undefined);
      if (ctx) ctx.restore();
    }
    setFilletSlot(filletBannerSlot(pickDoc, pickIds, top, size.height,
      (pt) => screenToWorld(pt, doc.camera, size.width, size.height), badges));
    // filletSlot is read only to mirror the measurement; it must not re-trigger the placement.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filletPickKey, cornerPickEdge, doc.entities, doc.constraints, doc.settings.showConstraints, doc.camera, size,
    activeCommand?.prompt, activeCommand?.notice, uiLang]);
  const filletDocked = !!filletPicked && filletSlot === 'bottom';
  // Leave room for the snap glyph and its label as the crosshair approaches the prompt.
  // Keep the controls stationary so a user aiming for a button never chases it.
  const nearPrompt = !promptDock && (!!draft || (cursorScreen && (splitView || filletDocked ? size.height - cursorScreen.y : cursorScreen.y) < 90
    && Math.abs(cursorScreen.x - size.width / 2) < 300));
  const placePrompt = (prompt: React.ReactElement) => promptDock ? createPortal(prompt, promptDock) : prompt;
  const promptName = activeCommand?.name === 'UX_PICK' && activeCommand.mode === 'array-center' ? 'ARRAY'
    : activeCommand?.name === 'UX_PICK' && activeCommand.mode === 'array-path' ? 'ARRAYPATH'
    : activeCommand?.name === 'UX_PICK' && activeCommand.mode === 'plot-window' ? 'PLOT WINDOW'
    : activeCommand?.name === 'UX_PICK' && activeCommand.mode === 'mtext-point' ? 'MTEXT'
    : activeCommand?.name;
  const arrayPrompt = promptName === 'ARRAY' || promptName === 'ARRAYEDIT' || promptName === 'ARRAYPATH';

  // Keep the clickable Reference editor in the prompt, out of the path of direction picks.
  const dynamicEditor = !needsReferenceAngle && doc.activeSpace === 'model' &&
        doc.settings.dynInput &&
        !doc.settings.suppressCursorBadges &&
        activeCommand?.basePoint &&
        (rotateDegrees || ((dynAnchor || cursorScreen) && cursorWorld)) &&
        onCommandInput && (() => {
          // The Reference chip is outside the viewport. Keep Tab available before the next mouse move.
          const hudPos = dynAnchor ?? (rotateDegrees ? angleOrigin : null) ?? cursorScreen ?? { x: size.width / 2, y: size.height - 70 };
          const hudPoint = editor?.point ?? liveInference?.point ?? snap?.point ?? cursorWorld;
          const measuredHudW = dynHudRef.current?.offsetWidth;
          const hudW = rotateDegrees
            ? angleHud.width
            : scaleRefLengthHud ? 210 : cursorKind
              ? 110
              : rectSize
                ? Math.max(260, measuredHudW ?? 300)
                : 196;
          const hudH = angleHud.height;
          const gap = rotateDegrees ? angleHud.gap : 20;
          const margin = angleHud.margin;
          const below = hudPos.y + gap + hudH <= size.height - margin;
          const yGap = snap?.kind && !dynAnchor && (hudPos.y < 44 || !below) ? 48 : gap;
          const baseScreen = rectSize ? paneWorldToScreen(activeCommand.basePoint, getActivePane()) : null;
          const rectPos = rectSize
            ? placeRectHud(hudPos, baseScreen, hudW, hudH, size.width, size.height, gap, margin, yGap)
            : null;
          const hudLeft = rectPos
            ? rectPos.left
            : hudPos.x + gap + hudW <= size.width - margin
              ? Math.max(margin, hudPos.x + gap)
              : Math.max(margin, hudPos.x - gap - hudW);
          const hudTop = rectPos
            ? rectPos.top
            : Math.max(margin, Math.min(size.height - margin - hudH,
                below ? hudPos.y + yGap : hudPos.y - yGap - hudH));
          const liveRectDelta = rectSize && hudPoint
            ? rectLocalDelta(activeCommand.basePoint, hudPoint, rectSizeRotationRad(activeCommand, doc.ucs))
            : null;
          const liveRectWText = liveRectDelta ? formatRectReadout(Math.abs(liveRectDelta.dx), doc.settings.precision) : '';
          const liveRectHText = liveRectDelta ? formatRectReadout(Math.abs(liveRectDelta.dy), doc.settings.precision) : '';
          const isLightHud = theme === 'light';
          const hudBg = isLightHud ? 'rgba(255, 255, 255, 0.97)' : 'rgba(15, 23, 42, 0.95)';
          const hudBorder = isLightHud ? '#0284c7' : '#38bdf8';
          const hudText = isLightHud ? '#0f172a' : '#e2e8f0';
          const inputBg = isLightHud ? '#f8fafc' : '#0f172a';
          const inputBorder = isLightHud ? '#94a3b8' : '#334155';
          const inputFocusBorder = isLightHud ? '#0284c7' : '#38bdf8';
          const firstFieldColor = isLightHud ? '#0369a1' : '#7dd3fc';
          const secondFieldColor = isLightHud ? '#1e40af' : '#fde68a';
          return (
          <div
            ref={dynHudRef}
            data-testid="dyn-input-hud"
            data-dyn-mode={rectSize ? 'rect' : rotateDegrees ? 'rotate' : cursorKind ?? 'polar'}
            style={{
              position: referenceDirection ? 'relative' : 'absolute',
              flexShrink: 0,
              left: referenceDirection ? undefined : hudLeft,
              top: referenceDirection ? undefined : hudTop,
              display: 'flex',
              gap: rectSize ? 5 : 4,
              alignItems: 'center',
              background: hudBg,
              border: `1px solid ${hudBorder}`,
              borderRadius: 4,
              padding: rectSize ? '3px 7px' : '3px 6px',
              boxShadow: isLightHud ? '0 2px 8px rgba(15, 23, 42, 0.16)' : '0 2px 8px rgba(0, 0, 0, 0.35)',
              zIndex: 35,
              pointerEvents: rotateDegrees || dynFieldFocused ? 'auto' : 'none',
              cursor: rotateDegrees ? 'text' : undefined,
              fontSize: 11,
              color: hudText,
            }}
            onMouseDown={(e) => {
              e.stopPropagation();
              if (rotateDegrees && e.button === 0 && e.target !== dynAngRef.current) {
                e.preventDefault();
                dynAngRef.current?.focus();
              }
            }}
            onMouseUp={(e) => e.stopPropagation()}
            onMouseMove={(e) => e.stopPropagation()}
          >
            {rectSize && <span style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{__tr("Width", "prop")}</span>}
            {scaleRefLengthHud && (
              <span
                data-testid="scale-ref-hud-label"
                style={{ opacity: 0.88, whiteSpace: 'nowrap', fontWeight: 500 }}
              >
                {scaleRefMode === 'REF_SECOND'
                  ? __tr('2nd ref pt')
                  : scaleRefMode === 'REF_NEW'
                    ? `Ref ${scaleRefShown ?? ''} → ${__tr('New length')}`
                    : `Ref ${scaleRefShown ?? ''} → ${__tr('2nd point')}`}
              </span>
            )}
            {!rotateDegrees && hudPoint && <input
              ref={dynDistRef}
              aria-label={__tr(rectSize ? "Dynamic Width"
                : cursorKind === 'factor' ? "Dynamic Scale Factor" : cursorKind === 'angle' ? "Dynamic Angle"
                : cursorKind === 'width' ? "Dynamic Width" : cursorKind === 'count' ? "Dynamic Count" : "Dynamic Distance")}
              data-cursor-value={rectSize ? 'width' : (cursorKind ?? 'distance')}
              placeholder={rectSize ? liveRectWText : undefined}
              value={
                dynFieldFocused === 'dist' || dynDist
                  ? dynDist
                  : rectSize
                    ? liveRectWText
                    : cursorKind === 'factor'
                      // The factor a click applies, not the distance it is measured from.
                      ? scaleFactorFromDrag(activeCommand.basePoint, hudPoint).toFixed(3)
                      : cursorKind
                        ? ''
                        : dist(
                            activeCommand.basePoint,
                            hudPoint,
                          ).toFixed(doc.settings.precision)
              }
              onFocus={() => {
                setDynFieldFocused('dist');
                setDynAnchor((prev) => prev ?? cursorScreen);
              }}
              onBlur={() => {
                setDynFieldFocused((cur) => {
                  const next = cur === 'dist' ? null : cur;
                  if (next === null) setDynAnchor(null);
                  return next;
                });
              }}
              onChange={(e) => setDynDist(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Tab') {
                  e.preventDefault();
                  e.stopPropagation();
                  if (cursorKind || scaleRefLengthHud) return;
                  dynAngRef.current?.focus();
                  dynAngRef.current?.select();
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  e.stopPropagation();
                  setDynAnchor(null);
                  commitDynInput(e.ctrlKey || e.metaKey || ctrlHeld);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setDynDist('');
                  setDynAng('');
                  setDynAnchor(null);
                  onCancelCommand();
                }
              }}
              style={{
                width: rectSize ? 68 : 64,
                background: inputBg,
                color: firstFieldColor,
                border: `1px solid ${dynFieldFocused === 'dist' ? inputFocusBorder : inputBorder}`,
                borderRadius: 3,
                padding: '1px 4px',
                fontFamily: 'ui-monospace, Consolas, monospace',
                fontSize: 11,
                outline: 'none',
              }}
            />}
            {cursorKind === 'factor' && <span aria-hidden="true">×</span>}
            {cursorKind === 'angle' && <span aria-hidden="true">°</span>}
            {rectSize && <span style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{__tr("Height", "prop")}</span>}
            {!cursorKind && !scaleRefLengthHud && !rectSize && <span style={{ opacity: 0.7 }}>∠</span>}
            {!cursorKind && !scaleRefLengthHud && <input
              ref={dynAngRef}
              data-reference-angle={referenceDirection ? true : undefined}
              data-cursor-value={rectSize ? 'height' : 'angle'}
              title={rotateDegrees ? (uiLang === 'da' ? 'Skriv vinklen og tryk Enter' : 'Type the angle and press Enter') : undefined}
              aria-label={__tr(rectSize ? "Dynamic Height" : "Dynamic Angle")}
              placeholder={rectSize ? liveRectHText : undefined}
              value={
                rectSize
                  ? (dynFieldFocused === 'ang' || dynAng ? dynAng : liveRectHText)
                  : cliAngle !== null ? String(cliAngle) : dynFieldFocused === 'ang' || dynAng
                    ? dynAng
                    : !hudPoint || (referenceDirection && dist(hudPoint, activeCommand.basePoint) <= 1e-9) ? '' : (
                        (((((Math.atan2(
                          hudPoint.y - activeCommand.basePoint.y,
                          hudPoint.x - activeCommand.basePoint.x,
                        ) -
                          (doc.ucs?.rotation || 0)) *
                          180) /
                          Math.PI) %
                          360) +
                          360) %
                        360
                      ).toFixed(1)
              }
              onFocus={() => {
                if (cliAngle !== null) {
                  setDynAng(String(cliAngle));
                  clearCommandDraft?.();
                }
                setDynFieldFocused('ang');
                setDynAnchor((prev) => prev ?? hudPos);
              }}
              onBlur={() => {
                setDynFieldFocused((cur) => {
                  const next = cur === 'ang' ? null : cur;
                  if (next === null) setDynAnchor(null);
                  return next;
                });
              }}
              onChange={(e) => {
                setDynAng(e.currentTarget.value);
                // Return to the live cursor readout as soon as the last degree digit is erased.
                if (rotateDegrees && !e.currentTarget.value) e.currentTarget.blur();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Tab') {
                  e.preventDefault();
                  e.stopPropagation();
                  if (referenceDirection && onLeaveReferenceAngle) {
                    onLeaveReferenceAngle(dynAng, e.shiftKey);
                    setDynAng('');
                    return;
                  }
                  const next = rotateDegrees ? dynAngRef.current : dynDistRef.current;
                  next?.focus();
                  next?.select();
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  e.stopPropagation();
                  if (rotateDegrees && !dynAng.trim()) {
                    onCommandInput?.('');
                    return;
                  }
                  setDynAnchor(null);
                  commitDynInput(e.ctrlKey || e.metaKey || ctrlHeld);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setDynDist('');
                  setDynAng('');
                  setDynAnchor(null);
                  onCancelCommand();
                }
              }}
              style={{
                width: rectSize ? 68 : 52,
                cursor: rotateDegrees ? 'text' : undefined,
                background: inputBg,
                color: secondFieldColor,
                border: `1px solid ${dynFieldFocused === 'ang' ? inputFocusBorder : inputBorder}`,
                borderRadius: 3,
                padding: '1px 4px',
                fontFamily: 'ui-monospace, Consolas, monospace',
                fontSize: 11,
                outline: 'none',
              }}
            />}
            {rectSize && <span style={{ opacity: 0.85, fontWeight: 600, whiteSpace: 'nowrap' }}>{doc.settings.units}</span>}
            {!cursorKind && !scaleRefLengthHud && !rectSize && <span>°</span>}
          </div>
          );
        })();

  return (
    <div
      ref={containerRef}
      data-testid="cad-viewport"
      data-active-pane={activePaneIdx}
      className={`cad-viewport ${doc.activeSpace === 'model' && activeCommand?.name !== 'PAN' ? 'crosshair-hidden' : ''}`}
      onPointerDown={(e) => {
        lastPointerTypeRef.current = e.pointerType || 'mouse';
      }}
      onMouseDownCapture={() => syncViewport.current?.()}
      onMouseUpCapture={e => {
        // Linux Chromium pastes the primary selection into the focused field
        // on middle-button release. Cancelling mousedown or auxclick alone is too early or too late.
        if (e.button === 1 && (e.target === e.currentTarget || e.target instanceof HTMLCanvasElement)) {
          e.preventDefault();
        }
        syncViewport.current?.();
        // A release over the scale card never bubbles back to the canvas.
        if (viewDrag.current) {
          e.stopPropagation();
          handleMouseUp(e);
        }
      }}
      onMouseMove={handleMouseMove}
      onMouseDown={(e) => {
        handleMouseDown(e);
        if (oneShotOsnap && !osnapMenu && e.button === 0) setOneShotOsnap(null);
      }}
      onMouseUp={handleMouseUp}
      onMouseLeave={() => {
        sheetBanner.current?.removeAttribute('data-peek');
        if (viewDrag.current) {
          viewDrag.current = null;
          setPanPreview(null);
        }
        lastPointer.current = null;
        if (blockGripPress.current) {
          blockGripPress.current = null;
          setActiveGrip(null);
          trackedPoints.current = [];
        }
        if (powerTrimRef.current) {
          powerTrimRef.current = null;
          setPowerTrimTrail(null);
        }
        if (mouseMoveRafRef.current !== null) {
          window.cancelAnimationFrame(mouseMoveRafRef.current);
          mouseMoveRafRef.current = null;
        }
        pendingMouseRef.current = null;
        setCursorScreen(null);
        setCursorWorld(null);
        setSnap(null);
        setLiveInference(null);
        setHoveredId(null);
        setHoveredTableError(null);
        setHoveredGrip(null);
        setHoveredConstraintId(null);
        if (panState.current) {
          panState.current = null;
          commitLiveCamera();
        }
        paperPanState.current = null;
        if (paperDragRef.current) {
          paperDragRef.current = null;
          if (!paperGrip?.waiting) setPaperGrip(null);
          if (doc.activeSpace !== 'model') setSelectionBox(null);
        }
      }}
      onContextMenu={handleContextMenu}
    >
      <canvas ref={canvasRefExternal} data-testid="cad-scene-canvas" className="cad-canvas" />
      <canvas ref={overlayCanvasRef} data-testid="cad-overlay-canvas" className="cad-canvas cad-canvas-overlay" />
      {powerTrimTrail && powerTrimTrail.screenPts.length >= 2 && (
        <svg
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            pointerEvents: 'none',
            zIndex: 12,
          }}
        >
          <polyline
            points={powerTrimTrail.screenPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
            fill="none"
            stroke={powerTrimTrail.sketch ? '#38bdf8' : powerTrimTrail.extendMode ? '#22c55e' : '#ef4444'}
            strokeWidth={2.2}
            strokeDasharray={powerTrimTrail.sketch ? undefined : '6 3'}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}

      {sheetView?.vp && <ViewOverlay {...size} paper={paperView} />}
      {paperGhost && (
        <svg
          className="paper-mview-ghost"
          data-testid="mview-ghost"
          style={{ position: 'absolute', left: 0, top: 0, width: size.width, height: size.height, pointerEvents: 'none' }}
        >
          {paperGhost.rect && (
            <rect
              x={paperGhost.rect.x}
              y={paperGhost.rect.y}
              width={paperGhost.rect.w}
              height={paperGhost.rect.h}
              fill="rgba(56,189,248,0.12)"
              stroke={paperGhost.overlap ? '#ea580c' : '#38bdf8'}
              strokeWidth={1.5}
              strokeDasharray="6 4"
            />
          )}
          <circle cx={paperGhost.cursor.x} cy={paperGhost.cursor.y} r={paperGhost.snapKind === 'grid' ? 3 : 5} fill="none" stroke={paperGhost.snapKind === 'grid' ? '#94a3b8' : '#facc15'} strokeWidth={1.5} />
          <text x={paperGhost.cursor.x + 10} y={paperGhost.cursor.y - 8} fill="#e2e8f0" fontSize={11} style={{ paintOrder: 'stroke', stroke: '#0f172a', strokeWidth: 3 }}>
            {paperGhost.label}
          </text>
          {paperGhost.overlap && (
            <text x={Math.max(4, Math.min(size.width - 210, paperGhost.cursor.x + 12))}
              y={paperGhost.cursor.y > size.height - 32 ? paperGhost.cursor.y - 32 : paperGhost.cursor.y + 24}
              fill="#fef3c7" fontSize={12} style={{ paintOrder: 'stroke', stroke: '#7c2d12', strokeWidth: 4 }}>
              {paperGhost.overlap === 'title'
                ? (uiLang === 'da' ? 'Overlap med tegningshoved' : 'Overlaps title block')
                : (uiLang === 'da' ? 'Overlap med anden ramme' : 'Overlaps another viewport')}
            </text>
          )}
        </svg>
      )}

      {/* Stacked Canvas Banners (BEDIT / TRACE / Active Command / Paper Space) — shifts to bottom-center in split VPORTS so VP1/VP2 badges are never covered! */}
      <div
        // Banner buttons (Exit Trace, BSAVE, Cancel, Plot…) must never click through to the drawing below:
        // without this the mousedown reaches the viewport and starts a selection window that follows the mouse.
        onMouseDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        ref={bannerStackRef}
        data-testid="canvas-banner-stack"
        data-fillet-slot={filletPicked && (filletPicked.length || filletSlot !== 'top') ? filletSlot : undefined}
        className={`canvas-banner-stack${splitView ? ' split-vports' : ''}${filletDocked ? ' dock-bottom' : ''}`}
      >
        {showWire && wireNumbers.length > 1 && (
          <div className="canvas-command-banner" role="status" data-testid="selected-wires"
            style={{ pointerEvents: 'none', fontSize: 13 }}>
            <strong>{wireNumbers.length} {__tr("wires")}</strong>
            <span>{wireNumbers.slice(0, 4).join(', ')}{wireNumbers.length > 4 ? '…' : ''}</span>
          </div>
        )}
        {selectedWire && showWire && (
          <div className="canvas-command-banner" role="status" data-testid="selected-wire"
            style={{ pointerEvents: 'none', fontSize: 13 }}>
            <strong>{selectedWire.number}</strong>
            <span>{selectedWire.from} → {selectedWire.to}</span>
            {selectedIds.size === 2 && <span>· {__tr("Polyline")} + {__tr("Text")}</span>}
          </div>
        )}
        {lineEnd && (
          <div className="canvas-command-banner drafting-prompt" data-testid="line-end-preview"
            style={nearPrompt ? { transform: 'translateY(' + (splitView ? -1 : 1) * Math.max(100, size.height / 2) + 'px)' } : undefined}>
            <strong>{uiLang === 'da' ? 'Længde' : 'Length'} {lineEnd.length.toFixed(doc.settings.precision)} {doc.settings.units}</strong>
            <span className="cmd-prompt">{uiLang === 'da' ? 'Klik for at placere endepunktet · Esc afbryder' : 'Click to place endpoint · Esc cancels'}</span>
          </div>
        )}
        {activeBeditBlock && (
          <div
            className="canvas-command-banner paper-banner bedit-banner"
            style={{ borderColor: '#22c55e' }}
            onMouseDown={(e) => e.stopPropagation()}
            onMouseUp={(e) => e.stopPropagation()}
          >
            <span className="cmd-badge" style={{ background: '#22c55e' }}>BEDIT</span>
            {beditCloseConfirm ? (
              <>
                <span role="alert" data-testid="bclose-confirm">{__tr("Discard unsaved changes?")}</span>
                <button type="button" className="mini-btn" data-testid="bclose-discard-btn" onClick={() => onConfirmCloseBedit?.(true)}>{__tr("Discard")}</button>
                <button type="button" className="mini-btn" onClick={() => onConfirmCloseBedit?.(false)}>{__tr("Keep Editing")}</button>
                <button type="button" className="mini-btn accent" onClick={onSaveBedit}>{__tr("Save Block (BSAVE)")}</button>
              </>
            ) : (
              <>
                <span>{__tr("Editing \"")}{activeBeditBlock}"{blockEditorFields?.size ? ' · ' + __tr("Drag a field grip") : ''}</span>
                <button type="button" className="mini-btn accent" onClick={onSaveBedit}>{__tr("Save Block (BSAVE)")}</button>
                <button type="button" className="mini-btn" onClick={onCloseBedit}>{__tr("Cancel (BCLOSE)")}</button>
              </>
            )}
          </div>
        )}

        {activeTraceName && doc.activeSpace === 'model' && (
          <div className="canvas-command-banner paper-banner" style={{ borderColor: '#06b6d4' }}>
            <span className="cmd-badge" style={{ background: '#06b6d4' }}>TRACE</span>
            <span>{__tr("Drawing on review layer \"")}{activeTraceName}{__tr("\" — the drawing itself is not changed")}</span>
            <button type="button" className="mini-btn" data-testid="trace-exit-btn" onClick={onExitTrace}>{__tr("Exit Trace")}</button>
          </div>
        )}

        {!activeCommand && selectionBox && doc.activeSpace === 'model' && (
          <div className="canvas-command-banner selection-prompt" data-testid="canvas-selection-box-banner">
            <span className="cmd-badge">{selectionBox.crossing ? 'CROSSING' : 'WINDOW'}</span>
            <span className="cmd-prompt">
              {__tr("Specify opposite corner — click to select · Esc to cancel")}
            </span>
            <button
              type="button"
              className="cmd-cancel-x"
              onClick={() => setSelectionBox(null)}
              title={__tr("Cancel selection box (Esc)")}
            >
              ✕
            </button>
          </div>
        )}

        {activeGrip?.gripId === 'text' && !activeCommand && (
          // The value of a dimension moves click by click: say where the second click goes (maal-tekst-udenfor-01).
          <div className="canvas-command-banner drafting-prompt" role="status" data-testid="dim-value-grip-prompt">
            <span className="cmd-prompt">{__tr("Click where the value should go. Esc cancels.")}</span>
          </div>
        )}

        {activeCommand && doc.activeSpace === 'model' && placePrompt(
          <div
            className={`canvas-command-banner drafting-prompt${cornerTool && !splitView ? ' fillet-prompt' : ''}${activeCommand.notice ? ' has-notice' : ''}${arrayPrompt ? ' array-prompt' : (nearPrompt && activeCommand.name !== 'ROTATE') || (filletPicked && filletSlot === 'see-through') ? ' clear-target' : ''}`}
            onMouseMove={promptDock ? e => e.stopPropagation() : undefined}
            onMouseUp={promptDock ? e => e.stopPropagation() : undefined}
            data-fillet-radius={activeCommand.name === 'FILLET' && !splitView && activeCommand.mode === 'R' && !activeCommand.pointModifier ? 'true' : undefined}
          >
            {!isObjectPickStep(activeCommand) &&
              activeCommand.name !== 'ZOOM' &&
              !(activeCommand.name === 'MEASUREGEOM' && activeCommand.mode === 'QUICK') && (
              <button
                type="button"
                className={oneShotOsnap ? 'cmd-badge snap-picker' : 'mini-btn snap-picker'}
                title={__tr("ONE-SHOT OSNAP OVERRIDE")}
                aria-expanded={!!osnapMenu}
                onClick={(event) => {
                  const canvas = containerRef.current?.getBoundingClientRect();
                  if (!canvas) return;
                  const button = event.currentTarget.getBoundingClientRect();
                  setOsnapMenu(osnapMenu ? null : { x: button.left - canvas.left, y: button.bottom - canvas.top + 6 });
                }}
              >
                1× {oneShotOsnap ? __tr(oneShotOsnap.label, 'snap') : 'OSNAP'} ▾
              </button>
            )}
            <span
              className={
                activeCommand.name === 'MEASUREGEOM' && activeCommand.mode === 'QUICK'
                  ? 'cmd-badge cmd-badge-quick'
                  : 'cmd-badge'
              }
              data-testid={
                activeCommand.name === 'MEASUREGEOM' && activeCommand.mode === 'QUICK'
                  ? 'quick-measure-indicator'
                  : undefined
              }
            >
              {activeCommand.name === 'MEASUREGEOM' && activeCommand.mode === 'QUICK'
                ? `${promptName} · ${__tr('Quick', 'option')}`
                : promptName}
            </span>
            <span className="cmd-prompt">
              {(() => {
                const raw = stripLeadingCommandName(promptName ?? activeCommand.name, commandPrompt(activeCommand, uiLang));
                return commaMode === 'decimal' ? raw.replace(/\bx,y\b/g, 'x;y') : raw;
              })()}
            </span>
            {activeCommand.notice && (
              // A refusal or a removed-constraint note, where the user is looking (bank-f-049 #3). Also in the history.
              <span className="cmd-notice" role="status" data-testid="command-notice">
                {stripLeadingCommandName(activeCommand.name, commandHistoryLine(activeCommand.notice, uiLang))}
              </span>
            )}
            {referenceDirection && dynamicEditor}
            {doc.settings.inferConstraints &&
              ['LINE', 'PLINE', 'RECTANG', 'CIRCLE', 'ARC'].includes(activeCommand.name) && (
                <span
                  className={`constr-live-pill${ctrlHeld ? ' paused' : ''}`}
                  data-testid="canvas-constr-live-pill"
                  title={__tr("Dynamic Live Constraints active — hold Ctrl to temporarily skip")}
                >
                  {ctrlHeld
                    ? 'CONSTR PAUSED'
                    : liveInference && liveInference.inferred.length > 0
                      ? `CONSTR: ${liveInference.inferred.map((x) => x.glyph).join(' ')}`
                      : 'CONSTR ON · Ctrl: skip'}
                </span>
              )}
            {activeCommand.name !== 'FILLET' && (
              <button type="button" className="cmd-cancel-x" onClick={onCancelCommand} title={__tr("Cancel (Esc)")}>
                ✕
              </button>
            )}
          </div>
        )}

        {(paperPickCommand || sheetCommand || (doc.activeSpace !== 'model' && isPaperViewportMeasureCmd(activeCommand))) && activeCommand && (
          <div className="canvas-command-banner" data-testid="paper-command-banner">
            <span
              className={
                activeCommand.name === 'MEASUREGEOM' && activeCommand.mode === 'QUICK'
                  ? 'cmd-badge cmd-badge-quick'
                  : 'cmd-badge'
              }
              data-testid={
                activeCommand.name === 'MEASUREGEOM' && activeCommand.mode === 'QUICK'
                  ? 'quick-measure-indicator'
                  : undefined
              }
            >
              {activeCommand.name === 'MEASUREGEOM' && activeCommand.mode === 'QUICK'
                ? `${activeCommand.name} · ${__tr('Quick', 'option')}`
                : activeCommand.name}
            </span>
            {sheetCommand && (
              <span className="cmd-badge sheet-badge" data-testid="sheet-command-badge" title={__tr('Works on the objects of this sheet, in millimetres on the paper. The model is not changed.')}>
                {__tr('On the sheet · mm')}
              </span>
            )}
            <span className="cmd-prompt">
              {(() => {
                const raw = stripLeadingCommandName(activeCommand.name, commandPrompt(activeCommand, uiLang));
                return commaMode === 'decimal' ? raw.replace(/\bx,y\b/g, 'x;y') : raw;
              })()}
            </span>
            <button type="button" className="cmd-cancel-x" onClick={onCancelCommand} title={__tr("Cancel (Esc)")}>
              ✕
            </button>
          </div>
        )}
        {doc.activeSpace !== 'model' && !paperPickCommand && !sheetCommand && !isPaperViewportMeasureCmd(activeCommand) && (
          <div ref={sheetBanner} className={`canvas-command-banner paper-banner${!mviewLayout && !vplayerPickLayout ? ' sheet-tools' : ''}`} data-testid="sheet-banner">
            <span className="cmd-prompt" tabIndex={0}>
              {sheetView?.inside
                ? sheetView.vp.locked ? __tr('Locked viewports keep their scale and position') + ' · Esc'
                  : __tr('Inside viewport · Drag or scroll to pan · Esc to leave')
                : mviewLayout
                  ? __tr('Click two corners · Scroll to zoom · Enter/Esc')
                  : vplayerPickLayout
                    ? __tr('Click a viewport to choose it · Scroll to zoom')
                    : paperLayout?.viewports?.length
                      ? __tr('Click a viewport for scale · Double-click to pan inside')
                      : trFmt('You are drawing on the sheet "{name}" (mm, {zoom}%) — Drag to select · Middle button or Space and drag to pan · Scroll to zoom', { name: paperLayout?.name ?? '', zoom: Math.round(paperView.zoom * 100) }, uiLang)}
              {mviewLayout && !mviewLayout.viewports?.length && ' · ' + __tr('First frame replaces the automatic view')}
            </span>
            {sheetHint && !sheetView?.inside && !paperLayout?.viewports?.length && !mviewLayout && !vplayerPickLayout && (
              <span className="sheet-mouse-hint" tabIndex={0} data-testid="sheet-mouse-hint" role="status">
                {__tr('New on the sheet: drag on empty paper to select with a box, as in the model. To pan, drag with the middle button or hold Space and drag.')}
              </span>
            )}
            {mviewLayout && onCommandInput && (
              <label style={{ whiteSpace: 'nowrap' }}>
                {__tr('Scale', 'paper')}{' '}
                <select className="mini-btn" value={newScale} onChange={e => {
                  const value = Number(e.currentTarget.value);
                  e.currentTarget.blur();
                  // A single number is the N of 1:N, so the exact value (also 0.2 = 5:1) reaches MVIEW unchanged.
                  onCommandInput(value ? String(value) : 'FIT');
                }}>
                  {drawingScaleOptions(newScale).map(s => <option key={s} value={s}>{formatDrawingScale(s, t('prompt.word.fitScale'))}</option>)}
                </select>
              </label>
            )}
            {!activeCommand && !!paperLayout?.viewports?.length && (
              <button type="button" className="mini-btn" onClick={() => onRunCommand('LAYOUT')}>
                {__tr('Edit view & scale…')}
              </button>
            )}
            {(paperView.zoom !== 1 || paperView.panX !== 0 || paperView.panY !== 0) && (
              <button type="button" className="mini-btn" onClick={() => setPaperView({ panX: 0, panY: 0, zoom: 1 })}>
                {__tr("Reset Fit")}
              </button>
            )}
            <button
              type="button"
              className="mini-btn"
              onClick={() => onRunCommand('MVIEW')}
              title={__tr("Click two corners on the sheet to place a viewport (MVIEW)")}
            >
              {__tr("+ Viewport (MVIEW)")}
            </button>
            <button type="button" className="mini-btn accent" onClick={() => onRunCommand('PLOT')}>
              {__tr("Plot / Vector PDF")}
            </button>
          </div>
        )}
      </div>

      {/* Right-click CAD Context Menu */}
      {contextMenu && (
        <div
          className="cad-context-menu"
          style={{ left: Math.max(0, Math.min(contextMenu.x, size.width - 190)), top: Math.max(0, Math.min(contextMenu.y, size.height - 350)) }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button type="button" data-help-cmd="REPEAT" onClick={() => { setContextMenu(null); onFinishOrRepeat(); }}>
            {__tr("Repeat Last Command")} <span>Enter</span>
          </button>
          <button type="button" data-help-cmd="ZE" onClick={() => { setContextMenu(null); onZoomExtents(); }}>
            {__tr("Zoom Extents")} <span>ZE</span>
          </button>
          <div className="ctx-sep" />
          <button type="button" disabled={selectedIds.size === 0} data-help-cmd="MOVE" onClick={() => { setContextMenu(null); onRunCommand('MOVE'); }}>
            {__tr("Move")} <span>M</span>
          </button>
          <button type="button" disabled={selectedIds.size === 0} data-help-cmd="COPY" onClick={() => { setContextMenu(null); onRunCommand('COPY'); }}>
            {__tr("Copy")} <span>CO</span>
          </button>
          <button type="button" disabled={selectedIds.size === 0} data-help-cmd="ROTATE" onClick={() => { setContextMenu(null); onRunCommand('ROTATE'); }}>
            {__tr("Rotate")} <span>RO</span>
          </button>
          <button type="button" disabled={selectedIds.size === 0} data-help-cmd="MIRROR" onClick={() => { setContextMenu(null); onRunCommand('MIRROR'); }}>
            {__tr("Mirror")} <span>MI</span>
          </button>
          <div className="ctx-sep" />
          {/* Draw order of the selected objects (DRAWORDER): Above and Under ask which objects to compare with. */}
          <button type="button" disabled={selectedIds.size === 0} data-help-cmd="DRAWORDER" data-testid="ctx-draworder-front" onClick={() => { setContextMenu(null); onRunCommand('DRAWORDER F'); }}>
            {__tr("Bring to Front")}
          </button>
          <button type="button" disabled={selectedIds.size === 0} data-help-cmd="DRAWORDER" data-testid="ctx-draworder-back" onClick={() => { setContextMenu(null); onRunCommand('DRAWORDER B'); }}>
            {__tr("Send to Back")}
          </button>
          <button type="button" disabled={selectedIds.size === 0} data-help-cmd="DRAWORDER" data-testid="ctx-draworder-above" onClick={() => { setContextMenu(null); onRunCommand('DRAWORDER A'); }}>
            {__tr("Bring Above Objects…")}
          </button>
          <button type="button" disabled={selectedIds.size === 0} data-help-cmd="DRAWORDER" data-testid="ctx-draworder-under" onClick={() => { setContextMenu(null); onRunCommand('DRAWORDER U'); }}>
            {__tr("Send Under Objects…")}
          </button>
          <div className="ctx-sep" />
          <button type="button" disabled={selectedIds.size === 0} data-help-cmd="COPYCLIP" onClick={() => { setContextMenu(null); onCopyClip(); }}>
            {__tr("Copy to Clipboard")} <span>Ctrl+C</span>
          </button>
          <button type="button" data-help-cmd="PASTECLIP" onClick={() => { setContextMenu(null); onPasteClip(); }}>
            {__tr("Paste")} <span>Ctrl+V</span>
          </button>
          <button type="button" className="danger" disabled={selectedIds.size === 0} data-help-cmd="ERASE" onClick={() => { setContextMenu(null); onEraseSelected(); }}>
            {__tr("Erase Selected")} <span>Del</span>
          </button>
        </div>
      )}

      {!referenceDirection && dynamicEditor}

      {doc.activeSpace === 'model' &&
        !doc.settings.suppressCursorBadges &&
        cursorScreen &&
        activeCommand?.name === 'ERASE' &&
        activeCommand.mode === 'SELECT' && (() => {
          const eraseCount = activeCommand.entityIds?.length ?? 0;
          const hintText =
            eraseCount === 0
              ? __tr('0 selected · Enter to erase')
              : eraseCount === 1
                ? __tr('1 selected · Enter to erase')
                : trFmt('{count} selected · Enter to erase', { count: eraseCount }, uiLang);
          const estW = Math.min(260, Math.max(150, hintText.length * 7 + 16));
          const estH = 24;
          const gap = 18;
          const margin = 8;
          const left =
            cursorScreen.x + gap + estW <= size.width - margin
              ? Math.max(margin, cursorScreen.x + gap)
              : Math.max(margin, cursorScreen.x - gap - estW);
          const top =
            cursorScreen.y + gap + estH <= size.height - margin
              ? Math.max(margin, cursorScreen.y + gap)
              : Math.max(margin, cursorScreen.y - gap - estH);
          const isLight = theme === 'light';
          return (
            <div
              data-testid="erase-cursor-hint"
              style={{
                position: 'absolute',
                left,
                top,
                zIndex: 35,
                pointerEvents: 'none',
                whiteSpace: 'nowrap',
                background: isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(15, 23, 42, 0.92)',
                color: isLight ? '#0f172a' : '#e2e8f0',
                border: `1px solid ${eraseCount > 0 ? '#f87171' : '#38bdf8'}`,
                borderRadius: 4,
                padding: '2px 7px',
                fontSize: 11,
                fontWeight: 500,
                boxShadow: '0 2px 6px rgba(0,0,0,0.22)',
              }}
            >
              {hintText}
            </div>
          );
        })()}

      {doc.activeSpace === 'model' &&
        doc.settings.dynInput &&
        !doc.settings.suppressCursorBadges &&
        cursorScreen &&
        (scaleRefMode === 'REF_BASE' || scaleRefMode === 'REF_NEW_FIRST') && (() => {
          const hintText =
            scaleRefMode === 'REF_BASE'
              ? __tr('1st reference point (or type length)')
              : `Ref ${scaleRefShown ?? ''} · ${__tr('1st point of new length')}`;
          const estW = Math.min(300, Math.max(160, hintText.length * 7 + 16));
          const estH = 24;
          const gap = 18;
          const margin = 8;
          const left =
            cursorScreen.x + gap + estW <= size.width - margin
              ? Math.max(margin, cursorScreen.x + gap)
              : Math.max(margin, cursorScreen.x - gap - estW);
          const top =
            cursorScreen.y + gap + estH <= size.height - margin
              ? Math.max(margin, cursorScreen.y + gap)
              : Math.max(margin, cursorScreen.y - gap - estH);
          const isLight = theme === 'light';
          return (
            <div
              data-testid="scale-ref-cursor-hint"
              style={{
                position: 'absolute',
                left,
                top,
                zIndex: 35,
                pointerEvents: 'none',
                whiteSpace: 'nowrap',
                background: isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(15, 23, 42, 0.92)',
                color: isLight ? '#0f172a' : '#e2e8f0',
                border: '1px solid #38bdf8',
                borderRadius: 4,
                padding: '2px 7px',
                fontSize: 11,
                fontWeight: 500,
                boxShadow: '0 2px 6px rgba(0,0,0,0.22)',
              }}
            >
              {hintText}
            </div>
          );
        })()}

      {/* FR-017: Shift + Right-Click One-Shot OSNAP Override Menu */}
      {osnapMenu && (
        <div
          className="cad-context-menu"
          style={{
            left: Math.max(0, Math.min(osnapMenu.x, size.width - 220)),
            top: Math.max(0, Math.min(osnapMenu.y, size.height - 330)),
            maxHeight: Math.min(size.height, 330), overflowY: 'auto',
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div style={{ padding: '4px 10px', fontSize: 11, opacity: 0.65, fontWeight: 600 }}>
            {__tr("ONE-SHOT OSNAP OVERRIDE")} {oneShotOsnap ? `(${oneShotOsnap.mode.toUpperCase()})` : ''}
          </div>
          {(
            [
              ['Endpoint', 'endpoint'],
              ['Midpoint', 'midpoint'],
              ['Center', 'center'],
              ['Intersection', 'intersection'],
              ['Perpendicular', 'perpendicular'],
              ['Tangent', 'tangent'],
              ['Quadrant', 'quadrant'],
              ['Nearest', 'nearest'],
            ] as const
          ).map(([label, mode]) => (
            <button
              key={mode}
              type="button"
              onClick={() => {
                setOsnapMenu(null);
                setOneShotOsnap({ mode, label });
              }}
            >
              {__tr(label, 'snap')} <span>{mode.slice(0, 3).toUpperCase()}</span>
            </button>
          ))}
          <div className="ctx-sep" />
          {(
            [
              ['Mid Between 2 Points', 'M2P'],
              ['From Base Offset', 'FROM'],
            ] as const
          ).map(([label, cmd]) => (
            <button
              key={cmd}
              type="button"
              onClick={() => {
                setOsnapMenu(null);
                if (activeCommand && onCommandInput) onCommandInput(cmd);
                else onRunCommand(cmd);
              }}
            >
              {label} <span>{cmd}</span>
            </button>
          ))}
        </div>
      )}

      {/* SKETCHDIM value box while placing a new sketch dimension (VALUE step): Enter applies, Esc goes back to picking. */}
      {doc.activeSpace === 'model' && activeCommand?.name === 'SKETCHDIM' && activeCommand.step === 2 && (() => {
        const sd = activeCommand.sketchDim;
        const info = sketchDimValueBoxInfo(activeCommand, doc);
        if (!sd || !info) return null;
        const s = paneWorldToScreen(info.anchor, getActivePane());
        return (
          <SketchDimValueBox
            key={info.key}
            x={s.x}
            y={s.y}
            width={size.width}
            height={size.height}
            awayFrom={paneWorldToScreen(info.away, getActivePane())}
            initialValue={(sd.measured ?? 0).toFixed(doc.settings.precision)}
            label={paramMsg(info.labelKey, undefined, uiLang)}
            hint={paramMsg('sdBoxHintPlace', undefined, uiLang)}
            error={sd.error}
            ariaLabel={paramMsg('sdBoxAria', undefined, uiLang)}
            onSubmit={(v, edited) => onCommandInput?.(edited ? v : '')}
            onCancel={() => onCommandInput?.('REPICK')}
            action={sd.error ? { label: paramMsg('sdChipDriven', undefined, uiLang), onClick: () => onCommandInput?.('DRIVEN') } : undefined}
            avoid={sketchConflictScreenRect(sd.blockers)}
            testId="sketch-dim-place-box"
          />
        );
      })()}

      {/* INSERT value box at the copy just placed (insert-feltvaerdier-01). */}
      {doc.activeSpace === 'model' && activeCommand?.name === 'PLACEBLOCK' && activeCommand.mode === PLACEBLOCK_FIELD_VALUES &&
        onPlaceFieldValues && onPlaceFieldDraft && (() => {
        const id = activeCommand.entityIds?.[0];
        const ins = id ? doc.entities.find((e) => e.id === id) : undefined;
        if (!ins || ins.type !== 'insert') return null;
        const fields = perCopyBlockFields(doc.blocks[ins.blockName]);
        if (!fields.length) return null;
        const s = paneWorldToScreen(ins.position, getActivePane());
        return (
          <BlockFieldValueBox
            key={ins.id}
            x={s.x}
            y={s.y}
            width={size.width}
            height={size.height}
            copyNumber={activeCommand.step}
            fields={fields}
            surfaceSeparator={isSurfaceFinish(doc.blocks[ins.blockName]) ? doc.dimStyle.decimalSeparator ?? '.' : undefined}
            values={ins.attributes ?? {}}
            onSubmit={onPlaceFieldValues}
            onDraft={onPlaceFieldDraft}
            onCancel={onCancelCommand}
          />
        );
      })()}

      {/* SKETCHDIM value box on a double-clicked dimension: a new value drives the geometry. */}
      {sketchDimEdit && onSketchDimValue && !activeCommand && doc.activeSpace === 'model' && (() => {
        const dim = getEntityById(doc, sketchDimEdit.dimId);
        if (!dim || dim.type !== 'dimension') return null;
        const source = sketchTargetFromDimension(doc, dim);
        if (!source) return null;
        const link = sketchDimensionConstraint(doc, dim.id);
        const measured = measureSketchTarget(source).toFixed(doc.settings.precision);
        const initial = link
          ? link.expression?.trim() || link.parameterName?.trim() || (link.targetValue !== undefined ? String(link.targetValue) : measured)
          : measured;
        const s = paneWorldToScreen(sketchDimensionTextPoint(dim), getActivePane());
        const edgeSp = paneWorldToScreen(sketchTargetAwayPoint(source), getActivePane());
        const driven = isDrivenDimension(dim);
        const hintKey = link ? 'sdBoxHintDriving' : driven ? 'sdBoxHintDriven' : 'sdBoxHintPlain';
        // A conflict offers to keep the dimension as a driven one (in parentheses) right in the box.
        const action = sketchDimEdit.error && !driven && onSketchDimMakeDriven
          ? {
              label: paramMsg(link ? 'sdMakeDriven' : 'sdChipDriven', undefined, uiLang),
              onClick: () => {
                onSketchDimMakeDriven(dim.id);
                closeSketchDimEdit();
              },
            }
          : undefined;
        return (
          <SketchDimValueBox
            key={`edit:${dim.id}`}
            x={s.x}
            y={s.y}
            width={size.width}
            height={size.height}
            awayFrom={edgeSp}
            initialValue={initial}
            label={paramMsg(sketchDimBoxLabelKey(source), undefined, uiLang)}
            hint={paramMsg(hintKey, undefined, uiLang)}
            error={sketchDimEdit.error}
            ariaLabel={paramMsg('sdBoxAria', undefined, uiLang)}
            onSubmit={(v, edited) => {
              if (!edited && link) {
                closeSketchDimEdit();
                return;
              }
              const res = onSketchDimValue(dim.id, v || initial);
              if (res === true) closeSketchDimEdit();
              else if (typeof res === 'object') setSketchDimEdit({ dimId: dim.id, error: res.message, blockers: res.blockers });
              else setSketchDimEdit({ dimId: dim.id, error: typeof res === 'string' ? res : paramMsg('dcBadOrConflict', undefined, uiLang) });
            }}
            onCancel={closeSketchDimEdit}
            action={action}
            avoid={sketchConflictScreenRect(sketchDimEdit.blockers)}
            testId="sketch-dim-edit-box"
          />
        );
      })()}

      {/* Screen-only Table Formula Error Callout anchored beside the cell (never printed or exported) */}
      {!activeCommand && !modalOpen && !selectedConstraintHit && (() => {
        const tableDecimalSep = tableDefaultDecimalSeparator(doc.dimStyle?.decimalSeparator, uiLang);
        const spaceEnts =
          doc.activeSpace === 'model'
            ? doc.entities
            : (doc.layouts?.find((l) => l.id === doc.activeSpace)?.paperEntities ?? []);
        let targetTable: TableEntity | null = null;
        let targetDiag: TableFormulaCellDiagnostic | null = null;

        if (hoveredTableError) {
          const t = spaceEnts.find((e): e is TableEntity => e.type === 'table' && e.id === hoveredTableError.entityId);
          if (t && isEntityVisible(t, doc)) {
            const d = diagnoseTableFormulas(t, { decimalSeparator: tableDecimalSep }).get(`${hoveredTableError.row},${hoveredTableError.col}`);
            if (d) {
              targetTable = t;
              targetDiag = d;
            }
          }
        }
        if (!targetDiag && selectedIds.size === 1) {
          const [onlyId] = selectedIds;
          const t = spaceEnts.find((e): e is TableEntity => e.type === 'table' && e.id === onlyId);
          if (t && isEntityVisible(t, doc)) {
            const diags = diagnoseTableFormulas(t, { decimalSeparator: tableDecimalSep });
            if (diags.size > 0) {
              targetTable = t;
              if (activeTableCell?.entityId === t.id) {
                targetDiag =
                  diags.get(`${activeTableCell.row},${activeTableCell.col}`) ??
                  Array.from(diags.values()).find(
                    (d) =>
                      (d.causeCell && d.causeCell.row === activeTableCell.row && d.causeCell.col === activeTableCell.col) ||
                      (d.otherCell && d.otherCell.row === activeTableCell.row && d.otherCell.col === activeTableCell.col),
                  ) ??
                  diags.values().next().value ??
                  null;
              } else {
                targetDiag = diags.values().next().value ?? null;
              }
            }
          }
        }
        if (!targetTable || !targetDiag) return null;

        const rect = tableCellWorldRect(targetTable, targetDiag.row, targetDiag.col);
        let tl: Point2D;
        let br: Point2D;
        if (doc.activeSpace === 'model') {
          const pane = getActivePane();
          tl = paneWorldToScreen({ x: rect.minX, y: rect.maxY }, pane);
          br = paneWorldToScreen({ x: rect.maxX, y: rect.minY }, pane);
        } else {
          const layout = doc.layouts?.find((l) => l.id === doc.activeSpace);
          if (!layout) return null;
          const pl = paperSheetPlacement(size.width, size.height, layout, paperView);
          tl = { x: pl.sx + rect.minX * pl.pxPerMm, y: pl.sy + pl.sheetH - rect.maxY * pl.pxPerMm };
          br = { x: pl.sx + rect.maxX * pl.pxPerMm, y: pl.sy + pl.sheetH - rect.minY * pl.pxPerMm };
        }
        // Only show when the cell is roughly inside the visible canvas area
        if (br.x < -40 || tl.x > size.width + 40 || br.y < -40 || tl.y > size.height + 40) return null;

        const cardW = Math.min(268, Math.max(180, size.width - 16));
        const compactCallout = size.height < 160;
        const marginY = compactCallout ? 4 : 8;
        const estH = Math.min(compactCallout ? 88 : 112, Math.max(40, size.height - marginY * 2));
        const left = Math.min(Math.max(8, tl.x), Math.max(8, size.width - cardW - 8));
        const spaceBelow = size.height - br.y;
        const top =
          spaceBelow >= estH + marginY + 4
            ? Math.max(marginY, Math.min(size.height - estH - marginY, br.y + 8))
            : Math.max(marginY, Math.min(size.height - estH - marginY, tl.y - estH - 8));
        const formatted = formatTableFormulaDiagnostic(targetDiag, uiLang);
        const locked = isEntityLocked(targetTable, doc);
        const jump = targetDiag.jumpTarget;
        const tableId = targetTable.id;

        return (
          <div
            className={`table-error-callout${compactCallout ? ' is-compact' : ''}`}
            data-testid="table-error-callout"
            data-cell-ref={targetDiag.ref}
            data-error-code={targetDiag.code}
            role="note"
            style={{ left, top, width: cardW }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="table-error-callout-head">
              <span className="table-error-callout-title">⚠ {formatted.title}</span>
            </div>
            <p className="table-error-callout-cause">{formatted.cause}</p>
            <p className="table-error-callout-fix">{formatted.fix}</p>
            {onFocusTableCell && !locked && jump && (
              <div className="table-error-callout-actions">
                <button
                  type="button"
                  className="mini-btn accent"
                  data-testid="table-error-callout-fix"
                  onClick={() => onFocusTableCell(tableId, jump.row, jump.col)}
                >
                  {jump.row === targetDiag.row && jump.col === targetDiag.col
                    ? trFmt('Edit {cell}', { cell: jump.ref }, uiLang)
                    : trFmt('Go to {cell}', { cell: jump.ref }, uiLang)}
                </button>
              </div>
            )}
          </div>
        );
      })()}

      {/* Interactive Inline Constraint Badge Editor / Delete Popover (dynamically anchored across pan/zoom!) */}
      {selectedConstraintHit && doc.activeSpace === 'model' && (() => {
        const liveScreenAnchor = paneWorldToScreen(selectedConstraintHit.anchorWorld, getActivePane());
        // In front of everything and never under an open panel (Parameters & constraints): the field is drawn on the
        // page, beside its badge, or just beside the panel when the badge is under it (bindinger-valg-01).
        const host = containerRef.current?.getBoundingClientRect();
        const hostLeft = host?.left ?? 0;
        const hostTop = host?.top ?? 0;
        const place = fieldClearOfPanels(
          { x: hostLeft + liveScreenAnchor.x, y: hostTop + liveScreenAnchor.y },
          { w: 260, h: badgeEditError ? 60 : 40 },
          { left: hostLeft, top: hostTop, right: hostLeft + size.width, bottom: hostTop + size.height },
          collectCanvasOverlayObstacles(containerRef.current),
        );
        return createPortal(
        <div
          className="constraint-inline-popover is-floating"
          data-testid="constraint-inline-popover"
          style={{ left: place.left, top: place.top }}
          onMouseDown={(e) => e.stopPropagation()}
          onMouseMove={(e) => e.stopPropagation()}
        >
          {selectedConstraintHit.dimensional ? (
            <>
              <div className="constraint-inline-row">
                <span className="constraint-inline-kind" title={describeConstraint(selectedConstraintHit.constraint, doc, uiLang)}>
                  {constraintKindName(selectedConstraintHit.constraint.kind, uiLang)}
                </span>
                <input
                  ref={badgeInputRef}
                  className="constraint-inline-input"
                  aria-label={__tr("Value, variable or formula")}
                  title={__tr("Number, variable (e.g. width) or formula (e.g. width/2). Enter = apply.")}
                  value={badgeEditExpr}
                  placeholder={__tr("number / variable / formula")}
                  style={badgeEditError ? { borderColor: '#f87171' } : undefined}
                  onChange={(e) => {
                    setBadgeEditExpr(e.target.value);
                    if (badgeEditError) setBadgeEditError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      commitBadgeEdit();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      setBadgeEditError(null);
                      setSelectedConstraintHit(null);
                    }
                  }}
                />
                <button type="button" className="mini-btn accent" onClick={commitBadgeEdit} title={__tr("Apply & solve (Enter)")}>
                  OK
                </button>
                {onDeleteConstraint && (
                  <button
                    type="button"
                    className="mini-btn danger"
                    onClick={() => {
                      onDeleteConstraint(selectedConstraintHit.constraint.id);
                      setBadgeEditError(null);
                      setSelectedConstraintHit(null);
                    }}
                    title={__tr("Delete constraint (Del)")}
                    aria-label={__tr("Delete constraint")}
                  >
                    ×
                  </button>
                )}
              </div>
              {badgeEditError && (
                <div style={{ color: '#f87171', fontSize: 10, marginTop: 3, paddingLeft: 2 }}>
                  {badgeEditError}
                </div>
              )}
            </>
          ) : (
            <div className="constraint-inline-row">
              <span className="constraint-inline-kind" title={describeConstraint(selectedConstraintHit.constraint, doc, uiLang)}>
                {describeConstraint(selectedConstraintHit.constraint, doc, uiLang)}
              </span>
              {onDeleteConstraint && (
                <button
                  type="button"
                  className="mini-btn danger"
                  onClick={() => {
                    onDeleteConstraint(selectedConstraintHit.constraint.id);
                    setBadgeEditError(null);
                    setSelectedConstraintHit(null);
                  }}
                  title={__tr("Delete constraint (Del)")}
                >
                  {__tr("Delete ×")}
                </button>
              )}
            </div>
          )}
        </div>,
        document.body,
        );
      })()}

      {/* Contextual Floating Quick-Constrain Bar (visible when Live Constraints ON and 1-3 entities selected) */}
      {quickConstrainModel && onQuickApplyConstraint && (
        <div
          className="quick-constrain-bar"
          data-testid="quick-constrain-bar"
          onMouseDown={(e) => e.stopPropagation()}
          onMouseMove={(e) => e.stopPropagation()}
        >
          <span
            className={`qc-dof-pill ${quickConstrainModel.status}`}
            title={__tr("Parametric Degrees of Freedom status for selection")}
          >
            {quickConstrainModel.status === 'full'
              ? __tr("✓ Full")
              : quickConstrainModel.status === 'over'
                ? __tr("⚠ Over")
                : quickConstrainModel.status === 'under'
                  ? quickConstrainModel.remainingTotal === null
                    ? __tr("Can still move")
                    : `DOF ${quickConstrainModel.remainingTotal}`
                  : trFmt("{v0} sel", { v0: quickConstrainModel.entities.length }, uiLang)}
          </span>

          {quickDimPending ? (
            <div className="qc-dim-inline">
              <span className="constraint-inline-kind">{constraintKindName(quickDimPending.kind as ConstraintKind, uiLang)}:</span>
              <input
                ref={quickDimInputRef}
                className="constraint-inline-input"
                aria-label={__tr("Quick constraint value")}
                aria-invalid={quickDimPending.error ? true : undefined}
                value={quickDimPending.value}
                style={quickDimPending.error ? { borderColor: '#f87171' } : undefined}
                title={quickDimPending.error ?? undefined}
                onChange={(e) => setQuickDimPending({ ...quickDimPending, value: e.target.value, error: null })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    commitQuickDim();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setQuickDimPending(null);
                  }
                }}
              />
              <button type="button" className="mini-btn accent" onClick={commitQuickDim}>
                {__tr("Apply")}
              </button>
              <button
                type="button"
                className="mini-btn"
                onClick={() => setQuickDimPending(null)}
                aria-label={__tr("Cancel")}
              >
                ✕
              </button>
              {quickDimPending.error && (
                <span role="alert" data-testid="quick-dim-error" style={{ color: '#f87171', fontSize: 10, marginLeft: 4 }}>
                  {quickDimPending.error}
                </span>
              )}
            </div>
          ) : (
            <>
              {quickConstrainModel.options.map((opt) => (
                <button
                  key={`${opt.category}-${opt.kind}`}
                  type="button"
                  className={`qc-btn ${opt.category === 'dimensional' ? 'dim' : ''}`}
                  title={`${constraintKindName(opt.kind as ConstraintKind, uiLang)}: ${constraintKindHelp(opt.kind as ConstraintKind, uiLang)}`}
                  onClick={() => {
                    if (opt.category === 'geometric') {
                      onQuickApplyConstraint('geometric', opt.kind, quickConstrainModel.entityIds);
                    } else {
                      const measured = measureDimensionInputValue(
                        opt.kind as Parameters<typeof measureDimensionInputValue>[0],
                        quickConstrainModel.entities,
                      );
                      const ok = measured !== null && Number.isFinite(measured);
                      // Shown rounded; Enter on the untouched value locks the exact size (nothing moves).
                      const shown = ok ? String(Number(measured.toFixed(doc.settings.precision))) : '100';
                      setQuickDimPending({
                        kind: opt.kind,
                        label: opt.label,
                        value: shown,
                        shown,
                        ...(ok ? { exact: exactValueText(measured) } : {}),
                      });
                      focusNewField(() => quickDimInputRef.current, true);
                    }
                  }}
                >
                  <span className="qc-glyph">{opt.glyph}</span>
                  <span>{constraintKindName(opt.kind as ConstraintKind, uiLang)}</span>
                </button>
              ))}
            </>
          )}
        </div>
      )}
      {overlayPanels}
    </div>
  );
};
