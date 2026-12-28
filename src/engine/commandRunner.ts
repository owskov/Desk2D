import { paperViewLayoutId } from '@core/paperSpaceView';
import { availableSiteBlock, displayNorthAngle, siteAnnotation, siteBlockLabel, siteScale } from '@core/siteSymbols';
import { isMaterial } from '@geom/index';
import { materialLimited, materialUnitScale, placedHatch } from '@core/hatchSize';
import { acceptsPaperHeight, setPaperHeight } from '@core/paperHeight';
import { surfacePlacement } from './surfacePlacement';
import { isSurfaceFinish } from '@core/surfaceFinish';
import { createDefaultSettings } from '@core/types';
import { appendWall } from '@core/wallJoints';
import { prepareExplosion } from './explodeTransfer';
import { editConflict, referencedEdges, transferJoinedEdges } from './contourTransfer';
import { prepareSplitTransfer, splitWarnings } from '@core/splitTransfer';
import { resolveSplitPair } from '@parametric/splitPair';
import { isMutantActive } from '@core/testHooks';
import { ellipseAfterAxes, ellipseArcAngle, ellipseArcEntity, ellipseAxisPoint, ellipseChoiceInput, ellipseFirstStep, ellipseOf, ellipsePolarOfPoint } from './ellipseSteps';
import { hasOwnNonUndoUKeyword, isFreeTextUndoStep, isRepeatingUndoCommand, STEP_UNDO_CMDS } from './commandUndoGuard';
import { LIST_REPORT_HEADER, overkillScope, overkillSummary, purgeRemovedText } from '@core/commandDisplay';
import { resolveCommandUndoLabel, sanitizeUndoLabel } from '@core/undoStepLabels';
import { spaceEntities } from '@core/spaceEntities';
import { PICK_WORD_COMMANDS, pickPointsOn, readPickWord } from './pickWords';
import { checkGroupName, groupMemberCounts, groupName, nextNumberedGroupName, renameGroup, type GroupNameProblem } from '@core/drawingGroups';
import { readAppLanguage, trUi } from '@core/i18n';
import {
  computeMeasureGeomPreview,
  createMeasureGeomState,
  fmtMeasureNum,
  safeMeasurePrecision,
  formatAreaLog,
  formatDistanceLog,
  handleMeasureGeomInput,
  handleMeasureGeomPoint,
  isMeasureGeomObjectPick,
  measureClosedObjectAt,
  measurePolygonPoints,
} from './measureGeom';
import {
  analyzeHatchDensity,
  angleBetweenPoints,
  angleOf,
  Arc2D,
  arcContinueFromTangent,
  arcEndpoints,
  arcFrom3Points,
  arcFromCenterStartAngle,
  arcFromStartCenterAngle,
  arcFromStartCenterEnd,
  arcFromStartCenterLength,
  arcFromStartEndAngle,
  arcFromStartEndDirection,
  arcFromStartEndRadius,
  arcSweepCCW,
  arcToBulge,
  bboxExpand,
  bboxFromPoints,
  bboxFromRect,
  bboxIntersects,
  type BoundaryGap,
  buildRectangFromCorners,
  bulgeToArc,
  circleFrom2Points,
  circleFrom3Points,
  circleFromTTR,
  chamferPolylineCorner,
  closestPointOnArc,
  DEG2RAD,
  dist,
  distPointToSegment,
  generateRevCloudVertices,
  HATCH_DEFINITIONS,
  type HatchPatternName,
  intersectInfiniteLines,
  intersectSegments,
  isBBoxValid,
  filletPolylineCorner,
  formatHatchScale,
  nearestPolylineSegment,
  normalizeAngle,
  normalizePolylineWidths,
  normalizeAngleSigned,
  Point2D,
  type PolylineCornerRefusal,
  pointInBulgePolyline,
  pointInPolygon,
  polarPoint,
  polygonArea,
  polygonFromEdge,
  PolylineVertex,
  RAD2DEG,
  rectangAdvancedVertices,
  regularPolygonVertices,
  sampleArc,
  sub,
  TWO_PI,
  unitDir,
} from '@geom/index';
import {
  formatGapDistance,
  getDesignatorPrefix,
  resolveBlockAttributeTexts,
  contactReference,
  schematicRotation,
  nextFreeDesignator,
  detectFillArea,
  pointInLoops,
  insertFillInDrawOrder,
  resolveBuiltInHatchPattern,
  groupSelectedFillAreas,
  matchLoopsToSources,
  normalizeFillLoops,
  sameLoop,
  aciToHex,
  alignEntities2Point,
  allocateUniqueTableHandle,
  type AppLanguage,
  BlockDefinition,
  boundaryCandidateEntities,
  type Layer,
  breakEntityAtPoints,
  CadDocument,
  CadEntity,
  chamferTwoLines,
  cloneEntity,
  createCenterLineBetweenLines,
  defaultLengthenDelta,
  defaultOffsetDistance,
  defaultTextHeightForUnits,
  createCenterMark,
  createId,
  createJoggedRadiusDim,
  detectEnclosedBoundary,
  detectEnclosedLoops,
  detectEnclosedLoopsWithGapTol,
  DimensionalConstraintKind,
  DimensionEntity,
  directDistancePoint,
  trackUnlinkedDimensionsInPatch,
  divideOrMeasureEntity,
  divideOrMeasureWithBlock,
  effectiveLinearRotation,
  ordinateMeasurement,
  baselineDimensionSpacing,
  newLinearDimensionAxis,
  entityBBox,
  entityMatchesBox,
  entityDistanceToPoint,
  entityToPrimitives,
  LAYER_HANDLE_PREFIX,
  explodeEntity,
  explodeInsertOneLevel,
  resolveInsertEntities,
  extendEntityAtPoint,
  extractClosedLoop,
  extractLooseClosedLoops,
  getTracedLoopSourceIds,
  closedEntityMeasure,
  exactFillLoopTags,
  fillExactTags,
  fillLoopsPerimeter,
  getEntityMetrics,
  filletLineAndArc,
  filletLineAndCircle,
  sharpenPolylineEntity,
  refilletPolylineEntity,
  filletTwoCurves,
  filletTwoLines,
  formatEntityListReport,
  formatJoinGapValue,
  fromOffsetPoint,
  GeometricConstraintKind,
  type GradientStyle,
  InsertEntity,
  getLayer,
  closePolylineGap,
  isEntityLocked,
  isEntityVisible,
  isJoinableEntity,
  joinEntities,
  unisolateLayersDoc,
  joinEntitiesForCommand,
  measureNearestOpenGap,
  measureSelfCloseGap,
  suggestJoinGapTolerance,
  lengthenEntityDetailed,
  LineEntity,
  makeBaseProps,
  midBetween2Points,
  mirrorEntity,
  offsetEntityDetailed,
  countOverlappingCopies,
  overkillDocument,
  OVERKILL_TOLERANCE,
  ParametricConstraint,
  parseCadInput,
  ucsRotation,
  ucsRotationDeg,
  type UcsState,
  peditAdvanced,
  pickBestEntity,
  pruneInvalidatedCurveEndpointConstraints,
  purgeDocument,
  remapPolylineConstraintsAfterTopologyChange,
  remapPolylineConstraintsByGeometryMatch,
  rotateEntity,
  scaleEntity,
  smartChamferTwoLines,
  smartFilletTwoLines,
  findCornerFilletArcs,
  findFilletArcOtherLine,
  SnapResult,
  TrackingGuideAnchor,
  findStretchAffectedIds,
  entityHasStretchPointInBoxes,
  stretchEntity,
  translateEntity,
  closedCurveHasSingleCut,
  isClosedCurveEntity,
  isTrimmableCurve,
  getEntityById,
  prepareCurveEdit,
  trimEntityAtPoint,
  UserParameter,
  FREEZE_CURRENT_REFUSED,
  layerMakeCurrent,
  auditAndRecoverDocument,
  auditDrawing,
  boundsOfEntities,
  isPointWindow,
  resolveCommandName,
  type TableEntity,
  attributeDefaultValues,
  newCopyValues,
  perCopyBlockFields,
  isScriptCommaReadingActive,
  isTypedCommaModeActive,
  withTypedCommaMode,
  type TypedCommaMode,
  feetInchesRefusal,
  lengthReadingLine,
  isImperialUnits,
  parseAngleExpr,
  parseCommandNumber,
  spacedFractionRefusal,
  withInputUnits,
} from '@core/index';
import { acceptsDirectFilletRadius, commandStepCommaRole, resolveCommandComma } from './commandStepComma';
import { drawOrderOptionState, drawOrderSelectState, handleDrawOrderInput, handleDrawOrderPick, isDrawOrderRefStep } from './drawOrder';
import {
  LENGTHEN_MESSAGES,
  lengthenModeKeyword,
  validateLengthenValue,
  type LengthenMode,
} from '@core/lengthenText';
import {
  applyOffsetLayer,
  hiddenOffsetLayerName,
  isOffsetLayerOptionKeyword,
  OFFSET_HIDDEN_LAYER_WARNING,
  OFFSET_LAYER_INVALID_INPUT,
  offsetLayerKeyword,
  resolveInitialOffsetLayer,
  resolveOffsetLayerMode,
  resolveOffsetTargetLayerName,
  writeOffsetLayerMode,
  type OffsetLayerMode,
} from '@core/offsetLayer';
import { sameTableName, tableNameKey } from '@core/tableNames';
import { isAngleInputStep, tryHandleAngleLockInput } from './angleInput';
import { canSkew, dimEdit, finishIso, isoEllipse, skewDimensions } from './isometric';
import { UNAVAILABLE_TEXT } from '@core/commandWords';
import { isIsoLinkMember, selectionUnitKey } from '@core/isoLink';
import { isoLinkText } from '@core/isoLinkText';
import { historyJoin, historyLine, historyLineCount, historyPart, historyWordText } from '@core/historyMessage';
import { layerNameMatches } from '@core/layerFilter';
import { LOCK_CHECKED_COMMANDS, lockedRefusalLine, lockedSkippedLine, lockedSkippedPart, splitLocked, type LockedSplit } from '@core/lockedLayers';
import { openingPlacement, cutPlacedOpening, healSmartWallOpenings, rerouteConnectedWires } from '@niche/index';
import {
  angularArcHoverBands,
  angularEdgeGeometry,
  angularEdgesMakeAngle,
  angularEdgeSigns,
  AutoDimHint,
  bindDimensionAssociations,
  type DimensionPickedSnap,
  clampArcAngularTextPos,
  isAngularVertexSnap,
  isHeadlessAngularCorner,
  pickAngularEdge,
  pickAngularTarget,
  pickCurveTarget,
  polylineSegmentRefs,
  polylineTessCurveRefs,
  regionCurveRefs,
  sameAngularEdge,
  type AngularArc,
  type AngularEdge,
  createInferredConstraintsForNewEntity,
  curveEditPreflightFails,
  findCoincidentTarget,
  getConstraintEntityBounds,
  getRequiredConstraintEntityCount,
  InferredConstraintPreview,
  type InteractiveConstraintPickSpec,
  pruneOrphanedConstraints,
  movesPinnedPoint,
  countRulesUsing,
  rulesRemovedLogs,
  resolveCoincidentPointIndices,
  solveConstraintsSafe,
  tryApplyConstraintSafely,
  upsertParametricConstraint,
  validateConstraintEntities,
  constraintKindName,
  entityTypeName,
  isWholeEntityFix,
  extractConstraintComponent,
  measureBuilderDimensionValue,
  paramMsg,
  exactValueText,
  adaptRulesToMirror,
  adaptRulesToRotation,
  adaptRulesToScale,
  adaptBoundStretch,
} from '@parametric/index';


/** EXPLODE on arc text (svg-folie-uden-ark-01): it stays one object; Text to Lines turns it into strokes. */
export const ARC_TEXT_EXPLODE_LINE = 'EXPLODE: Arc text cannot be exploded. Use Text to Lines (TXTEXP) to turn it into lines.';
export {
  getConstraintEntityBounds,
  getRequiredConstraintEntityCount,
  type InteractiveConstraintPickSpec,
  tryApplyConstraintSafely,
  upsertParametricConstraint,
  validateConstraintEntities,
};
import {
  DIRECT_DIM_CONSTRAINT_NAMES,
  DIRECT_GEOM_CONSTRAINT_NAMES,
  conflictResolveState,
  makeSelectedTextAnnotative,
  tryComputeV3Preview,
  tryHandleV3CommandInput,
  tryHandleV3CommandPoint,
  tryStartV3Command,
  handleV3CommandStroke,
  v3SelectPrompt,
} from './v3Commands';
import {
  tryComputeV4Preview,
  tryHandleV4CommandInput,
  tryHandleV4CommandPoint,
  tryStartV4Command,
} from './v4Commands';
import { tryComputeCursorFreeCamPreview } from './camCommands';
import { prepareSelectionCopy, swapMirroredArcDimRefs } from './copySelection';
import { sheetTranslation } from '@cam/nestSheetCut';
import {
  tryComputeSketchDimPreview,
  tryHandleSketchDimInput,
  tryHandleSketchDimPoint,
  tryStartSketchDim,
  type SketchDimPayload,
} from './sketchDimCommands';
import { SMARTDIM_ONE_PART_PROMPT } from './smartDim';
import { annotationLayerFor, createVerbFirstPickState } from './annotatePlacement';
import { dimLayerNote, dimLayerOutcome } from '@core/annotationLayer';
import { BOLTHOLES_CMD, boltHolesPicked, startBoltHoles } from './boltHoles';
import { handleScriptDashInput, scriptDashObjectsPicked } from './scriptDashCommands';
import type { ScriptDashPayload } from './scriptDashPrompts';
import type { ScriptPlotRequest } from './scriptDashPlot';
import { ARRAY_CLI_CMD, arrayObjectsPicked, handleArrayPromptInput, handleArrayPromptPoint, isArrayPromptPickStep, startArrayPrompts } from './arrayCommandLine';
import { findBlocksNothingPicked, tryHandleFindBlocksInput, tryStartFindBlocksCommand } from './findBlocksCommand';
import { isLayerMergePickStep, isLayerMergeTextStep, tryHandleLayerMergeInput, tryHandleLayerMergePoint, tryStartLayerMergeCommand } from './layerMergeCommand';
import { isXrefLayerPickStep, tryHandleXrefLayerPickInput, tryHandleXrefLayerPickPoint, tryStartXrefLayerPick } from './xrefLayerCommands';
import { isLayerPickStep, tryHandleLayerPickInput, tryHandleLayerPickPoint, tryStartLayerPickCommand } from './layerPickCommands';
import { isLayerDeleteTextStep, tryHandleLayerDeleteInput } from './layerDeleteCommand';
import { isRenameTextStep, tryHandleRenameInput, tryStartRenameCommand } from './renameCommand';
import { tryHandlePointStyleInput, tryStartPointStyleCommand } from './pointStyleCommand';
import {
  tryHandleV5CommandInput,
  tryHandleV5CommandPoint,
  tryStartV5Command,
} from './v5Commands';
import {
  tryComputeEngravePreview,
  tryHandleEngraveInput,
  tryHandleEngravePoint,
  tryStartEngraveCommand,
} from './engraveCommands';
import { tryComputeAnnotatePreview, tryComputeCursorFreeAnnotatePreview, tryHandleAnnotateInput, tryHandleAnnotatePoint } from './annotateDispatch';
import type { UnderlayPlacement } from './underlayPlacement';
import type { PastePlacement } from './pastePlacement';
import {
  plineAngleBulge,
  plineCenterArc,
  plinePendingArc,
  plineTangentBulge,
  type PlineArcData,
  type PlineAsk,
} from './plineArc';
import {
  tryComputeBlockXrefPreview,
  tryHandleBlockXrefInput,
  tryHandleBlockXrefPoint,
  tryStartBlockXrefCommand,
  type BlockXrefPayload,
  type WBlockRequest,
} from './blockXrefCommands';
import {
  tryComputeSheetPreview,
  tryHandleSheetCommandInput,
  tryHandleSheetCommandPoint,
  tryStartSheetCommand,
} from './sheetCommands';
import {
  isPowerEditSelectState,
  filterPowerEditSelection,
  powerEditObjectPick,
  tryComputePowerEditPreview,
  tryHandlePowerEditInput,
  tryHandlePowerEditPoint,
  tryStartPowerEditCommand,
} from './powerEditCommands';
/** Objects that can bound a fill when closed; picked open, HATCH names them (hatch-to-buer-01). */
const OPEN_CURVE_TYPES: ReadonlySet<CadEntity['type']> = new Set(['line', 'arc', 'polyline', 'spline', 'ellipse']);

export interface CommandOptionChip {
  label: string;
  labelDa?: string;
  keyword: string;
  pressed?: boolean;
  colorSwatches?: readonly string[];
}

export interface CommandUndoProgress {
  lastHatchId?: string;
  pendingHatchGap?: HatchGapRepairOffer;
  step?: number;
  points?: Point2D[];
  basePoint?: Point2D | null;
  numbers?: number[];
  prompt?: string;
  options?: CommandOptionChip[];
  placeStampPlaced?: number;
  roomTagMarks?: ActiveCommandState['roomTagMarks'];
  pendingText?: string;
  lineSegmentIds?: string[];
  lineStartSuppressedHistory?: boolean[];
  lineStartSnapHistory?: (SnapResult | null)[];
  lineStartTypedHistory?: boolean[];
  startSnap?: SnapResult | null;
  startWasTyped?: boolean;
  suppressedVertices?: number[];
}

export interface CommandUndoEntry {
  before: CommandUndoProgress;
  after: CommandUndoProgress;
  /** How many items this step made for the done line (FILLET Polyline rounds several corners in one step). Default 1. */
  count?: number;
}

export interface CommandStepUndoEntry<T = ActiveCommandState> {
  /** Shallow snapshot of command state immediately before this step (without nested stepUndoStack). */
  prevState: T;
  /** Previous entity selection when the step modified selection. */
  prevSelection?: string[];
  /** Clear English history message naming what was taken back (localized via historyRestText.ts). */
  undoLog: string;
}

export interface ActiveCommandState {
  wireStart?: import('@core/types').WireEndpoint;
  name: string;
  step: number;
  prompt: string;
  promptDa?: string;
  options: CommandOptionChip[];
  points: Point2D[];
  /** Polyline vertices accumulated so far (with optional bulge) */
  polyVerts?: PolylineVertex[];
  /** SKETCHDIM: picked edge, orientation, dimension-line point and the last value error (sketchDimCommands.ts). */
  sketchDim?: SketchDimPayload;
  /** DIMANGULAR: picked line edge(s) or arc when measuring between two lines or on an arc. */
  dimAngular?: { edge1?: AngularEdge; edge2?: AngularEdge; arc?: AngularArc };
  /** Sub-mode (e.g., circle: 'CR'|'CD'|'2P'|'3P', pline: 'line'|'arc', arc: '3P'|'CSE', xline: '2P'|'H'|'V'|'A') */
  mode?: string;
  /** Entity IDs captured during command (e.g., first line for fillet, source entity for offset/matchprop) */
  entityIds?: string[];
  /** HATCH: the last hatch this run made, so its settings can suggest a scale for that area (skravering-maal-i-mm-01). */
  lastHatchId?: string;
  /** A repair belongs to this HATCH run, independently of the most recent outcome banner. */
  pendingHatchGap?: HatchGapRepairOffer;
  /** DRAWORDER Above / Under objects: the reference objects clicked so far. */
  refIds?: string[];
  /** Applies only to the current REGION or boolean operation. */
  keepBooleanSources?: boolean;
  /** Extra click locations (e.g., fillet click1) */
  clickPoints?: Point2D[];
  /**
   * FILLET / CHAMFER: the English history line of a refusal, hint or removed-constraint note from the last input.
   * The on-canvas instruction shows it (in the UI language) until the next input (bank-f-049 #3).
   */
  notice?: string;
  /** DCVERT / DCHORIZ on a whole selected figure: the height or width it binds and that edge's ends, lower / left first. */
  dimFigurePart?: { part: 'height' | 'width'; pointIndices: [number, number] };
  /** Temporary numeric parameters */
  numbers?: number[];
  /** Started from a `.scr` script, AutoLISP or an AI script: no extra confirmation steps (SIMPLIFYCURVES applies at once). */
  fromScript?: boolean;
  /** DIMRADIUS / DIMDIAMETER: the picked arc's extent (radians, counter-clockwise) for the extension arc (maal-hjaelpebue). */
  arcExtent?: { start: number; end: number };
  /** LAYMRG: the layers being merged away and, once chosen, the layer that stays (layerMergeCommand.ts). */
  layerMerge?: { sources: string[]; target?: string };
  /** Pending text content for TEXT/LEADER */
  textCentered?: boolean;
  textHeightEntered?: boolean;
  offsetLayer?: OffsetLayerMode;
  /** Editable preselection waiting for a distance, consumed once on entering side pick. */
  offsetPreselection?: string[];
  /** True when OFFSET layer toggles should persist to localStorage (false for scripts/LISP). */
  offsetLayerPersist?: boolean;
  /** ERASE: objects this command has erased so far, so OOPS restores all of them (see `withEraseSession`). */
  erasedInCommand?: number;
  pendingText?: string;
  /** CUTLIST table language, captured once for both the canvas ghost and the placed table. */
  cutListLanguage?: AppLanguage;
  /** CUTLIST: the format of the last saved CSV (';' + decimal commas, or ',' + points); the other is one click away. */
  cutListCsvFormat?: 'semicolon' | 'comma';
  /** Deferred block definition for live PLACEBLOCK ghost preview (registered atomically on first stamp!) */
  pendingBlockDef?: BlockDefinition;
  /**
   * PLACEBLOCK of a My Blocks entry: the blocks it holds (and, when the user chose Replace, the block itself) and the
   * layers it needs, written into the drawing with the first stamp, like `pendingBlockDef`.
   */
  pendingBlockDefs?: Record<string, BlockDefinition>;
  pendingLayers?: Layer[];
  /** Template object placed by PLACETABLE (COUNT / BOM table) — shown as ghost at the cursor until clicked. */
  pendingEntity?: CadEntity;
  /** PLACEBLOCK started from the Symbol Library palette: when it ends nothing stays selected (the next smart tool starts verb-first). */
  fromSymbolLibrary?: boolean;
  /** Optional shared reference for an auxiliary contact on the cursor. */
  relayTag?: string;
  /**
   * PLACEBLOCK from the INSERT dialog (insert-feltvaerdier-01): the field values the next copy gets (the dialog's, then
   * the last ones typed), and whether the value box asks for them at each further copy.
   */
  blockValues?: { values: Record<string, string>; ask: boolean };
  /** IMAGEATTACH / PDFATTACH: the picture or PDF on the cursor and the files still to place (underlayPlacement.ts). */
  underlay?: UnderlayPlacement;
  /** Payload for Block Editor / Attributes / XREF canvas flows (blockXrefCommands.ts). */
  blockXref?: BlockXrefPayload;
  /** PLACEENTITIES: prepared annotation entities that follow the cursor as a ghost until clicked.
   *  PLACEENTS (sheets): ready-made entities for one-shot canvas placement (e.g. Sheet Set Index Table). */
  pendingEntities?: CadEntity[];
  /** A sheet index must never land in another space if the user switches tabs mid-command. */
  placementSpace?: string;
  /** ROOMTAG: openings closed for the last room (green) and where the last click found the room open (amber). */
  roomTagMarks?: { closed: Array<[Point2D, Point2D]>; gaps: Array<[Point2D, Point2D]>; ends: Point2D[] };
  previewDimStyles?: Pick<CadDocument, 'dimStyle' | 'dimStyles'>;
  /** Hide only the partial Smart Dimension set being replaced by the ghost. */
  previewBaseCount?: number;
  /** PLACEENTITIES: reference point of `pendingEntities` that lands on the picked point. */
  placeAnchor?: Point2D;
  /** PLACEENTITIES: what is being placed, for prompts ("table", "GD&T frame"). */
  placeNoun?: string;
  placeReport?: string[];
  /** PLACEENTITIES: dialog to reopen (with its stashed values) when placement is cancelled. */
  placeReturn?: { dialog: string; tab?: string; draftKey?: string };
  /** PLACEENTITIES stamping (geometry parts): rotation in degrees (R = +90°), how many copies are placed, and the
   *  offset that keeps the turned parts' lower-left corner at the cursor. */
  placeStamp?: { rotation: number; placed: number; shift?: Point2D };
  /** Base point for rubber-band / ortho / polar / direct-distance */
  basePoint?: Point2D | null;
  /** `<45` was refused at this base point (no angle lock): the next bare number is not a length toward the cursor. */
  refusedAngleLock?: { angle: string; at: Point2D };
  /** A dash command's typed prompt in a script (-PURGE, -INSERT …, scriptDashCommands.ts): the answer it waits for. */
  scriptDash?: ScriptDashPayload;
  /** HATCH: the pick prompt to go back to after -HATCH P has asked for the pattern's scale and angle. */
  hatchPickPrompt?: string;
  /** The selection step of -BLOCK, -WBLOCK or -GROUP in a script: where the answers go on after Enter. */
  scriptDashAfterSelect?: { key: string; data: Record<string, unknown> };
  /** Snap metadata captured at command start (for >400 entity coincident/concentric parity) */
  startSnap?: SnapResult | null;
  /** Snap metadata captured at intermediate endpoint step (e.g. ARC SER/SEA/SED step 1) */
  endSnap?: SnapResult | null;
  /** Snap metadata captured at center-point pick (e.g. ARC CSE/CSA/CSL step 0 or SCE/SCA/SCL step 1) */
  centerSnap?: SnapResult | null;
  /** Per-point OSNAP metadata captured for dimension anchor binding (DIMLINEAR/DIMALIGNED/DIMANGULAR/DIMORDINATE). */
  dimPointSnaps?: (DimensionPickedSnap | null)[];
  /** Accumulated live inferred constraint previews across multi-step commands (PLINE/RECTANG) */
  inferredPreviews?: InferredConstraintPreview[];
  /** Polyline segment indices where user held Ctrl to suppress constraint inference */
  suppressedSegments?: number[];
  /** Vertex indices (0=start, etc.) where user held Ctrl to suppress coincidence inference */
  suppressedVertices?: number[];
  /** Per-point Ctrl-suppression history for chained LINE segments so `U` (Undo) restores start-point suppression */
  lineStartSuppressedHistory?: boolean[];
  /** Per-point start-snap history for chained LINE segments so `U` (Undo) restores start-point snap metadata */
  lineStartSnapHistory?: (SnapResult | null)[];
  /** Committed segment entity IDs for chained LINE so post-solve coordinates stay synchronized across segments */
  lineSegmentIds?: string[];
  /** Original step-0 start point for chained LINE so undoing all segments restores the exact picked origin */
  lineOriginPoint?: Point2D;
  /** Polyline segment explicit typed lengths/angles for Auto-Dim and non-cardinal angle preservation */
  plineSegDims?: Array<{ segIndex: number; length?: number; angleDeg?: number }>;
  /** Polyline segment indices entered via explicit typed coordinates (exact 0°/90° H/V only) */
  plineExactAxisSegments?: number[];
  /** Polyline vertex indices entered via explicit typed coordinates (line or arc mode; exact 1e-6 ambient tolerance) */
  plineTypedVertices?: number[];
  /** PLINE Width / Halfwidth: start and end width of the next segment (unset = no width, as before). */
  plineWidth?: [number, number];
  /** PLINE: the value or point a Width, Halfwidth or arc choice is waiting for (plineArc.ts). */
  plineAsk?: PlineAsk;
  /** PLINE arc choice: the radius, center, included angle or second point given so far. */
  plineArcData?: PlineArcData;
  /** ELLIPSE Arc (A): the axes are followed by a start and an end angle (ellipseSteps.ts). */
  ellipseArc?: boolean;
  /** True when the initial start/center point was entered via explicit typed coordinates (tightens ambient start coincidence to 1e-6). */
  startWasTyped?: boolean;
  /** True when an explicit ARC center pick was entered via typed coordinates. */
  centerWasTyped?: boolean;
  /** True when an intermediate ARC end pick (SER/SEA/SED) was entered via typed coordinates. */
  endWasTyped?: boolean;
  /** Per-segment history of startWasTyped for chained LINE Undo */
  lineStartTypedHistory?: boolean[];
  /** Transparent point modifier (M2P / FROM) active during point picking */
  pointModifier?: {
    kind: 'm2p' | 'from';
    firstPoint?: Point2D;
    savedPrompt: string;
    savedBasePoint: Point2D | null;
  };
  /** Power Edit: pre-computed result entities that follow the cursor as a ghost (ISOPROJECT / NCOPY). */
  ghostEntities?: CadEntity[];
  /** Immutable source entities used to build a Power Edit confirmation preview. */
  previewSources?: readonly CadEntity[];
  /** Repeating commands: per-step snapshots pushed inside this command so Ctrl+Z / U stays in the command. */
  commandUndoHistory?: CommandUndoEntry[];
  /** Repeating commands / LINE: entries undone inside this command so an immediate Ctrl+Y keeps command state in sync. */
  commandRedoHistory?: CommandUndoEntry[];
  /** Universal in-command step undo stack: uncommitted steps taken inside this command. */
  stepUndoStack?: CommandStepUndoEntry[];
}

/**
 * Resolve a blank dimensional value to what the picked objects measure now (full precision), so click-to-finish,
 * Enter/Apply and a later conflict retry all lock the same size instead of falling back to a default.
 */
function withMeasuredExpression(
  doc: CadDocument,
  spec: InteractiveConstraintPickSpec,
  ids: readonly string[],
): InteractiveConstraintPickSpec {
  if (spec.category !== 'dimensional' || spec.expression?.trim()) return spec;
  const picked = ids.map((id) => doc.entities.find((e) => e.id === id)).filter((e): e is CadEntity => Boolean(e));
  const m = measureBuilderDimensionValue(doc, spec.kind as DimensionalConstraintKind, picked);
  return m !== null && Number.isFinite(m) ? { ...spec, expression: exactValueText(m) } : spec;
}

function modifierTarget(mod: NonNullable<ActiveCommandState['pointModifier']>, point: Point2D): Point2D {
  return mod.kind === 'm2p' && mod.firstPoint ? midBetween2Points(mod.firstPoint, point) : point;
}

/** Clear an active transparent point modifier (M2P / FROM) and restore the command's saved prompt and basePoint. */
export function clearCommandPointModifier(state: ActiveCommandState | null): ActiveCommandState | null {
  if (!state?.pointModifier) return state;
  return {
    ...state,
    prompt: state.pointModifier.savedPrompt,
    basePoint: state.pointModifier.savedBasePoint,
    pointModifier: undefined,
  };
}

/**
 * Synchronize chained command coordinates (currently `LINE`) with post-solve committed entity coordinates
 * so subsequent segments, relative `@` offsets, chain snaps, and `C` (Close) never leave a gap when the
 * parametric solver adjusts a newly committed segment.
 */
export function syncCommandStateWithDoc(
  state: ActiveCommandState | null,
  doc: CadDocument,
): ActiveCommandState | null {
  if (!state || state.name !== 'LINE' || !state.lineSegmentIds || state.lineSegmentIds.length === 0) {
    return state;
  }
  // Look up only this command's own segments, newest first: they sit at the end of the list, so a long script of
  // LINE commands no longer scans the whole drawing after every input (gns-scripts-01).
  const wanted = new Set(state.lineSegmentIds);
  const lineById = new Map<string, LineEntity>();
  for (let k = doc.entities.length - 1; k >= 0 && lineById.size < wanted.size; k--) {
    const e = doc.entities[k];
    if (e.type === 'line' && wanted.has(e.id)) lineById.set(e.id, e);
  }
  let changed = false;
  const nextPoints = state.points.slice();
  for (let i = 0; i < state.lineSegmentIds.length; i++) {
    const seg = lineById.get(state.lineSegmentIds[i]);
    if (!seg) continue;
    if (i === 0 && nextPoints[0] && (nextPoints[0].x !== seg.p1.x || nextPoints[0].y !== seg.p1.y)) {
      nextPoints[0] = { x: seg.p1.x, y: seg.p1.y };
      changed = true;
    }
    const endIdx = i + 1;
    if (nextPoints[endIdx] && (nextPoints[endIdx].x !== seg.p2.x || nextPoints[endIdx].y !== seg.p2.y)) {
      nextPoints[endIdx] = { x: seg.p2.x, y: seg.p2.y };
      changed = true;
    }
  }
  if (!changed) return state;
  const lastPt = nextPoints[nextPoints.length - 1];
  const nextBase = lastPt ? { x: lastPt.x, y: lastPt.y } : state.basePoint;
  const nextStartSnap =
    state.startSnap && lastPt
      ? { ...state.startSnap, point: { x: lastPt.x, y: lastPt.y } }
      : state.startSnap;
  const nextSnapHist = state.lineStartSnapHistory
    ? state.lineStartSnapHistory.map((s, idx) =>
        s && nextPoints[idx] ? { ...s, point: { x: nextPoints[idx].x, y: nextPoints[idx].y } } : s,
      )
    : state.lineStartSnapHistory;
  return {
    ...state,
    points: nextPoints,
    basePoint: nextBase,
    startSnap: nextStartSnap,
    lineStartSnapHistory: nextSnapHist,
  };
}

export interface CommandPreview {
  /** Final world or paper point. Never written to the command or the drawing. */
  typedPoint?: Point2D;
  entities: CadEntity[];
  rubberBands: { p1: Point2D; p2: Point2D; color?: string; dashed?: boolean }[];
}

function formatScaleLabel(sx: number, sy: number): string {
  const fx = Number(sx.toPrecision(4)).toString();
  const fy = Number(sy.toPrecision(4)).toString();
  return Math.abs(sx) === Math.abs(sy) && sx > 0 && sy > 0 ? fx : `${fx}×${fy}`;
}

export { createPlaceEntitiesCommandState, type PlaceEntitiesRequest } from './annotatePlacement';

function northDirection(origin: Point2D, cursor: Point2D) {
  return Math.atan2(origin.x - cursor.x, cursor.y - origin.y);
}

// Turn the library TAG about its own centre without turning the pins. An ordinary world-space
// ATTRIB also keeps the position and reading direction in exchange files. Only mutate fresh inserts.
function orientLibraryTag(ins: InsertEntity, block: BlockDefinition): void {
  if (!ins.blockName.startsWith('ELEC-') || block.attDefs?.[0]?.tag !== 'TAG' || !getDesignatorPrefix(block)) return;
  // Mirrored text is already made readable by the attribute renderer. Skip the common upright preview.
  if (ins.scaleX * ins.scaleY < 0) return;
  const angle = normalizeAngle(ins.rotation + (ins.scaleX < 0 ? Math.PI : 0));
  if (angle <= Math.PI / 2 + 1e-8 || angle > 3 * Math.PI / 2 + 1e-8) return;
  const [tag] = resolveBlockAttributeTexts(ins, block);
  if (!tag) return;
  ins.attributeOverrides = {
    TAG: {
      position: polarPoint(tag.position, tag.height, tag.rotation + Math.PI / 2),
      rotation: normalizeAngle(tag.rotation + Math.PI),
      align: tag.align === 'left' ? 'right' : tag.align === 'right' ? 'left' : 'center',
    },
  };
}

/**
 * CENTERLINE: the first picked line (or straight polyline segment, or line in a block) as a line the canvas marks as
 * selected while the second line is picked. Before, nothing showed which line was taken (K6, tegn-pline-ellipse-01).
 */
export function centerLineFirstPick(state: ActiveCommandState | null | undefined, doc: CadDocument): CadEntity | null {
  if (state?.name !== 'CENTERLINE' || state.step !== 1 || state.points.length < 3) return null;
  return { ...makeBaseProps(doc), id: 'CENTERLINE#first', type: 'line', p1: state.points[0], p2: state.points[1] } as CadEntity;
}

export function createPlaceBlockCommandState(
  blockName: string,
  scaleX = 1,
  scaleY = 1,
  rotDeg = 0,
  pendingBlockDef?: BlockDefinition,
  blockValues?: { values: Record<string, string>; ask: boolean },
): ActiveCommandState {
  const sx = Number.isFinite(scaleX) && scaleX !== 0 ? scaleX : 1;
  const sy = Number.isFinite(scaleY) && scaleY !== 0 ? scaleY : 1;
  const rot = Number.isFinite(rotDeg) ? rotDeg : 0;
  return {
    name: 'PLACEBLOCK',
    step: 0,
    mode: 'PLACE',
    pendingText: blockName,
    ...(pendingBlockDef ? { pendingBlockDef } : {}),
    ...(blockValues ? { blockValues: { values: { ...blockValues.values }, ask: blockValues.ask } } : {}),
    numbers: [sx, sy, rot],
    points: [],
    prompt: placeBlockPrompt(blockName, sx, sy, rot, 0),
    options: blockName.startsWith('D2D-SCALE-') ? PLACEBLOCK_OPTIONS.filter(o => !['F','S'].includes(o.keyword)) : PLACEBLOCK_OPTIONS,
  };
}

/** PLACEBLOCK mode while the value box of the copy just placed is open (insert-feltvaerdier-01). */
export const PLACEBLOCK_FIELD_VALUES = 'FIELD_VALUES';

/**
 * The value box at the copy just placed: Enter writes the typed values to that copy (part of the same undo step, so one
 * Ctrl+Z removes the copy with its values) and the next copies get them too. `stopAsking` turns the box off.
 */
export function applyPlaceBlockFieldValues(
  state: ActiveCommandState,
  values: Readonly<Record<string, string>>,
  stopAsking = false,
): CommandActionResult {
  if (state.name !== 'PLACEBLOCK' || !state.blockValues) return { nextState: state };
  const insertId = state.mode === PLACEBLOCK_FIELD_VALUES ? state.entityIds?.[0] : undefined;
  const merged = { ...state.blockValues.values, ...values };
  const nextState: ActiveCommandState = {
    ...state,
    mode: 'PLACE',
    entityIds: undefined,
    blockValues: { values: merged, ask: state.blockValues.ask && !stopAsking },
  };
  const blockName = state.pendingText ?? '';
  const logs = stopAsking ? ['PLACEBLOCK: Field values are no longer asked for: new copies get the last values.'] : [];
  if (!insertId) return { nextState, logs };
  const changes = Object.entries(values);
  const summary = changes.map(([k, v]) => `${k} = "${v}"`).join(', ');
  return {
    nextState,
    docPatch: (d) => {
      const at = d.entities.findIndex((e) => e.id === insertId && e.type === 'insert');
      if (at < 0 || changes.length === 0) return d;
      const ins = d.entities[at] as InsertEntity;
      const asked = new Set(perCopyBlockFields(d.blocks[ins.blockName]).map((f) => f.key));
      const next = { ...(ins.attributes ?? {}) };
      let changed = false;
      for (const [k, v] of changes) {
        if (!asked.has(k) || next[k] === v) continue;
        next[k] = v;
        changed = true;
      }
      if (!changed) return d;
      const entities = d.entities.slice();
      entities[at] = { ...ins, attributes: next };
      return { ...d, entities };
    },
    pushUndo: false,
    amendsLastStep: true,
    logs: [
      ...(summary ? [historyLine('PLACEBLOCK: Copy {n} of "{name}": {values}.', { n: state.step ?? 0, name: blockName, values: summary })] : []),
      ...logs,
    ],
  };
}

/** Command-line chips while stamping symbols/blocks (R / F also work as single keys on the canvas). */
export const PLACEBLOCK_OPTIONS: NonNullable<ActiveCommandState['options']> = [
  { label: 'Rotate +90° (R)', labelDa: 'Drej +90° (R)', keyword: 'R90' },
  { label: 'Flip (F)', labelDa: 'Vend (F)', keyword: 'F' },
  { label: 'Angle…', labelDa: 'Vinkel…', keyword: 'A' },
  { label: 'Scale…', labelDa: 'Skala…', keyword: 'S' },
  { label: 'Done (Enter)', labelDa: 'Afslut (Enter)', keyword: 'DONE' },
];

/**
 * Resize the symbol on the cursor (palette Size %), keeping rotation, flip, stamps placed and block:
 * `scale` sets the absolute scale (sign of each axis kept, so a flip survives), `ratio` multiplies.
 */
export function rescalePlaceBlockState(state: ActiveCommandState, change: { scale: number } | { ratio: number } | number): ActiveCommandState {
  if (state.name !== 'PLACEBLOCK') return state;
  const [sx0 = 1, sy0 = sx0, rot = 0] = state.numbers ?? [];
  const c = typeof change === 'number' ? { ratio: change } : change;
  let sx: number;
  let sy: number;
  if ('scale' in c) {
    if (!(c.scale > 0) || !Number.isFinite(c.scale)) return state;
    sx = Math.sign(sx0 || 1) * c.scale;
    sy = Math.sign(sy0 || 1) * c.scale;
  } else {
    if (!(c.ratio > 0) || !Number.isFinite(c.ratio)) return state;
    sx = sx0 * c.ratio;
    sy = sy0 * c.ratio;
  }
  // A size change from the palette also leaves an open Angle…/Scale… prompt (the prompt text says "Click to place").
  const mode = state.mode === 'ROTATE_INPUT' || state.mode === 'SCALE_INPUT' ? 'PLACE' : state.mode;
  return { ...state, mode, numbers: [sx, sy, rot], prompt: placeBlockPrompt(state.pendingText ?? '', sx, sy, rot, state.step ?? 0) };
}

function placeBlockPrompt(blockName: string, sx: number, sy: number, rot: number, count: number): string {
  return `PLACEBLOCK "${siteBlockLabel(blockName)}" (${count > 0 ? `${count} placed · ` : ''}scale ${formatScaleLabel(sx, sy)}, rot ${displayNorthAngle(blockName, rot)}°) — Click to place · R rotate 90° · F flip · Esc/Enter done:`;
}

// Re-selecting the active tile keeps its complete transform.
export function switchPlaceBlockSymbol(
  state: ActiveCommandState,
  blockName: string,
  scale: number,
  pendingBlockDef?: BlockDefinition,
  rotation = 0,
  scaleY = scale,
): ActiveCommandState {
  const same = state.pendingText === blockName;
  const angle = schematicRotation(state.pendingText, blockName, state.numbers?.[2] ?? rotation, rotation);
  const [sx,sy,rot] = same && state.numbers ? state.numbers : [scale,scaleY,angle];
  const next = createPlaceBlockCommandState(blockName, sx, sy, rot, pendingBlockDef);
  return same ? { ...next, relayTag: state.relayTag, step: state.step, prompt: placeBlockPrompt(blockName,sx,sy,rot,state.step) } : next;
}

export function createConstrainPickCommandState(
  spec: InteractiveConstraintPickSpec,
  preselectedIds: readonly string[] = [],
): ActiveCommandState {
  const bounds = getConstraintEntityBounds(spec.category, spec.kind);
  const label = constraintKindName(spec.kind);
  const existing = [...preselectedIds].slice(0, bounds.max);
  const canApplyNow = existing.length >= bounds.min;
  const targetDesc = paramMsg(
    existing.length === 0
      ? bounds.max === 1
        ? 'tOnly'
        : 'tFirst'
      : existing.length === 1
        ? 'tSecond'
        : spec.kind === 'symmetric'
          ? 'tAxis'
          : 'tThird',
  );
  return {
    name: 'CONSTRAIN_PICK',
    step: existing.length,
    mode: spec.category,
    pendingText: JSON.stringify(spec),
    entityIds: existing,
    points: [],
    prompt: canApplyNow
      ? paramMsg('pickReady', { label, n: existing.length, target: targetDesc })
      : paramMsg('pickTarget', { label, target: targetDesc, n: existing.length, min: bounds.min }),
    options: canApplyNow
      ? [
          { label: paramMsg('chipApply'), keyword: 'APPLY' },
          { label: paramMsg('chipCancel'), keyword: 'CANCEL' },
        ]
      : [{ label: paramMsg('chipCancel'), keyword: 'CANCEL' }],
  };
}

/** Place a generated table (COUNT / BOM) on the canvas: live ghost at the cursor, OSNAP, typed x,y, Esc cancels. */
export function createPlaceTableCommandState(table: TableEntity, label = 'Table'): ActiveCommandState {
  return {
    name: 'PLACETABLE',
    step: 0,
    mode: 'PLACE',
    pendingText: label,
    pendingEntity: table,
    points: [],
    prompt: `PLACETABLE: Click where the top-left corner of the ${label.toLowerCase()} goes (or type x,y) — Esc cancels:`,
    options: [{ label: 'Cancel', keyword: 'CANCEL' }],
  };
}

/** Verb-first object picking for a dialog (DATAEXTRACTION / COUNT): click or window-select, Enter reopens the dialog. */
export function createDialogPickCommandState(dialog: 'extract' | 'count' | 'workingDrawing'): ActiveCommandState {
  const name = dialog === 'extract' ? 'DATAEXTRACTION' : dialog === 'workingDrawing' ? 'WORKINGDRAWING' : 'COUNT';
  return {
    name,
    step: -1,
    mode: 'SELECT',
    pendingText: `dialog:${dialog}`,
    prompt: `${name}: Click objects or drag a box around them, then press Enter to continue:`,
    options: [
      { label: 'Window', keyword: 'W' },
      { label: 'All', keyword: 'ALL' },
      { label: 'Done', keyword: 'DONE' },
    ],
    points: [],
    entityIds: [],
  };
}

export function createBlockPickCommandState(): ActiveCommandState {
  return {
    name: 'BLOCK_PICK',
    step: -1,
    mode: 'SELECT',
    prompt: 'BLOCK Select objects to include in block (click to pick, Enter when done):',
    options: [
      { label: 'All', keyword: 'ALL' },
      { label: 'Done', keyword: 'DONE' },
    ],
    points: [],
    entityIds: [],
  };
}

/**
 * Shared geometry builder & validation for center-based ARC click modes (SCE, SCA, SCL, CSE, CSA, CSL)
 * so live rubber-band preview and final commit always agree 1:1 across all radius/angle/endpoint boundaries.
 */
function buildCenterBasedArcFromPoint(
  mode: string,
  points: readonly Point2D[],
  targetPt: Point2D,
): { arc: Arc2D | null; error?: string; center: Point2D } {
  const isStartFirst = mode === 'SCE' || mode === 'SCA' || mode === 'SCL';
  const center = isStartFirst ? points[1] : points[0];
  const startPt = isStartFirst ? points[0] : points[1];
  const radius = dist(center, startPt);
  if (!isStartFirst && radius < 1e-4) {
    return { arc: null, error: 'Radius must be > 0.', center };
  }
  if (mode === 'SCE' || mode === 'CSE') {
    return { arc: arcFromStartCenterEnd(startPt, center, targetPt), center };
  }
  if (mode === 'SCA' || mode === 'CSA') {
    if (dist(center, targetPt) < 1e-9) return { arc: null, center };
    // Normalize signed included angle to (-PI, PI] so dragging across the negative X axis never jumps by 360°.
    const includedAngle = normalizeAngleSigned(
      angleBetweenPoints(center, targetPt) - angleBetweenPoints(center, startPt),
    );
    const arc =
      mode === 'SCA'
        ? arcFromStartCenterAngle(startPt, center, includedAngle)
        : arcFromCenterStartAngle(center, startPt, includedAngle);
    return { arc, center };
  }
  return { arc: arcFromStartCenterLength(startPt, center, dist(startPt, targetPt)), center };
}

export interface CommandPointMeta {
  pointer?: Point2D;
  startSnap?: SnapResult | null;
  endSnap?: SnapResult | null;
  centerSnap?: SnapResult | null;
  /** Raw unsnapped world click coordinate from canvas (used by hybrid pick/point steps like DIMANGULAR). */
  rawWorldPt?: Point2D;
  /** Canvas snap radius in drawing units. Typed coordinates have no screen tolerance. */
  snapAperture?: number;
  inferredPreviews?: readonly InferredConstraintPreview[];
  suppressedSegmentIndices?: ReadonlySet<number>;
  suppressedVertexIndices?: ReadonlySet<number>;
  autoDim?: AutoDimHint | null;
  suppressConstraints?: boolean;
  /** Object-pick step dragged from an empty spot: select by box from worldPt to this corner (window L→R, crossing R→L). */
  selectBoxTo?: Point2D;
  selectBoxCrossing?: boolean;
  /** Shift held during an object-pick click or box drag: removes matched objects from the selection set. */
  shiftKey?: boolean;
  /** Explicit RECTANG classification so commit never treats closed 4-vertex PLINE as RECTANG or attaches cut corners. */
  rectangMode?: 'sharp' | 'cut';
  /** Skip center coincidence/tangent fallbacks for circles/arcs whose center is derived from rim picks. */
  skipCenterCoincident?: boolean;
  /** Restrict LINE/RECTANG H/V inference to exact 0°/90° edges (1e-9) so explicit typed coordinates or non-cardinal rotations are never flattened. */
  exactAxisHVOnly?: boolean;
  /** Polyline segment indices entered via explicit typed coordinates (restricted to exact 0°/90° H/V at 1e-9). */
  exactAxisSegIndices?: ReadonlySet<number>;
  /** Point was entered via explicit typed coordinates (tightens ambient coincidence tolerance to 1e-6). */
  typedPoint?: boolean;
  /** Start/center point was typed (forwarded to inference as 1e-6 ambient start tolerance). */
  startExactTol?: boolean;
  /** End/opposite-corner point was typed (forwarded to inference as 1e-6 ambient end tolerance). */
  endExactTol?: boolean;
  /** Explicit ARC center point was typed (forwarded to inference as 1e-6 ambient concentric tolerance). */
  centerExactTol?: boolean;
  /** True when ARC endpoint normalization swapped clicked start (0) and clicked end (1). */
  swappedEndpoints?: boolean;
  /** Dynamic Input hint: omit cursor-derived length from Auto-Dim when user only typed angle. */
  skipAutoDimLength?: boolean;
  /** Dynamic Input hint: omit cursor-derived angle from Auto-Dim when user did not type angle. */
  skipAutoDimAngle?: boolean;
  /** Active OTRACK or POLAR tracking ray for Direct Distance Entry (including first point / CIRCLE center). */
  trackingAnchor?: TrackingGuideAnchor | null;
}

function buildArcPointMeta(
  arc: { center: Point2D; radius: number; startAngle: number; endAngle: number; clockwise?: boolean },
  clickedStartPt: Point2D | undefined,
  state: ActiveCommandState,
  pointMeta?: CommandPointMeta,
  extraAutoDim?: AutoDimHint,
  finalPickIsEnd = true,
): CommandPointMeta {
  const ends = arcEndpoints(arc);
  const swapped = Boolean(clickedStartPt && dist(ends.end, clickedStartPt) + 1e-6 < dist(ends.start, clickedStartPt));
  const finalCtrl = Boolean(pointMeta?.suppressConstraints);
  const arcMode = state.mode ?? '3P';
  const sup = new Set<number>(state.suppressedVertices ?? []);
  if (finalCtrl && finalPickIsEnd) sup.add(1);
  if (!finalPickIsEnd && (arcMode === 'CSA' || arcMode === 'CSL' || arcMode === 'SCA' || arcMode === 'SCL')) {
    // End point is derived from typed angle or chord length (never clicked or previewed); suppress ambient attachment.
    sup.add(1);
  }
  const rawStartSnap = pointMeta?.startSnap ?? state.startSnap ?? null;
  const rawEndSnap = finalPickIsEnd
    ? (finalCtrl ? null : (pointMeta?.endSnap ?? state.endSnap ?? null))
    : (state.endSnap ?? null);
  const rawCenterSnap = pointMeta?.centerSnap ?? state.centerSnap ?? null;
  const rawStartTyped = Boolean(state.startWasTyped);
  const rawEndTyped = finalPickIsEnd ? Boolean(pointMeta?.typedPoint) : Boolean(state.endWasTyped);
  const rawCenterTyped = Boolean(state.centerWasTyped);
  const hasExplicitCenterPick =
    arcMode === 'CSE' ||
    arcMode === 'CSA' ||
    arcMode === 'CSL' ||
    arcMode === 'SCE' ||
    arcMode === 'SCA' ||
    arcMode === 'SCL';
  const suppressedVertexIndices =
    sup.size > 0
      ? new Set(Array.from(sup, (idx) => (swapped && (idx === 0 || idx === 1) ? 1 - idx : idx)))
      : undefined;
  return {
    ...pointMeta,
    // Final-step Ctrl suppresses only the final endpoint (when finalPickIsEnd) instead of wiping earlier center/start snaps.
    suppressConstraints: false,
    startSnap: swapped ? rawEndSnap : rawStartSnap,
    endSnap: swapped ? rawStartSnap : rawEndSnap,
    centerSnap: rawCenterSnap,
    startExactTol: swapped ? rawEndTyped : rawStartTyped,
    endExactTol: swapped ? rawStartTyped : rawEndTyped,
    centerExactTol: rawCenterTyped,
    skipCenterCoincident: !hasExplicitCenterPick,
    swappedEndpoints: swapped,
    suppressedVertexIndices,
    ...(extraAutoDim ? { autoDim: extraAutoDim } : {}),
  };
}

function attachValidatedConstraints(
  doc: CadDocument,
  candidates: ParametricConstraint[],
  scopeIds: ReadonlySet<string>,
): CadDocument {
  if (candidates.length === 0) return doc;
  const existing = doc.constraints ?? [];
  const filtered = candidates.filter((cand) => {
    const k = cand.kind;
    return !existing.some((ex) => {
      if (ex.kind !== k || ex.entityIds.length !== cand.entityIds.length) return false;
      const sameOrder = ex.entityIds.every((id, i) => id === cand.entityIds[i]);
      const revOrder =
        cand.entityIds.length === 2 &&
        ex.entityIds[0] === cand.entityIds[1] &&
        ex.entityIds[1] === cand.entityIds[0];
      if (!sameOrder && !revOrder) return false;
      if (k === 'coincident') {
        const ep = ex.pointIndices ?? [0, 0];
        const cp = cand.pointIndices ?? [0, 0];
        return sameOrder ? ep[0] === cp[0] && ep[1] === cp[1] : ep[0] === cp[1] && ep[1] === cp[0];
      }
      return true;
    });
  });
  if (filtered.length === 0) return doc;

  // Fast batch check first
  const batchDoc: CadDocument = { ...doc, constraints: [...existing, ...filtered] };
  const batchRes = solveConstraintsSafe(batchDoc, {
    scopeEntityIds: scopeIds,
    priorityEntityIds: scopeIds,
  });
  if (!batchRes.rolledBack && batchRes.maxError <= 1e-3) {
    return batchDoc;
  }

  // Fallback: accept individually in priority order
  let curDoc = doc;
  for (const cand of filtered) {
    const tryDoc: CadDocument = { ...curDoc, constraints: [...(curDoc.constraints ?? []), cand] };
    const r = solveConstraintsSafe(tryDoc, {
      scopeEntityIds: scopeIds,
      priorityEntityIds: scopeIds,
    });
    if (!r.rolledBack && r.maxError <= 1e-3) {
      curDoc = tryDoc;
    }
  }
  return curDoc;
}

function findCurveEndpointDist(
  ent: LineEntity | Extract<CadEntity, { type: 'arc' }>,
  targetPt: Point2D,
): { idx: number; dist: number } {
  if (ent.type === 'line') {
    const d0 = dist(ent.p1, targetPt);
    const d1 = dist(ent.p2, targetPt);
    return d0 <= d1 ? { idx: 0, dist: d0 } : { idx: 1, dist: d1 };
  }
  const { start, end } = arcEndpoints(ent);
  const d0 = dist(start, targetPt);
  const d1 = dist(end, targetPt);
  return d0 <= d1 ? { idx: 0, dist: d0 } : { idx: 1, dist: d1 };
}

function inferCornerTransitionConstraints(
  doc: CadDocument,
  e1: LineEntity | Extract<CadEntity, { type: 'arc' }> | Extract<CadEntity, { type: 'circle' }>,
  e2: LineEntity | Extract<CadEntity, { type: 'arc' }> | Extract<CadEntity, { type: 'circle' }>,
  bridge: LineEntity | Extract<CadEntity, { type: 'arc' }> | null | undefined,
  addTangency: boolean,
): CadDocument {
  if (!doc.settings.inferConstraints || doc.activeTraceId) return doc;
  const candidates: ParametricConstraint[] = [];
  if (bridge) {
    const bp0 = bridge.type === 'line' ? bridge.p1 : arcEndpoints(bridge).start;
    const bp1 = bridge.type === 'line' ? bridge.p2 : arcEndpoints(bridge).end;
    const bridgeSpan = dist(bp0, bp1);
    const tol = Math.min(1e-2, Math.max(1e-6, bridgeSpan * 0.45));
    if (e1.type !== 'circle' && e2.type !== 'circle') {
      // Choose the best DISJOINT bridge-endpoint assignment (bp0->e1, bp1->e2) vs (bp1->e1, bp0->e2)
      // so small fillets/chamfers (R <= 1e-2) never bind both source curves to bridge endpoint 0!
      const m0_e1 = findCurveEndpointDist(e1, bp0);
      const m1_e2 = findCurveEndpointDist(e2, bp1);
      const m1_e1 = findCurveEndpointDist(e1, bp1);
      const m0_e2 = findCurveEndpointDist(e2, bp0);
      const costA = m0_e1.dist + m1_e2.dist;
      const costB = m1_e1.dist + m0_e2.dist;
      const useA = costA <= costB;
      const pair1: [number, number] | null = useA
        ? m0_e1.dist <= tol
          ? [0, m0_e1.idx]
          : null
        : m1_e1.dist <= tol
          ? [1, m1_e1.idx]
          : null;
      const pair2: [number, number] | null = useA
        ? m1_e2.dist <= tol
          ? [1, m1_e2.idx]
          : null
        : m0_e2.dist <= tol
          ? [0, m0_e2.idx]
          : null;
      if (pair1) {
        candidates.push({
          id: createId(),
          category: 'geometric',
          kind: 'coincident',
          entityIds: [bridge.id, e1.id],
          pointIndices: pair1,
        });
      }
      if (pair2) {
        candidates.push({
          id: createId(),
          category: 'geometric',
          kind: 'coincident',
          entityIds: [bridge.id, e2.id],
          pointIndices: pair2,
        });
      }
    } else {
      // At least one entity is an untouched circle (no endpoints); bind only any trimmed line/arc endpoint.
      const openEnt = e1.type !== 'circle' ? e1 : e2.type !== 'circle' ? e2 : null;
      if (openEnt) {
        const m0 = findCurveEndpointDist(openEnt, bp0);
        const m1 = findCurveEndpointDist(openEnt, bp1);
        const best = m0.dist <= m1.dist ? { bridgeIdx: 0, m: m0 } : { bridgeIdx: 1, m: m1 };
        if (best.m.dist <= tol) {
          candidates.push({
            id: createId(),
            category: 'geometric',
            kind: 'coincident',
            entityIds: [bridge.id, openEnt.id],
            pointIndices: [best.bridgeIdx, best.m.idx],
          });
        }
      }
    }
    if (addTangency) {
      candidates.push(
        { id: createId(), category: 'geometric', kind: 'tangent', entityIds: [bridge.id, e1.id] },
        { id: createId(), category: 'geometric', kind: 'tangent', entityIds: [bridge.id, e2.id] },
      );
    }
    return attachValidatedConstraints(doc, candidates, new Set([bridge.id, e1.id, e2.id]));
  }

  // Sharp corner (R=0 fillet or D1=D2=0 chamfer): attach coincident at the meeting endpoints if they touch.
  if (e1.type === 'circle' || e2.type === 'circle') return doc;
  const pts1 = e1.type === 'line' ? [e1.p1, e1.p2] : [arcEndpoints(e1).start, arcEndpoints(e1).end];
  const pts2 = e2.type === 'line' ? [e2.p1, e2.p2] : [arcEndpoints(e2).start, arcEndpoints(e2).end];
  let bestPair: [number, number] | null = null;
  let bestDist = 1e-2;
  for (let i = 0; i < 2; i++) {
    for (let j = 0; j < 2; j++) {
      const dd = dist(pts1[i], pts2[j]);
      if (dd <= bestDist) {
        bestDist = dd;
        bestPair = [i, j];
      }
    }
  }
  if (bestPair) {
    candidates.push({
      id: createId(),
      category: 'geometric',
      kind: 'coincident',
      entityIds: [e1.id, e2.id],
      pointIndices: bestPair,
    });
    return attachValidatedConstraints(doc, candidates, new Set([e1.id, e2.id]));
  }
  return doc;
}

function appendEntityWithInferredConstraints(
  d: CadDocument,
  ent: CadEntity,
  pointMeta?: CommandPointMeta,
): CadDocument {
  const withEnt: CadDocument = { ...d, entities: [...d.entities, ent] };
  if (!d.settings.inferConstraints || d.activeTraceId || pointMeta?.suppressConstraints) return withEnt;
  const inferred = createInferredConstraintsForNewEntity(withEnt, ent, {
    startSnap: pointMeta?.startSnap,
    endSnap: pointMeta?.endSnap,
    centerSnap: pointMeta?.centerSnap,
    inferredPreviews: pointMeta?.inferredPreviews,
    suppressedSegmentIndices: pointMeta?.suppressedSegmentIndices,
    suppressedVertexIndices: pointMeta?.suppressedVertexIndices,
    autoDim: pointMeta?.autoDim,
    rectangMode: pointMeta?.rectangMode,
    skipCenterCoincident: pointMeta?.skipCenterCoincident,
    exactAxisHVOnly: pointMeta?.exactAxisHVOnly,
    exactAxisSegIndices: pointMeta?.exactAxisSegIndices,
    startExactTol: pointMeta?.startExactTol,
    endExactTol: pointMeta?.endExactTol,
    centerExactTol: pointMeta?.centerExactTol,
    swappedEndpoints: pointMeta?.swappedEndpoints,
  });
  if (inferred.length === 0) return withEnt;
  return {
    ...withEnt,
    constraints: [...(withEnt.constraints ?? []), ...inferred],
  };
}

/**
 * Returns true when the active command step expects the user to PICK an existing object on canvas
 * rather than specify a geometric coordinate. In object-pick steps, OSNAP/Polar/Ortho/Grid snap
 * MUST be bypassed so rim clicks on circles/arcs and TRIM/OFFSET/DIMRADIUS picks are never hijacked.
 */
/**
 * Visible, unlocked objects inside (window) or touching (crossing) the box p1–p2 — same geometry test as plain
 * box selection on the canvas (a crossing box must really touch the object, not just its bounding box), and a
 * grouped object brings its whole group, like a click does.
 */
function boxSelectIds(doc: CadDocument, p1: Point2D, p2: Point2D, crossing: boolean): string[] {
  const box = { minX: Math.min(p1.x, p2.x), minY: Math.min(p1.y, p2.y), maxX: Math.max(p1.x, p2.x), maxY: Math.max(p1.y, p2.y) };
  const usable = (ent: CadEntity) => isEntityVisible(ent, doc) && !isEntityLocked(ent, doc);
  const ids = new Set<string>();
  const groups = new Set<string>();
  for (const ent of doc.entities) {
    if (!usable(ent) || !entityMatchesBox(ent, box, crossing, doc)) continue;
    const unit = selectionUnitKey(ent);
    if (unit) groups.add(unit);
    else ids.add(ent.id);
  }
  if (groups.size > 0) {
    for (const ent of doc.entities) {
      const unit = selectionUnitKey(ent);
      if (unit && groups.has(unit) && usable(ent)) ids.add(ent.id);
    }
  }
  return Array.from(ids);
}

/** Visible objects on locked layers that the same box would have taken (they are left out; laast-lag-besked-01). */
function boxLockedEntities(doc: CadDocument, p1: Point2D, p2: Point2D, crossing: boolean): CadEntity[] {
  const box = { minX: Math.min(p1.x, p2.x), minY: Math.min(p1.y, p2.y), maxX: Math.max(p1.x, p2.x), maxY: Math.max(p1.y, p2.y) };
  return doc.entities.filter((ent) => isEntityVisible(ent, doc) && isEntityLocked(ent, doc) && entityMatchesBox(ent, box, crossing, doc));
}

/** The command does not take objects on locked layers: name the layer(s); the app adds the unlock button. */
function lockedRefusal(state: ActiveCommandState | null, cmd: string, split: Pick<LockedSplit, 'locked' | 'layers'>): CommandActionResult {
  const line = lockedRefusalLine(cmd, split);
  return {
    nextState: state,
    logs: [line],
    // The command has ended: the note stays until closed. While the command still waits for a click it hides itself.
    outcome: { cmd, summary: line, tone: 'warn', zero: true, persistent: state === null, lockedLayers: [...split.layers] },
  };
}

/** One clicked object on a locked layer. */
function lockedPick(state: ActiveCommandState, cmd: string, hit: CadEntity, doc: CadDocument): CommandActionResult {
  return lockedRefusal(state, cmd, splitLocked(doc, [hit]));
}

const ERASE_PICK_PROMPT = 'ERASE Select objects to erase (Shift+click to remove, Enter to erase):';

function eraseSelectionPrompt(count: number): string {
  if (count <= 0) return ERASE_PICK_PROMPT;
  return count === 1
    ? 'ERASE 1 object selected — press Enter to erase (Shift+click to remove):'
    : `ERASE ${count} objects selected — press Enter to erase (Shift+click to remove):`;
}

function selectCountPrompt(state: ActiveCommandState, count: number): string {
  if (state.name === 'SMARTDIM') return smartSelectionPrompt(count);
  if (state.name === 'ERASE') return eraseSelectionPrompt(count);
  return `${state.name} ${count} object(s) selected — click more or press Enter:`;
}

/** A box or ALL that left out `lockedCount` objects: the count follows the selection line. */
function withLockedSkipped(res: CommandActionResult, cmd: string, lockedCount: number): CommandActionResult {
  return lockedCount > 0 ? { ...res, logs: [...(res.logs ?? []), lockedSkippedLine(cmd, lockedCount)] } : res;
}

/**
 * True while a command expects free text, where a space is part of the text and never acts as Enter.
 * `typed` is what the command line holds so far: once a field value is being typed after NAME= (ATTDEF's next
 * field, "NR=Rum 101"), the value is free text too. A name alone, or an empty line, keeps Space = Enter.
 */
export function isCommandTextStep(state: ActiveCommandState | null, typed = ''): boolean {
  if (!state) return false;
  if (state.blockXref?.kind === 'attdef' && state.mode === 'NEXT_TAG' && typed.includes('=')) return true;
  if (state.name === 'TEXT' && state.step === 1) return true;
  // At the TEXT height and rotation questions, words typed instead of a number are the text, spaces included.
  if (state.name === 'TEXT' && (state.step === TEXT_HEIGHT_STEP || state.step === TEXT_ROTATION_STEP)) {
    return typed.trim() !== '' && parseCadInput(typed.trim()).kind === 'keyword';
  }
  if (state.name === 'GOTOURL' || state.mode === 'TEXT') return true;
  // Room names may hold spaces ("Living Room"): the NAME prompt is always free text;
  // WIDTH also allows a space before a unit ("1200 mm") once the user has started typing.
  if (state.name === 'MAKERAIL' && state.mode === 'NAME') return true;
  if (state.name === 'ROOMTAG' && (state.mode === 'NAME' || (state.mode === 'WIDTH' && typed.trim().length > 0))) return true;
  // CUTLIST material & thickness ("Birch 9", "Oak 0.5") holds a space between name and thickness.
  if (state.name === 'CUTLIST' && state.mode === 'MATERIAL') return true;
  // FINDBLOCKS block names may hold spaces ("Chair 1"): Space must not end the name early.
  if (state.name === 'FINDBLOCKS' && state.mode === 'FINDBLOCKS_NAME') return true;
  // LAYMRG layer names may hold spaces ("Walls new").
  if (isLayerMergeTextStep(state)) return true;
  // LAYDEL: the layer that gets the objects may hold spaces too.
  if (isLayerDeleteTextStep(state)) return true;
  // RENAME names may hold spaces ("Dør 90").
  if (isRenameTextStep(state)) return true;
  return state.name === 'ARCTEXT' && state.step === 0 && (state.entityIds?.length ?? 0) > 0;
}

/** Commands whose verb-first SELECT step is finished by their own input parser (see handleCommandInputInner). */
const SELECT_STEP_OWNERS: ReadonlySet<string> = new Set(['REGION', 'UNION', 'SUBTRACT', 'INTERSECT', 'SUPERHATCH']);

export function isObjectPickStep(state: ActiveCommandState | null): boolean {
  if (!state || state.pointModifier) return false;
  if (state.name === 'DIMEDIT') return state.step === 0;
  if (state.name === 'UX_PICK' && state.mode === 'array-path') return true;
  if (isArrayPromptPickStep(state)) return true;
  if (state.mode === 'SELECT' || state.mode === 'PICKOBJ') return true;
  if (isDrawOrderRefStep(state)) return true;
  if (isLayerMergePickStep(state) || isXrefLayerPickStep(state)) return true;
  if (isLayerPickStep(state)) return true;
  const powerPick = powerEditObjectPick(state);
  if (powerPick !== undefined) return powerPick;
  // Window / Crossing corners are raw canvas points: no OSNAP, no ORTHO squashing the box into a line.
  if (state.mode === 'SELECT_W' || state.mode === 'SELECT_C') return true;
  if (DIRECT_GEOM_CONSTRAINT_NAMES.has(state.name) && state.mode === 'PICK') {
    return true;
  }
  // SKETCHDIM: the edge pick uses the raw click (a corner snap would hide which edge was meant); the dimension line
  // placement (PLACE) snaps like any point.
  if (state.name === 'SKETCHDIM' && state.mode !== 'PLACE') return true;
  if (
    DIRECT_DIM_CONSTRAINT_NAMES.has(state.name) &&
    (state.mode === 'PICK' || state.mode === 'PICK_OR_VALUE')
  ) {
    return true;
  }
  switch (state.name) {
    case 'CONSTRAIN_PICK':
    case 'TRIM':
    case 'EXTEND':
    case 'ERASE':
    case 'CENTERMARK':
    case 'CENTERLINE':
    case 'MATCHPROP':
    case 'BLEND':
      return true;
    case 'SUBTRACT':
      return state.mode === 'PICK_BASE';
    case 'DIMBREAK':
    case 'NCOPY':
    case 'SYMOFFSET':
    case 'RESTORECORNER':
    case 'DELCONSTRAINT':
    case 'WALLOPENING':
    case 'WIRECONNECT':
      return true;
    case 'MAKERAIL':
      return state.mode !== 'DRAW';
    // A click INSIDE a room must stay where it is (OSNAP would pull it onto a wall and miss the room)
    case 'ROOMTAG':
      return state.mode !== 'NAME' && state.mode !== 'WIDTH';
    case 'FILLETRAD':
    case 'ARRAYEDIT':
      return state.step === 0;
    case 'OFFSET':
      return !state.entityIds || state.entityIds.length === 0;
    case 'FILLET':
      return state.mode !== 'R';
    case 'CHAMFER':
      return state.mode !== 'D1' && state.mode !== 'D2';
    case 'BREAK':
      // The first click also supplies a break point. Pick the object with rawWorldPt below.
      return false;
    case 'BREAKATPOINT':
    case 'DIVIDE':
    case 'MEASURE':
    case 'EXPLODE':
    case 'ARCTEXT':
      return !state.entityIds || state.entityIds.length === 0;
    case 'LENGTHEN':
      return !state.mode?.startsWith('WAIT_');
    case 'DIMRADIUS':
    case 'DIMDIAMETER':
    case 'DIMARC':
    case 'DIMJOGGED':
      return state.step === 0;
    case 'DIMANGULAR':
      return state.mode === 'SECOND_LINE';
    case 'CIRCLE':
      return state.mode === 'TTR' && state.step < 2;
    case 'AREA':
      return state.mode === 'O';
    case 'MEASUREGEOM':
      return isMeasureGeomObjectPick(state);
    case 'STRETCH':
      return state.points.length < 2;
    case 'MSTRETCH':
      return state.mode === 'WINDOWS';
    default:
      return false;
  }
}

const PICK_ALL_ONE = '{cmd}: ALL takes every object, but this step needs one. Type L for the last object, P for the previous selection, or x,y, or click the object.';
const PICK_PREVIOUS_MANY = '{cmd}: The previous selection has {count} objects, but this step needs one. Click the object, or type L or x,y.';
const PICK_NO_PREVIOUS = '{cmd}: There is no previous selection. Click the object, or type L or x,y.';
const PICK_NO_OBJECTS = '{cmd}: No unlocked visible objects in this space.';
const PICK_NOT_ALONE = '{cmd}: That object lies under another one here. Click it, or type x,y on it.';
const PICK_USED_LAST = '{cmd}: Took the last object ({type}) at {point}.';
const PICK_USED_PREVIOUS = '{cmd}: Took the previous selection ({type}) at {point}.';

/**
 * L / P / ALL at a step that picks one object (FILLET, CHAMFER, OFFSET, TRIM, EXTEND … see pickWords.ts). The word
 * chooses the object by the same rules as ERASE and MOVE (visible, unlocked, in this space; locked layers are named),
 * and a point on it is handed to the step as a typed click. A word the command has as its own option is left to it.
 */
function tryHandlePickWordInput(
  state: ActiveCommandState,
  rawInput: string,
  doc: CadDocument,
  pickTol: number,
  prevSelectionIds?: Set<string>,
): CommandActionResult | null {
  const word = readPickWord(rawInput);
  if (!word || !PICK_WORD_COMMANDS.has(state.name) || !isObjectPickStep(state)) return null;
  if (state.mode === 'SELECT' || state.mode === 'SELECT_W' || state.mode === 'SELECT_C' || isPowerEditSelectState(state)) return null;
  const up = rawInput.trim().toUpperCase();
  // The command's own option wins: FILLET P = Polyline, LENGTHEN P = Percent, OFFSET L = Layer, and any option chip.
  if (state.options?.some((o) => o.keyword.toUpperCase() === up)) return null;
  if (state.name === 'FILLET' && (up === 'P' || up === 'POLYLINE')) return null;
  if (state.name === 'LENGTHEN' && lengthenModeKeyword(rawInput)) return null;
  if (state.name === 'OFFSET' && (isOffsetLayerOptionKeyword(rawInput) || offsetLayerKeyword(rawInput))) return null;
  const cmd = state.name;
  if (word === 'ALL') return { nextState: state, logs: [historyLine(PICK_ALL_ONE, { cmd })] };
  const visible = spaceEntities(doc).filter((e) => isEntityVisible(e, doc));
  let target: CadEntity | undefined;
  if (word === 'LAST') {
    target = [...visible].reverse().find((e) => !isEntityLocked(e, doc));
    if (!target) {
      const split = splitLocked(doc, visible);
      return split.locked.length > 0 ? lockedRefusal(state, cmd, split) : { nextState: state, logs: [historyLine(PICK_NO_OBJECTS, { cmd })] };
    }
  } else {
    const chosen = visible.filter((e) => prevSelectionIds?.has(e.id));
    const usable = chosen.filter((e) => !isEntityLocked(e, doc));
    if (usable.length === 0) {
      return chosen.length > 0 ? lockedRefusal(state, cmd, splitLocked(doc, chosen)) : { nextState: state, logs: [historyLine(PICK_NO_PREVIOUS, { cmd })] };
    }
    if (usable.length > 1) return { nextState: state, logs: [historyLine(PICK_PREVIOUS_MANY, { cmd, count: usable.length })] };
    target = usable[0];
  }
  const chosenTarget = target;
  const at = pickPointsOn(chosenTarget).find((p) => pickEntityAt(doc, p, pickTol)?.id === chosenTarget.id);
  if (!at) return { nextState: state, logs: [historyLine(PICK_NOT_ALONE, { cmd })] };
  const res = handleCommandPoint(state, at, doc, pickTol, { typedPoint: true });
  const prec = Math.max(0, Math.min(6, doc.settings.precision ?? 2));
  const point = `${Number(at.x.toFixed(prec))},${Number(at.y.toFixed(prec))}`;
  const said = historyLine(word === 'LAST' ? PICK_USED_LAST : PICK_USED_PREVIOUS, { cmd, type: chosenTarget.type, point });
  return { ...res, logs: [said, ...(res.logs ?? [])] };
}

export interface HatchGapRepairOffer {
  command: 'HATCH' | 'GRADIENT';
  point: Point2D;
  measuredGap: number | null;
  suggestedTol: number | null;
  canAutoBridge: boolean;
  /** Exact boundary gap(s) belonging to the clicked room (for accurate markers & single-room close). */
  gaps?: readonly BoundaryGap[];
  customPatternName?: string;
  gradientStyle?: GradientStyle;
}

export interface JoinGapRepairOffer {
  /** 'join': bridge open endpoints with tolerance; 'closePolyline': close one open polyline's self-gap; 'pickMore': re-enter JOIN selection. */
  kind?: 'join' | 'closePolyline' | 'pickMore';
  entityIds: string[];
  /** Target polyline id when kind === 'closePolyline'. */
  polylineId?: string;
  /** Non-joinable entities from the user's selection (never counted as gaps). */
  nonJoinableCount?: number;
  nonJoinableAllCircles?: boolean;
  measuredGap: number;
  suggestedTol: number | null;
  unit: CadDocument['settings']['units'];
}

export interface CommandActionOutcome {
  cmd: string;
  summary: string;
  tone?: 'success' | 'info' | 'warn';
  scope?: 'selection' | 'drawing';
  zero?: boolean;
  persistent?: boolean;
  removedEntities?: CadEntity[];
  changedIds?: string[];
  gapPoints?: Point2D[];
  /** Structured boundary gaps (endpoints, midpoint, exact size) for HATCHLEAKS / HATCH canvas markers & navigation. */
  boundaryGaps?: readonly BoundaryGap[];
  details?: string[];
  hatchGapRepair?: HatchGapRepairOffer;
  /** One-shot gap-tolerance join offer when JOIN finds no touching endpoints (friktion-smartdim-join-01). */
  joinGapRepair?: JoinGapRepairOffer;
  /** Follow-up action when SMARTDIM adds 0 new dimensions (friktion-smartdim-join-01). */
  smartDimAction?: 'alreadyDimensioned' | 'switchToModel' | 'pickPart';
  /** New dimensions went on this layer, not the current one: the banner offers to move them (maal-paa-valgt-lag-01). */
  dimLayerMove?: { layer: string };
  /** Everything chosen is on these locked layers: the app offers one button that unlocks them (laast-lag-besked-01). */
  lockedLayers?: string[];
  /** ROOMTAG closed a narrow door opening to a neighbor room: the banner offers one click to include the next room. */
  roomTagIncludeNeighbor?: {
    seedPt: Point2D;
    roomName: string;
    decimalComma: boolean;
    maxOpening: number;
    replacedIds: string[];
    openingWidths: string;
    openingCount: number;
    excludedBridges: Array<{ a: Point2D; b: Point2D; width: number; single?: boolean; collinear?: boolean }>;
  };
  /**
   * A DIST / AREA result (stregtype-indgang-01): the bar offers Copy with `copyText`, the number exactly as shown, and
   * keeps clear of the measured `points`.
   */
  measure?: { copyText: string; points: Point2D[] };
}

/** The result bar for a finished DIST / AREA: the same line as the history, plus Copy. */
function measureOutcome(cmd: 'DIST' | 'AREA', line: string, copyText: string, points: Point2D[]): CommandActionOutcome {
  return { cmd, summary: line, tone: 'info', measure: { copyText, points } };
}

export interface CommandActionResult {
  /** Target for the pattern picker after hatching preselected boundaries, even without a density notice. */
  hatchPatternTarget?: { id: string; pattern: string };
  /** An explicit PURE2D choice, independent of the drawing and its undo stack. */
  pure2DImports?: boolean;
  nextState: ActiveCommandState | null;
  docPatch?: (doc: CadDocument) => CadDocument;
  /**
   * The patch is an already solved (and scope-limited) constraint result — or only removes rules — so the central
   * commit must store it as is and not re-solve: a variable change or a removed two-object rule would otherwise trigger
   * a wider solve that moves unrelated sketches.
   */
  preSolved?: boolean;
  pushUndo?: boolean;
  /**
   * With pushUndo false: the patch completes the last undo step (the values typed for the copy just placed), so one
   * Ctrl+Z still removes the copy with its values, and the drawing counts as changed.
   */
  amendsLastStep?: boolean;
  /** Descriptive label recorded on the Undo stack so Ctrl+Z / UNDO reports what was undone. */
  undoLabel?: string;
  /** How many items this committed step counts as on the done line (e.g. corners rounded by FILLET Polyline). Default 1. */
  stepCount?: number;
  /** Structured post-action feedback for the Outcome Strip and PASS 2 canvas flash. */
  outcome?: CommandActionOutcome;
  /** True when the result came from in-command step undo so undo tracking never pushes it back onto stepUndoStack. */
  inCommandStepUndo?: boolean;
  selection?: Set<string>;
  /** Map consumed pieces to their joined outline when restoring a saved selection. */
  joinedIds?: ReadonlyMap<string, string>;
  logs?: string[];
  /** Entities deleted by ERASE so OOPS can restore them per-tab */
  erasedEntities?: CadEntity[];
  /**
   * The erased objects join those erased earlier in the same ERASE command (one click at a time), so OOPS brings
   * back the whole ERASE, not only its last click (erase-oops-alt).
   */
  appendErased?: boolean;
  /** Constraints pruned by ERASE so OOPS can restore them when entities return */
  erasedConstraints?: ParametricConstraint[];
  /** Optional initial sub-tab when opening tabbed dialogs like styles / constraints */
  dialogTab?: string;
  /** Forget the stashed values of a dialog (its object was placed; see components/dialogDrafts.ts). */
  clearDialogDraft?: string;
  openDialog?:
    | 'array'
    | 'block'
    | 'insert'
    | 'bedit'
    | 'hatch'
    | 'plot'
    | 'saveAs'
    | 'batchExport'
    | 'renameDrawing'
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
    | 'layers'
    | 'parameters'
    | 'constraints'
    | 'scripting'
    | 'compare'
    | 'count'
    | 'extract'
    | 'workingDrawing'
    | 'palettes'
    | 'wireReport'
    | 'tolerance'
    | 'styles'
    | 'xref'
    | 'trace'
    | 'layouts'
    | 'spell'
    | 'aliases'
    | 'field'
    | 'attributes'
    | 'preflight'
    | 'wblock'
    | 'v4Studio'
    | 'camStudio'
    | 'v5Studio'
    | 'dataLink'
    | 'nesting'
    | 'laserClean'
    | 'unfold'
    | 'fingerBox'
    | 'aiToLaser'
    | 'engrave'
    | 'superhatch'
    | 'splitParts'
    | 'package';
  zoomAction?: 'extents' | 'all' | 'previous' | { window: [Point2D, Point2D]; onlyIfClipped?: boolean; restoreViewOnUndo?: boolean } | { factor: number };
  /** Open this (already normalized, safe-scheme) hyperlink in a new browser tab (GOTOURL › Open link). */
  openUrl?: string;
  /** Save this text file for the user (CUTLIST › Save CSV), through the same save / download path as other exports. */
  downloadFile?: { name: string; mime: string; text: string };
  exportAction?:
    | 'new'
    | 'dwg'
    | 'dwgModern'
    | 'dxf'
    | 'svg'
    | 'svgImport'
    | 'aiImport'
    | 'save'
    | 'saveAll'
    | 'batchExportPdf'
    | 'batchExportCad'
    | 'duplicateTab'
    | 'closeTab'
    | 'closeOtherTabs'
    | 'closeAllTabs'
    | 'saveCanonicalGit'
    | 'imageAttach'
    | 'pdfImport'
    | 'pdfAttach'
    | 'xrefAttach'
    | 'etransmit'
    | 'wblock'
    | 'saveTemplate'
    | 'shareViewer'
    | 'importRedlines'
    | 'toggleLanguage'
    | 'oops'
    | 'toggleQuickMeasure'
    | 'toggleAcademy'
    | 'toggleQuickBar'
    | 'copyClip'
    | 'cutClip'
    | 'pasteClip'
    /** PASTEORIG: Desk2D's own copy at the coordinates it was copied from. */
    | 'pasteOrig'
    /** Paste placement (pastePlacement.ts) picked its point: paste the host's copy moved by `pastePlacement`. */
    | 'pasteClipAt'
    /** -PLOT in a script (script-svar-01): write the PDF `plotRequest` describes. */
    | 'plotPdf';
  pastePlacement?: PastePlacement;
  /** What WBLOCK should write (block / selection / whole drawing, base point, file name). */
  wblockRequest?: WBlockRequest;
  /** What -PLOT in a script writes (page, area, file name). */
  plotRequest?: ScriptPlotRequest;
  /** `linetype`: open Home › Linetype (stregtype-indgang-01). */
  togglePanel?: 'properties' | 'layers' | 'linetype';
  textScreenAction?: 'open' | 'close' | 'toggle';
  undoRedo?: 'undo' | 'redo';
  /** Explicitly marks a log-only command (e.g. REGEN, LIST, AUDIT) as having executed cleanly rather than rejecting. */
  executed?: boolean;
  /** Explicitly marks a command start/step as rejected (suppresses learning spotlight & click hints). */
  rejected?: boolean;
  /** For commands asking for a simple text string (TEXT / LEADER) */
  expectText?: boolean;
  /** Focus the command line immediately (e.g. MTEXT waiting for placement point). */
  focusCli?: boolean;
  /** Placement point picked for MTEXT before opening its text dialog. */
  mtextPoint?: Point2D;
  /** A panel or dialog point pick (UX_PICK) got a typed point: the host uses it exactly like a click there. */
  uxPickPoint?: Point2D;
  /** Enter alone at a panel or dialog point pick: the pick ends and the point in the fields stays (like Esc). */
  uxPickEnd?: boolean;
}

/** UX_PICK steps where a panel or dialog waits for one point on the drawing, with the command named in messages. */
const UX_POINT_PICK_COMMAND: Readonly<Record<string, string>> = {
  'array-center': 'ARRAY',
  'block-base': 'BLOCK',
  'mtext-point': 'MTEXT',
  'plot-window': 'PLOT',
};

/**
 * Typed text at a panel or dialog point pick (array-centrum-og-markering-01): x,y, @dx,dy from the point in the fields
 * (the state's basePoint), distance<angle and x;y are read by the same parser and comma rules as every other point
 * prompt, and the host uses the point like a click. Anything else is refused with a short hint, and the pick goes on.
 */
function tryHandleUxPointPickInput(state: ActiveCommandState, rawInput: string, doc: CadDocument, cursorWorld: Point2D | null): CommandActionResult | null {
  const cmd = state.name === 'UX_PICK' && state.mode ? UX_POINT_PICK_COMMAND[state.mode] : undefined;
  if (!cmd) return null;
  const typed = rawInput.trim();
  if (!typed) return { nextState: null, uxPickEnd: true };
  const parsed = parseCadInput(typed, state.basePoint, cursorWorld, doc.ucs);
  if (parsed.kind === 'point' && Number.isFinite(parsed.point.x) && Number.isFinite(parsed.point.y)) {
    return { nextState: null, uxPickPoint: { x: parsed.point.x, y: parsed.point.y } };
  }
  return {
    nextState: state,
    logs: [
      // The command is spelled out so the history-translation guard sees each line (historyUndoLines.test.ts).
      `Invalid input "${typed}" for ${cmd === 'BLOCK' ? 'BLOCK' : cmd === 'MTEXT' ? 'MTEXT' : cmd === 'PLOT' ? 'PLOT' : 'ARRAY'}.`,
      historyLine('{cmd}: Click the point on the drawing, or type x,y, @dx,dy from the point in the fields, or distance<angle. Esc cancels.', { cmd }),
    ],
  };
}

const TRIM_BOUNDARY_KEYWORDS = new Set([
  'B', 'BOUNDARY',
  // Localized boundary/edge words across all supported UI languages
  'GRÆNSE', 'SKÆREKANT', 'AFGRÆNSNING', 'VÆLG GRÆNSE', 'VÆLG SKÆREKANT',
  'BEGRENZUNG', 'UMGRENZUNG', 'SCHNITTKANTE', 'GRENZE', 'KANTE',
  'LÍMITE', 'LIMITE', 'CONTORNO', 'BORDE',
  'FRONTIÈRE', 'FRONTIERE', 'ARÊTE', 'ARETE',
  'BORDO',
  'GRENS', 'OMTREK', 'SNIJLIJN',
  'GRENSE', 'SKJÆREKANT', 'AVGRENSNING',
  'GRANICA', 'OBWIEDNIA', 'KRAWĘDŹ', 'KRAWEDZ',
  'ARESTA',
  'GRÄNS', 'GRANS', 'SKÄRKANT', 'SKARKANT', 'KONTUR',
  'SINIR', 'SINIR SEÇ', 'KESME',
  '边界', '选择边界', '剪切边',
]);

function isBoundaryOptionInput(raw: string): boolean {
  const key = raw.trim().toLocaleUpperCase('en-US');
  if (!key) return false;
  if (TRIM_BOUNDARY_KEYWORDS.has(key)) return true;
  // Turkish dotted/dotless İ/I normalization ("Sınır" -> "SINIR")
  const folded = key.replace(/İ/g, 'I').replace(/I\u0307/g, 'I');
  return TRIM_BOUNDARY_KEYWORDS.has(folded);
}

export function curveEditPreview(doc: CadDocument, state: ActiveCommandState, id: string) {
  if ((state.name !== 'TRIM' && state.name !== 'EXTEND') || (state.mode && state.mode !== 'LIMITED')) return null;
  const target = getEntityById(doc, id);
  if (!target || !isTrimmableCurve(target) || !isEntityVisible(target, doc) || isEntityLocked(target, doc) ||
      doc.constraints?.some(c => isWholeEntityFix(c) && c.entityIds.includes(id))) return null;
  const edges = state.mode === 'LIMITED' ? new Set(state.entityIds) : undefined;
  return edges?.has(id) ? null : prepareCurveEdit(doc, target, state.name, edges);
}

function blockPick(state: ActiveCommandState): CommandActionResult {
  const summary = `${state.name}: This is a block. Edit the block or use EXPLODE first.`;
  return { nextState: state, logs: [summary], outcome: { cmd: state.name, summary, tone: 'warn', zero: true } };
}

function trimExtendRefusal(state: ActiveCommandState, cmd: 'TRIM' | 'EXTEND', summary: string): CommandActionResult {
  return {
    nextState: state,
    logs: [summary],
    outcome: { cmd, summary, tone: 'warn', zero: true },
  };
}

function trimPickState(step = 0): ActiveCommandState {
  return {
    name: 'TRIM', step, points: [],
    prompt: 'TRIM Click trims right away (all objects are cutting edges, or type x,y) · [Boundary]:',
    options: [{ label: 'Pick boundary', labelDa: 'Vælg skærekant', keyword: 'Boundary' }],
  };
}

function extendPickState(step = 0): ActiveCommandState {
  return {
    name: 'EXTEND', step, points: [],
    prompt: 'EXTEND Click near an open end to extend right away (all objects are boundaries, or type x,y) · [Boundary]:',
    options: [{ label: 'Pick boundary', labelDa: 'Vælg grænse', keyword: 'Boundary' }],
  };
}

function limitedCurvePick(state: ActiveCommandState, entityIds: string[]): ActiveCommandState {
  const trim = state.name === 'TRIM';
  const prompt = entityIds.length === 1
    ? trim ? 'TRIM Click the segment to cut against this boundary only (or type x,y · Esc cancels):'
      : 'EXTEND Click near an open end to extend to this boundary only (or type x,y · Esc cancels):'
    : trim ? `TRIM Selected boundaries: ${entityIds.length}. Click the segment to trim (or type x,y):`
      : `EXTEND Selected boundaries: ${entityIds.length}. Click near an open end (or type x,y):`;
  return {
    ...state, mode: 'LIMITED', entityIds, prompt,
    options: [
      { label: 'Add boundary', keyword: 'Boundary', labelDa: trim ? 'Tilføj skærekant' : 'Tilføj grænse' },
      { label: 'All edges', keyword: 'All', labelDa: trim ? 'Alle skærekanter' : 'Alle grænser' },
    ],
  };
}

function lengthenOptions(active?: LengthenMode): CommandOptionChip[] {
  return [
    { label: 'Delta', labelDa: 'Delta', keyword: 'D', ...(active === 'delta' ? { pressed: true } : {}) },
    { label: 'Percent', labelDa: 'Procent', keyword: 'P', ...(active === 'percent' ? { pressed: true } : {}) },
    { label: 'Total', labelDa: 'Total', keyword: 'T', ...(active === 'total' ? { pressed: true } : {}) },
  ];
}

function lengthenCurrentMode(state: ActiveCommandState): LengthenMode {
  if (state.mode === 'WAIT_PERCENT' || state.mode === 'percent') return 'percent';
  if (state.mode === 'WAIT_TOTAL' || state.mode === 'total') return 'total';
  return 'delta';
}

function lengthenWaitState(state: ActiveCommandState, mode: LengthenMode): ActiveCommandState {
  const waitMode = mode === 'percent' ? 'WAIT_PERCENT' : mode === 'total' ? 'WAIT_TOTAL' : 'WAIT_DELTA';
  const prompt =
    mode === 'percent'
      ? 'LENGTHEN Enter percentage (e.g. 150 or 50):'
      : mode === 'total'
        ? 'LENGTHEN Enter desired total length:'
        : 'LENGTHEN Enter delta length (positive or negative):';
  return {
    ...state,
    mode: waitMode,
    numbers: [],
    prompt,
    options: lengthenOptions(mode),
  };
}

function lengthenReadyState(state: ActiveCommandState, mode: LengthenMode, value: number): ActiveCommandState {
  const prompt =
    mode === 'percent'
      ? `LENGTHEN Mode=percent (${value}). Click open line, arc, polyline, or spline near end to lengthen:`
      : mode === 'total'
        ? `LENGTHEN Mode=total (${value}). Click open line, arc, polyline, or spline near end to lengthen:`
        : `LENGTHEN Mode=delta (${value}). Click open line, arc, polyline, or spline near end to lengthen:`;
  return {
    ...state,
    mode,
    numbers: [value],
    prompt,
    options: lengthenOptions(mode),
  };
}

/** Clear any active LENGTHEN value after a refused CLI input so the next canvas click cannot apply an old value. */
export function invalidateLengthenState(state: ActiveCommandState): ActiveCommandState {
  return state.name === 'LENGTHEN' ? lengthenWaitState(state, lengthenCurrentMode(state)) : state;
}

function offsetLayerOptions(active: OffsetLayerMode) {
  return [
    { label: 'Source layer', labelDa: 'Kildelag', keyword: 'Source', ...(active === 'Source' ? { pressed: true } : {}) },
    { label: 'Current layer', labelDa: 'Aktivt lag', keyword: 'Current', ...(active === 'Current' ? { pressed: true } : {}) },
  ];
}

function offsetSideState(base: ActiveCommandState, distance: number, entityIds: string[]): ActiveCommandState {
  return {
    ...base, step: 1, mode: undefined, entityIds, offsetPreselection: undefined, numbers: [distance],
    prompt: `OFFSET (Dist=${distance}) Click side to offset:`, options: [],
  };
}

function offsetStep0State(
  base: ActiveCommandState,
  distVal: number,
  mode: OffsetLayerMode,
  kind: 'start' | 'selectOrDistance' | 'select' | 'next',
): ActiveCommandState {
  const layerText = mode === 'Source' ? 'Source' : 'Current';
  if (kind === 'select' && base.offsetPreselection?.length) {
    return offsetSideState(base, distVal, base.offsetPreselection);
  }
  const prompt = base.offsetPreselection?.length
    ? `OFFSET Specify distance <${distVal}> · Layer: ${layerText} [Source/Current]:`
    : kind === 'start'
      ? `OFFSET Specify distance <${distVal}> or click object · Layer: ${layerText} [Source/Current]:`
      : kind === 'selectOrDistance'
        ? `OFFSET (Dist=${distVal}) Select object or enter distance · Layer: ${layerText} [Source/Current]:`
        : kind === 'select'
          ? `OFFSET (Dist=${distVal}) Select object to offset · Layer: ${layerText}:`
          : `OFFSET (Dist=${distVal}) Select next object to offset or type new distance · Layer: ${layerText}:`;
  return {
    ...base,
    step: 0,
    mode: kind === 'select' || kind === 'next' ? 'PICK' : undefined,
    entityIds: [],
    numbers: [distVal],
    offsetLayer: mode,
    prompt,
    options:
      kind === 'start'
        ? [
            { label: '5', keyword: '5' },
            { label: '10', keyword: '10' },
            { label: '25', keyword: '25' },
            { label: '50', keyword: '50' },
            ...offsetLayerOptions(mode),
          ]
        : offsetLayerOptions(mode),
  };
}

/** FILLET waits for its first pick with the same instruction and options at the start, after a radius change and after every corner. */
function filletFirstPick(state: ActiveCommandState, radius: number): ActiveCommandState {
  return {
    ...state,
    step: 0,
    mode: undefined,
    entityIds: [],
    clickPoints: [],
    prompt: `FILLET (R=${radius}) First line/arc/circle [Radius/Polyline/R=0]:`,
    options: [
      { label: 'Radius', keyword: 'R' },
      { label: 'Polyline', keyword: 'P' },
      { label: 'R=0 (Sharp)', keyword: 'ZERO' },
    ],
  };
}

const FILLET_RADIUS_HINT = 'FILLET: Enter a radius of 0 or more, e.g. 25.';

/** CHAMFER waits for its first pick with the same instruction at the start, after a refusal and after every corner. */
function chamferFirstPick(state: ActiveCommandState, d1: number, d2: number): ActiveCommandState {
  return {
    ...state,
    step: 0,
    entityIds: [],
    clickPoints: [],
    prompt: `CHAMFER (D1=${d1}, D2=${d2}) Select first line or [Distance]:`,
    options: [{ label: 'Distance', keyword: 'D' }],
  };
}

/**
 * Esc after the first FILLET or CHAMFER pick only undoes that pick and keeps the tool, so a second Esc leaves it
 * (bank-f-049 #5). Null when Esc should cancel the command as before: no pick yet, or a typed option is open.
 */
export function escapeFirstPick(state: ActiveCommandState | null, doc: CadDocument): ActiveCommandState | null {
  if (!state || (state.name !== 'FILLET' && state.name !== 'CHAMFER') || state.mode || state.step !== 1 || !state.entityIds?.length) {
    return null;
  }
  if (state.name === 'FILLET') {
    const radius = state.numbers?.[0] ?? doc.settings.filletRadius;
    return { ...filletFirstPick(state, radius), notice: 'FILLET: First pick cleared. Press Esc again to leave FILLET.' };
  }
  const d1 = state.numbers?.[0] ?? doc.settings.chamferDist1;
  const d2 = state.numbers?.[1] ?? doc.settings.chamferDist2;
  return { ...chamferFirstPick(state, d1, d2), notice: 'CHAMFER: First pick cleared. Press Esc again to leave CHAMFER.' };
}

function editRefusal(cmd: string, summary: string, state: ActiveCommandState | null = null): CommandActionResult {
  return { nextState: state && { ...state, notice: summary }, logs: [summary],
    outcome: { cmd, summary, persistent: true, tone: 'warn', zero: true } };
}

function cornerWithProperties(edge: CadEntity, a: CadEntity, b: CadEntity): CadEntity {
  return { ...edge, groupId: a.groupId === b.groupId ? a.groupId : undefined,
    url: a.url === b.url ? a.url : undefined,
    cutListMeta: JSON.stringify(a.cutListMeta) === JSON.stringify(b.cutListMeta) ? a.cutListMeta : undefined };
}

function checkEditedEdges(state: ActiveCommandState, doc: CadDocument, res: CommandActionResult): CommandActionResult {
  const cmd = state.name;
  if (!['BREAK', 'BREAKATPOINT', 'TRIM', 'FILLET', 'CHAMFER', 'LENGTHEN'].includes(cmd)) return res;
  if (!res.docPatch) {
    if (res.logs?.[0]?.includes('Parametric FIX')) return { ...res,
      outcome: { cmd, tone: 'warn', persistent: true, summary: editConflict.lock } };
    return res;
  }
  const corner = cmd === 'FILLET' || cmd === 'CHAMFER';
  let next = res.docPatch(doc);
  const old = new Map(doc.entities.map(e => [e.id, e]));
  const retained = new Map(next.constraints?.map(c => [c.id, c]));
  const byId = new Map(next.entities.map(e => [e.id, e]));
  let message: string | undefined;
  for (const c of doc.constraints ?? []) {
    const rule = retained.get(c.id);
    if (c.kind === 'fix') {
      const after = rule && byId.get(rule.entityIds[0]);
      if (!rule || !after || (old.get(after.id) !== after && movesPinnedPoint([rule], after))) return editRefusal(cmd, editConflict.lock, state);
    } else if (!rule) message = editConflict.removed;
  }
  if (cmd === 'LENGTHEN') {
    // A longer edge may still intersect the old contour, but it no longer meets
    // its neighbour end-to-end. Keep the drawn fill and release only that loop.
    const entities = next.entities.map(e => {
      if ((e.type !== 'hatch' && e.type !== 'gradient') || !e.associativeLoopGroups) return e;
      let detached = false;
      const groups = e.associativeLoopGroups.map((group, i) => {
        if (!group?.some(id => old.get(id) !== byId.get(id))) return group;
        const sources = group.flatMap(id => byId.get(id) ?? []);
        const tolerance = e.type === 'hatch' ? e.gapTolerance ?? 0 : 0;
        const ends = (edge: CadEntity): Point2D[] => {
          if (edge.type === 'line') return [edge.p1, edge.p2];
          if (edge.type === 'arc') return [arcEndpoints(edge).start, arcEndpoints(edge).end];
          if (edge.type === 'polyline' && edge.vertices.length) return [edge.vertices[0], edge.vertices.at(-1)!];
          return [];
        };
        const loops = extractLooseClosedLoops(sources, undefined, tolerance).loops;
        const atVertex = (loop: Point2D[], p: Point2D) => loop.some(q => dist(p, q) <= Math.max(1e-6, tolerance));
        const retained = sources.every(edge => {
          const before = old.get(edge.id);
          if (!before || edge === before) return true;
          const after = ends(edge);
          return ends(before).every((p, k) => !atVertex(e.loops[i] ?? [], p) ||
            (after[k] && loops.some(loop => atVertex(loop, after[k]))));
        });
        if (sources.length === group.length && loops.length && retained) return group;
        detached = true;
        return null;
      });
      return detached ? { ...e, associativeLoopGroups: groups.some(Boolean) ? groups : undefined } : e;
    });
    next = { ...next, entities };
  }
  const changed = corner ? next.entities.filter(e => old.has(e.id) && old.get(e.id) !== e &&
    (e.type === 'arc' || e.type === 'line')) : [];
  const added = corner && next.entities.find(e => !old.has(e.id) && (e.type === 'line' || e.type === 'arc'));
  if (added && changed.length === 2) {
    const [a, b] = changed;
    const entities = next.entities.map(e => {
      if ((e.type === 'hatch' || e.type === 'gradient') && e.associativeLoopGroups) {
        return { ...e, associativeLoopGroups: e.associativeLoopGroups.map(g =>
          g?.includes(a.id) && g.includes(b.id) ? [...g.filter(id => byId.has(id)), added.id] : g) };
      }
      return e;
    });
    next = { ...next, entities };
  }
  for (const e of next.entities) {
    const prev = old.get(e.id);
    if (!prev) continue;
    if (e.type === 'dimension' && [e.assocRef1, e.assocRef2, e.assocRef3].some(ref =>
        ref && old.has(ref.entityId) && !byId.has(ref.entityId))) return editRefusal(cmd, editConflict.binding, state);
    if (e === prev) continue;
    if (e.type === 'dimension' && prev.type === 'dimension' && (prev.assocRef1 && !e.assocRef1 ||
        prev.assocRef2 && !e.assocRef2 || prev.assocRef3 && !e.assocRef3)) message = editConflict.dimension;
    if ((e.type === 'hatch' || e.type === 'gradient') && (prev.type === 'hatch' || prev.type === 'gradient') &&
      (prev.associativeIds?.some((id, i) => id && !e.associativeIds?.[i]) ||
       prev.associativeLoopGroups?.some((g, i) => g && !e.associativeLoopGroups?.[i]))) message = splitWarnings(0, 1)[0];
  }
  // Keep the command's exact count in history, and show the undo hint on the canvas.
  const reported = message && res.logs?.some(line => line === message ||
    (message === editConflict.removed && line.includes('invalidated constraint(s)')));
  return { ...res, docPatch: d => d === doc ? next : checkEditedEdges(state, d, res).docPatch?.(d) ?? d,
    ...(message ? { logs: reported ? res.logs : [...(res.logs ?? []), message],
      outcome: { cmd, summary: message, tone: 'warn' as const, persistent: true } } : {}) };
}

/**
 * FILLET and CHAMFER keep running after each corner. A refusal, a hint or a note about removed constraints is also
 * put on the next step as `notice`, which the on-canvas instruction shows until the next input (bank-f-049 #3).
 * The history keeps every line as before.
 */
function withCornerNotice(state: ActiveCommandState, res: CommandActionResult): CommandActionResult {
  if ((state.name !== 'FILLET' && state.name !== 'CHAMFER') || !res.nextState) return res;
  const line = res.logs?.find(Boolean);
  const notice = line && (!res.docPatch || line.includes('invalidated constraint')) ? line : undefined;
  if (res.nextState.notice === notice) return res;
  return { ...res, nextState: { ...res.nextState, notice } };
}

/**
 * FILLET and CHAMFER on two picked edges of the same polyline, such as a Rect: only the corner between them
 * changes (bank-f-049 #1). The first pick stores the polyline and its click point; the edge is found again from it.
 */
function polylineCornerPick(
  cmd: 'FILLET' | 'CHAMFER',
  state: ActiveCommandState,
  hit: CadEntity | null,
  worldPt: Point2D,
  doc: CadDocument,
  opts: {
    firstPick: ActiveCommandState;
    secondPrompt: string;
    corner: (pl: Extract<CadEntity, { type: 'polyline' }>, a: number, b: number) => { vertices: PolylineVertex[] } | PolylineCornerRefusal;
    tooLarge: string;
    same?: string;
    done: (removedCons: number) => string;
    settings: Partial<CadDocument['settings']>;
  },
): CommandActionResult {
  const fillet = cmd === 'FILLET';
  const straightEdge = (): CommandActionResult => ({
    nextState: state,
    logs: [fillet ? 'FILLET: Pick a straight edge of the polyline.' : 'CHAMFER: Pick a straight edge of the polyline.'],
  });
  const meeting = (): CommandActionResult => ({
    nextState: state,
    logs: [fillet ? 'FILLET: Pick an edge that meets the first one at a corner.' : 'CHAMFER: Pick an edge that meets the first one at a corner.'],
  });
  if (!state.entityIds?.length) {
    if (!hit || hit.type !== 'polyline') return { nextState: state };
    const edge = nearestPolylineSegment(hit.vertices, hit.closed, worldPt);
    if (edge < 0 || Math.abs(hit.vertices[edge].bulge ?? 0) > 1e-9) return straightEdge();
    return { nextState: { ...state, step: 1, entityIds: [hit.id], clickPoints: [worldPt], prompt: opts.secondPrompt } };
  }
  const first = doc.entities.find((e) => e.id === state.entityIds![0]);
  if (!first || first.type !== 'polyline') return { nextState: opts.firstPick };
  if (!hit || hit.id !== first.id) {
    return {
      nextState: state,
      logs: [fillet ? 'FILLET: Pick a second edge of the same polyline.' : 'CHAMFER: Pick a second edge of the same polyline.'],
    };
  }
  const a = nearestPolylineSegment(first.vertices, first.closed, state.clickPoints![0]);
  const b = nearestPolylineSegment(first.vertices, first.closed, worldPt);
  if (a === b) return meeting();
  if ((doc.constraints ?? []).some((c) => isWholeEntityFix(c) && c.entityIds.includes(first.id))) {
    return {
      nextState: opts.firstPick,
      logs: [fillet
        ? 'FILLET: Parametric FIX constraint prevents filleting anchored object.'
        : 'CHAMFER: Parametric FIX constraint prevents chamfering anchored line.'],
    };
  }
  const shaped = opts.corner(first, a, b);
  if (shaped === 'arc-edge') return straightEdge();
  if (shaped === 'not-corner') return meeting();
  if (shaped === 'too-large') return { nextState: opts.firstPick, logs: [opts.tooLarge] };
  if (shaped === 'already-sharp') {
    return {
      nextState: opts.firstPick,
      logs: [fillet ? 'FILLET: The corner is already sharp — nothing changed.' : 'CHAMFER: The corner is already sharp — nothing changed.'],
    };
  }
  if (opts.same && sameRoundedVertices(shaped.vertices, first.vertices)) return { nextState: opts.firstPick, logs: [opts.same] };
  const changed = { ...first, vertices: shaped.vertices };
  const resolvePairFast = (x: CadEntity, y: CadEntity, includeCenter: boolean): [number, number] =>
    resolveCoincidentPointIndices(x, y, undefined, undefined, undefined, includeCenter);
  const apply = (d: CadDocument): CadDocument => {
    const before = d.entities.find((e) => e.id === first.id);
    const next: CadDocument = {
      ...d,
      entities: d.entities.map((e) => (e.id === first.id ? changed : e)),
      settings: { ...d.settings, ...opts.settings },
    };
    return before?.type === 'polyline' ? remapPolylineConstraintsByGeometryMatch(next, before, changed, resolvePairFast) : next;
  };
  const preview = apply(doc);
  if (curveEditPreflightFails(doc, preview, [first.id])) {
    return {
      nextState: opts.firstPick,
      logs: [fillet
        ? 'FILLET: Rejected because retained parametric constraints could not be satisfied.'
        : 'CHAMFER: Rejected because retained parametric constraints could not be satisfied.'],
    };
  }
  const removedCons = (doc.constraints?.length ?? 0) - (preview.constraints?.length ?? 0);
  return { nextState: opts.firstPick, docPatch: apply, pushUndo: true, logs: [opts.done(removedCons)] };
}

/** FILLET leaves the geometry as it was (within 1e-7), so it must not add an undo step. */
const FILLET_SAME_TOL = 1e-7;
const sameFilletPoint = (a: Point2D, b: Point2D) => Math.abs(a.x - b.x) <= FILLET_SAME_TOL && Math.abs(a.y - b.y) <= FILLET_SAME_TOL;
function sameRoundedVertices(a: readonly PolylineVertex[], b: readonly PolylineVertex[]): boolean {
  return a.length === b.length &&
    a.every((v, i) => sameFilletPoint(v, b[i]) && Math.abs((v.bulge ?? 0) - (b[i].bulge ?? 0)) <= FILLET_SAME_TOL);
}
const sameFilletLine = (a: LineEntity, b: LineEntity) => sameFilletPoint(a.p1, b.p1) && sameFilletPoint(a.p2, b.p2);
/** True for an arc that sweeps (almost) a full circle or nothing at all. */
function degenerateFilletSweep(a: Extract<CadEntity, { type: 'arc' }>): boolean {
  const raw = a.clockwise ? a.startAngle - a.endAngle : a.endAngle - a.startAngle;
  if (Math.abs(raw) >= 2 * Math.PI - 1e-6) return true;
  const sweep = ((raw % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  return sweep < 1e-9 || sweep > 2 * Math.PI - 1e-6;
}

/** Start and end point of an arc in counter-clockwise order. */
function filletArcEnds(x: Extract<CadEntity, { type: 'arc' }>): [Point2D, Point2D] {
  const s = { x: x.center.x + x.radius * Math.cos(x.startAngle), y: x.center.y + x.radius * Math.sin(x.startAngle) };
  const e = { x: x.center.x + x.radius * Math.cos(x.endAngle), y: x.center.y + x.radius * Math.sin(x.endAngle) };
  return x.clockwise ? [e, s] : [s, e];
}
function sameFilletArc(a: Extract<CadEntity, { type: 'arc' }>, b: Extract<CadEntity, { type: 'arc' }>): boolean {
  const [as, ae] = filletArcEnds(a);
  const [bs, be] = filletArcEnds(b);
  return sameFilletPoint(a.center, b.center) && Math.abs(a.radius - b.radius) <= FILLET_SAME_TOL &&
    sameFilletPoint(as, bs) && sameFilletPoint(ae, be);
}

/**
 * A typed FILLET radius of 0 or more, or null. A decimal comma counts (25,5 = 25.5) unless the text
 * could also be a thousands separator (1,000).
 */
function filletRadiusValue(text: string, parsed: ReturnType<typeof parseCadInput>): number | null {
  if (parsed.kind === 'number') return Number.isFinite(parsed.value) && parsed.value >= 0 ? parsed.value : null;
  if (isTypedCommaModeActive()) return null;
  const comma = /^\+?(\d+),(\d+)$/.exec(text);
  if (!comma || /^[1-9]\d{0,2},\d{3}$/.test(text.replace(/^\+/, ''))) return null;
  return Number(`${comma[1]}.${comma[2]}`);
}

function pickEntityAt(
  doc: CadDocument,
  pt: Point2D,
  tol: number,
  filter?: (e: CadEntity) => boolean,
): CadEntity | null {
  return pickBestEntity(doc, pt, tol, filter);
}

/**
 * The associative refs of a DIMRADIUS / DIMDIAMETER / DIMARC on what `pickCurveTarget` found: the picked circle or
 * arc, a curved polyline segment, a region circular curve, or a tessellated polyline circle/arc. A curve picked
 * inside a block gives a plain dimension.
 */
function curveDimensionBinding(
  dim: DimensionEntity, doc: CadDocument, state: ActiveCommandState, kind: 'radial' | 'arcLength',
): DimensionEntity {
  const entityId = state.entityIds?.[0];
  if (!entityId) return dim;
  const segment = state.numbers?.[0];
  const rimAng = angleBetweenPoints(dim.p1, dim.p2);
  if (segment !== undefined) {
    if (state.mode === 'regionCurve') return { ...dim, ...regionCurveRefs(entityId, segment, kind, rimAng) };
    if (state.mode === 'polylineTess') return { ...dim, ...polylineTessCurveRefs(entityId, segment, kind, rimAng) };
    return { ...dim, ...polylineSegmentRefs(entityId, segment, kind, rimAng) };
  }
  return bindDimensionAssociations(dim, doc, 1e-2, entityId);
}

/** Actionable message explaining why a clicked spot cannot be measured by DIMRADIUS / DIMDIAMETER / DIMARC and what to do. */
function curvePickFailureMessage(cmd: string, kind: Exclude<ReturnType<typeof pickCurveTarget>['kind'], 'curve'>): string {
  const arcOnly = cmd === 'DIMARC';
  switch (kind) {
    case 'straight':
      return arcOnly
        ? 'DIMARC: That polyline segment is straight. Click an arc or a curved segment.'
        : `${cmd}: That polyline segment is straight. Click a circle, an arc or a curved segment.`;
    case 'regionStraight':
      return arcOnly
        ? 'DIMARC: That region edge is straight. Click a curved edge or a rounded corner, or use DIMLINEAR.'
        : `${cmd}: That region edge is straight. Click a round hole, a curved edge or a rounded corner, or use DIMLINEAR.`;
    case 'regionInterior':
      return arcOnly
        ? 'DIMARC: You clicked inside the region, not on a curved edge. Click directly on a curved outer edge or a rounded corner.'
        : `${cmd}: You clicked inside the region, not on a curved edge. Click directly on the rim of a round hole, a curved outer edge or a rounded corner.`;
    case 'nonCircular':
      return arcOnly
        ? 'DIMARC: That curve is not circular (e.g. an ellipse, spline or stretched edge). Click a circular arc or rounded corner, or measure it with DIMLINEAR.'
        : `${cmd}: That curve is not circular (e.g. an ellipse, spline or stretched edge). Click a circle, circular arc or round hole, or measure it with DIMLINEAR.`;
    case 'lineStraight':
      return arcOnly
        ? 'DIMARC: A straight line has no arc length. Click an arc or a rounded corner, or use DIMLINEAR.'
        : `${cmd}: A straight line has no radius or diameter. Click a circle, arc, round hole or rounded corner, or use DIMLINEAR.`;
    case 'circleOnly':
      return 'DIMARC: A full circle has no arc endpoints. Click an open arc or a rounded corner, or use DIMDIAMETER.';
    default:
      return arcOnly ? 'DIMARC: Click an Arc entity.' : `${cmd}: Click a Circle or Arc.`;
  }
}

function makeRectVerts(p1: Point2D, p2: Point2D): PolylineVertex[] {
  return [
    { x: p1.x, y: p1.y },
    { x: p2.x, y: p1.y },
    { x: p2.x, y: p2.y },
    { x: p1.x, y: p2.y },
  ];
}

export const DRAFTING_TOGGLE_COMMANDS = new Set([
  'ORTHO',
  'GRID',
  'SNAP',
  'POLAR',
  'OSNAP',
  'OTRACK',
  'DYNMODE',
  'LWT',
  'CONSTRAINTINFER',
]);

/**
 * Apply a drafting toggle command (`ORTHO`, `GRID`, `POLAR`, `OSNAP`, `OTRACK`, `DYNMODE`, `LWT`)
 * with an optional explicit argument (`ON`/`OFF`/`1`/`0`/`T`/`F`) or toggle when omitted.
 */
export function applyDraftingToggle(
  cmdName: string,
  rawArg: string | undefined,
  doc: CadDocument,
): CommandActionResult {
  const name = cmdName.toUpperCase();
  const argUp = (rawArg ?? '').trim().toUpperCase();
  const resolveBool = (current: boolean): boolean | null => {
    if (!argUp || argUp === 'TOGGLE') return !current;
    if (argUp === 'ON' || argUp === '1' || argUp === 'T' || argUp === 'TRUE' || argUp === 'YES') return true;
    if (argUp === 'OFF' || argUp === '0' || argUp === 'F' || argUp === 'FALSE' || argUp === 'NO') return false;
    return null;
  };
  switch (name) {
    case 'ORTHO': {
      const next = resolveBool(doc.settings.ortho);
      if (next === null) return { nextState: null, logs: [`Invalid input "${rawArg}" for ORTHO (use ON or OFF).`] };
      const turnedPolarOff = next && doc.settings.polar;
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, settings: { ...d.settings, ortho: next, polar: next ? false : d.settings.polar } }),
        logs: [turnedPolarOff ? 'ORTHO: ON (POLAR OFF).' : `ORTHO: ${next ? 'ON' : 'OFF'}.`],
      };
    }
    case 'GRID': {
      const next = resolveBool(doc.settings.gridVisible);
      if (next === null) return { nextState: null, logs: [`Invalid input "${rawArg}" for GRID (use ON or OFF).`] };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, settings: { ...d.settings, gridVisible: next } }),
        logs: [`GRID: ${next ? 'ON' : 'OFF'}.`],
      };
    }
    case 'SNAP': {
      // The same grid snap as F9 and the status bar button.
      const next = resolveBool(Boolean(doc.settings.snapEnabled));
      if (next === null) return { nextState: null, logs: [`Invalid input "${rawArg}" for SNAP (use ON or OFF).`] };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, settings: { ...d.settings, snapEnabled: next } }),
        logs: [`SNAP: ${next ? 'ON' : 'OFF'}.`],
      };
    }
    case 'POLAR': {
      const next = resolveBool(doc.settings.polar);
      if (next === null) return { nextState: null, logs: [`Invalid input "${rawArg}" for POLAR (use ON or OFF).`] };
      const turnedOrthoOff = next && doc.settings.ortho;
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, settings: { ...d.settings, polar: next, ortho: next ? false : d.settings.ortho } }),
        logs: [turnedOrthoOff ? 'POLAR: ON (ORTHO OFF).' : `POLAR: ${next ? 'ON' : 'OFF'}.`],
      };
    }
    case 'OSNAP': {
      const next = resolveBool(doc.settings.osnapEnabled);
      if (next === null) return { nextState: null, logs: [`Invalid input "${rawArg}" for OSNAP (use ON or OFF).`] };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, settings: { ...d.settings, osnapEnabled: next } }),
        logs: [`OSNAP: ${next ? 'ON' : 'OFF'}.`],
      };
    }
    case 'OTRACK': {
      const next = resolveBool(doc.settings.otrack);
      if (next === null) return { nextState: null, logs: [`Invalid input "${rawArg}" for OTRACK (use ON or OFF).`] };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, settings: { ...d.settings, otrack: next } }),
        logs: [`OTRACK: ${next ? 'ON' : 'OFF'}.`],
      };
    }
    case 'DYNMODE': {
      const next = resolveBool(doc.settings.dynInput);
      if (next === null) return { nextState: null, logs: [`Invalid input "${rawArg}" for DYNMODE (use ON or OFF).`] };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, settings: { ...d.settings, dynInput: next } }),
        logs: [`DYNMODE: ${next ? 'ON' : 'OFF'}.`],
      };
    }
    case 'LWT': {
      const next = resolveBool(doc.settings.showLineweights);
      if (next === null) return { nextState: null, logs: [`Invalid input "${rawArg}" for LWT (use ON or OFF).`] };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, settings: { ...d.settings, showLineweights: next } }),
        logs: [`LWT: ${next ? 'ON' : 'OFF'}.`],
      };
    }
    case 'CONSTRAINTINFER': {
      const next = resolveBool(Boolean(doc.settings.inferConstraints));
      if (next === null) return { nextState: null, logs: [`Invalid input "${rawArg}" for CONSTRAINTINFER (use ON or OFF).`] };
      return {
        nextState: null,
        docPatch: (d) => ({
          ...d,
          settings: {
            ...d.settings,
            inferConstraints: next,
            ...(next
              ? {
                  showConstraints: true,
                  autoDimConstraints: d.settings.autoDimConstraints ?? true,
                }
              : {}),
          },
        }),
        logs: [
          next ? paramMsg('inferOn') : paramMsg('inferOff'),
        ],
      };
    }
    default:
      return { nextState: null, logs: [`Unknown toggle command "${cmdName}".`] };
  }
}

/**
 * Start a command cleanly, returning either immediate execution or an ActiveCommandState.
 */
function mlineJustification(mode: string | undefined, doc: CadDocument): 'top' | 'zero' | 'bottom' {
  return mode === 'top' || mode === 'zero' || mode === 'bottom' ? mode : (doc.settings.mlineJustification || 'zero');
}

function mlineDrawOptions(pointCount: number): Array<{ label: string; keyword: string }> {
  return [
    ...(pointCount >= 3 ? [{ label: 'Close', keyword: 'C' }] : []),
    { label: 'Finish', keyword: 'DONE' },
    { label: 'Undo', keyword: 'U' },
  ];
}

/** Strip stale `nestCopy.sheetBox` when transforming nested parts without their sheet frame. */
function withoutStaleSheetBox<T extends CadEntity>(e: T, keepFrames?: ReadonlySet<string>): T {
  if (!e.nestCopy?.sheetBox) return e;
  if (keepFrames && typeof e.nestCopy.sheet === 'number' && keepFrames.has(`${e.nestCopy.run}:${e.nestCopy.sheet}`)) {
    return e;
  }
  const { sheetBox: _drop, ...restTag } = e.nestCopy;
  return { ...e, nestCopy: restTag };
}

function framedSheetsInDoc(d: CadDocument): Set<string> {
  const out = new Set<string>();
  for (const e of d.entities) {
    if (e.nestCopy?.role === 'sheet' && typeof e.nestCopy.run === 'string' && e.nestCopy.run && typeof e.nestCopy.sheet === 'number') {
      out.add(`${e.nestCopy.run}:${e.nestCopy.sheet}`);
    }
  }
  return out;
}

/**
 * ROTATE / SCALE of the selection (not the Copy variant): the moved objects' axis and size rules follow the edit
 * (`transformRules.ts`), so the re-solve after the commit does not pull the objects back. `logs` says what changed.
 */
function rotateSelection(d: CadDocument, ids: ReadonlySet<string>, center: Point2D, ang: number): { doc: CadDocument; logs: string[] } {
  const frames = framedSheetsInDoc(d);
  const rotated: CadDocument = { ...d, entities: d.entities.map((e) => (ids.has(e.id) ? withoutStaleSheetBox(rotateEntity(e, center, ang), frames) : e)) };
  const moved = rerouteConnectedWires(healSmartWallOpenings(rotated).doc, ids).doc;
  const adapted = adaptRulesToRotation(moved, ids);
  return { doc: adapted.doc, logs: adapted.removed > 0 ? [paramMsg('rotateRulesRemoved', { cmd: 'ROTATE', n: adapted.removed })] : [] };
}

function scaleSelection(d: CadDocument, ids: ReadonlySet<string>, center: Point2D, factor: number): { doc: CadDocument; logs: string[] } {
  const frames = framedSheetsInDoc(d);
  const scaled: CadDocument = { ...d, entities: d.entities.map((e) => (ids.has(e.id) ? withoutStaleSheetBox(scaleEntity(e, center, factor), frames) : e)) };
  const moved = rerouteConnectedWires(healSmartWallOpenings(scaled).doc, ids).doc;
  const adapted = adaptRulesToScale(moved, ids, factor);
  return {
    doc: adapted.doc,
    logs: adapted.rescaled > 0 ? [paramMsg('scaleRulesScaled', { cmd: 'SCALE', n: adapted.rescaled, k: Number(factor.toPrecision(6)) })] : [],
  };
}

/**
 * True when an unlocked, unselected associative dimension's entire definition belongs to `ids`, so mirroring
 * its text/frame/sector along with the geometry keeps angular sectors, radius rim angles, linear orientation
 * (e.g. across a 45° axis), and arc-length winding exact. Ordinate dimensions stay on their drawing origin.
 */
function shouldMirrorAssociatedDim(e: DimensionEntity, d: CadDocument, ids: ReadonlySet<string>): boolean {
  if (ids.has(e.id) || isEntityLocked(e, d)) return false;
  if (e.dimType === 'ordinate') return false;
  const inSet = (ref: DimensionEntity['assocRef1']) => Boolean(ref && ids.has(ref.entityId));
  switch (e.dimType) {
    case 'linear':
    case 'aligned':
      return inSet(e.assocRef1) && inSet(e.assocRef2);
    case 'angular':
      if (e.assocRef2?.pointRole === 'edge' && e.assocRef3?.pointRole === 'edge') {
        return inSet(e.assocRef2) && inSet(e.assocRef3);
      }
      return Boolean(e.p3) && inSet(e.assocRef1) && inSet(e.assocRef2) && inSet(e.assocRef3);
    case 'radius':
    case 'diameter':
    case 'jogged':
      return (
        inSet(e.assocRef1) &&
        (!e.assocRef2 || inSet(e.assocRef2)) &&
        (!e.holeCountRefs?.length || e.holeCountRefs.every((id) => ids.has(id)))
      );
    case 'arcLength':
      return Boolean(e.p3) && inSet(e.assocRef1) && inSet(e.assocRef2) && inSet(e.assocRef3);
    default:
      return false;
  }
}

/**
 * Filter before changing dimension frames, arc ends, axis/size rules or connected wires. The final Fix
 * guard cannot undo those side effects by restoring the source geometry alone. A pin allows a turn about
 * the pinned point. With mixed anchors keep the frame and let associative sync update the free end.
 */
function movableSelection(
  doc: CadDocument, selected: Set<string>, transform: (e: CadEntity) => CadEntity,
  partialEdit = false,
): { ids: Set<string>; logs: string[] } {
  const fixes = doc.constraints?.filter(c => c.kind === 'fix');
  if (!fixes?.length) return { ids: selected, logs: [] };
  const stationary = new Set<string>();
  const pinned = new Set<string>();
  for (const c of fixes) {
    for (const id of c.entityIds) (isWholeEntityFix(c) || !selected.has(id) ? stationary : pinned).add(id);
  }
  if (pinned.size) {
    for (const e of doc.entities) {
      if (pinned.has(e.id) && movesPinnedPoint(fixes, transform(e), undefined, { entity: e, constraints: fixes })) {
        stationary.add(e.id);
      }
    }
  }
  // A fixed edge holds its connected outline. Moving or stretching a free edge on its own
  // is a local edit: the solver can still adjust the figure around the unselected anchor.
  const seeds = [...stationary].filter(id => !partialEdit || selected.has(id));
  const held = extractConstraintComponent(doc, seeds).entityIds;
  for (const id of stationary) held.add(id);
  const ids = new Set(selected);
  for (const id of held) ids.delete(id);
  for (const e of doc.entities) {
    if (e.type !== 'dimension' || !ids.has(e.id)) continue;
    if ([e.assocRef1, e.assocRef2, e.assocRef3].some(ref => ref && held.has(ref.entityId))) ids.delete(e.id);
  }
  const n = selected.size - ids.size;
  return { ids, logs: n ? [paramMsg('fixedCount', { n })] : [] };
}

/** MIRROR with "erase source": transforms in place keeping entity IDs, groups, handles, and live links. */
function mirrorSelection(
  d: CadDocument,
  ids: ReadonlySet<string>,
  p1: Point2D,
  p2: Point2D,
): { doc: CadDocument; logs: string[] } {
  const mirroredArcIds = new Set<string>();
  for (const e of d.entities) {
    if (e.type === 'arc' && ids.has(e.id)) mirroredArcIds.add(e.id);
  }
  const mirroredFills: CadEntity[] = [];
  const entities: CadEntity[] = [];
  for (const e of d.entities) {
    if (ids.has(e.id)) {
      const m = mirrorEntity(e, p1, p2);
      const out = m.type === 'dimension' ? swapMirroredArcDimRefs(m, mirroredArcIds) : m;
      if (out.type === 'hatch' || out.type === 'gradient') {
        mirroredFills.push(out);
      } else {
        entities.push(out);
      }
      continue;
    }
    if (e.type === 'dimension') {
      if (shouldMirrorAssociatedDim(e, d, ids)) {
        entities.push(swapMirroredArcDimRefs(mirrorEntity(e, p1, p2), mirroredArcIds));
        continue;
      }
      if (mirroredArcIds.size > 0) {
        entities.push(swapMirroredArcDimRefs(e, mirroredArcIds));
        continue;
      }
    }
    entities.push(e);
  }
  let layouts = d.layouts;
  if (mirroredArcIds.size > 0) {
    let layoutsChanged = false;
    const nextLayouts = d.layouts.map((l) => {
      if (!l.paperEntities?.length) return l;
      let paperChanged = false;
      const paperEntities = l.paperEntities.map((pe) => {
        if (pe.type !== 'dimension') return pe;
        const swapped = swapMirroredArcDimRefs(pe, mirroredArcIds);
        if (swapped !== pe) paperChanged = true;
        return swapped;
      });
      if (!paperChanged) return l;
      layoutsChanged = true;
      return { ...l, paperEntities };
    });
    if (layoutsChanged) layouts = nextLayouts;
  }
  let nextDoc: CadDocument = { ...d, entities, layouts };
  for (const fill of mirroredFills) {
    nextDoc = { ...nextDoc, entities: insertFillInDrawOrder(nextDoc, fill) };
  }
  const moved = rerouteConnectedWires(healSmartWallOpenings(nextDoc).doc, ids).doc;
  const identity = new Map<string, string>();
  for (const id of ids) identity.set(id, id);
  const adapted = adaptRulesToMirror(moved, identity);
  return {
    doc: adapted.doc,
    logs: adapted.removed > 0 ? [paramMsg('mirrorRulesRemoved', { cmd: 'MIRROR', n: adapted.removed })] : [],
  };
}

/** ALIGN turns (and with Scale resizes) the objects in place: their axis and size rules follow as for ROTATE / SCALE. */
function alignSelection(
  d: CadDocument, byId: ReadonlyMap<string, CadEntity>, ids: ReadonlySet<string>, factor: number,
): { doc: CadDocument; logs: string[] } {
  const nextDoc: CadDocument = { ...d, entities: d.entities.map((e) => byId.get(e.id) ?? e) };
  const moved = rerouteConnectedWires(healSmartWallOpenings(nextDoc).doc, ids).doc;
  // Sizes first, so a scaled horizontal / vertical distance is then judged with its new value.
  const sized = adaptRulesToScale(moved, ids, factor);
  const turned = adaptRulesToRotation(sized.doc, ids);
  return {
    doc: turned.doc,
    logs: [
      ...(turned.removed > 0 ? [paramMsg('rotateRulesRemoved', { cmd: 'ALIGN', n: turned.removed })] : []),
      ...(sized.rescaled > 0 ? [paramMsg('scaleRulesScaled', { cmd: 'ALIGN', n: sized.rescaled, k: Number(factor.toPrecision(6)) })] : []),
    ],
  };
}

function copyResultLine(cmd: 'MIRROR' | 'COPY' | 'ROTATE', doc: CadDocument, copies: CadEntity[], normal: string): string {
  const count = countOverlappingCopies(doc, copies);
  return count === 0 ? normal : historyLineCount(count,
    '{cmd}: 1 copy lies exactly on top of an existing object. Press Ctrl+Z to undo.',
    '{cmd}: {count} copies lie exactly on top of existing objects. Press Ctrl+Z to undo.', { cmd });
}

function executeRotate(state: ActiveCommandState, doc: CadDocument, angle: number, degrees: string): CommandActionResult {
  const center = state.points[0];
  const ids = new Set(state.entityIds ?? []);
  const isCopy = state.pendingText === 'COPY';
  const move = isCopy ? { ids, logs: [] } : movableSelection(doc, ids, e => rotateEntity(e, center, angle));
  if (!move.ids.size && move.logs.length) return { nextState: null, logs: move.logs };
  const logs = rotateResultLogs(doc, move.ids, isCopy, degrees);
  const copy = isCopy
    ? prepareSelectionCopy(doc, doc.entities.filter((e) => ids.has(e.id)), { action: 'rotate', center, radians: angle })
    : null;
  if (copy) logs[0] = copyResultLine('ROTATE', doc, copy.copies, logs[0]);
  else logs.push(...rotateSelection(doc, move.ids, center, angle).logs);
  logs.push(...move.logs);
  return {
    nextState: null,
    docPatch: copy ? copy.apply : (d) => trackUnlinkedDimensionsInPatch(d, rotateSelection(d, move.ids, center, angle).doc, 'ROTATE'),
    pushUndo: true,
    selection: doc.settings.persistentSelection ? new Set(ids) : new Set(),
    logs,
  };
}

/**
 * ROTATE result lines. gns-rediger-01 (G4): a table cannot turn (it stays horizontal and only moves with the rotation),
 * so it is not counted as rotated, and one extra line says so.
 */
function rotateResultLogs(doc: CadDocument, ids: ReadonlySet<string>, isCopy: boolean, degrees: string): string[] {
  const turns = Math.abs(Number(degrees) % 360) > 1e-9;
  const tables = turns ? doc.entities.filter((e) => e.type === 'table' && ids.has(e.id)).length : 0;
  const rotated = ids.size - tables;
  const logs = rotated > 0 || tables === 0 ? [`ROTATE: ${isCopy ? 'Copied & rotated' : 'Rotated'} ${rotated} object(s) by ${degrees}°.`] : [];
  if (tables > 0) logs.push(`ROTATE: ${tables} table(s) moved but not turned — tables always stay horizontal.`);
  return logs;
}

export interface StartCommandOptions {
  /** True when started from a `.scr` script or AutoLISP so interactive UI preferences do not override script defaults. */
  fromScript?: boolean;
  /** F5 cycles only the three drawing planes during isocircle placement. */
  keepIsometric?: boolean;
  /** GROUP: the name typed after the command (`GROUP Sofa`), as written. */
  groupName?: string;
}

/** The word a new group is numbered with ("Group 3", "Gruppe 3"), in the app language (gruppe-navn-01). */
export function defaultGroupWord(): string {
  try {
    return trUi('Group', readAppLanguage(), 'groupname');
  } catch {
    return 'Group';
  }
}

/** The history line for a group name that cannot be used. Nothing is changed. */
export function groupNameProblemLine(problem: GroupNameProblem): string {
  switch (problem.kind) {
    case 'taken':
      return `GROUP: There is already a group named "${problem.name}". Nothing was changed. Type another name.`;
    case 'invalid':
      return `GROUP: A group name cannot start with * or contain these characters: ${problem.chars}. Nothing was changed.`;
    case 'long':
      return 'GROUP: A group name can have at most 255 characters. Nothing was changed.';
    default:
      return 'GROUP: Type a name for the group. Nothing was changed.';
  }
}

function constrainPickKind(state: ActiveCommandState | undefined): string | undefined {
  if (state?.name !== 'CONSTRAIN_PICK' || !state.pendingText) return undefined;
  try {
    const spec = JSON.parse(state.pendingText) as { kind?: unknown };
    return typeof spec.kind === 'string' ? spec.kind : undefined;
  } catch {
    return undefined;
  }
}

/** Ensures every undo-pushing command result carries a sanitized human-readable undoLabel (or undefined on unknown). */
function withDefaultUndoLabel(
  cmdName: string,
  res: CommandActionResult,
  state?: ActiveCommandState,
): CommandActionResult {
  if (!res.pushUndo || !res.docPatch) return res;
  const existing = sanitizeUndoLabel(res.undoLabel);
  if (existing) {
    return existing === res.undoLabel ? res : { ...res, undoLabel: existing };
  }
  const resolved = resolveCommandUndoLabel(res.outcome?.cmd ?? cmdName, {
    pendingText: state?.pendingText,
    constraintKind: constrainPickKind(state),
  });
  return resolved ? { ...res, undoLabel: resolved } : res;
}

export function startCommand(
  cmdName: string,
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
  opts?: StartCommandOptions,
): CommandActionResult {
  const name = cmdName.toUpperCase();
  // laast-lag-besked-01: an edit command never asks to select again what is already selected but locked. All locked:
  // say so with the layer(s). Some locked: run on the rest and give the count.
  const mutantKeepsLocked =
    typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M15_LOCKED_LAYER_DELETE');
  if (selectedIds.size > 0 && LOCK_CHECKED_COMMANDS.has(name) && !mutantKeepsLocked) {
    const split = splitLocked(doc, selectedIds);
    if (split.locked.length > 0) {
      if (split.editable.length === 0) return lockedRefusal(null, name, split);
      const res = withDefaultUndoLabel(name, startCommandInner(name, doc, new Set(split.editable.map((e) => e.id)), opts, split.locked.length));
      return { ...res, logs: [lockedSkippedLine(name, split.locked.length), ...(res.logs ?? [])] };
    }
  }
  return withDefaultUndoLabel(name, startCommandInner(cmdName, doc, selectedIds, opts));
}

function startCommandInner(
  cmdName: string,
  doc: CadDocument,
  selectedIds: ReadonlySet<string>,
  opts?: StartCommandOptions,
  lockedCount = 0,
): CommandActionResult {
  const name = cmdName.toUpperCase();
  if (name === 'SCALEBAR' || name === 'NORTHARROW') {
    if (name === 'SCALEBAR' && !siteScale(doc)) return { nextState: null, openDialog: 'palettes' };
    const { block, scale } = siteAnnotation(doc, name === 'SCALEBAR' ? 'SITE-BAR' : 'NORTH-ARROW');
    const def = availableSiteBlock(doc.blocks, block);
    return { nextState: { ...createPlaceBlockCommandState(def.name, scale, scale, 0, def), fromSymbolLibrary: true } };
  }
  const bxStart = tryStartBlockXrefCommand(name, doc, selectedIds);
  if (bxStart) return bxStart;
  const findBlocksStart = tryStartFindBlocksCommand(name, doc, selectedIds);
  if (findBlocksStart) return findBlocksStart;
  const layerMergeStart = tryStartLayerMergeCommand(name, doc, selectedIds);
  if (layerMergeStart) return layerMergeStart;
  const pointStyleStart = tryStartPointStyleCommand(name, doc);
  if (pointStyleStart) return pointStyleStart;
  if (selectedIds.size) {
    const xrefLayerPick = tryStartXrefLayerPick(name, doc, selectedIds);
    if (xrefLayerPick) return xrefLayerPick;
  }
  const layerPickStart = tryStartLayerPickCommand(name, doc, selectedIds);
  if (layerPickStart) return layerPickStart;
  const renameStart = tryStartRenameCommand(name, doc, selectedIds);
  if (renameStart) return renameStart;
  const sheetStart = tryStartSheetCommand(name, doc, selectedIds);
  if (sheetStart) return sheetStart;
  const powerStart = tryStartPowerEditCommand(name, doc, selectedIds, opts);
  if (powerStart) return powerStart;
  const sketchDimStart = tryStartSketchDim(name, doc, selectedIds);
  if (sketchDimStart) return sketchDimStart;
  const v3Start = tryStartV3Command(name, doc, selectedIds, opts?.keepIsometric);
  if (v3Start) return v3Start;
  if (name === BOLTHOLES_CMD) return startBoltHoles(doc, selectedIds);
  if (name === ARRAY_CLI_CMD) return startArrayPrompts(doc, selectedIds);
  const v4Start = tryStartV4Command(name, doc, selectedIds);
  if (v4Start) return v4Start;
  const v5Start = tryStartV5Command(name, doc, selectedIds);
  if (v5Start) return v5Start;
  const engraveStart = tryStartEngraveCommand(name, doc, selectedIds);
  if (engraveStart) return engraveStart;
  const selEntities = doc.entities.filter(
    (e) =>
      selectedIds.has(e.id) &&
      ((typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M15_LOCKED_LAYER_DELETE')) || !isEntityLocked(e, doc)),
  );

  switch (name) {
    case 'DIMEDIT':
      return dimEdit(selEntities.filter(e => canSkew(e, doc)).map(e => e.id));
    // ---- IMMEDIATE / DIALOG / VIEW COMMANDS ----
    case 'UNDO':
      return { nextState: null, undoRedo: 'undo' };
    case 'REDO':
      return { nextState: null, undoRedo: 'redo' };
    case 'ZE':
      return { nextState: null, zoomAction: 'extents', logs: ['Zoomed to Extents.'] };
    case 'ZOOM':
      return {
        nextState: {
          name: 'ZOOM',
          step: 0,
          prompt: 'ZOOM Specify first corner of window or [Extents/All/Window/Object/Previous]:',
          options: [
            { label: 'Extents', keyword: 'E' },
            { label: 'All', keyword: 'A' },
            { label: 'Window', keyword: 'W' },
            { label: 'Object', keyword: 'O' },
            { label: 'Previous', keyword: 'P' },
          ],
          points: [],
          // ZOOM O zooms straight to objects that were selected before ZOOM started (noun-first).
          ...(selectedIds.size > 0 ? { entityIds: [...selectedIds] } : {}),
        },
      };
    case 'ZA':
      return { nextState: null, zoomAction: 'all', logs: ['Zoomed to drawing extents.'] };
    case 'ZW':
      return {
        nextState: {
          name: 'ZOOM',
          step: 0,
          prompt: 'ZOOM WINDOW Specify first corner:',
          options: [],
          points: [],
        },
      };
    case 'REGEN':
      return { nextState: null, executed: true, logs: ['Regenerating model... done.'] };
    case 'PAN':
      return {
        nextState: {
          name: 'PAN',
          step: 0,
          prompt: 'PAN Drag canvas to pan viewport (Esc or Enter to exit)',
          options: [],
          points: [],
        },
      };
    case 'SELECT':
      return {
        nextState: {
          name: 'SELECT',
          step: -1,
          mode: 'SELECT',
          prompt: 'SELECT Click objects or enter [ALL/Last/Previous/Window/Crossing] (Enter when done):',
          options: [
            { label: 'All', keyword: 'ALL' },
            { label: 'Last', keyword: 'L' },
            { label: 'Previous', keyword: 'P' },
            { label: 'Window', keyword: 'W' },
            { label: 'Crossing', keyword: 'C' },
            { label: 'Done', keyword: 'DONE' },
          ],
          points: [],
          entityIds: [],
        },
      };
    case 'SELECTALL': {
      const ids = new Set(
        doc.entities
          .filter(
            (e) =>
              isEntityVisible(e, doc) &&
              ((typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M15_LOCKED_LAYER_DELETE')) || !isEntityLocked(e, doc)),
          )
          .map((e) => e.id),
      );
      return { nextState: null, selection: ids, logs: [historyLineCount(ids.size, 'Selected 1 object.', 'Selected {count} objects.')] };
    }
    case 'QSELECT':
      return { nextState: null, openDialog: 'qselect' };
    case 'LAYER':
      return { nextState: null, togglePanel: 'layers', logs: ['Layer Properties Manager opened.'] };
    case 'PROPERTIES':
      return { nextState: null, togglePanel: 'properties', logs: ['Properties Inspector opened.'] };
    case 'LINETYPE':
      return { nextState: null, togglePanel: 'linetype', executed: true };
    case 'UNITS': return { nextState: null, openDialog: 'units', dialogTab: 'drawingUnits' };
    case 'OPTIONS':
      return { nextState: null, openDialog: 'units' };
    case 'DEFAULTAPPS':
      return { nextState: null, openDialog: 'defaultApps' };
    case 'NEW':
      return { nextState: null, exportAction: 'new' };
    case 'PLOT':
      return { nextState: null, openDialog: 'plot' };
    case 'DWGOUT':
      return { nextState: null, exportAction: 'dwg' };
    case 'DXFOUT':
      return { nextState: null, exportAction: 'dxf' };
    case 'SVGOUT':
      return { nextState: null, exportAction: 'svg' };
    case 'SAVE':
      return { nextState: null, exportAction: 'save' };
    case 'SAVEAS':
      return { nextState: null, openDialog: 'saveAs' };
    case 'SAVEALL':
      return { nextState: null, exportAction: 'saveAll' };
    case 'EXPORTALLPDF':
      return { nextState: null, exportAction: 'batchExportPdf' };
    case 'BATCHEXPORT':
      return { nextState: null, exportAction: 'batchExportCad' };
    case 'SPLITPARTS':
      return { nextState: null, openDialog: 'splitParts' };
    case 'RENAMEDWG':
      return { nextState: null, openDialog: 'renameDrawing' };
    case 'DUPLICATETAB':
      return { nextState: null, exportAction: 'duplicateTab' };
    case 'CLOSE':
      return { nextState: null, exportAction: 'closeTab' };
    case 'CLOSEOTHERS':
      return { nextState: null, exportAction: 'closeOtherTabs' };
    case 'CLOSEALL':
      return { nextState: null, exportAction: 'closeAllTabs' };
    case 'IMAGEATTACH':
      return { nextState: null, exportAction: 'imageAttach' };
    case 'HELP':
      return { nextState: null, openDialog: 'help' };
    case 'TEXTSCR':
      return {
        nextState: null,
        textScreenAction: 'open',
        logs: ['TEXTSCR: Expanded Command History opened (press F2 or type GRAPHSCR to close).'],
      };
    case 'GRAPHSCR':
      return {
        nextState: null,
        textScreenAction: 'close',
        logs: ['GRAPHSCR: Returned to Graphics Screen (press F2 or type TEXTSCR to reopen).'],
      };
    case 'FEEDBACK':
      return { nextState: null, openDialog: 'feedback' };
    case 'BLOCK':
      return { nextState: null, openDialog: 'block' };
    case 'INSERT':
      return { nextState: null, openDialog: 'insert' };
    case 'BEDIT':
      return { nextState: null, openDialog: 'bedit' };
    case 'MTEXT':
      // Sheets already place through the paper-mm dialog and its canvas picker.
      if (opts?.fromScript || paperViewLayoutId(doc)) return { nextState: null, openDialog: 'mtext' };
      return {
        nextState: {
          name: 'MTEXT',
          step: 0,
          prompt: 'MTEXT Specify start point:',
          options: [],
          points: [],
        },
        focusCli: true,
      };
    case 'TABLE':
      return { nextState: null, openDialog: 'table' };
    case 'FIND':
      return { nextState: null, openDialog: 'find' };
    case 'VIEW':
      return { nextState: null, openDialog: 'views' };
    case 'CAL':
      return { nextState: null, openDialog: 'calc' };
    case 'OVERKILL': {
      const hasSel = selEntities.length > 0;
      const scopeIds = hasSel ? new Set(selEntities.map((e) => e.id)) : undefined;
      const res = overkillDocument(doc, OVERKILL_TOLERANCE, scopeIds);
      const changed = res.removedCount > 0 || res.mergedCount > 0;
      const scopeText = overkillScope(hasSel ? selEntities.length : null);
      // Hidden objects are not checked: count them separately so "checked" plus "skipped" adds up to the scope.
      const scopeCount = hasSel ? selEntities.length : doc.entities.length;
      const summary = overkillSummary(res.removedCount, res.mergedCount, scopeCount - res.hiddenSkipped, 'en', res.hiddenSkipped, res.zSkipped);
      return {
        nextState: null,
        executed: true,
        docPatch: changed ? () => res.doc : undefined,
        pushUndo: changed,
        undoLabel: changed ? `Overkill (${res.removedCount + res.mergedCount})` : undefined,
        outcome: {
          cmd: 'OVERKILL',
          summary,
          tone: changed ? 'success' : 'info',
          scope: hasSel ? 'selection' : 'drawing',
          zero: !changed,
          removedEntities: res.removedEntities,
          changedIds: res.mergedIds,
        },
        logs: [`OVERKILL (${scopeText}): ${summary}`, ...(res.partialIsoOverlap ? [isoLinkText('partialOutline')] : [])],
      };
    }
    case 'GROUP': {
      // gruppe-navn-01: one press groups as before; the name is optional (`GROUP Sofa`). Without one the group gets
      // the next number ("Group 3"). The selected objects already being one whole group: the typed name renames it.
      const typed = opts?.groupName?.trim() || undefined;
      const counts = groupMemberCounts(doc);
      const gids = new Set(selEntities.map((e) => e.groupId ?? ''));
      const whole = gids.size === 1 && !gids.has('') ? [...gids][0] : null;
      if (whole && counts.get(whole) === selEntities.length) {
        const current = groupName(doc, whole);
        if (!typed) {
          return {
            nextState: null,
            logs: [current
              ? `GROUP: The selected objects are already the group "${current}". To rename it, type GROUP and the new name, or use Properties.`
              : 'GROUP: The selected objects are already a group. To name it, type GROUP and the name, or use Properties.'],
          };
        }
        const problem = checkGroupName(doc, typed, whole);
        if (problem) return { nextState: null, logs: [groupNameProblemLine(problem)] };
        if (current === typed) return { nextState: null, logs: [`GROUP: The group is already named "${typed}".`] };
        return {
          nextState: null,
          docPatch: (d) => renameGroup(d, whole, typed),
          pushUndo: true,
          selection: new Set(selEntities.map((e) => e.id)),
          logs: [current ? `GROUP: Renamed the group "${current}" to "${typed}".` : `GROUP: Named the group "${typed}".`],
        };
      }
      if (typed) {
        const problem = checkGroupName(doc, typed);
        if (problem) return { nextState: null, logs: [groupNameProblemLine(problem)] };
      }
      if (selEntities.length < 2) {
        return {
          nextState: {
            name, step: -1, mode: 'SELECT', points: [],
            entityIds: selEntities.map(e => e.id),
            prompt: 'GROUP Select at least two objects, then press Enter:',
            options: [{ label: 'Done', keyword: 'DONE' }],
            ...(typed ? { pendingText: `group:${typed}` } : {}),
          },
          ...(typed ? { logs: [`GROUP: The new group will be named "${typed}".`] } : {}),
        };
      }
      const gid = createId('grp');
      const ids = new Set(selEntities.map((e) => e.id));
      const groupLabel = typed ?? nextNumberedGroupName(doc, defaultGroupWord());
      return {
        nextState: null,
        docPatch: (d) => ({
          ...d,
          entities: d.entities.map((e) => (ids.has(e.id) ? { ...e, groupId: gid } : e)),
          groups: { ...(d.groups ?? {}), [gid]: { name: groupLabel } },
        }),
        pushUndo: true,
        selection: ids,
        logs: [
          `GROUP: Grouped ${ids.size} objects as "${groupLabel}".`,
          ...(typed ? [] : ['GROUP: To give it a name, type it in Properties, or type GROUP and the name.']),
        ],
      };
    }
    case 'UNGROUP': {
      if (selEntities.length === 0) {
        return {
          nextState: {
            name, step: -1, mode: 'SELECT', points: [], entityIds: [],
            prompt: 'UNGROUP Select grouped objects, then press Enter:',
            options: [{ label: 'Done', keyword: 'DONE' }],
          },
        };
      }
      const gids = new Set(selEntities.map((e) => e.groupId).filter(Boolean));
      if (gids.size === 0) return { nextState: null, logs: ['UNGROUP: Selected objects are not in a group.'] };
      return {
        nextState: null,
        docPatch: (d) => ({
          ...d,
          entities: d.entities.map((e) => (e.groupId && gids.has(e.groupId) ? { ...e, groupId: undefined } : e)),
        }),
        pushUndo: true,
        logs: [`UNGROUP: Ungrouped ${gids.size} group(s).`],
      };
    }
    case 'ISOLATEOBJECTS': {
      if (selectedIds.size === 0) return createVerbFirstPickState('ISOLATEOBJECTS', 'objects to keep visible');
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: d.entities.map((e) => ({ ...e, visible: selectedIds.has(e.id) })) }),
        pushUndo: true,
        logs: [`ISOLATEOBJECTS: Isolated ${selectedIds.size} object(s). Run UNISOLATEOBJECTS to restore all.`],
      };
    }
    case 'HIDEOBJECTS': {
      if (selectedIds.size === 0) return createVerbFirstPickState('HIDEOBJECTS', 'objects to hide');
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: d.entities.map((e) => (selectedIds.has(e.id) ? { ...e, visible: false } : e)) }),
        pushUndo: true,
        selection: new Set(),
        logs: [`HIDEOBJECTS: Hid ${selectedIds.size} object(s). Run UNISOLATEOBJECTS to restore.`],
      };
    }
    case 'UNISOLATEOBJECTS':
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: d.entities.map((e) => ({ ...e, visible: true })) }),
        pushUndo: true,
        logs: ['UNISOLATEOBJECTS: All hidden objects restored.'],
      };
    case 'COPYCLIP':
      return { nextState: null, exportAction: 'copyClip' };
    case 'CUTCLIP':
      return { nextState: null, exportAction: 'cutClip' };
    case 'PASTECLIP':
      return { nextState: null, exportAction: 'pasteClip' };
    case 'PASTEORIG':
      return { nextState: null, exportAction: 'pasteOrig' };
    case 'LAYUNISO': {
      const { doc: nextDoc, restoredFromSnapshot, missingLayer } = unisolateLayersDoc(doc);
      return {
        nextState: null,
        docPatch: () => nextDoc,
        pushUndo: !doc.activeTraceId,
        logs: [missingLayer
          ? historyLine('LAYUNISO: Previous layer "{previous}" was deleted. Current layer: "{current}".', {
              previous: missingLayer, current: nextDoc.currentLayer,
            })
          : restoredFromSnapshot
            ? 'LAYUNISO: Restored layers to pre-isolation state (preserving new layers).'
            : 'LAYUNISO: All layers turned On.'],
      };
    }
    case 'UCS':
      return {
        nextState: {
          name: 'UCS',
          step: 0,
          prompt: 'UCS Specify new origin point or [World/Previous/Origin/Z/Angle]:',
          options: [
            { label: 'World (Reset)', keyword: 'W' },
            { label: 'Previous', keyword: 'P' },
            { label: 'Origin', keyword: 'O' },
            { label: 'Rotate about Z', keyword: 'Z' },
            { label: 'Angle', keyword: 'A' },
          ],
          points: [],
        },
      };
    case 'BOUNDARY':
      return {
        nextState: {
          name: 'BOUNDARY',
          step: 0,
          prompt: 'BOUNDARY Pick internal point inside any enclosed region of lines/arcs/polylines:',
          options: [],
          points: [],
        },
      };
    case 'MLINE': {
      const defMlW = doc.settings.mlineWidth > 0 ? doc.settings.mlineWidth : createDefaultSettings(doc.settings.units).mlineWidth;
      return {
        nextState: {
          name: 'MLINE',
          step: 0,
          numbers: [defMlW],
          mode: doc.settings.mlineJustification || 'zero',
          prompt: `MLINE (Width=${defMlW}, Justify=${doc.settings.mlineJustification || 'zero'}) Specify start point or [Width/Scale/Justify]:`,
          options: [
            { label: 'Width', keyword: 'W' },
            { label: 'Top', keyword: 'TOP' },
            { label: 'Zero', keyword: 'ZERO' },
            { label: 'Bottom', keyword: 'BOT' },
          ],
          points: [],
        },
      };
    }
    case 'WIPEOUT':
      return {
        nextState: {
          name: 'WIPEOUT',
          step: 0,
          prompt: 'WIPEOUT Specify first corner point of masking polygon (or [Frames]):',
          options: [{ label: `Frames: ${doc.settings.wipeoutFrame ? 'ON' : 'OFF'}`, keyword: 'F' }],
          points: [],
        },
      };
    case 'LENGTHEN': {
      const defDelta = defaultLengthenDelta(doc.settings.units);
      return {
        nextState: {
          name: 'LENGTHEN',
          step: 0,
          mode: 'delta',
          numbers: [defDelta],
          prompt: `LENGTHEN Mode=Delta (+${defDelta}). Click open line, arc, polyline, or spline near end or [Delta/Percent/Total]:`,
          options: lengthenOptions('delta'),
          points: [],
        },
      };
    }
    case 'CENTERMARK':
      return {
        nextState: {
          name: 'CENTERMARK',
          step: 0,
          prompt: 'CENTERMARK Select circle or arc to add center mark (Esc to finish):',
          options: [],
          points: [],
        },
      };
    case 'CENTERLINE':
      return {
        nextState: {
          name: 'CENTERLINE',
          step: 0,
          prompt: 'CENTERLINE Select first line:',
          options: [],
          points: [],
          entityIds: [],
        },
      };
    case 'DIMARC':
      return {
        nextState: {
          name: 'DIMARC',
          step: 0,
          prompt: 'DIMARC Select arc to dimension arc length:',
          options: [],
          points: [],
        },
      };
    case 'DIMORDINATE':
      return {
        nextState: {
          name: 'DIMORDINATE',
          step: 0,
          prompt: 'DIMORDINATE Specify feature location point:',
          options: [],
          points: [],
        },
      };
    case 'DIMCONTINUE':
    case 'DIMBASELINE': {
      const lastDim = [...doc.entities]
        .reverse()
        .find((e): e is DimensionEntity => e.type === 'dimension' && (e.dimType === 'linear' || e.dimType === 'aligned'));
      if (!lastDim) {
        return { nextState: null, logs: [`${name}: Create a Linear or Aligned dimension first.`] };
      }
      const anchor = name === 'DIMCONTINUE' ? lastDim.p2 : lastDim.p1;
      const anchorSnap = assocRefToPickedSnap(doc, name === 'DIMCONTINUE' ? lastDim.assocRef2 : lastDim.assocRef1, anchor);
      const midX = (lastDim.p1.x + lastDim.p2.x) * 0.5;
      const midY = (lastDim.p1.y + lastDim.p2.y) * 0.5;
      if (lastDim.dimType === 'aligned') {
        const dir = unitDir(lastDim.p1, lastDim.p2);
        const sideSign = (lastDim.textPos.x - midX) * -dir.y + (lastDim.textPos.y - midY) * dir.x < 0 ? -1 : 1;
        return {
          nextState: {
            name,
            step: 0,
            points: [anchor, lastDim.textPos, lastDim.p1, lastDim.p2],
            dimPointSnaps: [anchorSnap],
            mode: 'aligned:aligned',
            numbers: [1, sideSign],
            entityIds: [lastDim.id], // the base dimension: its style gives the spacing (DIMDLI × DIMSCALE)
            basePoint: anchor,
            prompt: `${name} Specify next extension line origin (Esc to finish):`,
            options: [],
          },
        };
      }
      const rot = effectiveLinearRotation(lastDim);
      const nx = -Math.sin(rot);
      const ny = Math.cos(rot);
      const sideSign = (lastDim.textPos.x - midX) * nx + (lastDim.textPos.y - midY) * ny < 0 ? -1 : 1;
      const modPi = rot % Math.PI;
      const effectiveDir: 'horizontal' | 'vertical' | 'rotated' =
        Math.abs(modPi) < 1e-4 || Math.abs(modPi - Math.PI) < 1e-4
          ? 'horizontal'
          : Math.abs(modPi - Math.PI * 0.5) < 1e-4
            ? 'vertical'
            : 'rotated';
      return {
        nextState: {
          name,
          step: 0,
          points: [anchor, lastDim.textPos, lastDim.p1, lastDim.p2],
          dimPointSnaps: [anchorSnap],
          mode: `linear:${effectiveDir}`,
          numbers: [1, sideSign, rot], // [stacking index, outward sign, rotation radians]
          entityIds: [lastDim.id], // the base dimension: its style gives the spacing (DIMDLI × DIMSCALE)
          basePoint: anchor,
          prompt: `${name} Specify next extension line origin (Esc to finish):`,
          options: [],
        },
      };
    }
    case 'ARRAY':
      if (selEntities.length === 0) {
        return {
          nextState: {
            name: 'ARRAY',
            step: -1,
            mode: 'SELECT',
            prompt: 'ARRAY Select objects (click to pick, Enter when done):',
            options: [{ label: 'Done', keyword: 'DONE' }],
            points: [],
            entityIds: [],
          },
        };
      }
      return { nextState: null, openDialog: 'array' };

    case 'PURGE': {
      const res = purgeDocument(doc);
      const total = res.removedLayers.length + res.removedBlocks.length;
      const details = [
        ...res.removedLayers.map((l) => `Layer: ${l}`),
        ...res.removedBlocks.map((b) => `Block: ${b}`),
      ];
      return {
        nextState: null,
        docPatch: total > 0 ? () => res.doc : undefined,
        pushUndo: total > 0,
        undoLabel: total > 0 ? `Purge (${total} unused)` : undefined,
        outcome: {
          cmd: 'PURGE',
          summary:
            total > 0
              ? purgeRemovedText(res.removedLayers.length, res.removedBlocks.length)
              : 'No unused layers or blocks found.',
          tone: total > 0 ? 'success' : 'info',
          zero: total === 0,
          details,
        },
        logs: [
          `PURGE: ${purgeRemovedText(res.removedLayers.length, res.removedBlocks.length)}`,
        ],
      };
    }

    case 'ERASE': {
      if (selEntities.length > 0) {
        const rm = new Set(selEntities.map((e) => e.id));
        const erased = selEntities.map((e) => cloneEntity(e));
        const erasedCons = (doc.constraints ?? []).filter((c) => c.entityIds.some((id) => rm.has(id)));
        return {
          nextState: null,
          docPatch: (d) => {
            const cleaned = healSmartWallOpenings(
              pruneOrphanedConstraints({ ...d, entities: d.entities.filter((e) => !rm.has(e.id)) }),
            ).doc;
            return rerouteConnectedWires(cleaned).doc;
          },
          pushUndo: true,
          selection: new Set(),
          erasedEntities: erased,
          erasedConstraints: erasedCons,
          logs: [
            `ERASE: Deleted ${rm.size} ${rm.size === 1 ? 'object' : 'objects'}. (Type OOPS to restore.)`,
            ...rulesRemovedLogs('ERASE', countRulesUsing(doc, rm)),
          ],
        };
      }
      return {
        nextState: {
          name: 'ERASE',
          step: -1,
          mode: 'SELECT',
          prompt: ERASE_PICK_PROMPT,
          options: [
            { label: 'Erase', keyword: 'DONE' },
            { label: 'All', keyword: 'ALL' },
          ],
          points: [],
          entityIds: [],
        },
      };
    }

    case 'EXPLODE': {
      if (selEntities.length === 0) {
        return {
          nextState: {
            name: 'EXPLODE',
            step: 0,
            prompt: 'EXPLODE Click a polyline, block, dimension, or hatch to explode (or type ALL):',
            options: [{ label: 'All', keyword: 'ALL' }],
            points: [],
          },
        };
      }
      const replacements = new Map<string, CadEntity[]>();
      const nested = { kept: 0, skewed: 0, clipped: 0 };
      for (const e of selEntities) {
        const res = explodeOneLevel(e, doc, nested);
        if (res?.length) replacements.set(e.id, res);
      }
      if (!replacements.size) return explodeRefusal(null, selEntities, lockedCount);
      const result = prepareExplosion(doc, replacements);
      if (typeof result === 'string') return editRefusal('EXPLODE', result);
      const { added, next, width } = result;
      return {
        nextState: null,
        docPatch: () => next,
        outcome: width ? { cmd: 'EXPLODE', summary: editConflict.width, tone: 'warn', persistent: true } : undefined,
        pushUndo: true,
        selection: new Set(added.filter((e) => isEntityVisible(e, doc)).map((e) => e.id)),
        logs: [`EXPLODE: Exploded ${replacements.size} object(s) into ${added.length} entities.`, ...(width ? [editConflict.width] : []), ...nestedBlockNotes(nested),
          ...(selEntities.some((e) => e.type === 'arctext') ? [ARC_TEXT_EXPLODE_LINE] : [])],
      };
    }

    case 'JOIN': {
      const unit = doc.settings.units || 'mm';
      const nonJoinableNote = (count: number, allCircles: boolean): string | null => {
        if (count <= 0) return null;
        if (allCircles) return count === 1 ? '1 circle cannot be joined' : `${count} circles cannot be joined`;
        return count === 1 ? '1 object cannot be joined' : `${count} objects cannot be joined`;
      };
      const describeMerged = (
        consumedCount: number,
        joinedList: readonly CadEntity[],
      ): string => {
        const allLines = joinedList.every((e) => e.type === 'line');
        const allArcs = joinedList.every((e) => e.type === 'arc');
        const allPolylines = joinedList.every((e) => e.type === 'polyline');
        if (allLines) {
          return `Merged ${consumedCount} objects into ${joinedList.length} ${joinedList.length === 1 ? 'line' : 'lines'}`;
        }
        if (allArcs) {
          return `Merged ${consumedCount} objects into ${joinedList.length} ${joinedList.length === 1 ? 'arc' : 'arcs'}`;
        }
        if (allPolylines) {
          const closedCount = joinedList.filter((e) => e.type === 'polyline' && e.closed).length;
          const openCount = joinedList.length - closedCount;
          if (openCount === 0) {
            return `Merged ${consumedCount} objects into ${joinedList.length} ${joinedList.length === 1 ? 'closed polyline' : 'closed polylines'}`;
          }
          if (closedCount === 0) {
            return `Merged ${consumedCount} objects into ${joinedList.length} ${joinedList.length === 1 ? 'open polyline' : 'open polylines'}`;
          }
          return `Merged ${consumedCount} objects into ${joinedList.length} polylines (${closedCount} closed, ${openCount} open)`;
        }
        return `Merged ${consumedCount} objects into ${joinedList.length} ${joinedList.length === 1 ? 'object' : 'objects'}`;
      };

      // Only treat an open polyline's end-to-end opening as a gap when it is small enough to close in 1 click.
      // Larger intentional openings (e.g. a 100x40x100 U-shape or wide arc) are open contours awaiting more picks.
      const closableSelfGap = (ents: readonly CadEntity[]) => {
        const g = measureSelfCloseGap(ents);
        if (!g) return null;
        const suggestedTol = suggestJoinGapTolerance(g.minGap, unit);
        return suggestedTol != null ? { ...g, suggestedTol } : null;
      };

      // Single nearly-closed open polyline selected directly: report its gap and offer 1-click closing (or picking more).
      if (selEntities.length === 1) {
        const selfGap = closableSelfGap(selEntities);
        if (selfGap) {
          const gapStr = formatJoinGapValue(selfGap.minGap, unit);
          const summary = `Open contour has a ${gapStr} ${unit} gap.`;
          return {
            nextState: null,
            outcome: {
              cmd: 'JOIN',
              summary,
              tone: 'info',
              scope: 'selection',
              zero: true,
              persistent: true,
              gapPoints: selfGap.points,
              joinGapRepair: {
                kind: 'closePolyline',
                entityIds: [selfGap.entityId],
                polylineId: selfGap.entityId,
                measuredGap: selfGap.minGap,
                suggestedTol: selfGap.suggestedTol,
                unit,
              },
            },
            logs: [`JOIN: ${summary}`],
          };
        }
      }

      if (selEntities.length < 2) {
        return {
          nextState: {
            name: 'JOIN',
            step: -1,
            mode: 'SELECT',
            prompt: 'JOIN Select at least 2 connected lines, arcs, or open polylines (Enter when done):',
            options: [{ label: 'Done', keyword: 'DONE' }],
            points: [],
            entityIds: selEntities.map((e) => e.id),
          },
        };
      }

      const joinable = selEntities.filter(isJoinableEntity);
      const nonJoinable = selEntities.filter((e) => !isJoinableEntity(e));
      const nonJoinableAllCircles = nonJoinable.length > 0 && nonJoinable.every((e) => e.type === 'circle');
      const nonJoinNote = nonJoinableNote(nonJoinable.length, nonJoinableAllCircles);

      // Nothing in the selection can be joined (e.g. only circles, closed contours, or text): never say "gap".
      if (joinable.length === 0) {
        const summary = nonJoinableAllCircles
          ? 'Circles cannot be joined — select open lines, arcs, or open polylines.'
          : 'Selected objects cannot be joined — select open lines, arcs, or open polylines.';
        return {
          nextState: null,
          outcome: {
            cmd: 'JOIN',
            summary,
            tone: 'info',
            scope: 'selection',
            zero: true,
            persistent: true,
            joinGapRepair: {
              kind: 'pickMore',
              entityIds: [],
              nonJoinableCount: nonJoinable.length,
              nonJoinableAllCircles,
              measuredGap: 0,
              suggestedTol: null,
              unit,
            },
          },
          logs: [`JOIN: ${summary}`],
        };
      }

      // Only 1 joinable entity alongside non-joinable ones: offer 1-click close only if its self-gap is closable;
      // otherwise keep that 1 joinable entity selected in JOIN SELECT so the user can pick more without starting over.
      if (joinable.length === 1) {
        const selfGap = closableSelfGap(joinable);
        if (selfGap) {
          const gapStr = formatJoinGapValue(selfGap.minGap, unit);
          const summary = nonJoinNote
            ? `Open contour has a ${gapStr} ${unit} gap (${nonJoinNote}).`
            : `Open contour has a ${gapStr} ${unit} gap.`;
          return {
            nextState: null,
            outcome: {
              cmd: 'JOIN',
              summary,
              tone: 'info',
              scope: 'selection',
              zero: true,
              persistent: true,
              gapPoints: selfGap.points,
              joinGapRepair: {
                kind: 'closePolyline',
                entityIds: [selfGap.entityId],
                polylineId: selfGap.entityId,
                nonJoinableCount: nonJoinable.length,
                nonJoinableAllCircles,
                measuredGap: selfGap.minGap,
                suggestedTol: selfGap.suggestedTol,
                unit,
              },
            },
            logs: [`JOIN: ${summary}`],
          };
        }
        const summary = nonJoinNote
          ? `Only 1 open object selected (${nonJoinNote}) — select at least 2 open objects.`
          : 'Only 1 open object selected — select at least 2 open objects.';
        return {
          nextState: {
            name: 'JOIN',
            step: -1,
            mode: 'SELECT',
            prompt: 'JOIN Select at least 2 connected lines, arcs, or open polylines (Enter when done):',
            options: [{ label: 'Done', keyword: 'DONE' }],
            points: [],
            entityIds: [joinable[0].id],
          },
          selection: new Set([joinable[0].id]),
          logs: [`JOIN: ${summary}`],
        };
      }

      const paths = new Map();
      const { joined, consumedIds, consumedIdsByChain } = joinEntitiesForCommand(joinable, 1e-3, paths, referencedEdges(doc));
      if (joined.length === 0) {
        const nearestGap = measureNearestOpenGap(joinable);
        if (nearestGap) {
          const suggestedTol = suggestJoinGapTolerance(nearestGap.minGap, unit);
          const gapStr = formatJoinGapValue(nearestGap.minGap, unit);
          const detailParts = [`nearest gap: ${gapStr} ${unit}`];
          if (nonJoinNote) detailParts.push(nonJoinNote);
          const summary = `No touching endpoints found (${detailParts.join('; ')}).`;
          return {
            nextState: null,
            outcome: {
              cmd: 'JOIN',
              summary,
              tone: 'info',
              scope: 'selection',
              zero: true,
              persistent: true,
              gapPoints: nearestGap.points,
              joinGapRepair: {
                kind: 'join',
                entityIds: joinable.map((e) => e.id),
                nonJoinableCount: nonJoinable.length,
                nonJoinableAllCircles,
                measuredGap: nearestGap.minGap,
                suggestedTol,
                unit,
              },
            },
            logs: [`JOIN: ${summary}`],
          };
        }
        const selfGap = closableSelfGap(joinable);
        if (selfGap) {
          const gapStr = formatJoinGapValue(selfGap.minGap, unit);
          const summary = nonJoinNote
            ? `Open contour has a ${gapStr} ${unit} gap (${nonJoinNote}).`
            : `Open contour has a ${gapStr} ${unit} gap.`;
          return {
            nextState: null,
            outcome: {
              cmd: 'JOIN',
              summary,
              tone: 'info',
              scope: 'selection',
              zero: true,
              persistent: true,
              gapPoints: selfGap.points,
              joinGapRepair: {
                kind: 'closePolyline',
                entityIds: [selfGap.entityId],
                polylineId: selfGap.entityId,
                nonJoinableCount: nonJoinable.length,
                nonJoinableAllCircles,
                measuredGap: selfGap.minGap,
                suggestedTol: selfGap.suggestedTol,
                unit,
              },
            },
            logs: [`JOIN: ${summary}`],
          };
        }
        const summary = nonJoinNote
          ? `No touching endpoints found among selected objects (${nonJoinNote}).`
          : 'No touching endpoints found among selected objects.';
        return {
          nextState: null,
          outcome: {
            cmd: 'JOIN',
            summary,
            tone: 'info',
            scope: 'selection',
            zero: true,
          },
          logs: [`JOIN: ${summary}`],
        };
      }

      // Only open joinable entities that were not consumed count as unjoined; circles/closed objects are reported separately.
      const unjoinedJoinable = joinable.filter((e) => !consumedIds.has(e.id));
      const remainingPool = [...joined, ...unjoinedJoinable];
      const interGap = unjoinedJoinable.length > 0 ? measureNearestOpenGap(remainingPool) : null;
      const selfGap = closableSelfGap(joined);

      const useSelfGap = Boolean(selfGap && (!interGap || selfGap.minGap < interGap.minGap));
      const detailParts: string[] = [];
      let gapPoints: Point2D[] | undefined;
      let joinGapRepair: JoinGapRepairOffer | undefined;

      if (useSelfGap && selfGap) {
        const gapStr = formatJoinGapValue(selfGap.minGap, unit);
        detailParts.push(`${gapStr} ${unit} gap prevents closing`);
        if (unjoinedJoinable.length > 0) {
          detailParts.push(`${unjoinedJoinable.length} not joined`);
        }
        gapPoints = selfGap.points;
        joinGapRepair = {
          kind: 'closePolyline',
          entityIds: [selfGap.entityId],
          polylineId: selfGap.entityId,
          nonJoinableCount: nonJoinable.length,
          nonJoinableAllCircles,
          measuredGap: selfGap.minGap,
          suggestedTol: selfGap.suggestedTol,
          unit,
        };
      } else if (interGap) {
        const gapStr = formatJoinGapValue(interGap.minGap, unit);
        const suggestedTol = suggestJoinGapTolerance(interGap.minGap, unit);
        detailParts.push(`${unjoinedJoinable.length} not joined (${gapStr} ${unit} gap)`);
        gapPoints = interGap.points;
        joinGapRepair = {
          kind: 'join',
          entityIds: remainingPool.map((e) => e.id),
          nonJoinableCount: nonJoinable.length,
          nonJoinableAllCircles,
          measuredGap: interGap.minGap,
          suggestedTol,
          unit,
        };
      } else if (unjoinedJoinable.length > 0) {
        detailParts.push(`${unjoinedJoinable.length} not joined`);
      }

      if (nonJoinNote) detailParts.push(nonJoinNote);

      const baseText = describeMerged(consumedIds.size, joined);
      const summary = detailParts.length > 0 ? `${baseText} (${detailParts.join('; ')}).` : `${baseText}.`;
      const next = transferJoinedEdges(doc, {
        ...doc, entities: [...doc.entities.filter(e => !consumedIds.has(e.id)), ...joined],
      }, joined, paths, consumedIdsByChain);
      if (typeof next === 'string') return editRefusal('JOIN', next);
      return {
        nextState: null,
        docPatch: () => next,
        pushUndo: true,
        undoLabel: `Join (${consumedIds.size} → ${joined.length})`,
        outcome: {
          cmd: 'JOIN',
          summary,
          tone: 'success',
          scope: 'selection',
          persistent: Boolean(joinGapRepair && joinGapRepair.suggestedTol !== null),
          changedIds: joined.map((e) => e.id),
          gapPoints,
          joinGapRepair,
        },
        selection: new Set(joined.map((e) => e.id)),
        logs: [`JOIN: ${summary}`],
      };
    }

    case 'PEDIT': {
      const pl = selEntities.find((e) => e.type === 'polyline');
      if (!pl || pl.type !== 'polyline') {
        return { nextState: { name: 'PEDIT', step: -1, mode: 'PICKOBJ', prompt: paramMsg('peditPick'), points: [], options: [] } };
      }
      return {
        nextState: {
          name: 'PEDIT',
          step: 0,
          prompt: `PEDIT Enter option [${pl.closed ? 'Open' : 'Close'}/Join/Width/Fit/Spline/Decurve/Reverse]:`,
          options: [
            { label: pl.closed ? 'Open' : 'Close', keyword: pl.closed ? 'O' : 'C' },
            { label: 'Join', keyword: 'J' },
            { label: 'Width', keyword: 'W' },
            { label: 'Fit', keyword: 'F' },
            { label: 'Spline', keyword: 'S' },
            { label: 'Decurve', keyword: 'D' },
            { label: 'Reverse', keyword: 'R' },
          ],
          points: [],
          entityIds: [pl.id],
        },
      };
    }

    case 'DRAWORDER': {
      // Verb-first: with nothing selected the Ribbon button and the typed command let you select first. A script keeps
      // its old answer, so a script without a selection does the same as before.
      if (selEntities.length === 0) {
        if (opts?.fromScript) return { nextState: null, logs: ['DRAWORDER: Select objects first.'] };
        return { nextState: drawOrderSelectState() };
      }
      return { nextState: drawOrderOptionState(selEntities.map((e) => e.id)) };
    }

    case 'LIST': {
      if (selectedIds.size === 0) {
        return {
          nextState: {
            name, step: -1, mode: 'SELECT', points: [], entityIds: [],
            prompt: LIST_PICK_PROMPT,
            options: [{ label: 'Done', labelDa: 'Færdig', keyword: 'DONE' }],
          },
        };
      }
      const lines = [LIST_REPORT_HEADER];
      for (const e of spaceEntities(doc)) {
        if (selectedIds.has(e.id)) lines.push(...formatEntityListReport(e, doc));
      }
      return { nextState: null, executed: true, logs: lines };
    }

    // ---- DRAW COMMANDS ----
    case 'LINE':
      return {
        nextState: {
          name: 'LINE',
          step: 0,
          prompt: 'LINE Specify first point:',
          options: [],
          points: [],
        },
      };

    case 'PLINE':
      return {
        nextState: {
          name: 'PLINE',
          step: 0,
          mode: 'line',
          prompt: 'PLINE Specify start point:',
          options: [],
          points: [],
          polyVerts: [],
        },
      };

    case 'CIRCLE':
      return {
        nextState: {
          name: 'CIRCLE',
          step: 0,
          mode: 'CR',
          prompt: 'CIRCLE Specify center point or [3P/2P/TTR]:',
          options: [
            { label: '3P', keyword: '3P' },
            { label: '2P', keyword: '2P' },
            { label: 'Tan-Tan-Rad', keyword: 'TTR' },
          ],
          points: [],
          entityIds: [],
          clickPoints: [],
        },
      };

    case 'ARC':
      return {
        nextState: {
          name: 'ARC',
          step: 0,
          mode: '3P',
          prompt: 'ARC Specify start point or [Center/SER/SEA/SED/SCE/SCA/SCL/CSA/CSL/Continue]:',
          options: [
            { label: 'Center', keyword: 'C' },
            { label: 'SER', keyword: 'SER' },
            { label: 'SEA', keyword: 'SEA' },
            { label: 'SED', keyword: 'SED' },
            { label: 'SCA', keyword: 'SCA' },
            { label: 'SCL', keyword: 'SCL' },
            { label: 'Continue', keyword: 'CONT' },
          ],
          points: [],
        },
      };

    case 'RECTANG':
      return {
        nextState: {
          name: 'RECTANG',
          step: 0,
          numbers: [0, 0, 0], // [chamfer, fillet, rotDeg]
          prompt: 'RECTANG Specify first corner point or [Chamfer/Fillet/Rotation]:',
          options: [
            { label: 'Chamfer', keyword: 'C' },
            { label: 'Fillet', keyword: 'F' },
            { label: 'Rotation', keyword: 'R' },
          ],
          points: [],
        },
      };

    case 'POLYGON':
      return {
        nextState: {
          name: 'POLYGON',
          step: 0,
          mode: 'I',
          numbers: [doc.settings.polygonSides || 6],
          prompt: `POLYGON Enter number of sides <${doc.settings.polygonSides || 6}>, [Edge], or click center:`,
          promptDa: `POLYGON Angiv antal sider <${doc.settings.polygonSides || 6}>, vælg kant [E] eller klik på centrum:`,
          options: [
            { label: 'Edge', labelDa: 'Kant', keyword: 'E' },
            { label: '3', keyword: '3' },
            { label: '5', keyword: '5' },
            { label: '6', keyword: '6' },
            { label: '8', keyword: '8' },
          ],
          points: [],
        },
      };

    case 'ELLIPSE':
      return { nextState: ellipseFirstStep({ name: 'ELLIPSE', step: 0, prompt: '', options: [], points: [] }, false, false, doc.settings.isometricSnap) };

    case 'SPLINE':
      return {
        nextState: {
          name: 'SPLINE',
          step: 0,
          prompt: 'SPLINE Specify first fit point or [CV method]:',
          options: [{ label: 'Control Vertices (CV)', keyword: 'CV' }],
          points: [],
        },
      };

    case 'XLINE':
      return {
        nextState: {
          name: 'XLINE',
          step: 0,
          mode: '2P',
          prompt: 'XLINE Specify point or [Hor/Ver/Ang]:',
          options: [
            { label: 'Hor', keyword: 'H' },
            { label: 'Ver', keyword: 'V' },
            { label: 'Ang', keyword: 'A' },
          ],
          points: [],
        },
      };

    case 'RAY':
      return {
        nextState: {
          name: 'RAY',
          step: 0,
          prompt: 'RAY Specify start point:',
          options: [],
          points: [],
        },
      };

    case 'POINT':
      return {
        nextState: {
          name: 'POINT',
          step: 0,
          prompt: 'POINT Specify point location (Esc to finish):',
          options: [],
          points: [],
        },
      };

    case 'DONUT':
      return {
        nextState: {
          name: 'DONUT',
          step: 0,
          mode: 'IN',
          numbers: [doc.settings.donutInner, doc.settings.donutOuter],
          prompt: `DONUT Specify inside diameter <${doc.settings.donutInner}>:`,
          options: [],
          points: [],
        },
      };

    case 'HATCH': {
      // Trace closed boundaries formed by selected loose curves (2+ arcs, slots, lines, spline/ellipse arcs)
      // reusing the same planar tracer as click-inside HATCH (hatch-halvbuer-01).
      const gapTol = doc.settings.hatchGapTolerance ?? 0;
      const openCurves = selEntities.filter((e) => OPEN_CURVE_TYPES.has(e.type) && !extractClosedLoop(e));
      const loose = openCurves.length >= 2
        ? extractLooseClosedLoops(openCurves, doc, gapTol)
        : { loops: [] as Point2D[][], usedEntityIds: new Set<string>() };
      // Picked lines and curves that enclose nothing are not filled: say so with their count (hatch-to-buer-01).
      const openPicked = openCurves.filter((e) => !loose.usedEntityIds.has(e.id)).length;
      const openNote = openPicked > 0
        ? [historyLineCount(openPicked, 'HATCH: 1 picked object is not a closed boundary and was not filled.',
          'HATCH: {count} picked objects are not closed boundaries and were not filled.')]
        : [];
      const regionLoops = selEntities.flatMap((e) => e.type === 'region' ? e.loops.filter((loop) => loop.length >= 3) : []);
      let selLoops: Point2D[][] = [];
      let assocIds: (string | null)[] = [];
      let assocLoopGroups: (string[] | null)[] = [];
      if (regionLoops.length > 0) {
        // Resolve holes, retained boundaries and differences in circular sampling as for other fills.
        const loops = normalizeFillLoops(groupSelectedFillAreas(selEntities).flat());
        const plain = { ...doc, entities: selEntities.filter((e) => e.type !== 'region') };
        const sources = matchLoopsToSources(plain, loops);
        // Keep REGION boundaries as snapshots, including when a retained copy was also selected.
        assocIds = loops.map((loop, i) => {
          const source = sources[i];
          return source !== null && !regionLoops.some((boundary) => sameLoop(boundary, loop)) ? source : null;
        });
        assocLoopGroups = loops.map((loop, i) =>
          assocIds[i] === null && !regionLoops.some((boundary) => sameLoop(boundary, loop))
            ? (getTracedLoopSourceIds(loop) ?? null)
            : null,
        );
        selLoops = loops.map((loop) => loop.map((point) => ({ ...point })));
      } else {
        const singleByLoop = new Map<Point2D[], string>();
        const groupByLoop = new Map<Point2D[], string[]>();
        const rawLoops: Point2D[][] = [];
        for (const e of selEntities) {
          const loop = extractClosedLoop(e);
          if (loop) {
            rawLoops.push(loop);
            singleByLoop.set(loop, e.id);
          }
        }
        for (const loop of loose.loops) {
          rawLoops.push(loop);
          const group = getTracedLoopSourceIds(loop);
          if (group) groupByLoop.set(loop, group);
        }
        if (loose.loops.length > 0 && rawLoops.length > 1) {
          const normalized = normalizeFillLoops(rawLoops);
          // Keep outer loop first so area, exports, and associative tracking stay aligned.
          const ordered = [...normalized].sort((a, b) => Math.abs(polygonArea(b)) - Math.abs(polygonArea(a)));
          selLoops = ordered;
          assocIds = ordered.map((l) => singleByLoop.get(l) ?? null);
          assocLoopGroups = ordered.map((l) => (singleByLoop.has(l) ? null : (groupByLoop.get(l) ?? null)));
        } else {
          selLoops = rawLoops;
          assocIds = rawLoops.map((l) => singleByLoop.get(l) ?? null);
          assocLoopGroups = rawLoops.map((l) => (singleByLoop.has(l) ? null : (groupByLoop.get(l) ?? null)));
        }
      }
      if (selLoops.length > 0) {
        const hasAnySingleAssoc = assocIds.some((id) => id !== null);
        const hasAnyGroupAssoc = assocLoopGroups.some((g) => g !== null && g.length > 0);
        const hasAnyAssoc = hasAnySingleAssoc || hasAnyGroupAssoc;
        const byId = new Map(selEntities.map((e) => [e.id, e] as const));
        // Exact area per loop (area-polylinjebuer-01): from its source curve, or carried over from a selected region.
        const exactLoops = exactFillLoopTags(
          { ...doc, entities: selEntities.filter((e) => e.type !== 'region') },
          selLoops,
          assocIds.map((id) => (id ? byId.get(id) ?? null : null)),
          fillExactTags(selEntities),
        );
        const hEntity: CadEntity = {
          ...makeBaseProps(doc),
          type: 'hatch',
          loops: selLoops,
          pattern: doc.settings.hatchPattern,
          ...placedHatch(doc.settings.hatchPattern, selLoops, doc.settings.units, doc.settings.hatchScale,
            doc.settings.hatchAngle + ucsRotationDeg(doc.ucs)),
          ...(hasAnySingleAssoc ? { associativeIds: assocIds } : {}),
          ...(hasAnyGroupAssoc ? { associativeLoopGroups: assocLoopGroups } : {}),
          ...(exactLoops ? { exactLoops } : {}),
        };
        const density = analyzeHatchDensity(selLoops, hEntity.pattern, hEntity.angle, hEntity.scale);
        const denseLog = density.isThinned
          ? historyLine(
              'HATCH: Scale {scale} is too dense for this area — shown thinned. Scale {suggested} fits this area.',
              { scale: formatHatchScale(hEntity.scale), suggested: formatHatchScale(density.suggestedScale) },
            )
          : null;
        return {
          nextState: null,
          docPatch: (d) => ({ ...d, entities: insertFillInDrawOrder(d, hEntity, assocIds) }),
          ...(denseLog || isMaterial(hEntity.pattern)
            ? { outcome: {
                cmd: 'HATCH', changedIds: [hEntity.id],
                summary: denseLog ? denseLog.replace(/^HATCH:\s*/, '') : hEntity.pattern,
                tone: denseLog ? 'info' as const : 'success' as const,
              } }
            : { hatchPatternTarget: { id: hEntity.id, pattern: hEntity.pattern } }),
          pushUndo: true,
          logs: [historyLineCount(selLoops.length, 'HATCH: Filled 1 selected boundary loop with {pattern}{assoc}.',
            'HATCH: Filled {count} selected boundary loops with {pattern}{assoc}.',
            { pattern: doc.settings.hatchPattern, assoc: hasAnyAssoc ? historyPart(' (associative)') : '' }), ...openNote,
            ...(denseLog ? [denseLog] : []),
            ...(materialLimited(hEntity) ? [historyLine('Too many hatch lines. The pattern was enlarged to cover the area.', {})] : [])],
        };
      }
      return {
        ...(openNote.length ? { logs: openNote } : {}),
        nextState: {
          name: 'HATCH',
          step: 0,
          prompt: `HATCH Pick internal point (Pattern=${doc.settings.hatchPattern}, Island=${doc.settings.hatchIslandMode ?? 'normal'}, GapTol=${doc.settings.hatchGapTolerance ?? 0}) or [Settings/Normal/Outer/Ignore/Pattern]:`,
          options: [
            { label: 'Settings', keyword: 'S' },
            { label: 'Island: Normal', keyword: 'NORMAL' },
            { label: 'Island: Outer', keyword: 'OUTER' },
            { label: 'Island: Ignore', keyword: 'IGNORE' },
            { label: 'Pattern', keyword: 'P' },
          ],
          points: [],
        },
      };
    }

    case 'REVCLOUD':
      return {
        nextState: {
          name: 'REVCLOUD',
          step: 0,
          prompt: 'REVCLOUD Specify first point of revision cloud:',
          options: [],
          points: [],
        },
      };

    // ---- MODIFY COMMANDS ----
    case 'MOVE':
    case 'COPY':
    case 'ROTATE':
    case 'SCALE':
    case 'MIRROR': {
      if (selEntities.length === 0) {
        return {
          nextState: {
            name,
            step: -1,
            mode: 'SELECT',
            prompt: `${name} Select objects (click to pick, Enter when done):`,
            options: [{ label: 'Done', keyword: 'DONE' }],
            points: [],
            entityIds: [],
          },
        };
      }
      const prompts: Record<string, string> = {
        MOVE: 'MOVE Specify base point:',
        COPY: 'COPY Specify base point:',
        ROTATE: 'ROTATE Specify base point:',
        SCALE: 'SCALE Specify base point:',
        MIRROR: 'MIRROR Specify first point of mirror line:',
      };
      return {
        nextState: {
          name,
          step: 0,
          prompt: prompts[name],
          options: [],
          points: [],
          entityIds: selEntities.map((e) => e.id),
        },
      };
    }

    case 'OFFSET': {
      const distVal = doc.settings.offsetDist || defaultOffsetDistance(doc.settings.units);
      const fromScript = Boolean(opts?.fromScript);
      const layerMode = resolveInitialOffsetLayer(fromScript ? 'script' : 'interactive');
      const selected = !fromScript && selectedIds.size
        ? doc.entities.filter(e => selectedIds.has(e.id) && isEntityVisible(e, doc)) : [];
      const curves = selected.filter(isTrimmableCurve);
      const editable = curves.filter(e => !isEntityLocked(e, doc));
      const nextState = offsetStep0State(
        {
          name: 'OFFSET',
          step: 0,
          numbers: [distVal],
          offsetLayer: layerMode,
          offsetLayerPersist: !fromScript,
          offsetPreselection: editable.length ? editable.map(e => e.id) : undefined,
          prompt: '',
          options: [],
          points: [],
        },
        distVal,
        layerMode,
        'start',
      );
      if (selected.some(e => e.type === 'insert')) return blockPick(nextState);
      if (curves.length && !editable.length) return lockedPick(nextState, 'OFFSET', curves[0], doc);
      return { nextState, logs: curves.length > editable.length ? [lockedSkippedLine('OFFSET', curves.length - editable.length)] : undefined };
    }

    case 'TRIM':
    case 'EXTEND': {
      const initial = name === 'TRIM' ? trimPickState() : extendPickState();
      if (opts?.fromScript || !selectedIds.size) return { nextState: initial };
      // A boundary is a reference, so it may be on a locked layer just as for a manual pick.
      const ids = doc.entities.filter(e => selectedIds.has(e.id) && e.type !== 'insert' &&
        isEntityVisible(e, doc) && entityToPrimitives(e, doc).length).map(e => e.id);
      if (!ids.length) return { nextState: initial };
      // Let the command highlight the boundaries only while they are in use.
      return { nextState: limitedCurvePick(initial, ids), selection: new Set() };
    }

    case 'FILLET':
      return {
        nextState: filletFirstPick(
          { name: 'FILLET', step: 0, numbers: [doc.settings.filletRadius], prompt: '', options: [], points: [] },
          doc.settings.filletRadius,
        ),
      };

    case 'CHAMFER':
      return {
        nextState: {
          name: 'CHAMFER',
          step: 0,
          numbers: [doc.settings.chamferDist1, doc.settings.chamferDist2],
          prompt: `CHAMFER (D1=${doc.settings.chamferDist1}, D2=${doc.settings.chamferDist2}) Select first line or [Distance]:`,
          options: [{ label: 'Distance', keyword: 'D' }],
          points: [],
          entityIds: [],
          clickPoints: [],
        },
      };

    case 'STRETCH':
      return {
        nextState: {
          name: 'STRETCH',
          step: 0,
          prompt: 'STRETCH Specify first corner of crossing window around vertices to stretch:',
          options: [],
          points: [],
          entityIds: [],
        },
        selection: new Set(),
      };

    case 'BREAK': {
      const visibleSel = doc.entities.filter((e) => selectedIds.has(e.id) && isEntityVisible(e, doc));
      if (visibleSel.length === 1) {
        const ent = visibleSel[0];
        if (isEntityLocked(ent, doc)) {
          return lockedRefusal(
            {
              name: 'BREAK',
              step: 0,
              prompt: 'BREAK Select line, polyline, circle, arc, ellipse, or spline to break:',
              options: [],
              points: [],
              entityIds: [],
            },
            'BREAK',
            splitLocked(doc, [ent]),
          );
        }
        if ((doc.constraints ?? []).some((c) => isWholeEntityFix(c) && c.entityIds.includes(ent.id))) {
          return { nextState: null, logs: ['BREAK: Parametric FIX constraint prevents breaking anchored object.'] };
        }
        if (
          ent.type === 'line' ||
          ent.type === 'polyline' ||
          ent.type === 'circle' ||
          ent.type === 'arc' ||
          ent.type === 'ellipse' ||
          ent.type === 'spline'
        ) {
          return {
            nextState: {
              name: 'BREAK',
              step: 1,
              mode: 'FIRST',
              prompt: 'BREAK Specify first break point:',
              options: [],
              points: [],
              entityIds: [ent.id],
            },
            selection: new Set([ent.id]),
          };
        }
      }
      return {
        nextState: {
          name: 'BREAK',
          step: 0,
          prompt: 'BREAK Select line, polyline, circle, arc, ellipse, or spline to break:',
          options: [],
          points: [],
          entityIds: [],
        },
        ...(visibleSel.length > 1
          ? {
              selection: new Set(),
              logs: ['BREAK: Select one object at a time — click the object to break.'],
            }
          : {}),
      };
    }

    case 'MATCHPROP':
      return {
        nextState: {
          name: 'MATCHPROP',
          step: 0,
          prompt: 'MATCHPROP Select source object:',
          options: [],
          points: [],
          entityIds: [],
        },
      };

    case 'ALIGN':
      if (selEntities.length === 0) {
        return {
          nextState: {
            name: 'ALIGN',
            step: -1,
            mode: 'SELECT',
            prompt: 'ALIGN Select objects to align (click to pick, Enter when done):',
            options: [{ label: 'Done', keyword: 'DONE' }],
            points: [],
            entityIds: [],
          },
        };
      }
      return {
        nextState: {
          name: 'ALIGN',
          step: 0,
          prompt: 'ALIGN Specify first source point:',
          options: [],
          points: [],
          entityIds: selEntities.map((e) => e.id),
        },
      };

    case 'DIVIDE':
    case 'MEASURE':
      return {
        nextState: {
          name,
          step: 0,
          prompt: `${name} Select line, polyline, circle, arc, ellipse, or spline:`,
          options: [],
          points: [],
          entityIds: [],
        },
      };

    // ---- ANNOTATE COMMANDS ----
    case 'TEXT': {
      const style = doc.textStyles?.find((s) => s.name === doc.currentTextStyle);
      const defTextH = style?.annotative ? defaultTextHeightForUnits(doc.settings.units)
        : doc.settings.textHeight || defaultTextHeightForUnits(doc.settings.units);
      return {
        nextState: {
          name: 'TEXT',
          step: 0,
          numbers: [defTextH, 0],
          prompt: `TEXT Specify start point (Height=${defTextH}) or [Height/Center]:`,
          options: [{ label: 'Height', keyword: 'H' }, { label: 'Center', labelDa: 'Centrér', keyword: 'C' }],
          points: [],
        },
      };
    }

    case 'DIMLINEAR':
    case 'DIMALIGNED':
      return {
        nextState: {
          name,
          step: 0,
          prompt: `${name} Specify first extension line origin:`,
          options: [],
          points: [],
        },
      };

    case 'DIMANGULAR': {
      const visibleSel = doc.entities.filter((e) => selectedIds.has(e.id) && isEntityVisible(e, doc));
      if (visibleSel.length === 1 && visibleSel[0].type === 'arc' && visibleSel[0].radius > 1e-9) {
        const a = visibleSel[0];
        const ends = arcEndpoints(a);
        const [start, end] = a.clockwise ? [ends.end, ends.start] : [ends.start, ends.end];
        const arc: AngularArc = {
          center: { x: a.center.x, y: a.center.y },
          radius: a.radius,
          start: { x: start.x, y: start.y },
          end: { x: end.x, y: end.y },
          ...(a.clockwise ? { clockwise: true } : {}),
          entityId: a.id,
        };
        return {
          nextState: {
            name: 'DIMANGULAR',
            step: 1,
            mode: 'PLACE_ARC',
            basePoint: arc.center,
            dimAngular: { arc },
            prompt: 'DIMANGULAR Specify dimension arc location:',
            options: [],
            points: [],
          },
          selection: new Set(),
        };
      }
      if (visibleSel.length === 2 && visibleSel.every((e) => e.type === 'line')) {
        const [l1, l2] = visibleSel as [LineEntity, LineEntity];
        const edge1: AngularEdge = { p: { x: l1.p1.x, y: l1.p1.y }, q: { x: l1.p2.x, y: l1.p2.y }, entityId: l1.id, i: 0, j: 1, polyline: false };
        const edge2: AngularEdge = { p: { x: l2.p1.x, y: l2.p1.y }, q: { x: l2.p2.x, y: l2.p2.y }, entityId: l2.id, i: 0, j: 1, polyline: false };
        if (angularEdgesMakeAngle(edge1, edge2)) {
          const g = angularEdgeGeometry(edge1, edge2, [1, 1]);
          return {
            nextState: {
              name: 'DIMANGULAR',
              step: 2,
              mode: 'PLACE_LINES',
              basePoint: g?.vertex,
              dimAngular: { edge1, edge2 },
              prompt: 'DIMANGULAR Specify dimension arc location:',
              options: [],
              points: [],
            },
            selection: new Set(),
          };
        }
        return {
          nextState: {
            name: 'DIMANGULAR',
            step: 0,
            mode: 'PICK',
            prompt: 'DIMANGULAR Select arc, line, or specify vertex [Vertex]:',
            options: [{ label: 'Specify vertex', labelDa: 'Angiv toppunkt', keyword: 'V' }],
            points: [],
          },
          logs: ['DIMANGULAR: The selected lines are parallel and do not form an angle.'],
        };
      }
      return {
        nextState: {
          name: 'DIMANGULAR',
          step: 0,
          mode: 'PICK',
          prompt: 'DIMANGULAR Select arc, line, or specify vertex [Vertex]:',
          options: [{ label: 'Specify vertex', labelDa: 'Angiv toppunkt', keyword: 'V' }],
          points: [],
        },
      };
    }

    case 'DIMRADIUS':
    case 'DIMDIAMETER':
      return {
        nextState: {
          name,
          step: 0,
          prompt: `${name} Select circle or arc:`,
          options: [],
          points: [],
          entityIds: [],
        },
      };

    case 'LEADER':
      return {
        nextState: {
          name: 'LEADER',
          step: 0,
          prompt: 'LEADER Specify arrowhead point:',
          options: [],
          points: [],
        },
      };

    // ---- INQUIRY COMMANDS ----
    case 'MEASUREGEOM':
      return { nextState: createMeasureGeomState('QUICK') };

    case 'DIST':
      return {
        nextState: {
          name: 'DIST',
          step: 0,
          prompt: 'DIST Specify first point:',
          options: [],
          points: [],
        },
      };

    case 'AREA':
      return {
        nextState: {
          name: 'AREA',
          step: 0,
          prompt: 'AREA Specify first corner point or [Object]:',
          options: [{ label: 'Object', keyword: 'O' }],
          points: [],
        },
      };

    case 'ID':
      return {
        nextState: {
          name: 'ID',
          step: 0,
          prompt: 'ID Specify point to inspect:',
          options: [],
          points: [],
        },
      };

    // ---- CLI NON-DIALOG -LAYER COMMAND (for scripts, AutoLISP, and power users!) ----
    case '-LAYER':
      return {
        nextState: {
          name: '-LAYER',
          step: 0,
          mode: 'MENU',
          prompt: '-LAYER Enter an option [Make/New/Set/Color/ON/OFf/Freeze/Thaw/LOck/Unlock/Plot] <Exit>:',
          options: [
            { label: 'Make', keyword: 'M' },
            { label: 'New', keyword: 'N' },
            { label: 'Set', keyword: 'S' },
            { label: 'Color', keyword: 'C' },
            { label: 'ON', keyword: 'ON' },
            { label: 'OFF', keyword: 'OFF' },
          ],
          points: [],
        },
      };

    // ---- DRAFTING SETTING TOGGLES (also callable transparently via 'ORTHO, 'GRID, etc.) ----
    case 'ORTHO':
    case 'GRID':
    case 'SNAP':
    case 'POLAR':
    case 'OSNAP':
    case 'OTRACK':
    case 'DYNMODE':
    case 'LWT':
    case 'CONSTRAINTINFER':
      return applyDraftingToggle(name, undefined, doc);

    default:
      return { nextState: null, logs: [`Unknown command "${cmdName}". Type HELP for all commands.`] };
  }
}

const LIST_PICK_PROMPT = 'LIST Click objects or drag a box. Enter lists, Esc cancels.';

function smartSelectionPrompt(count: number) {
  return `${count} selected. Click more objects, choose Done or press Enter.`;
}

function polygonCenter(state: ActiveCommandState, sides: number): ActiveCommandState {
  return {
    ...state,
    mode: 'CENTER',
    numbers: [sides],
    prompt: `POLYGON (${sides} sides) Specify center of polygon or [Edge]:`,
    promptDa: `POLYGON (${sides} sider) Angiv polygonens centrum eller vælg kant [E]:`,
    options: [{ label: 'Edge', labelDa: 'Kant', keyword: 'E' }],
  };
}

// Update both command surfaces together after a point, a mode change or Undo.
// Other languages build the prompt from these options, so each choice shows the key that works (commandDisplay).
function polylineGuidance(count: number, mode: string | undefined) {
  const arc = mode === 'arc';
  const canClose = count >= 3;
  const finish = count >= 2;
  const toggle = arc ? { label: 'Line', labelDa: 'Linje', keyword: 'L' } : { label: 'Arc', labelDa: 'Bue', keyword: 'A' };
  // Arc choices (tegn-pline-ellipse-01): A stays the arc toggle, so Angle is AN and Center is CE.
  const arcChoices = arc
    ? [
        { label: 'Radius', labelDa: 'Radius', keyword: 'R' },
        { label: 'Center', labelDa: 'Centrum', keyword: 'CE' },
        { label: 'Angle', labelDa: 'Vinkel', keyword: 'AN' },
        { label: 'Second pt', labelDa: 'Andet punkt', keyword: 'S' },
      ]
    : [];
  const options = [
    toggle,
    ...arcChoices,
    { label: 'Width', labelDa: 'Bredde', keyword: 'W' },
    { label: 'Halfwidth', labelDa: 'Halv bredde', keyword: 'H' },
    ...(canClose ? [{ label: 'Close', labelDa: 'Luk', keyword: 'C' }] : []),
    { label: 'Undo', labelDa: 'Fortryd', keyword: 'U' },
  ];
  return {
    step: count,
    prompt: `PLINE ${arc ? 'Specify arc endpoint' : 'Specify next point'} [${options.map((o) => o.label).join('/')}]${finish ? ' (Enter to finish)' : ''}:`,
    promptDa: undefined,
    options,
    plineAsk: undefined,
    plineArcData: undefined,
  };
}

/** PLINE: the prompt for a Width, Halfwidth or arc choice that waits for a value or point. */
function polylineAskState(state: ActiveCommandState, ask: PlineAsk, data?: PlineArcData, startWidth?: number): ActiveCommandState {
  const cur = state.plineWidth ?? [0, 0];
  const fmt = (v: number) => String(Number(v.toFixed(6)));
  const prompts: Record<PlineAsk, string> = {
    W0: `PLINE Specify starting width <${fmt(cur[1])}>:`,
    W1: `PLINE Specify ending width <${fmt(startWidth ?? cur[1])}>:`,
    H0: `PLINE Specify starting half-width <${fmt(cur[1] / 2)}>:`,
    H1: `PLINE Specify ending half-width <${fmt((startWidth ?? cur[1]) / 2)}>:`,
    R: 'PLINE Specify radius of arc:',
    R_END: `PLINE Specify endpoint of arc (R=${fmt(data?.radius ?? 0)}):`,
    CE: 'PLINE Specify center point of arc:',
    CE_END: 'PLINE Specify endpoint of arc, or type the included angle:',
    AN: 'PLINE Specify included angle:',
    AN_END: `PLINE Specify endpoint of arc (angle=${fmt(data?.angleDeg ?? 0)}°):`,
    S2: 'PLINE Specify second point on arc:',
    S_END: 'PLINE Specify end point of arc:',
  };
  return {
    ...state,
    prompt: prompts[ask],
    promptDa: undefined,
    options: [],
    plineAsk: ask,
    plineArcData: data,
    numbers: startWidth !== undefined ? [startWidth] : undefined,
  };
}

const PLINE_ARC_ONLY = new Set(['R', 'RADIUS', 'CE', 'CENTER', 'AN', 'ANGLE', 'S', 'SECOND']);

/**
 * PLINE Width, Halfwidth and the arc choices (tegn-pline-ellipse-01). Typed values are read here; a point the
 * choice waits for goes on to handleCommandPoint. Returns null for everything PLINE already handled before.
 */
function tryHandlePlineChoiceInput(state: ActiveCommandState, rawInput: string, doc: CadDocument): CommandActionResult | null {
  if (state.name !== 'PLINE' || !(state.polyVerts?.length)) return null;
  const trimmed = rawInput.trim();
  const upper = trimmed.toUpperCase();
  const back = () => ({ ...state, ...polylineGuidance(state.polyVerts!.length, state.mode), numbers: undefined });
  const ask = state.plineAsk;
  if (!ask) {
    if (upper === 'W' || upper === 'WIDTH') return { nextState: polylineAskState(state, 'W0') };
    if (upper === 'H' || upper === 'HALFWIDTH') return { nextState: polylineAskState(state, 'H0') };
    if (!PLINE_ARC_ONLY.has(upper)) return null;
    if (state.mode !== 'arc') {
      return { nextState: state, logs: ['PLINE: Radius, Center, Angle and Second point are arc choices. Type A for arc first.'] };
    }
    const first = upper[0] === 'R' ? 'R' : upper.startsWith('C') ? 'CE' : upper.startsWith('A') ? 'AN' : 'S2';
    return { nextState: polylineAskState(state, first) };
  }
  // A choice waiting for its value: Enter keeps the shown default for widths; U goes back to the PLINE step.
  if (upper === 'U') return { nextState: back() };
  const isWidth = ask === 'W0' || ask === 'W1' || ask === 'H0' || ask === 'H1';
  const half = ask === 'H0' || ask === 'H1';
  if (isWidth) {
    const cur = state.plineWidth ?? [0, 0];
    const first = ask === 'W0' || ask === 'H0';
    const shown = first ? cur[1] : (state.numbers?.[0] ?? cur[1]);
    let value: number;
    if (trimmed === '') value = shown;
    else {
      const parsed = parseCommandNumber(trimmed);
      if (parsed === null || !Number.isFinite(parsed) || parsed < 0) {
        return { nextState: state, logs: ['PLINE: Enter a width of 0 or more.'] };
      }
      value = half ? parsed * 2 : parsed;
    }
    if (first) return { nextState: polylineAskState(state, half ? 'H1' : 'W1', undefined, value) };
    const start = state.numbers?.[0] ?? cur[1];
    return { nextState: { ...back(), plineWidth: [start, value] } };
  }
  if (ask === 'R' || ask === 'AN' || ask === 'CE_END') {
    if (trimmed === '') return { nextState: back() };
    // After Center, x,y is the endpoint direction and one number the included angle.
    if (ask === 'CE_END' && parseCadInput(trimmed, state.basePoint, null, doc.ucs).kind !== 'number') return null;
    const parsed = parseCommandNumber(trimmed);
    if (parsed === null || !Number.isFinite(parsed)) {
      if (ask === 'CE_END') return null; // a point
      return { nextState: state, logs: [ask === 'R' ? 'PLINE: Enter a radius greater than 0.' : 'PLINE: Enter an included angle between -360 and 360, not 0.'] };
    }
    if (ask === 'R') {
      if (parsed <= 0) return { nextState: state, logs: ['PLINE: Enter a radius greater than 0.'] };
      return { nextState: polylineAskState(state, 'R_END', { radius: parsed }) };
    }
    if (plineAngleBulge(parsed) === null) {
      return { nextState: state, logs: ['PLINE: Enter an included angle between -360 and 360, not 0.'] };
    }
    if (ask === 'AN') return { nextState: polylineAskState(state, 'AN_END', { angleDeg: parsed }) };
    const verts = state.polyVerts!;
    const arc = state.plineArcData?.center ? plineCenterArc(verts[verts.length - 1], state.plineArcData.center, null, parsed) : null;
    if (!arc) return { nextState: state, logs: ['PLINE: Enter an included angle between -360 and 360, not 0.'] };
    // The typed angle fixes the endpoint; the point step draws it like a clicked endpoint.
    return handleCommandPoint({ ...state, plineArcData: { ...state.plineArcData, angleDeg: parsed } }, arc.end, doc, 0);
  }
  if (trimmed === '') return { nextState: back() };
  return null;
}

function rotationFromDirection(state: ActiveCommandState, target: Point2D): number {
  const direction = angleBetweenPoints(state.points[0], target);
  return state.mode === 'REF_NEW' ? direction - (state.numbers?.[0] ?? 0) * DEG2RAD : direction;
}

function selectedLineAngle(state: ActiveCommandState, doc: CadDocument): number | undefined {
  const ids = state.entityIds;
  if (ids?.length !== 1) return;
  const line = doc.entities.find(e => e.id === ids[0]);
  if (line?.type !== 'line' || !(dist(line.p1, line.p2) > 1e-9)) return;
  return normalizeAngle(angleBetweenPoints(line.p1, line.p2)) * RAD2DEG;
}

export function isPickingRotationReference(state: ActiveCommandState | null | undefined): boolean {
  return state?.name === 'ROTATE' && (state.mode === 'REF_BASE' || state.mode === 'REF_SECOND');
}

/** ROTATE step that takes a target angle in degrees (plain, Copy or a new reference direction). */
export function isRotateAngleStep(state: ActiveCommandState | null | undefined): boolean {
  return state?.name === 'ROTATE' && state.step === 1 && !state.pointModifier &&
    (!state.mode || state.mode === 'REF_NEW');
}

/** SCALE by dragging: distance from the base point / 100. Shared by the preview, the cursor readout and the click. */
export function scaleFactorFromDrag(center: Point2D, cursor: Point2D): number {
  return Math.max(0.01, dist(center, cursor) / 100);
}

/** Format a positive reference length for prompts and the cursor readout without ever displaying 0. */
export function formatScaleRefLength(length: number, precision: number): string {
  const fixed = Number(length.toFixed(precision));
  return String(fixed > 0 ? fixed : Number(length.toPrecision(4)));
}

function scaleFactorState(state: ActiveCommandState): ActiveCommandState {
  const isCopy = state.pendingText === 'COPY';
  return {
    ...state,
    step: 1,
    mode: undefined,
    basePoint: state.points[0],
    numbers: undefined,
    prompt: isCopy
      ? 'SCALE (Copy) Specify scale factor or [Reference]:'
      : 'SCALE Specify scale factor or [Copy/Reference]:',
    options: isCopy
      ? [{ label: 'Reference', keyword: 'R' }]
      : [
          { label: 'Copy', keyword: 'C' },
          { label: 'Reference', keyword: 'R' },
        ],
  };
}

function scaleRefBaseState(state: ActiveCommandState): ActiveCommandState {
  return {
    ...state,
    step: 1,
    mode: 'REF_BASE',
    basePoint: null,
    numbers: undefined,
    prompt: 'SCALE (Reference) Pick first reference point or enter reference length:',
    options: [],
  };
}

function scaleRefSecondState(state: ActiveCommandState, firstPt: Point2D): ActiveCommandState {
  return {
    ...state,
    step: 1,
    mode: 'REF_SECOND',
    basePoint: firstPt,
    numbers: undefined,
    prompt: 'SCALE (Reference) Pick second reference point or enter reference length:',
    options: [],
  };
}

function scaleRefNewState(state: ActiveCommandState, refLength: number, precision: number): ActiveCommandState {
  const shown = formatScaleRefLength(refLength, precision);
  return {
    ...state,
    step: 1,
    mode: 'REF_NEW',
    basePoint: state.points[0],
    numbers: [refLength],
    prompt: `SCALE (Ref=${shown}) Enter new length, click from base point, or [Points]:`,
    options: [{ label: 'Points', keyword: 'P' }],
  };
}

function scaleRefNewFirstState(state: ActiveCommandState, refLength: number, precision: number): ActiveCommandState {
  const shown = formatScaleRefLength(refLength, precision);
  return {
    ...state,
    step: 1,
    mode: 'REF_NEW_FIRST',
    basePoint: null,
    numbers: [refLength],
    prompt: `SCALE (Ref=${shown}) Pick first point of new length:`,
    options: [],
  };
}

function scaleRefNewSecondState(
  state: ActiveCommandState,
  refLength: number,
  firstPt: Point2D,
  precision: number,
): ActiveCommandState {
  const shown = formatScaleRefLength(refLength, precision);
  return {
    ...state,
    step: 1,
    mode: 'REF_NEW_SECOND',
    basePoint: firstPt,
    numbers: [refLength],
    prompt: `SCALE (Ref=${shown}) Pick second point of new length:`,
    options: [],
  };
}

function executeScale(
  state: ActiveCommandState,
  doc: CadDocument,
  factor: number,
  factorDecimals: 3 | 4,
): CommandActionResult {
  const center = state.points[0];
  const ids = new Set(state.entityIds ?? []);
  const isCopy = state.pendingText === 'COPY';
  const move = isCopy ? { ids, logs: [] } : movableSelection(doc, ids, e => scaleEntity(e, center, factor));
  if (!move.ids.size && move.logs.length) return { nextState: null, logs: move.logs };
  return {
    nextState: null,
    docPatch: (d) => {
      if (isCopy) {
        const src = d.entities.filter((e) => ids.has(e.id));
        return prepareSelectionCopy(d, src, { action: 'scale', center, factor }).apply(d);
      }
      return trackUnlinkedDimensionsInPatch(d, scaleSelection(d, move.ids, center, factor).doc, 'SCALE');
    },
    pushUndo: true,
    selection: doc.settings.persistentSelection ? new Set(ids) : new Set(),
    logs: [`SCALE: ${isCopy ? 'Copied & scaled' : 'Scaled'} ${move.ids.size} object(s) by ${factor.toFixed(factorDecimals)}x.`, ...(isCopy ? [] : scaleSelection(doc, move.ids, center, factor).logs), ...move.logs],
  };
}

/**
 * What a number typed in the field at the cursor means when it is not a distance along the cursor direction.
 * These steps get the bare number, exactly as the command line does. ROTATE has its own angle editor.
 */
export type CursorValueKind = 'factor' | 'angle' | 'width' | 'count';
export function cursorValueKind(state: ActiveCommandState | null | undefined): CursorValueKind | null {
  if (!state || state.pointModifier) return null;
  if (state.name === 'SCALE' && state.step === 1 && !state.mode && state.points.length === 1) return 'factor';
  if (state.name === 'DIMEDIT' && state.step === 1) return 'angle';
  if (state.name === 'RECTANG' && state.mode === 'WAIT_R') return 'angle';
  if (state.name === 'TEXT' && state.step === TEXT_ROTATION_STEP) return 'angle';
  if (state.name === 'ELLIPSE' && state.step >= 3) return 'angle';
  if (state.name === 'MLINE' && state.mode === 'WAIT_W') return 'width';
  if (state.name === 'SLOT' && (state.mode === 'WAIT_W' || state.mode === 'WAIT_W_ARC')) return 'width';
  if (state.name === 'SPIRAL' && state.mode === 'TURNS') return 'count';
  if ((state.name === 'IMAGEATTACH' || state.name === 'PDFATTACH') && state.underlay) {
    if (state.mode === 'ROTATE_INPUT') return 'angle';
    if (state.mode === 'SCALE_INPUT') return 'factor';
    if (state.step === 1) return 'width';
  }
  return null;
}

/**
 * Two-corner rectangular box steps asking for the opposite corner:
 * - Cursor fields show Width and Height in drawing units instead of diagonal polar length and angle (rektangel-dyn-felter-01 / K2).
 * - POLAR, ORTHO and Isometric angle locks are suppressed via `snapDocForCommandStep` so opposite corners follow the cursor freely
 *   while OSNAP, OTrack and Grid Snap keep working (pdf-vindue-polar-01).
 * LINE, PLINE, WIPEOUT, polygonal XCLIP/IMAGECLIP (`mode === 'POLY'`) and other directional steps keep POLAR/ORTHO.
 */
export function isRectSizeStep(state: ActiveCommandState | null | undefined): boolean {
  if (!state || state.pointModifier || state.points.length !== 1) return false;
  if (state.name === 'UX_PICK' && state.mode === 'plot-window' && state.step === 1) return true;
  if (state.mode) return false;
  return (
    (state.name === 'RECTANG' && state.step === 1) ||
    (state.name === 'PDFCLIP' && state.step === 1) ||
    ((state.name === 'XCLIP' || state.name === 'IMAGECLIP') && state.step === 1) ||
    (state.name === 'ZOOM' && state.step === 1)
  );
}

/**
 * Single source of truth for per-command snap overrides before `resolveSnap`:
 * Two-corner rectangular steps (`isRectSizeStep`) turn off POLAR, ORTHO and Isometric angle locks so
 * the opposite corner is never snapped to a 45° square or collapsed onto an axis, while OSNAP, OTrack
 * and Grid Snap remain active.
 */
export function snapDocForCommandStep(
  doc: CadDocument,
  state: ActiveCommandState | null | undefined,
): CadDocument {
  if (!isRectSizeStep(state)) return doc;
  const s = doc.settings;
  if (!s.polar && !s.ortho && !s.isometricSnap) return doc;
  return {
    ...doc,
    settings: {
      ...s,
      polar: false,
      ortho: false,
      isometricSnap: false,
    },
  };
}

/** Local rotation (radians) of the rectangular box being drawn (RECTANG Rotation + UCS rotation; 0 for axis-aligned boxes). */
export function rectSizeRotationRad(
  state: ActiveCommandState | null | undefined,
  ucs?: CadDocument['ucs'] | null,
): number {
  if (state?.name === 'RECTANG') {
    const deg = state.numbers?.[2] ?? 0;
    const baseRad = Number.isFinite(deg) && deg !== 0 ? deg * DEG2RAD : 0;
    return baseRad + ucsRotation(ucs);
  }
  return 0;
}

function rotateTarget(state: ActiveCommandState, angle: number, precision?: number): CommandActionResult {
  // Only round the readout. Reference picks must never replace the rotation pivot.
  const label = precision === undefined ? angle : Number(angle.toFixed(precision)) % 360;
  return {
    nextState: {
      ...state, mode: 'REF_NEW', basePoint: state.points[0], numbers: [angle], options: [],
      prompt: `ROTATE 2/2 · Ref ${label}° · Click direction or type absolute angle + Enter`,
      promptDa: `ROTATE 2/2 · Ref ${label}° · Klik retning eller skriv absolut vinkel + Enter`,
    },
  };
}

/** Diagnose an isolated open contour of lines and/or arcs. Never add the hypothetical closing edge to the drawing. */
function boundaryGapHint(doc: CadDocument, click: Point2D, leaks: readonly Point2D[]): Point2D | null {
  if (leaks.length < 2) return null;
  // Weld nearly identical joint endpoints (handles trig rounding on arc endpoints like cos(π/2))
  // without ever bridging real drafting gaps (>= 1e-4).
  const jointTol = 1e-5;
  const nodes: Point2D[] = [];
  const getNode = (p: Point2D): number => {
    for (let i = 0; i < nodes.length; i++) {
      if (Math.abs(nodes[i].x - p.x) <= jointTol && Math.abs(nodes[i].y - p.y) <= jointTol && dist(nodes[i], p) <= jointTol) {
        return i;
      }
    }
    nodes.push({ x: p.x, y: p.y });
    return nodes.length - 1;
  };

  const ends = new Set<number>();
  const leakNodeToPt = new Map<number, Point2D>();
  for (const lk of leaks) {
    const id = getNode(lk);
    ends.add(id);
    if (!leakNodeToPt.has(id)) leakNodeToPt.set(id, lk);
  }

  interface GapEdge {
    to: number;
    source: CadEntity;
    bulge: number;
    arc?: Arc2D;
  }
  const links = new Map<number, GapEdge[]>();
  const link = (from: number, to: number, source: CadEntity, bulge: number, arc?: Arc2D) => {
    const neighbors = links.get(from);
    if (neighbors) neighbors.push({ to, source, bulge, arc });
    else links.set(from, [{ to, source, bulge, arc }]);
  };

  for (const e of boundaryCandidateEntities(doc)) {
    if ((e.type !== 'line' && e.type !== 'arc' && e.type !== 'polyline') || !isEntityVisible(e, doc)) continue;
    if (e.type === 'polyline' && e.closed) continue;
    for (const edge of entityToPrimitives(e, doc)) {
      if (edge.kind === 'segment') {
        const u = getNode(edge.p1);
        const v = getNode(edge.p2);
        if (u === v) continue;
        link(u, v, e, 0);
        link(v, u, e, 0);
      } else if (edge.kind === 'arc') {
        const p1 = polarPoint(edge.center, edge.radius, edge.startAngle);
        const p2 = polarPoint(edge.center, edge.radius, edge.endAngle);
        const u = getNode(p1);
        const v = getNode(p2);
        if (u === v) continue;
        const b = arcToBulge(edge.startAngle, edge.endAngle, !!edge.clockwise);
        const fwdArc: Arc2D = {
          center: edge.center,
          radius: edge.radius,
          startAngle: edge.startAngle,
          endAngle: edge.endAngle,
          clockwise: !!edge.clockwise,
        };
        const revArc: Arc2D = {
          center: edge.center,
          radius: edge.radius,
          startAngle: edge.endAngle,
          endAngle: edge.startAngle,
          clockwise: !edge.clockwise,
        };
        link(u, v, e, b, fwdArc);
        link(v, u, e, -b, revArc);
      }
    }
  }

  interface GapCandidate {
    nodeIds: number[];
    edges: GapEdge[];
    sources: Set<CadEntity>;
    closingBulge: number;
  }
  const eps = 1e-3;

  const continuationBulge = (
    endPt: Point2D,
    neighborPt: Point2D,
    otherPt: Point2D,
    edgeFromEndToNeighbor: GapEdge,
    /** Direction of the returned bulge: true for `endPt -> otherPt`, false for `otherPt -> endPt`. */
    fromEndToOther: boolean,
  ): { ok: boolean; bulge: number } => {
    if (!edgeFromEndToNeighbor.arc) {
      return { ok: distPointToSegment(endPt, neighborPt, otherPt) <= eps, bulge: 0 };
    }
    const arc = edgeFromEndToNeighbor.arc;
    if (Math.abs(dist(otherPt, arc.center) - arc.radius) > eps) return { ok: false, bulge: 0 };
    // edgeFromEndToNeighbor leaves endPt toward neighborPt with bulge `b`.
    // Continuing PAST endPt away from neighborPt goes in the OPPOSITE angular direction of `b`!
    const continueCCW = edgeFromEndToNeighbor.bulge < 0;
    const angEnd = angleBetweenPoints(arc.center, endPt);
    const angOther = angleBetweenPoints(arc.center, otherPt);
    const da = continueCCW ? arcSweepCCW(angEnd, angOther) : arcSweepCCW(angOther, angEnd);
    const existingSweep = arc.clockwise
      ? arcSweepCCW(arc.endAngle, arc.startAngle)
      : arcSweepCCW(arc.startAngle, arc.endAngle);
    if (da <= 1e-7 || da >= Math.PI * 0.5 || existingSweep + da >= TWO_PI - 1e-4) {
      return { ok: false, bulge: 0 };
    }
    const rawBulge = Math.tan(da * 0.25) * (continueCCW ? 1 : -1);
    return { ok: true, bulge: fromEndToOther ? rawBulge : -rawBulge };
  };

  let candidate: GapCandidate | undefined;
  for (const startId of Array.from(ends)) {
    const first = links.get(startId);
    if (!ends.delete(startId) || first?.length !== 1) continue;
    const nodeIds = [startId];
    const chainEdges: GapEdge[] = [];
    const sources = new Set<CadEntity>();
    let edge = first[0];
    while (true) {
      const previous = nodeIds[nodeIds.length - 1];
      nodeIds.push(edge.to);
      chainEdges.push(edge);
      sources.add(edge.source);
      const next = links.get(edge.to)!;
      if (next.length !== 2) break;
      edge = next[0].to === previous ? next[1] : next[0];
    }
    const lastId = nodeIds[nodeIds.length - 1];
    if (links.get(lastId)!.length !== 1 || !ends.delete(lastId)) continue;

    const a = leakNodeToPt.get(nodeIds[0]) ?? nodes[nodeIds[0]];
    const b = leakNodeToPt.get(lastId) ?? nodes[lastId];
    const lastEdge = chainEdges[chainEdges.length - 1];
    const revLastEdge: GapEdge = {
      to: nodeIds[nodeIds.length - 2],
      source: lastEdge.source,
      bulge: -lastEdge.bulge,
      arc: lastEdge.arc
        ? { ...lastEdge.arc, startAngle: lastEdge.arc.endAngle, endAngle: lastEdge.arc.startAngle, clockwise: !lastEdge.arc.clockwise }
        : undefined,
    };
    const contA = continuationBulge(a, nodes[nodeIds[1]], b, chainEdges[0], false);
    const contB = continuationBulge(b, nodes[nodeIds[nodeIds.length - 2]], a, revLastEdge, true);
    const closingBulge = contB.ok ? contB.bulge : contA.ok ? contA.bulge : 0;

    const closedVerts: PolylineVertex[] = nodeIds.map((nid, idx) => {
      const pt = nodes[nid];
      const blg = idx < chainEdges.length ? chainEdges[idx].bulge : closingBulge;
      return Math.abs(blg) > 1e-9 ? { x: pt.x, y: pt.y, bulge: blg } : { x: pt.x, y: pt.y };
    });
    if (!pointInBulgePolyline(click, closedVerts)) continue;
    if (candidate) return null;
    candidate = { nodeIds, edges: chainEdges, sources, closingBulge };
  }
  if (!candidate) return null;

  const { nodeIds, edges: chainEdges, sources, closingBulge } = candidate;
  const n = nodeIds.length;
  const hasArc = chainEdges.some((ed) => Math.abs(ed.bulge) > 1e-9);
  // Bound the pairwise simplicity check. A hint is optional on complex outlines.
  if ((hasArc ? n < 2 : n < 4) || n > 256) return null;
  const a = leakNodeToPt.get(nodeIds[0]) ?? nodes[nodeIds[0]];
  const b = leakNodeToPt.get(nodeIds[n - 1]) ?? nodes[nodeIds[n - 1]];

  // Require a continuation of an existing edge (straight or circular arc), not an arbitrary chord across an open U.
  const lastEdge = chainEdges[chainEdges.length - 1];
  const revLastEdge: GapEdge = {
    to: nodeIds[n - 2],
    source: lastEdge.source,
    bulge: -lastEdge.bulge,
    arc: lastEdge.arc
      ? { ...lastEdge.arc, startAngle: lastEdge.arc.endAngle, endAngle: lastEdge.arc.startAngle, clockwise: !lastEdge.arc.clockwise }
      : undefined,
  };
  const contA = continuationBulge(a, nodes[nodeIds[1]], b, chainEdges[0], false);
  const contB = continuationBulge(b, nodes[nodeIds[n - 2]], a, revLastEdge, true);
  if (!contA.ok && !contB.ok) return null;

  const gap = dist(a, b);
  for (const other of leaks) {
    if (dist(other, a) <= jointTol || dist(other, b) <= jointTol) continue;
    if (dist(other, a) <= gap + eps || dist(other, b) <= gap + eps) return null;
  }

  // Build sampled closed polygon for bbox interference & pairwise simplicity / perimeter checks
  const sampled: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    const p1 = nodes[nodeIds[i]];
    const p2 = nodes[nodeIds[(i + 1) % n]];
    const blg = i < chainEdges.length ? chainEdges[i].bulge : closingBulge;
    if (Math.abs(blg) > 1e-9) {
      const arc = bulgeToArc(p1, p2, blg);
      if (arc) {
        const pts = sampleArc(arc, undefined, 8);
        for (let k = 0; k < pts.length - 1; k++) sampled.push(pts[k]);
        continue;
      }
    }
    sampled.push(p1);
  }
  const m = sampled.length;
  if (m < 3 || m > 512) return null;

  const bounds = bboxExpand(bboxFromPoints(sampled), eps);
  for (const e of boundaryCandidateEntities(doc)) {
    if (sources.has(e) || !isEntityVisible(e, doc)) continue;
    if (bboxIntersects(bounds, entityBBox(e, doc)) && entityToPrimitives(e, doc).length) return null;
  }
  // Reject clicks on the real/imagined perimeter (exact arc check for curved edges!) and self-crossings.
  for (let i = 0; i < n; i++) {
    const p1 = nodes[nodeIds[i]];
    const p2 = nodes[nodeIds[(i + 1) % n]];
    const blg = i < chainEdges.length ? chainEdges[i].bulge : closingBulge;
    if (Math.abs(blg) > 1e-9) {
      const arc = bulgeToArc(p1, p2, blg);
      if (arc && closestPointOnArc(click, arc).dist <= eps) return null;
    } else if (distPointToSegment(click, p1, p2) <= eps) {
      return null;
    }
  }
  for (let i = 0; i < m; i++) {
    const p = sampled[i], q = sampled[(i + 1) % m];
    if (dist(p, q) <= eps || distPointToSegment(click, p, q) <= eps) return null;
    for (let j = 0; j < m; j++) {
      if (j === i || j === (i + 1) % m) continue;
      if (distPointToSegment(sampled[j], p, q) <= eps) return null;
      if (j > i + 1 && !(i === 0 && j === m - 1) && intersectSegments(p, q, sampled[j], sampled[(j + 1) % m])) return null;
    }
  }
  return (dist(click, a) - dist(click, b) || a.x - b.x || a.y - b.y) <= 0 ? a : b;
}

/**
 * Handle a canvas click at `worldPt` (already snapped!) during an active command.
 */
/**
 * DIMLINEAR asks where the dimension line goes and offers the measurement axis (AutoCAD's Horizontal / Vertical /
 * Rotated, along the current UCS). DIMALIGNED keeps its plain step.
 */
function dimLineLocationStep(name: string): Pick<ActiveCommandState, 'prompt' | 'options' | 'mode' | 'numbers'> {
  if (name !== 'DIMLINEAR') return { prompt: `${name} Specify dimension line location:`, options: [] };
  return {
    prompt: 'DIMLINEAR Specify dimension line location or [Horizontal/Vertical/Rotated]:',
    options: [
      { label: 'Horizontal', labelDa: 'Vandret', keyword: 'H' },
      { label: 'Vertical', labelDa: 'Lodret', keyword: 'V' },
      { label: 'Rotated', labelDa: 'Drejet', keyword: 'R' },
    ],
    mode: undefined,
    numbers: undefined,
  };
}

/**
 * Direction fields of the linear dimension a DIMLINEAR / DIMALIGNED step makes at `textPos`: along the current UCS,
 * or the axis or angle chosen with H / V / Rotated (state.mode H, V or R with the angle in numbers[0]). The command
 * and its preview use the same fields, so the ghost is the dimension the click makes.
 */
function linearDimAxis(state: ActiveCommandState, doc: CadDocument, textPos: Point2D): Pick<DimensionEntity, 'linearDir' | 'rotation'> {
  if (state.name !== 'DIMLINEAR') return { linearDir: 'auto' };
  const angle = state.numbers?.[0];
  const choice: { axis: 'H' | 'V' } | { angle: number } | undefined =
    state.mode === 'H' ? { axis: 'H' } : state.mode === 'V' ? { axis: 'V' }
      : state.mode === 'R' && angle !== undefined && Number.isFinite(angle) ? { angle } : undefined;
  return newLinearDimensionAxis(state.points[0], state.points[1], textPos, doc.ucs?.rotation ?? 0, choice);
}

function assocRefToPickedSnap(
  doc: CadDocument,
  ref: DimensionEntity['assocRef1'],
  point: Point2D,
): DimensionPickedSnap | null {
  if (!ref) return null;
  const target = doc.entities.find((e) => e.id === ref.entityId);
  if (!target) return null;
  if (ref.pointRole === 'center') {
    return { entityId: ref.entityId, kind: 'center', point, ...(target.type === 'arc' ? { pointIndex: 2 } : {}) };
  }
  if (target.type === 'point' && ref.pointRole === 'vertex') {
    return { entityId: ref.entityId, kind: 'node', point };
  }
  const pointIndex =
    ref.pointRole === 'p1' || ref.pointRole === 'start'
      ? 0
      : ref.pointRole === 'p2' || ref.pointRole === 'end'
        ? 1
        : ref.vertexIndex;
  return { entityId: ref.entityId, kind: 'endpoint', point, ...(pointIndex !== undefined ? { pointIndex } : {}) };
}

/** The base dimension of a DIMBASELINE / DIMCONTINUE run (its first entity id), if it is still in the drawing. */
function baselineBaseDim(state: ActiveCommandState, doc: CadDocument): DimensionEntity | undefined {
  const id = state.entityIds?.[0];
  const hit = id ? doc.entities.find((e) => e.id === id) : undefined;
  return hit?.type === 'dimension' ? hit : undefined;
}

/** AutoCAD DIMORDINATE measures from the current UCS: keep its origin and X axis angle on the new dimension. */
function ordinateUcsFrame(doc: CadDocument): Pick<DimensionEntity, 'ordinateOrigin' | 'ordinateRotation'> {
  const ucs = doc.ucs;
  if (!ucs) return {};
  return {
    ...(ucs.origin.x !== 0 || ucs.origin.y !== 0 ? { ordinateOrigin: { x: ucs.origin.x, y: ucs.origin.y } } : {}),
    ...(ucs.rotation ? { ordinateRotation: ucs.rotation } : {}),
  };
}

/**
 * POLYGON with a picked radius point (gns-tegn-01): Inscribed puts a corner on the point, Circumscribed puts the
 * midpoint of an edge on it, so a circumscribed polygon touches what was snapped (as in AutoCAD).
 */
function polygonFromRadiusPoint(center: Point2D, sides: number, pick: Point2D, circumscribed: boolean): Point2D[] {
  const n = Math.max(3, Math.round(sides));
  const ang = angleBetweenPoints(center, pick);
  return regularPolygonVertices(center, n, dist(center, pick), circumscribed ? ang - Math.PI / n : ang, circumscribed);
}

/**
 * POLYGON with a typed radius (gns-tegn-01): the bottom edge is horizontal (as in AutoCAD), so 4 sides give an
 * upright square, not a diamond. The first corner is the lowest angle from 0°, so 6 sides keep their corner at 0°.
 */
/** Set the UCS and remember the one it replaces for UCS Previous (at most 10, as in AutoCAD LT). */
function withUcs(d: CadDocument, next: UcsState): CadDocument {
  const prev = d.ucs ?? { origin: { x: 0, y: 0 }, rotation: 0 };
  return { ...d, ucs: next, ucsPrevious: [...(d.ucsPrevious ?? []), prev].slice(-10) };
}

const UCS_3D_OPTIONS = new Set(['X', 'Y', 'ZA', 'ZAXIS', 'OB', 'OBJECT', 'F', 'FACE', 'V', 'VIEW', 'NA', 'NAMED', 'E', 'ENTITY',
  '3', '3POINT', 'S', 'SAVE', 'R', 'RESTORE', 'D', 'DEL', 'DELETE', '?', 'M', 'MOVE', 'G', 'GRID', 'N', 'NEW', 'APPLY']);

/**
 * UCS World / Previous / Origin / Z (tekst-i-drejet-ucs-01), typed as in AutoCAD LT. Z turns the current UCS by the
 * angle (Enter = 90°); Angle keeps setting the angle from the world X axis. 3D and named-UCS options get a clear
 * answer instead of "Invalid input".
 */
function tryHandleUcsOption(state: ActiveCommandState, upper: string, parsed: ReturnType<typeof parseCadInput>, doc: CadDocument): CommandActionResult | null {
  const prec = doc.settings.precision;
  if (state.mode === 'ZROT') {
    const by = parsed.kind === 'number' ? parsed.value : parsed.kind === 'empty' ? 90 : null;
    if (by === null) return null;
    const rotDeg = (doc.ucs?.rotation ?? 0) * RAD2DEG + by;
    const shown = Number((((rotDeg % 360) + 360) % 360).toFixed(6));
    return {
      nextState: null,
      docPatch: (d) => withUcs(d, { ...d.ucs, rotation: ((d.ucs?.rotation ?? 0) + by * DEG2RAD) }),
      logs: [`UCS rotated to ${shown}°.`],
    };
  }
  if (state.mode === 'ORIGIN' && parsed.kind === 'empty') {
    return { nextState: null, docPatch: (d) => withUcs(d, { origin: { x: 0, y: 0 }, rotation: d.ucs?.rotation ?? 0 }), logs: [`UCS origin moved to (${(0).toFixed(prec)}, ${(0).toFixed(prec)}).`] };
  }
  if (state.mode || state.points.length > 0) return null;
  if (upper === 'W' || upper === 'WORLD') {
    return { nextState: null, docPatch: (d) => withUcs(d, { origin: { x: 0, y: 0 }, rotation: 0 }), logs: ['UCS reset to World (0, 0, 0°).'] };
  }
  if (upper === 'A' || upper === 'ANGLE') {
    return { nextState: { ...state, mode: 'ANG', prompt: 'UCS Enter Z-axis rotation angle in degrees:', options: [] } };
  }
  if (upper === 'Z') {
    return { nextState: { ...state, mode: 'ZROT', prompt: 'UCS Specify rotation angle about Z axis <90>:', options: [] } };
  }
  if (upper === 'O' || upper === 'ORIGIN') {
    return { nextState: { ...state, mode: 'ORIGIN', prompt: 'UCS Specify new origin point <0,0>:', options: [] } };
  }
  if (upper === 'P' || upper === 'PREVIOUS') {
    const stack = doc.ucsPrevious ?? [];
    const prev = stack[stack.length - 1];
    if (!prev) return { nextState: null, logs: ['UCS: There is no previous UCS.'] };
    return {
      nextState: null,
      docPatch: (d) => ({ ...d, ucs: { origin: { ...prev.origin }, rotation: prev.rotation }, ucsPrevious: (d.ucsPrevious ?? []).slice(0, -1) }),
      logs: [`UCS set to origin (${prev.origin.x.toFixed(prec)}, ${prev.origin.y.toFixed(prec)}), rotation ${(prev.rotation * RAD2DEG).toFixed(1)}°.`],
    };
  }
  if (UCS_3D_OPTIONS.has(upper)) {
    return {
      nextState: state,
      logs: [`UCS: "${upper}" is not available, because Desk2D draws in 2D. Use Z (turn), O (origin), P (previous), W (world) or A (angle), or click a new origin.`],
    };
  }
  return null;
}

/** XLINE Hor / Ver / Ang: along the UCS axes, the typed angle from the UCS X axis (tekst-i-drejet-ucs-01). */
function xlineModeAngle(mode: string, angDeg: number | undefined, doc: CadDocument): number {
  const local = mode === 'H' ? 0 : mode === 'V' ? Math.PI * 0.5 : (angDeg ?? 45) * DEG2RAD;
  return local + ucsRotation(doc.ucs);
}

function polygonFromTypedRadius(center: Point2D, sides: number, radius: number, circumscribed: boolean, ucsRot = 0): Point2D[] {
  const n = Math.max(3, Math.round(sides));
  const step = (Math.PI * 2) / n;
  const bottomEdgeStart = -Math.PI / 2 - Math.PI / n;
  const wrapped = ((bottomEdgeStart % step) + step) % step;
  const start = wrapped < 1e-12 || step - wrapped < 1e-12 ? 0 : wrapped;
  // In a rotated UCS the bottom edge lies along the UCS X axis (tekst-i-drejet-ucs-01).
  return regularPolygonVertices(center, n, radius, ucsRot === 0 ? start : start + ucsRot, circumscribed);
}

/** A failed pick can be retried immediately. A completed selection keeps the notice until dismissed. */
function explodeRefusal(state: ActiveCommandState | null, objects: readonly CadEntity[], lockedCount = 0): CommandActionResult {
  const isText = (e: CadEntity) => e.type === 'text' || e.type === 'mtext' || e.type === 'arctext';
  const guidance = objects.every(isText)
    ? historyPart('Text cannot be exploded here. Use TXTEXP to convert text to lines.')
    : objects.some(isText)
      ? historyPart('Nothing here can be exploded. Select a block or polyline. Use TXTEXP for text.')
      : objects.every((e) => e.type === 'line' || e.type === 'circle' || e.type === 'arc')
        ? historyPart('Nothing exploded. Lines, circles and arcs are already simple objects. Select a block or polyline.')
        : historyPart('No parts to separate. Select another block or polyline.');
  const summary = historyWordText(lockedCount ? historyJoin([guidance, lockedSkippedPart(lockedCount)], ' ') : guidance);
  return {
    nextState: state,
    outcome: { cmd: 'EXPLODE', summary, tone: 'warn', zero: true, persistent: state === null },
    logs: [objects.some((e) => e.type === 'arctext') ? ARC_TEXT_EXPLODE_LINE : historyLine('{cmd}: {guidance}', { cmd: 'EXPLODE', guidance }),
      ...(objects.some((e) => isIsoLinkMember(e)) ? [isoLinkText('explodeHint')] : [])],
  };
}

/**
 * EXPLODE opens one level of a block (explode-et-niveau-01): nested blocks stay blocks. Other objects explode as
 * before. Counts what happened to the nested blocks for the history.
 */
function explodeOneLevel(e: CadEntity, doc: CadDocument, nested: { kept: number; skewed: number; clipped: number }): CadEntity[] | null {
  if (e.type !== 'insert') return explodeEntity(e, doc);
  const res = explodeInsertOneLevel(e, doc);
  nested.kept += res.keptBlocks;
  nested.skewed += res.skewedBlocks;
  nested.clipped += res.clippedBlocks;
  return res.entities;
}

/** History lines saying how many nested blocks stayed blocks and which were broken up, and why. */
function nestedBlockNotes(nested: { kept: number; skewed: number; clipped: number }): string[] {
  const out: string[] = [];
  if (nested.kept > 0) {
    out.push(historyLineCount(nested.kept,
      'EXPLODE: 1 nested block stays a block. Run EXPLODE on it to break it up further.',
      'EXPLODE: {count} nested blocks stay blocks. Run EXPLODE on them to break them up further.'));
  }
  if (nested.skewed > 0) {
    out.push(historyLineCount(nested.skewed,
      'EXPLODE: 1 nested block was broken up completely: with different X and Y scales and a rotation it cannot stay a block.',
      'EXPLODE: {count} nested blocks were broken up completely: with different X and Y scales and a rotation they cannot stay blocks.'));
  }
  if (nested.clipped > 0) {
    out.push(historyLineCount(nested.clipped,
      'EXPLODE: 1 nested block was broken up completely, because the clipping boundary cuts it.',
      'EXPLODE: {count} nested blocks were broken up completely, because the clipping boundary cuts them.'));
  }
  return out;
}

export { DIM_LAYER_NOTE } from '@core/annotationLayer';

/**
 * New dimensions and leaders go where the drawing already keeps its dimensions (a received drawing's own dimension
 * layer, else a dimension layer by name, else the current layer), and the history says so (gns-lag-blokke-01).
 */
function newDimLayer(doc: CadDocument, cmd: string): { layer: string; note: string[]; outcome?: CommandActionOutcome } {
  const layer = annotationLayerFor(doc, 'dim');
  // maal-paa-valgt-lag-01: shown above the command line too, with a one-click move to the current layer.
  return { layer, note: dimLayerNote(doc, cmd, layer), outcome: dimLayerOutcome(doc, cmd, layer) };
}

function captureCommandProgress(state: ActiveCommandState): CommandUndoProgress {
  switch (state.name) {
    case 'HATCH':
      return { lastHatchId: state.lastHatchId, pendingHatchGap: state.pendingHatchGap };
    case 'DIMCONTINUE':
      return {
        points: state.points.slice(),
        numbers: state.numbers?.slice(),
        basePoint: state.basePoint ?? null,
      };
    case 'DIMBASELINE':
      return { numbers: state.numbers?.slice() };
    case 'PLACEBLOCK':
      return { step: state.step, basePoint: state.basePoint ?? null };
    case 'PLACEENTITIES':
      return {
        placeStampPlaced: state.placeStamp?.placed ?? 0,
        prompt: state.prompt,
        options: state.options,
      };
    case 'WALLOPENING':
    case 'ROOMTAG':
    case 'WIRECONNECT':
    case 'SKETCH':
      return {
        step: state.step,
        numbers: state.numbers?.slice(),
        prompt: state.prompt,
        options: state.options,
        roomTagMarks: state.roomTagMarks,
      };
    case 'MVIEW':
      return {
        numbers: state.numbers?.slice(),
        prompt: state.prompt,
        options: state.options,
        pendingText: state.pendingText,
      };
    case 'TRIM':
    case 'EXTEND':
      return { step: state.step };
    case 'LINE':
      return {
        step: state.step,
        points: state.points.slice(),
        basePoint: state.basePoint ?? null,
        prompt: state.prompt,
        options: state.options,
        lineSegmentIds: state.lineSegmentIds?.slice(),
        lineStartSuppressedHistory: state.lineStartSuppressedHistory?.slice(),
        lineStartSnapHistory: state.lineStartSnapHistory?.slice(),
        lineStartTypedHistory: state.lineStartTypedHistory?.slice(),
        startSnap: state.startSnap ?? null,
        startWasTyped: state.startWasTyped,
        suppressedVertices: state.suppressedVertices?.slice(),
      };
    default:
      return {};
  }
}

function applyCommandProgress(state: ActiveCommandState, p: CommandUndoProgress): ActiveCommandState {
  switch (state.name) {
    case 'HATCH':
      return { ...state, lastHatchId: p.lastHatchId, pendingHatchGap: p.pendingHatchGap };
    case 'DIMCONTINUE':
      return {
        ...state,
        ...(p.points ? { points: p.points.slice() } : {}),
        ...(p.numbers ? { numbers: p.numbers.slice() } : {}),
        ...(p.basePoint !== undefined ? { basePoint: p.basePoint } : {}),
      };
    case 'DIMBASELINE':
      return {
        ...state,
        ...(p.numbers ? { numbers: p.numbers.slice() } : {}),
      };
    case 'PLACEBLOCK': {
      const nextStep = p.step ?? Math.max(0, (state.step ?? 0) - 1);
      const [sx = 1, sy = sx, rot = 0] = state.numbers ?? [];
      return {
        ...state,
        step: nextStep,
        ...(p.basePoint !== undefined ? { basePoint: p.basePoint } : {}),
        prompt: placeBlockPrompt(state.pendingText ?? '', sx, sy, rot, nextStep),
      };
    }
    case 'PLACEENTITIES':
      return {
        ...state,
        ...(state.placeStamp && p.placeStampPlaced !== undefined
          ? { placeStamp: { ...state.placeStamp, placed: p.placeStampPlaced } }
          : {}),
        ...(p.prompt !== undefined ? { prompt: p.prompt } : {}),
        ...(p.options !== undefined ? { options: p.options } : {}),
      };
    case 'WALLOPENING':
    case 'ROOMTAG':
    case 'WIRECONNECT':
    case 'SKETCH':
      return {
        ...state,
        ...(p.step !== undefined ? { step: p.step } : {}),
        ...(p.numbers ? { numbers: p.numbers.slice() } : {}),
        ...(p.prompt !== undefined ? { prompt: p.prompt } : {}),
        ...(p.options !== undefined ? { options: p.options } : {}),
        ...(state.name === 'ROOMTAG' ? { roomTagMarks: p.roomTagMarks } : {}),
      };
    case 'MVIEW': {
      const curScale = state.numbers?.[0] ?? 0;
      const nextNums = p.numbers ? [curScale, ...p.numbers.slice(1)] : state.numbers;
      return {
        ...state,
        step: 0,
        points: [],
        basePoint: null,
        ...(nextNums ? { numbers: nextNums } : {}),
        ...(p.prompt !== undefined ? { prompt: p.prompt } : {}),
        ...(p.options !== undefined ? { options: p.options } : {}),
        pendingText: p.pendingText,
      };
    }
    case 'TRIM':
    case 'EXTEND':
      return p.step !== undefined ? { ...state, step: p.step } : state;
    case 'LINE':
      return {
        ...state,
        ...(p.step !== undefined ? { step: p.step } : {}),
        ...(p.points ? { points: p.points.slice() } : {}),
        ...(p.basePoint !== undefined ? { basePoint: p.basePoint } : {}),
        ...(p.prompt !== undefined ? { prompt: p.prompt } : {}),
        ...(p.options !== undefined ? { options: p.options } : {}),
        ...(p.lineSegmentIds !== undefined ? { lineSegmentIds: p.lineSegmentIds.slice() } : {}),
        ...(p.lineStartSuppressedHistory !== undefined ? { lineStartSuppressedHistory: p.lineStartSuppressedHistory.slice() } : {}),
        ...(p.lineStartSnapHistory !== undefined ? { lineStartSnapHistory: p.lineStartSnapHistory.slice() } : {}),
        ...(p.lineStartTypedHistory !== undefined ? { lineStartTypedHistory: p.lineStartTypedHistory.slice() } : {}),
        ...(p.startSnap !== undefined ? { startSnap: p.startSnap } : {}),
        ...(p.startWasTyped !== undefined ? { startWasTyped: p.startWasTyped } : {}),
        ...(p.suppressedVertices !== undefined ? { suppressedVertices: p.suppressedVertices.slice() } : {}),
      };
    default:
      return state;
  }
}

function stripStepUndoStack(s: ActiveCommandState): ActiveCommandState {
  if (!s.stepUndoStack) return s;
  const { stepUndoStack: _drop, ...rest } = s;
  return rest;
}

function didCommandStateAdvance(prev: ActiveCommandState, next: ActiveCommandState): boolean {
  if (prev === next) return false;
  if (prev.step !== next.step) return true;
  if (prev.mode !== next.mode) return true;
  if (prev.points.length !== next.points.length) return true;
  if ((prev.entityIds?.length ?? 0) !== (next.entityIds?.length ?? 0)) return true;
  if ((prev.numbers?.length ?? 0) !== (next.numbers?.length ?? 0)) return true;
  if (prev.numbers && next.numbers && prev.numbers.some((v, i) => v !== next.numbers![i])) return true;
  if (prev.pendingText !== next.pendingText) return true;
  if ((prev.basePoint?.x !== next.basePoint?.x) || (prev.basePoint?.y !== next.basePoint?.y)) return true;
  if (prev.pointModifier !== next.pointModifier) return true;
  if ((prev.layerMerge?.sources?.length ?? 0) !== (next.layerMerge?.sources?.length ?? 0)) return true;
  if ((prev.entityIds?.length ?? 0) > 0 && prev.entityIds!.some((id, i) => id !== next.entityIds?.[i])) return true;
  return false;
}

function describeStepUndoLog(prev: ActiveCommandState, next: ActiveCommandState): string {
  const cmd = prev.name;
  if (!prev.pointModifier && next.pointModifier) return `${cmd}: Point modifier cleared.`;
  if (prev.mode === 'SELECT' && next.mode === 'SELECT') {
    const prevLen = prev.entityIds?.length ?? 0;
    const nextLen = next.entityIds?.length ?? 0;
    if (nextLen === prevLen + 1) return `${cmd}: Last picked object removed.`;
    if (nextLen > prevLen) return `${cmd}: Last selection step undone.`;
    if (nextLen < prevLen) return `${cmd}: Selection change undone.`;
  }
  if ((next.mode === 'SELECT_W' || next.mode === 'SELECT_C') && prev.mode === 'SELECT') {
    return `${cmd}: Returned to object selection.`;
  }
  if ((prev.mode === 'SELECT_W' || prev.mode === 'SELECT_C') && prev.points.length === 0 && next.points.length === 1) {
    return `${cmd}: First corner cleared.`;
  }
  if (prev.mode === 'SELECT' && next.mode !== 'SELECT') {
    return `${cmd}: Returned to object selection.`;
  }
  switch (cmd) {
    case 'MIRROR':
      if (prev.points.length === 0 && next.points.length === 1) return 'MIRROR: First mirror point cleared.';
      if (prev.points.length === 1 && next.points.length === 2) return 'MIRROR: Second mirror point cleared.';
      break;
    case 'ROTATE':
      if (prev.points.length === 0 && next.points.length === 1) return 'ROTATE: Base point cleared.';
      if (prev.mode !== 'REF_BASE' && next.mode === 'REF_BASE') return 'ROTATE: Returned to rotation angle.';
      if (prev.mode === 'REF_BASE' && next.mode === 'REF_SECOND') return 'ROTATE: First reference point cleared.';
      if ((prev.mode === 'REF_BASE' || prev.mode === 'REF_SECOND') && next.mode === 'REF_TARGET') {
        return 'ROTATE: Reference angle cleared.';
      }
      if (prev.pendingText !== 'COPY' && next.pendingText === 'COPY') return 'ROTATE: Copy mode cleared.';
      break;
    case 'MOVE':
    case 'COPY':
      if (prev.points.length === 0 && next.points.length === 1) return `${cmd}: Base point cleared.`;
      break;
    case 'STRETCH':
      if (prev.points.length === 0 && next.points.length === 1) return 'STRETCH: First corner cleared.';
      if (prev.points.length <= 1 && next.points.length === 2) return 'STRETCH: Stretch window cleared.';
      if (prev.points.length === 2 && next.points.length === 3) return 'STRETCH: Base point cleared.';
      break;
    case 'BREAK':
    case 'BREAKATPOINT':
      if ((prev.entityIds?.length ?? 0) === 0 && (next.entityIds?.length ?? 0) > 0) {
        return next.points.length > 0 ? `${cmd}: First break point cleared.` : `${cmd}: Selected object cleared.`;
      }
      if (prev.mode !== 'FIRST' && next.mode === 'FIRST') return `${cmd}: Returned to second break point.`;
      if (prev.mode === 'FIRST' && next.points.length > prev.points.length) return `${cmd}: First break point cleared.`;
      break;
    case 'CHAMFER':
      if (prev.mode === 'D1' && next.mode === 'D2') return 'CHAMFER: First distance cleared.';
      if (!prev.mode && (next.mode === 'D1' || next.mode === 'D2')) return 'CHAMFER: Returned to object selection.';
      break;
    case '-ARRAY':
      if (prev.mode === 'TYPE') return '-ARRAY: Array type cleared.';
      if (prev.mode === 'R_ROWS') return '-ARRAY: Row count cleared.';
      if (prev.mode === 'R_COLS') return '-ARRAY: Column count cleared.';
      if (prev.mode === 'R_ROWSP') return '-ARRAY: Row distance cleared.';
      if (prev.mode === 'PO_CENTER') return '-ARRAY: Center point cleared.';
      if (prev.mode === 'PO_COUNT') return '-ARRAY: Item count cleared.';
      if (prev.mode === 'PO_FILL') return '-ARRAY: Fill angle cleared.';
      if (prev.mode === 'PA_PATH') return '-ARRAY: Path curve cleared.';
      if (prev.mode === 'PA_METHOD') return '-ARRAY: Array method cleared.';
      if (prev.mode === 'PA_VALUE') return '-ARRAY: Spacing value cleared.';
      break;
    case 'CIRCLE':
    case 'ELLIPSE':
    case 'ELLIPSEARC':
    case 'SPIRAL':
      if (cmd === 'ELLIPSE' && next.mode === 'AXIS' && prev.points.length === 0 && next.points.length === 1) return 'ELLIPSE: Axis endpoint cleared.';
      if (prev.points.length === 0 && next.points.length === 1) return `${cmd}: Center point cleared.`;
      break;
    case 'POLYGON':
      if (prev.step === 0 && next.step === 1) return 'POLYGON: Number of sides cleared.';
      if (prev.points.length === 0 && next.points.length === 1) return 'POLYGON: Center point cleared.';
      break;
    case 'RECTANG':
      if (prev.points.length === 0 && next.points.length === 1) return 'RECTANG: First corner cleared.';
      break;
    case 'DONUT':
      if (prev.step !== next.step) return 'DONUT: Diameter cleared.';
      break;
    case 'TEXT':
      if (prev.points.length === 0 && next.points.length === 1) return 'TEXT: First point cleared.';
      if (prev.step === TEXT_HEIGHT_STEP && next.step === TEXT_ROTATION_STEP) return 'TEXT: Text height cleared.';
      if (prev.step === TEXT_ROTATION_STEP && next.step === 1) return 'TEXT: Text rotation cleared.';
      break;
    case 'LEADER':
      if (prev.mode !== 'TEXT' && next.mode === 'TEXT') return 'LEADER: Returned to leader points.';
      break;
    case 'ALIGN':
      if (prev.points.length === 0 && next.points.length === 1) return 'ALIGN: Base point cleared.';
      break;
    default:
      break;
  }
  if (next.points.length > prev.points.length) {
    if (prev.points.length === 0) return `${cmd}: First point cleared.`;
    if (prev.points.length === 1) return `${cmd}: Second point cleared.`;
    return `${cmd}: Last point cleared.`;
  }
  if ((next.entityIds?.length ?? 0) > (prev.entityIds?.length ?? 0)) {
    return `${cmd}: First pick cleared.`;
  }
  if (prev.mode !== next.mode) return `${cmd}: Option cleared.`;
  return `${cmd}: Undid last step.`;
}

function repeatingEditUndoLog(cmdName: string): string {
  switch (cmdName) {
    case 'FILLET': return 'FILLET: Undid last fillet.';
    case 'CHAMFER': return 'CHAMFER: Undid last chamfer.';
    case 'OFFSET':
    case 'SYMOFFSET': return `${cmdName}: Undid last offset.`;
    case 'COPY': return 'COPY: Undid last copy.';
    case 'TRIM': return 'TRIM: Undid last trim.';
    case 'EXTEND': return 'EXTEND: Undid last extend.';
    case 'LENGTHEN': return 'LENGTHEN: Undid last length change.';
    case 'DIMCONTINUE':
    case 'DIMBASELINE':
    case 'SKETCHDIM': return `${cmdName}: Undid last dimension.`;
    case 'HATCH':
    case 'GRADIENT':
    case 'SUPERHATCH': return `${cmdName}: Undid last hatch.`;
    case 'POINT': return 'POINT: Undid last point.';
    default: return `${cmdName}: Undid last step.`;
  }
}

/**
 * Friendly completion summary when Esc ends a command that already committed work,
 * replacing `*Cancel*` with what was actually done (fortryd-alle-01).
 * Returns null when nothing was committed so Esc still logs `*Cancel*`.
 */
export function commandEscapeSummary(state: ActiveCommandState | null): string | null {
  if (!state) return null;
  if (state.name === 'PLACEBLOCK' && state.step > 0) {
    return `PLACEBLOCK: Done (${state.step} placed).`;
  }
  if (state.name === 'PLACEENTITIES' && (state.placeStamp?.placed ?? 0) > 0) {
    return `${state.pendingText ?? 'PLACE'}: Done — copies placed: ${state.placeStamp!.placed}.`;
  }
  if (state.name === 'LINE') {
    const n = state.lineSegmentIds?.length ?? 0;
    if (n > 0) return `LINE: Done (${n} ${n === 1 ? 'segment' : 'segments'} drawn).`;
    return null;
  }
  if (state.name === 'ERASE') {
    const n = state.erasedInCommand ?? 0;
    if (n > 0) return `ERASE: Done (${n} ${n === 1 ? 'object' : 'objects'} erased).`;
    return null;
  }
  const n = state.commandUndoHistory?.length ?? 0;
  if (n <= 0) return null;
  switch (state.name) {
    case 'FILLET': {
      const corners = state.commandUndoHistory!.reduce((sum, e) => sum + (e.count ?? 1), 0);
      return `FILLET: Done (${corners} ${corners === 1 ? 'corner' : 'corners'} rounded).`;
    }
    case 'CHAMFER': return `CHAMFER: Done (${n} ${n === 1 ? 'corner' : 'corners'} chamfered).`;
    case 'OFFSET':
    case 'SYMOFFSET': return `${state.name}: Done (${n} ${n === 1 ? 'offset' : 'offsets'} created).`;
    case 'COPY': return `COPY: Done (${n} ${n === 1 ? 'copy' : 'copies'} placed).`;
    case 'TRIM': return `TRIM: Done (${n} ${n === 1 ? 'cut' : 'cuts'} made).`;
    case 'EXTEND': return `EXTEND: Done (${n} ${n === 1 ? 'object' : 'objects'} extended).`;
    case 'LENGTHEN': return `LENGTHEN: Done (${n} ${n === 1 ? 'change' : 'changes'} made).`;
    case 'DIMCONTINUE':
    case 'DIMBASELINE':
    case 'SKETCHDIM': return `${state.name}: Done (${n} ${n === 1 ? 'dimension' : 'dimensions'} created).`;
    case 'HATCH':
    case 'GRADIENT':
    case 'SUPERHATCH': return `${state.name}: Done (${n} ${n === 1 ? 'fill' : 'fills'} created).`;
    case 'POINT': return `POINT: Done (${n} ${n === 1 ? 'point' : 'points'} placed).`;
    case 'CENTERMARK': return `CENTERMARK: Done (${n} ${n === 1 ? 'center mark' : 'center marks'} placed).`;
    default: return `${state.name}: Done (${n} ${n === 1 ? 'step' : 'steps'} completed).`;
  }
}

/** True when a repeating command just finished setting a sticky option and returned to its idle step-0 loop. */
function returnedToRepeatingIdleStep(prev: ActiveCommandState, next: ActiveCommandState): boolean {
  if (!isRepeatingUndoCommand(next)) return false;
  if ((prev.name === 'TRIM' || prev.name === 'EXTEND') &&
      (prev.mode === 'BOUNDARY' || prev.mode === 'LIMITED') && !next.mode) return true;
  if (next.step !== 0 || next.mode || (next.entityIds?.length ?? 0) > 0 || next.points.length > 0) return false;
  if (prev.name === 'FILLET' && prev.mode === 'R') return true;
  if (prev.name === 'CHAMFER' && (prev.mode === 'D1' || prev.mode === 'D2')) return true;
  if (prev.name === 'OFFSET' && (prev.mode === 'LAYER' || prev.step === 0)) return true;
  if (prev.name === 'LENGTHEN' && prev.step === 0) return true;
  if (prev.name === 'SYMOFFSET' && prev.step === 0) return true;
  if (prev.name === 'HATCH' || prev.name === 'GRADIENT' || prev.name === 'SUPERHATCH') return true;
  return false;
}

function withCommandUndoTracking(prevState: ActiveCommandState, res: CommandActionResult): CommandActionResult {
  const next = res.nextState;
  if (!next || next.name !== prevState.name) return res;
  if (res.undoRedo === 'undo' || res.inCommandStepUndo) return res;

  // 1. LINE keeps its dedicated segment redo tracking.
  if (prevState.name === 'LINE') {
    if (res.pushUndo && res.docPatch && next.commandRedoHistory) {
      return { ...res, nextState: { ...next, commandRedoHistory: undefined } };
    }
    if (next.commandRedoHistory === undefined && prevState.commandRedoHistory !== undefined && !res.pushUndo) {
      return { ...res, nextState: { ...next, commandRedoHistory: prevState.commandRedoHistory } };
    }
    return res;
  }

  const prevUndo = prevState.commandUndoHistory;
  const prevRedo = prevState.commandRedoHistory;
  const prevSteps = prevState.stepUndoStack;

  // 2. Repeating commands committing an edit (pushUndo: true) record on commandUndoHistory.
  if (res.pushUndo && res.docPatch && isRepeatingUndoCommand(prevState)) {
    const entry: CommandUndoEntry = {
      before: captureCommandProgress(prevState),
      after: captureCommandProgress(next),
      ...(res.stepCount !== undefined && res.stepCount !== 1 ? { count: res.stepCount } : {}),
    };
    const nextHistory = prevUndo ? [...prevUndo, entry] : [entry];
    // Repeating tools that stay anchored at step > 0 (COPY base point, RAY start, MATCHPROP source)
    // preserve their pre-commit stepUndoStack; tools that reset to step 0 clear consumed partial picks.
    const keepSteps = next.step > 0 ? prevSteps : undefined;
    return {
      ...res,
      nextState: {
        ...next,
        commandUndoHistory: nextHistory,
        commandRedoHistory: undefined,
        stepUndoStack: keepSteps,
      },
    };
  }

  // 3. Universal step-undo stack for uncommitted transitions in all commands.
  let nextSteps = next.stepUndoStack ?? prevSteps;
  if (!res.pushUndo && didCommandStateAdvance(prevState, next)) {
    // Vertex-by-vertex commands (LINE, PLINE, MLINE, MSTRETCH, SPLINE, ...) manage their own vertex/option undo;
    // only record transitions into non-point sub-modes (e.g. LEADER TEXT, SKETCH TOL).
    const skipStepPush =
      STEP_UNDO_CMDS.has(prevState.name) &&
      !(next.mode === 'TEXT' || next.mode === 'TOL');
    if (returnedToRepeatingIdleStep(prevState, next)) {
      nextSteps = undefined;
    } else if (!skipStepPush) {
      const entry: CommandStepUndoEntry = {
        prevState: stripStepUndoStack(prevState),
        ...(res.selection !== undefined || prevState.mode === 'SELECT'
          ? { prevSelection: prevState.entityIds ? prevState.entityIds.slice() : [] }
          : {}),
        undoLog: describeStepUndoLog(prevState, next),
      };
      nextSteps = prevSteps ? [...prevSteps, entry] : [entry];
    }
  }

  if (
    (prevUndo !== undefined && next.commandUndoHistory === undefined) ||
    (prevRedo !== undefined && next.commandRedoHistory === undefined) ||
    nextSteps !== next.stepUndoStack
  ) {
    return {
      ...res,
      nextState: {
        ...next,
        ...(prevUndo !== undefined && next.commandUndoHistory === undefined ? { commandUndoHistory: prevUndo } : {}),
        ...(prevRedo !== undefined && next.commandRedoHistory === undefined ? { commandRedoHistory: prevRedo } : {}),
        ...(nextSteps !== undefined ? { stepUndoStack: nextSteps } : { stepUndoStack: undefined }),
      },
    };
  }
  return res;
}

/** Record an externally committed step (e.g. PowerTrim drag in App.tsx) on a repeating command's undo stack. */
export function recordRepeatingCommandStep(state: ActiveCommandState | null, update?: string | ActiveCommandState | null): ActiveCommandState | null {
  if (!state || !isRepeatingUndoCommand(state)) return state;
  const before = captureCommandProgress(state);
  const next = state.name === 'TRIM' || state.name === 'EXTEND'
    ? { ...state, step: state.step + 1 }
    : state.name === 'HATCH' && typeof update === 'string'
      ? { ...state, lastHatchId: update, pendingHatchGap: undefined }
      : state.name === 'ROOMTAG' && update && typeof update !== 'string' ? update : state;
  const entry: CommandUndoEntry = { before, after: captureCommandProgress(next) };
  return {
    ...next,
    commandUndoHistory: state.commandUndoHistory ? [...state.commandUndoHistory, entry] : [entry],
    commandRedoHistory: undefined,
  };
}

/** Sync active repeating/LINE command state after Ctrl+Y / Redo succeeds while the command is still open. */
export function redoInActiveCommand(
  state: ActiveCommandState | null,
  redoneDoc?: CadDocument,
): ActiveCommandState | null {
  if (!state || !state.commandRedoHistory || state.commandRedoHistory.length === 0) return state;
  const entry = state.commandRedoHistory[state.commandRedoHistory.length - 1];
  const nextRedo = state.commandRedoHistory.slice(0, -1);
  if (state.name === 'LINE') {
    const restored = applyCommandProgress(
      { ...state, commandRedoHistory: nextRedo.length ? nextRedo : undefined },
      entry.after,
    );
    return redoneDoc ? (syncCommandStateWithDoc(restored, redoneDoc) ?? restored) : restored;
  }
  const nextUndo = state.commandUndoHistory ? [...state.commandUndoHistory, entry] : [entry];
  return applyCommandProgress(
    {
      ...state,
      notice: undefined,
      commandUndoHistory: nextUndo,
      commandRedoHistory: nextRedo.length ? nextRedo : undefined,
    },
    entry.after,
  );
}

/** Panel drafts and canvas commands share the same transition, selection and history messages. */
export function undoCommandStep<T>(name: string, stack: readonly CommandStepUndoEntry<T>[] = []) {
  const entry = stack[stack.length - 1];
  return {
    previous: entry?.prevState,
    remaining: stack.slice(0, -1),
    inCommandStepUndo: true,
    ...(entry?.prevSelection !== undefined ? { selection: new Set(entry.prevSelection) } : {}),
    logs: [entry?.undoLog ?? `${name}: Nothing to undo in this command. Press Esc to exit.`],
  };
}

function popStepUndoEntry(state: ActiveCommandState): CommandActionResult | null {
  if (!state.stepUndoStack?.length) return null;
  const { previous, remaining: nextStack, ...result } = undoCommandStep(state.name, state.stepUndoStack);
  const restored: ActiveCommandState = {
    ...previous,
    ...(state.commandUndoHistory !== undefined ? { commandUndoHistory: state.commandUndoHistory } : {}),
    ...(state.commandRedoHistory !== undefined ? { commandRedoHistory: state.commandRedoHistory } : {}),
    stepUndoStack: nextStack.length ? nextStack : undefined,
  };
  return {
    nextState: restored,
    ...result,
  };
}

function tryHandleInCommandUndo(
  state: ActiveCommandState,
  doc: CadDocument,
  fromCtrlZ: boolean,
): CommandActionResult | null {
  // When typed as 'U', never intercept free-text prompts (TEXT, LEADER TEXT, names, URLs)
  // or commands where 'U' is an established non-undo option keyword (-LAYER Unlock, TCASE Upper).
  if (!fromCtrlZ) {
    if (isFreeTextUndoStep(state) || hasOwnNonUndoUKeyword(state)) return null;
  }
  // SCALE step 1 owns its Reference/Points step-undo sequence (team/726-scale-reference-01).
  if (state.name === 'SCALE' && state.step === 1) return null;

  // Point-by-point drawing/selection commands keep their own per-point undo (including clearing active M2P/FROM
  // on the same U as LINE expects); non-point sub-modes (LEADER TEXT, SKETCH TOL) pop stepUndoStack first.
  if (STEP_UNDO_CMDS.has(state.name)) {
    if (state.stepUndoStack && state.stepUndoStack.length > 0 && (state.mode === 'TEXT' || state.mode === 'TOL')) {
      return popStepUndoEntry(state);
    }
    if (state.name === 'MSTRETCH' && state.mode === 'WINDOWS') return null;
    const hasOwnPoints =
      state.name === 'PLINE'
        ? (state.polyVerts?.length ?? 0) > 0
        : state.points.length > 0;
    if (hasOwnPoints) return null;
    if (state.name !== 'SKETCH' || !(state.commandUndoHistory?.length)) {
      const clean = clearCommandPointModifier(state)!;
      return {
        nextState: clean,
        inCommandStepUndo: true,
        logs: [`${state.name}: Nothing to undo in this command. Press Esc to exit.`],
      };
    }
  }

  // Transparent point modifier (M2P / FROM) active during non-vertex commands: undo clears just the modifier.
  if (state.pointModifier) {
    const clean = clearCommandPointModifier(state)!;
    const trimmedSteps = clean.stepUndoStack?.length ? clean.stepUndoStack.slice(0, -1) : undefined;
    return {
      nextState: { ...clean, stepUndoStack: trimmedSteps?.length ? trimmedSteps : undefined },
      inCommandStepUndo: true,
      logs: [`${state.name}: Point modifier cleared.`],
    };
  }

  const clean = clearCommandPointModifier(state)!;

  if (isRepeatingUndoCommand(clean)) {
    // 1. Clear uncommitted partial picks or sub-modes first (preserving any earlier committed steps in this command).
    if (clean.name === 'FILLET') {
      const radius = clean.numbers?.[0] ?? doc.settings.filletRadius;
      if (clean.step === 1 && (clean.entityIds?.length ?? 0) > 0) {
        return {
          nextState: { ...filletFirstPick(clean, radius), stepUndoStack: undefined },
          inCommandStepUndo: true,
          logs: ['FILLET: First pick cleared.'],
        };
      }
      if (clean.mode === 'P' || clean.mode === 'R') {
        return {
          nextState: { ...filletFirstPick(clean, radius), stepUndoStack: undefined },
          inCommandStepUndo: true,
          logs: ['FILLET: Returned to object selection.'],
        };
      }
    }
    if (clean.name === 'CHAMFER') {
      const d1 = clean.numbers?.[0] ?? doc.settings.chamferDist1;
      const d2 = clean.numbers?.[1] ?? doc.settings.chamferDist2;
      if (clean.step === 1 && (clean.entityIds?.length ?? 0) > 0) {
        return {
          nextState: { ...chamferFirstPick(clean, d1, d2), stepUndoStack: undefined },
          inCommandStepUndo: true,
          logs: ['CHAMFER: First pick cleared.'],
        };
      }
      if (clean.mode === 'D2' && clean.stepUndoStack?.length) {
        return popStepUndoEntry(clean);
      }
      if (clean.mode === 'D1' || clean.mode === 'D2') {
        return {
          nextState: { ...chamferFirstPick(clean, d1, d2), stepUndoStack: undefined },
          inCommandStepUndo: true,
          logs: ['CHAMFER: Returned to object selection.'],
        };
      }
    }
    if ((clean.name === 'TRIM' || clean.name === 'EXTEND') && (clean.mode === 'BOUNDARY' || clean.mode === 'LIMITED')) {
      const baseState = clean.name === 'TRIM' ? trimPickState() : (startCommand('EXTEND', doc, new Set()).nextState ?? clean);
      const reset: ActiveCommandState = {
        ...baseState,
        step: clean.step,
        commandUndoHistory: clean.commandUndoHistory,
        commandRedoHistory: clean.commandRedoHistory,
        stepUndoStack: undefined,
      };
      return { nextState: reset, inCommandStepUndo: true, logs: [`${state.name}: Returned to object selection.`] };
    }
    if (clean.name === 'OFFSET' && (clean.entityIds?.length ?? 0) > 0) {
      const distVal = clean.numbers?.[0] ?? doc.settings.offsetDist ?? (doc.settings.units === 'in' ? 0.5 : 10);
      const layerMode = resolveOffsetLayerMode(clean.offsetLayer);
      return {
        nextState: { ...offsetStep0State(clean, distVal, layerMode, 'select'), stepUndoStack: undefined },
        inCommandStepUndo: true,
        logs: ['OFFSET: First pick cleared.'],
      };
    }
    if (clean.name === 'OFFSET' && clean.mode === 'LAYER') {
      const distVal = clean.numbers?.[0] ?? doc.settings.offsetDist ?? (doc.settings.units === 'in' ? 0.5 : 10);
      const layerMode = resolveOffsetLayerMode(clean.offsetLayer);
      return {
        nextState: { ...offsetStep0State(clean, distVal, layerMode, 'selectOrDistance'), stepUndoStack: undefined },
        inCommandStepUndo: true,
        logs: ['OFFSET: Returned to object selection.'],
      };
    }
    if (clean.name === 'PLACEBLOCK' && (clean.mode === 'ROTATE_INPUT' || clean.mode === 'SCALE_INPUT')) {
      const [sx = 1, sy = sx, rot = 0] = clean.numbers ?? [];
      return {
        nextState: {
          ...clean,
          mode: 'PLACE',
          prompt: placeBlockPrompt(clean.pendingText ?? '', sx, sy, rot, clean.step ?? 0),
          options: PLACEBLOCK_OPTIONS,
          stepUndoStack: undefined,
        },
        inCommandStepUndo: true,
        logs: ['PLACEBLOCK: Returned to object selection.'],
      };
    }
    if (clean.name === 'MVIEW' && clean.points.length > 0) {
      return {
        nextState: { ...clean, step: 0, points: [], basePoint: null, stepUndoStack: undefined },
        inCommandStepUndo: true,
        logs: ['MVIEW: First pick cleared.'],
      };
    }
    if (clean.name.startsWith('GC') && clean.step >= 1 && (clean.entityIds?.length ?? 0) > 0) {
      return {
        nextState: { ...clean, step: 0, entityIds: [], clickPoints: [], options: [], stepUndoStack: undefined },
        inCommandStepUndo: true,
        logs: [`${state.name}: First pick cleared.`],
      };
    }

    // 2. Undo the last committed edit made inside this running command and stay active with the same options.
    const history = clean.commandUndoHistory;
    if (history && history.length > 0) {
      const entry = history[history.length - 1];
      const nextUndo = history.slice(0, -1);
      const nextRedo = clean.commandRedoHistory ? [...clean.commandRedoHistory, entry] : [entry];
      const restored = applyCommandProgress(
        {
          ...clean,
          commandUndoHistory: nextUndo.length ? nextUndo : undefined,
          commandRedoHistory: nextRedo,
        },
        entry.before,
      );
      return {
        nextState: restored,
        undoRedo: 'undo',
        logs: [repeatingEditUndoLog(state.name)],
      };
    }

    // 3. No committed edits left: pop universal stepUndoStack (e.g. COPY base point -> SELECT -> unpick).
    const poppedRepeat = popStepUndoEntry(clean);
    if (poppedRepeat) return poppedRepeat;

    // Fallback clear for synthetic states constructed without stepUndoStack.
    if (clean.name === 'COPY' && clean.points.length > 0) {
      return {
        nextState: { ...clean, step: 0, points: [], basePoint: null, prompt: 'COPY Specify base point:' },
        inCommandStepUndo: true,
        logs: ['COPY: Base point cleared.'],
      };
    }
    if (clean.name === 'XLINE' && clean.points.length > 0) {
      return {
        nextState: {
          ...clean,
          step: 0,
          points: [],
          basePoint: null,
          prompt: 'XLINE Specify point or [Hor/Ver/Ang]:',
          options: [
            { label: 'Hor', keyword: 'H' },
            { label: 'Ver', keyword: 'V' },
            { label: 'Ang', keyword: 'A' },
          ],
        },
        inCommandStepUndo: true,
        logs: ['XLINE: Base point cleared.'],
      };
    }
    if (clean.name === 'RAY' && clean.points.length > 0) {
      return {
        nextState: { ...clean, step: 0, points: [], basePoint: null, prompt: 'RAY Specify start point:' },
        inCommandStepUndo: true,
        logs: ['RAY: Base point cleared.'],
      };
    }
    if (clean.name === 'MATCHPROP' && (clean.entityIds?.length ?? 0) > 0) {
      return {
        nextState: { ...clean, step: 0, entityIds: [], prompt: 'MATCHPROP Select source object:' },
        inCommandStepUndo: true,
        logs: ['MATCHPROP: First pick cleared.'],
      };
    }

    // 4. Nothing to undo inside this command: stay active without modifying earlier drawing history.
    return {
      nextState: clean,
      inCommandStepUndo: true,
      logs: [`${state.name}: Nothing to undo in this command. Press Esc to exit.`],
    };
  }

  // Universal step undo for all multi-step commands (MIRROR, ROTATE, MOVE, STRETCH, ARRAY/-ARRAY, BREAK,
  // drawing commands, dimension commands, inquiry/select/parametric commands).
  const popped = popStepUndoEntry(clean);
  if (popped) return popped;

  // Nothing to undo inside this command: stay active with a short notice without touching earlier drawing history.
  return {
    nextState: clean,
    inCommandStepUndo: true,
    logs: [`${state.name}: Nothing to undo in this command. Press Esc to exit.`],
  };
}

/** Execute Ctrl+Z / Undo button while an active command supports in-command undo. */
export function undoActiveCommand(
  state: ActiveCommandState,
  doc: CadDocument,
  cursorWorld: Point2D | null,
  pickTol: number,
  prevSelectionIds?: Set<string>,
): CommandActionResult {
  const direct = tryHandleInCommandUndo(state, doc, true);
  if (direct) return withCornerNotice(state, direct);
  return handleCommandInput(state, 'U', doc, cursorWorld, pickTol, prevSelectionIds);
}

export function handleCommandPoint(
  state: ActiveCommandState,
  worldPt: Point2D,
  doc: CadDocument,
  pickTol: number,
  pointMeta?: CommandPointMeta,
): CommandActionResult {
  // A click while HATCH asks for the pattern's scale or angle keeps the values and picks the area.
  if (state.name === 'HATCH' && isHatchPatternSizeMode(state.mode)) state = { ...state, mode: undefined, prompt: hatchPickPrompt(state) };
  return withDefaultUndoLabel(
    state.name,
    withCommandUndoTracking(
      state,
      withEraseSession(state, checkEditedEdges(state, doc, withCornerNotice(state, handleCommandPointInner(state, worldPt, doc, pickTol, pointMeta)))),
    ),
    state,
  );
}

/**
 * One ERASE command is one erase for OOPS, however its objects were picked: clicked one at a time (each click erases
 * at once), by window, or by a keyword after some clicks. The command remembers how many objects it has erased, and
 * every later erase in it is added to the OOPS buffer instead of replacing it (erase-oops-alt).
 */
function withEraseSession(state: ActiveCommandState, res: CommandActionResult): CommandActionResult {
  if (state.name !== 'ERASE') return res;
  const erased = res.erasedEntities?.length ?? 0;
  const before = state.erasedInCommand ?? 0;
  const next = res.nextState?.name === 'ERASE' && erased > 0
    ? { ...res.nextState, erasedInCommand: (res.nextState.erasedInCommand ?? before) + erased }
    : res.nextState;
  if (erased === 0 || before === 0) return next === res.nextState ? res : { ...res, nextState: next };
  return { ...res, nextState: next, appendErased: true };
}

function handleCommandPointInner(
  state: ActiveCommandState,
  worldPt: Point2D,
  doc: CadDocument,
  pickTol: number,
  pointMeta?: CommandPointMeta,
): CommandActionResult {
  if (isDrawOrderRefStep(state)) {
    const picked = pickEntityAt(doc, worldPt, pickTol, (e) => isEntityVisible(e, doc));
    return handleDrawOrderPick(state, picked)!;
  }
  const layerMergePt = tryHandleLayerMergePoint(state, worldPt, doc, pickTol);
  if (layerMergePt) return layerMergePt;
  const xrefLayerPt = tryHandleXrefLayerPickPoint(state, worldPt, doc, pickTol);
  if (xrefLayerPt) return xrefLayerPt;
  const layerPickPt = tryHandleLayerPickPoint(state, worldPt, doc, pickTol);
  if (layerPickPt) return layerPickPt;
  const arrayPt = handleArrayPromptPoint(state, worldPt, doc, pickTol);
  if (arrayPt) return arrayPt;
  if (state.name === 'ROTATE') {
    if (state.mode === 'REF_BASE') {
      return {
        nextState: {
          ...state, mode: 'REF_SECOND', basePoint: worldPt,
          prompt: 'ROTATE 1/2 · Pick second reference point or type degrees + Enter',
          promptDa: 'ROTATE 1/2 · Vælg andet referencepunkt eller skriv grader + Enter',
        },
      };
    }
    if (state.mode === 'REF_SECOND') {
      const first = state.basePoint!;
      if (dist(first, worldPt) <= 1e-9) {
        return { nextState: state, logs: ['ROTATE: Pick a different second point to define a direction.'] };
      }
      const degrees = normalizeAngle(angleBetweenPoints(first, worldPt)) * RAD2DEG;
      return rotateTarget(state, degrees, doc.settings.precision);
    }
    if (state.mode === 'REF_NEW' && dist(state.points[0], worldPt) <= 1e-9) {
      return { nextState: state, logs: ['ROTATE: Pick a direction away from the base point.'] };
    }
  }

  // COUNT / BOM table placement on canvas (AGENTS.md §7.2: ghost preview + OSNAP, never dumped at the view centre)
  if (state.name === 'PLACETABLE') {
    const tpl = state.pendingEntity;
    if (!tpl || tpl.type !== 'table') return { nextState: null, logs: ['PLACETABLE: Nothing to place.'] };
    const label = state.pendingText ?? 'Table';
    const ent: TableEntity = { ...structuredClone(tpl), id: createId(), layer: doc.currentLayer || '0', position: { x: worldPt.x, y: worldPt.y } };
    return {
      nextState: null,
      docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
      pushUndo: true,
      selection: new Set([ent.id]),
      logs: [`${label} placed at (${worldPt.x.toFixed(2)}, ${worldPt.y.toFixed(2)}) — Ctrl+Z to undo.`],
    };
  }

  // Canvas-first annotation placement (TABLE / FIELD / TOLERANCE / DATALINK ghost) and QDIM dimension-line pick
  const annotatePt = tryHandleAnnotatePoint(state, worldPt, doc, pickTol);
  if (annotatePt) return annotatePt;
  const sheetPt = tryHandleSheetCommandPoint(state, worldPt, doc);
  if (sheetPt) return sheetPt;
  // Interactive Symbol & Block Canvas Placement (click to stamp, OSNAP + live ghost preview!)
  // While FROM or M2P is building the point, the shared modifier handling below takes the click first.
  if (state.name === 'PLACEBLOCK' && !state.pointModifier) {
    if (doc.activeSpace !== 'model') {
      return { nextState: null, logs: ['PLACEBLOCK: Switch to Model Space before placing blocks or symbols.'] };
    }
    const blockName = state.pendingText ?? '';
    if (state.mode === 'NORTH_BASE') {
      return { nextState: { ...state, mode: 'NORTH_DIRECTION', basePoint: worldPt, points: [worldPt] } };
    }
    if (state.mode === 'NORTH_DIRECTION' && state.basePoint) {
      const base = state.basePoint;
      if (base.x === worldPt.x && base.y === worldPt.y) return { nextState: state };
      const angle = northDirection(base, worldPt) - ucsRotation(doc.ucs);
      const numbers = [state.numbers![0], state.numbers![1], angle / DEG2RAD];
      return handleCommandPoint({ ...state, mode: 'PLACE', points: [], numbers }, base, doc, pickTol);
    }
    const blockDef = state.pendingBlockDefs?.[blockName] ?? doc.blocks[blockName] ?? state.pendingBlockDef;
    if (!blockName || !blockDef) {
      return { nextState: null, logs: [`PLACEBLOCK: Block "${blockName}" no longer exists in drawing.`] };
    }
    const sx = state.numbers?.[0] ?? 1;
    const sy = state.numbers?.[1] ?? sx;
    const rotDeg = state.numbers?.[2] ?? 0;
    const finish = isSurfaceFinish(blockDef) && !pointMeta?.typedPoint
      ? surfacePlacement(doc, worldPt, pickTol, pointMeta?.pointer) : undefined;
    if (finish) worldPt = finish.position;
    const rotation = finish?.rotation ?? (rotDeg * DEG2RAD + ucsRotation(doc.ucs));
    const placedAngle = finish ? Number(((rotation - ucsRotation(doc.ucs)) / DEG2RAD).toFixed(4)) : rotDeg;
    // From the INSERT dialog the copy gets the values typed there (then the last ones typed in the value box).
    const attributes = state.blockValues ? newCopyValues(blockDef, state.blockValues.values) : attributeDefaultValues(blockDef.attDefs);
    // Electrical symbols get the next free reference designator (F1, S1, H1, H2 …) instead of "H?"
    const designatorPrefix = attributes && attributes.TAG?.endsWith('?') ? getDesignatorPrefix(blockDef) : null;
    const shared = designatorPrefix && contactReference(doc, blockName, state.relayTag);
    const designator = shared || (designatorPrefix ? nextFreeDesignator(doc, designatorPrefix) : null);
    if (attributes && designator) attributes.TAG = designator;
    const ins: InsertEntity = {
      ...makeBaseProps(doc),
      type: 'insert',
      blockName,
      position: { x: worldPt.x, y: worldPt.y },
      scaleX: sx,
      scaleY: sy,
      rotation,
      ...(attributes ? { attributes } : {}),
    };
    if (state.fromSymbolLibrary && designator) orientLibraryTag(ins, blockDef);
    const placedCount = (state.step ?? 0) + 1;
    const pendingDef = state.pendingBlockDef;
    // insert-feltvaerdier-01: the first copy has the dialog's values; each further copy gets a value box at it.
    const surface = state.fromSymbolLibrary && isSurfaceFinish(blockDef);
    const blockValues = state.blockValues ?? (surface ? { ask: true, values: {} } : undefined);
    const askNow = blockValues?.ask && (surface || placedCount > 1) && perCopyBlockFields(blockDef).length > 0;
    const extraDefs = state.pendingBlockDefs;
    const extraLayers = state.pendingLayers;
    const placement = state.fromSymbolLibrary ? openingPlacement(doc, ins, blockDef) : undefined;
    if (placement?.overlap) {
      const summary = historyLine('This overlaps an existing opening. Choose another spot on the wall.');
      return { nextState: state, logs: [summary], outcome: { cmd: state.name, summary, tone: 'warn', zero: true } };
    }
    // Give the wall-specific guidance first, even when OSNAP hits the exact same opening.
    // Zoomed far out, OSNAP can pull a click onto an existing stamp's insertion point — never stack an identical
    // copy (same symbol, point, rotation and scale) there, whether it was placed now or earlier. Overlaps with a
    // different symbol, rotation or scale, and unsnapped clicks, stay possible.
    if (finish || pointMeta?.endSnap?.kind) {
      const dupTol = Math.max(1e-9, pickTol * 1e-3);
      const same = (e: CadEntity) =>
        e.type === 'insert' &&
        e.blockName === blockName &&
        Math.abs(e.position.x - worldPt.x) < dupTol &&
        Math.abs(e.position.y - worldPt.y) < dupTol &&
        // same angle modulo a full turn (0° and 360° stack exactly)
        Math.abs(Math.atan2(Math.sin((e.rotation ?? 0) - rotation), Math.cos((e.rotation ?? 0) - rotation))) < 1e-9 &&
        e.scaleX === sx &&
        e.scaleY === sy;
      if (doc.entities.some(same)) {
        return {
          nextState: state,
          logs: [`PLACEBLOCK: Skipped — OSNAP pulled this click onto an identical symbol already there. Zoom in, or press F3 to turn OSNAP off.`],
        };
      }
    }
    if (placement && (isEntityLocked(placement.ins,doc) || !isEntityVisible(placement.ins,doc))) {
      return { nextState: state, logs: ['WALLOPENING: That door/window is on a locked layer — unlock it first.'] };
    }
    const addCopy = (d: CadDocument): CadDocument => {
      // Register symbol block definition atomically with first stamp so Esc never leaks orphan blocks & Ctrl+Z undoes cleanly!
      let blocks = d.blocks[blockName] ? d.blocks : { ...d.blocks, [blockName]: { ...(pendingDef ?? blockDef), name: blockName } };
      for (const [n, def] of Object.entries(extraDefs ?? {})) {
        if (blocks[n] !== def) blocks = { ...blocks, [n]: def };
      }
      const missing = (extraLayers ?? []).filter((l) => !d.layers.some((x) => x.name.toLowerCase() === l.name.toLowerCase()));
      return {
        ...d,
        blocks,
        ...(missing.length ? { layers: [...d.layers, ...missing] } : {}),
        entities: [...d.entities, placement?.ins ?? ins],
      };
    };
    const placed = placement ? cutPlacedOpening(addCopy(doc), placement) : undefined;
    // Where the copy really is (on a wall: on its centre line), for the message and for the next @dx,dy.
    const at = placement?.ins.position ?? worldPt;
    return {
      nextState: {
        ...state,
        step: placedCount,
        blockValues,
        mode: askNow ? PLACEBLOCK_FIELD_VALUES : 'PLACE',
        entityIds: askNow ? [ins.id] : undefined,
        basePoint: at,
        prompt: placeBlockPrompt(blockName, sx, sy, rotDeg, placedCount),
      },
      docPatch: (d) => {
        if (!placement) return addCopy(d);
        return d === doc && placed ? placed.doc : cutPlacedOpening(addCopy(d), placement).doc;
      },
      pushUndo: true,
      selection: new Set([ins.id]),
      ...(placed?.failed
        ? { logs: [historyLine('Symbol placed. No opening cut. Check the wall or use Wall Opening.', {})] }
        : { logs: [`PLACEBLOCK: Placed "${siteBlockLabel(blockName)}"${designator ? ` ${designator}` : ''} at (${at.x.toFixed(2)}, ${at.y.toFixed(2)}), rot ${displayNorthAngle(blockName, placedAngle)}°, scale ${formatScaleLabel(sx, sy)}.`] }),
    };
  }

  // Verb-first Interactive 2D Constraint Object Picking on Canvas (GEOMCONSTRAINT / DIMCONSTRAINT)
  if (state.name === 'CONSTRAIN_PICK') {
    if (doc.activeSpace !== 'model') {
      return { nextState: null, logs: [`CONSTRAINT: ${paramMsg('pickModel')}`] };
    }
    if (doc.activeTraceId) {
      return { nextState: null, logs: [`CONSTRAINT (TRACE): ${paramMsg('pickTrace')}`] };
    }
    let spec: InteractiveConstraintPickSpec | null = null;
    try {
      spec = state.pendingText ? (JSON.parse(state.pendingText) as InteractiveConstraintPickSpec) : null;
    } catch {
      spec = null;
    }
    if (!spec) return { nextState: null, logs: [`CONSTRAINT: ${paramMsg('pickCancelled')}`] };
    const bounds = getConstraintEntityBounds(spec.category, spec.kind);
    const label = constraintKindName(spec.kind);
    const hit = pickEntityAt(doc, worldPt, pickTol);
    if (!hit) {
      return { nextState: state, logs: [paramMsg('pickNone', { label })] };
    }
    if (isEntityLocked(hit, doc)) {
      return { nextState: state, logs: [paramMsg('pickLocked', { label })] };
    }
    const existing = state.entityIds ?? [];
    if (existing.includes(hit.id)) {
      return { nextState: state, logs: [paramMsg('pickAgain', { label })] };
    }
    const nextIds = [...existing, hit.id];
    const byId = new Map(doc.entities.map((e) => [e.id, e]));
    const pickedEntities = nextIds.map((id) => byId.get(id)).filter((e): e is CadEntity => Boolean(e));
    const partialCheck = validateConstraintEntities(pickedEntities, spec.category, spec.kind, false);
    if (!partialCheck.ok) {
      return {
        nextState: state,
        logs: [paramMsg('pickInvalid', { label, reason: partialCheck.reason ?? '' })],
      };
    }
    if (nextIds.length < bounds.max) {
      const canApplyNow = nextIds.length >= bounds.min && validateConstraintEntities(pickedEntities, spec.category, spec.kind, true).ok;
      const nextSlot = paramMsg(nextIds.length === 1 ? 'tSecond' : spec.kind === 'symmetric' ? 'tAxis' : 'tThird');
      return {
        nextState: {
          ...state,
          step: nextIds.length,
          entityIds: nextIds,
          prompt: canApplyNow
            ? paramMsg('pickReady', { label, n: nextIds.length, target: nextSlot })
            : paramMsg('pickTarget', { label, target: nextSlot, n: nextIds.length, min: bounds.min }),
          options: canApplyNow
            ? [
                { label: paramMsg('chipApply'), keyword: 'APPLY' },
                { label: paramMsg('chipCancel'), keyword: 'CANCEL' },
              ]
            : [{ label: paramMsg('chipCancel'), keyword: 'CANCEL' }],
        },
        selection: new Set(nextIds),
        logs: [paramMsg('pickedType', { label, type: entityTypeName(hit.type) })],
      };
    }
    // No value given (Builder value untouched, nothing selected beforehand): lock what the picked objects measure.
    const resolvedSpec = withMeasuredExpression(doc, spec, nextIds);
    const outcome = tryApplyConstraintSafely(doc, {
      category: resolvedSpec.category,
      kind: resolvedSpec.kind,
      entityIds: nextIds,
      expression: resolvedSpec.expression,
      parameterName: resolvedSpec.parameterName,
      overwriteExistingParam: resolvedSpec.overwriteExistingParam,
    });
    if (!outcome.ok) {
      return {
        nextState: conflictResolveState(label, doc, { spec: resolvedSpec, entityIds: nextIds }, outcome.removableIds),
        logs: [`${label}: ${outcome.warning ?? ''}`],
      };
    }
    const solvedDoc = outcome.doc;
    return {
      nextState: null,
      docPatch: () => solvedDoc,
      preSolved: true,
      pushUndo: true,
      selection: new Set(nextIds),
      logs: [paramMsg('pickApplied', { label, n: nextIds.length })],
    };
  }

  if (state.name === 'PEDIT' && state.step === -1) {
    const hit = pickEntityAt(doc, worldPt, pickTol);
    if (hit?.type !== 'polyline') return { nextState: state, logs: [paramMsg('peditPick')] };
    if (isEntityLocked(hit, doc)) return { nextState: state, logs: [paramMsg('pickLocked', { label: 'PEDIT' })] };
    return startCommand('PEDIT', doc, new Set([hit.id]));
  }

  // A drag box from an empty spot is a Window / Crossing pick (handled below), never a click at its start corner.
  const isPowerBoxPick = isPowerEditSelectState(state) && Boolean(pointMeta?.selectBoxTo);
  const powerPt = isPowerBoxPick ? null : tryHandlePowerEditPoint(state, worldPt, doc, pickTol);
  if (powerPt) return powerPt;
  if (isPowerEditSelectState(state) && state.mode !== 'SELECT') {
    // Window / Crossing corner clicks after W / C: same as typing the corner in world coordinates.
    return handleCommandInput(state, `#${worldPt.x},${worldPt.y}`, doc, worldPt, pickTol);
  }

  // Window / Crossing chosen from the option chips (or typed W / C): two clicks on the canvas give the box.
  if (state.mode === 'SELECT_W' || state.mode === 'SELECT_C') {
    const isCrossing = state.mode === 'SELECT_C';
    const dragEnd = state.name === 'SMARTDIM' && !state.points.length ? pointMeta?.selectBoxTo : undefined;
    if (state.points.length === 0 && !dragEnd) {
      return {
        nextState: { ...state, points: [worldPt], prompt: `${state.name} (${isCrossing ? 'Crossing' : 'Window'}) Specify opposite corner:` },
      };
    }
    const p1 = state.points[0] ?? worldPt;
    const p2 = dragEnd ?? worldPt;
    const removing = Boolean(pointMeta?.shiftKey);
    const boxIds = boxSelectIds(doc, p1, p2, isCrossing);
    const lockedInBox = removing ? [] : boxLockedEntities(doc, p1, p2, isCrossing);
    const resetState: ActiveCommandState = { ...state, mode: 'SELECT', points: [], basePoint: null };
    if (!removing && boxIds.length === 0 && lockedInBox.length > 0) {
      return lockedRefusal(resetState, state.name, splitLocked(doc, lockedInBox));
    }
    const set = new Set(state.entityIds ?? []);
    for (const id of boxIds) {
      if (removing) set.delete(id);
      else set.add(id);
    }
    const arr = Array.from(set);
    return withLockedSkipped({
      nextState: { ...resetState, entityIds: arr, prompt: selectCountPrompt(state, arr.length) },
      selection: set,
      logs: [`${state.name}: ${arr.length} object(s) selected.`],
    }, state.name, lockedInBox.length);
  }

  // Verb-noun object selection step for MOVE/COPY/ROTATE/SCALE/MIRROR/ERASE/ALIGN/JOIN/ARRAY/BLOCK_PICK!
  if (state.mode === 'SELECT') {
    if (pointMeta?.selectBoxTo) {
      const removing = Boolean(pointMeta.shiftKey);
      const boxIds = boxSelectIds(doc, worldPt, pointMeta.selectBoxTo, !!pointMeta.selectBoxCrossing);
      const lockedInBox = removing ? [] : boxLockedEntities(doc, worldPt, pointMeta.selectBoxTo, !!pointMeta.selectBoxCrossing);
      if (!removing && !isPowerBoxPick && boxIds.length === 0 && lockedInBox.length > 0) {
        return lockedRefusal(state, state.name, splitLocked(doc, lockedInBox));
      }
      const set = new Set(state.entityIds ?? []);
      for (const id of boxIds) {
        if (removing) set.delete(id);
        else set.add(id);
      }
      const arr = Array.from(set);
      const boxRes: CommandActionResult = withLockedSkipped({
        nextState: { ...state, entityIds: arr, prompt: selectCountPrompt(state, arr.length) },
        selection: set,
        logs: [`${state.name}: ${arr.length} object(s) selected.`],
      }, state.name, lockedInBox.length);
      return isPowerBoxPick ? filterPowerEditSelection(state, boxRes, doc) : boxRes;
    }
    const selectDoc =
      state.name === 'LIST' && doc.activeSpace !== 'model'
        ? { ...doc, entities: [...spaceEntities(doc)] }
        : doc;
    const current = new Set(state.entityIds ?? []);
    const removing = Boolean(pointMeta?.shiftKey);
    const hit = removing
      ? (pickEntityAt(selectDoc, worldPt, pickTol, (e) => current.has(e.id)) ?? pickEntityAt(selectDoc, worldPt, pickTol))
      : pickEntityAt(selectDoc, worldPt, pickTol);
    if (hit && state.name === 'UNFOLD') {
      return { nextState: null, selection: new Set([hit.id]), openDialog: 'unfold' };
    }
    if (!hit && state.name === 'SMARTDIM') {
      return { nextState: { ...state, mode: 'SELECT_W', points: [worldPt],
        prompt: 'Click the opposite corner to select objects fully inside the box.' } };
    }
    if (!hit && state.name === 'TCOUNT') {
      return { nextState: { ...state, mode: 'SELECT_W', points: [worldPt],
        prompt: 'TCOUNT (Window) Specify opposite corner:' } };
    }
    if (!hit && state.name === 'LIST') {
      return {
        nextState: { ...state, prompt: LIST_PICK_PROMPT },
        logs: ['LIST: No object here. Drag a box or type W for two corners.'],
      };
    }
    if (!hit) return { nextState: state, logs: [`${state.name}: No object at click point. Click object or press Enter when done.`] };
    if (isEntityLocked(hit, doc)) return lockedPick(state, state.name, hit, doc);
    const hitUnit = selectionUnitKey(hit);
    const groupIds = hitUnit
      ? selectDoc.entities.filter((e) => selectionUnitKey(e) === hitUnit && isEntityVisible(e, doc) && !isEntityLocked(e, doc)).map((e) => e.id)
      : [hit.id];
    // SUBTRACT step 2: the shape to cut FROM stays fixed; clicking it again must not swap the roles.
    if (state.name === 'SUBTRACT' && state.entityIds?.[0] && groupIds.includes(state.entityIds[0])) {
      return {
        nextState: state,
        logs: ['SUBTRACT: That is the shape you cut FROM (picked first). Click the hole(s), or Esc to start over.'],
      };
    }
    for (const id of groupIds) {
      if (removing) current.delete(id);
      else current.add(id);
    }
    const nextIds = Array.from(current);
    return {
      nextState: {
        ...state,
        entityIds: nextIds,
        prompt:
          state.name === 'SMARTDIM' ? smartSelectionPrompt(nextIds.length)
          : state.name === 'ERASE' ? eraseSelectionPrompt(nextIds.length)
          : v3SelectPrompt(state, nextIds.length) ??
            `${state.name} (${nextIds.length} selected) Click more objects or press Enter to continue:`,
      },
      selection: current,
    };
  }

  // Handle active transparent point modifiers (M2P / MTP / FROM)
  if (state.pointModifier) {
    const mod = state.pointModifier;
    if (mod.kind === 'm2p') {
      if (!mod.firstPoint) {
        return {
          nextState: {
            ...state,
            pointModifier: { ...mod, firstPoint: worldPt },
            basePoint: worldPt,
            prompt: 'M2P Specify second point of midpoint:',
          },
          logs: [`M2P first point: (${worldPt.x.toFixed(doc.settings.precision)}, ${worldPt.y.toFixed(doc.settings.precision)})`],
        };
      }
      const mid = modifierTarget(mod, worldPt);
      const restored = clearCommandPointModifier(state)!;
      return handleCommandPoint(restored, mid, doc, pickTol, {
        inferredPreviews: [],
        suppressConstraints: pointMeta?.suppressConstraints,
        exactAxisHVOnly: true,
        typedPoint: true,
      });
    }
    if (mod.kind === 'from') {
      if (!mod.firstPoint) {
        return {
          nextState: {
            ...state,
            pointModifier: { ...mod, firstPoint: worldPt },
            basePoint: worldPt,
            prompt: 'FROM Enter offset (@dx,dy) or pick offset point:',
          },
          logs: [`FROM base point: (${worldPt.x.toFixed(doc.settings.precision)}, ${worldPt.y.toFixed(doc.settings.precision)})`],
        };
      }
      const restored = clearCommandPointModifier(state)!;
      return handleCommandPoint(restored, worldPt, doc, pickTol, {
        inferredPreviews: [],
        suppressConstraints: pointMeta?.suppressConstraints,
        ...(pointMeta?.exactAxisHVOnly || pointMeta?.typedPoint ? { exactAxisHVOnly: true, typedPoint: true } : {}),
      });
    }
  }

  const bxPt = tryHandleBlockXrefPoint(state, worldPt, doc, pickTol);
  if (bxPt) return bxPt;
  const sketchDimPt = tryHandleSketchDimPoint(state, worldPt, doc, pickTol);
  if (sketchDimPt) return sketchDimPt;
  const v3Pt = tryHandleV3CommandPoint(state, worldPt, doc, pickTol, pointMeta);
  if (v3Pt) return v3Pt;
  const v4Pt = tryHandleV4CommandPoint(state, worldPt, doc, pickTol, pointMeta);
  if (v4Pt) return v4Pt;
  const v5Pt = tryHandleV5CommandPoint(state, worldPt, doc, pickTol);
  if (v5Pt) return v5Pt;
  const engravePt = tryHandleEngravePoint(state, worldPt, doc);
  if (engravePt) return engravePt;
  const base = () => makeBaseProps(doc);
  const prec = doc.settings.precision;

  switch (state.name) {
    case 'ZOOM': {
      if (state.step === 0) {
        return {
          nextState: { ...state, step: 1, points: [worldPt], basePoint: worldPt, prompt: 'ZOOM Specify opposite corner:' },
        };
      }
      // Model Space refuses only a window whose corners are one point (two clicks on one spot, or OSNAP pulling both
      // corners together). Every other window is shown, at most as close as the coordinates allow: the bound
      // depends on where the window is, never on the current zoom (viewLimits.ts, zoom-meget-smaa-dele-01).
      const dxw = Math.abs(worldPt.x - state.points[0].x), dyw = Math.abs(worldPt.y - state.points[0].y);
      // Paper Space zooms only windows over 8 units each way (the canvas ignores smaller ones): same rule here
      const tooSmall = doc.activeSpace !== 'model' ? dxw <= 8 || dyw <= 8 : isPointWindow(state.points[0], worldPt);
      if (tooSmall) {
        return {
          nextState: { ...state, prompt: 'ZOOM Specify opposite corner (drag the window larger):' },
          logs: ['ZOOM: The window is too small — pick the opposite corner further away (or press F3 if OSNAP pulled both corners to the same point).'],
        };
      }
      return {
        nextState: null,
        zoomAction: { window: [state.points[0], worldPt] },
        logs: ['Zoomed to window.'],
      };
    }

    case 'LINE': {
      if (state.points.length === 0) {
        const startSnap0 = pointMeta?.suppressConstraints ? null : (pointMeta?.endSnap ?? null);
        const sup0 = Boolean(pointMeta?.suppressConstraints);
        const typed0 = Boolean(pointMeta?.typedPoint);
        return {
          nextState: {
            ...state,
            step: 1,
            points: [worldPt],
            basePoint: worldPt,
            startSnap: startSnap0,
            startWasTyped: typed0,
            suppressedVertices: sup0 ? [0] : [],
            lineStartSuppressedHistory: [sup0],
            lineStartSnapHistory: [startSnap0],
            lineStartTypedHistory: [typed0],
            lineSegmentIds: [],
            lineOriginPoint: { x: worldPt.x, y: worldPt.y },
            prompt: 'LINE Specify next point or [Undo]:',
            options: [{ label: 'Undo', keyword: 'U' }],
          },
        };
      }
      const prev = state.points[state.points.length - 1];
      if (dist(prev, worldPt) < 1e-6) {
        return { nextState: state, logs: ['LINE: Zero-length segment ignored — specify a distinct next point.'] };
      }
      const seg: LineEntity = { ...base(), type: 'line', p1: prev, p2: worldPt };
      const pts = [...state.points, worldPt];
      const segMeta: CommandPointMeta = {
        ...pointMeta,
        startSnap: pointMeta?.startSnap ?? state.startSnap ?? null,
        startExactTol: Boolean(state.startWasTyped),
        endExactTol: Boolean(pointMeta?.typedPoint),
        suppressedVertexIndices: state.suppressedVertices?.length ? new Set(state.suppressedVertices) : undefined,
      };
      // For the next chained segment, propagate direct endpoint snap to this newly created segment (scales past >400 entities)
      const nextChainSnap: SnapResult | null = pointMeta?.suppressConstraints
        ? null
        : {
            kind: 'endpoint',
            point: worldPt,
            label: 'Endpoint',
            guides: [],
            entityId: seg.id,
            pointIndex: 1,
          };
      const supNext = Boolean(pointMeta?.suppressConstraints);
      const typedNext = Boolean(pointMeta?.typedPoint);
      return {
        nextState: {
          ...state,
          step: pts.length,
          points: pts,
          basePoint: worldPt,
          startSnap: nextChainSnap,
          startWasTyped: typedNext,
          suppressedVertices: supNext ? [0] : [],
          lineStartSuppressedHistory: [...(state.lineStartSuppressedHistory ?? [false]), supNext],
          lineStartSnapHistory: [...(state.lineStartSnapHistory ?? [null]), nextChainSnap],
          lineStartTypedHistory: [...(state.lineStartTypedHistory ?? [false]), typedNext],
          lineSegmentIds: [...(state.lineSegmentIds ?? []), seg.id],
          prompt: 'LINE Specify next point or [Close/Undo]:',
          options: [
            ...(pts.length >= 3 ? [{ label: 'Close', keyword: 'C' }] : []),
            { label: 'Undo', keyword: 'U' },
          ],
        },
        docPatch: (d) => appendEntityWithInferredConstraints(d, seg, segMeta),
        pushUndo: true,
      };
    }

    case 'PLINE': {
      const verts = [...(state.polyVerts ?? [])];
      if (verts.length === 0) {
        return {
          nextState: {
            ...state,
            ...polylineGuidance(1, 'line'),
            mode: 'line',
            polyVerts: [{ x: worldPt.x, y: worldPt.y }],
            basePoint: worldPt,
            startSnap: pointMeta?.suppressConstraints ? null : (pointMeta?.endSnap ?? null),
            startWasTyped: Boolean(pointMeta?.typedPoint),
            inferredPreviews:
              !pointMeta?.suppressConstraints && pointMeta?.inferredPreviews ? [...pointMeta.inferredPreviews] : [],
            suppressedSegments: [],
            suppressedVertices: pointMeta?.suppressConstraints ? [0] : [],
            plineSegDims: [],
            plineExactAxisSegments: [],
            plineTypedVertices: pointMeta?.typedPoint ? [0] : [],
          },
        };
      }
      const lastIdx = verts.length - 1;
      const ask = state.plineAsk;
      // Arc choices that wait for a point first: the center or the second point on the arc.
      if (ask === 'CE' || ask === 'S2') {
        if (dist(verts[lastIdx], worldPt) < 1e-6) {
          return { nextState: state, logs: [ask === 'CE' ? 'PLINE: The center must be away from the current point.' : 'PLINE: Pick the second point away from the current point.'] };
        }
        return { nextState: polylineAskState(state, ask === 'CE' ? 'CE_END' : 'S_END', ask === 'CE' ? { center: worldPt } : { second: worldPt }) };
      }
      if (ask && ask !== 'R_END' && ask !== 'CE_END' && ask !== 'AN_END' && ask !== 'S_END') {
        // Width, radius or angle: a click is no answer here.
        return { nextState: state, logs: [ask === 'R' ? 'PLINE: Enter a radius greater than 0.' : ask === 'AN' ? 'PLINE: Enter an included angle between -360 and 360, not 0.' : 'PLINE: Enter a width of 0 or more.'] };
      }
      const pending = ask ? plinePendingArc(ask, state.plineArcData, verts, worldPt) : null;
      if (ask && !pending) {
        return {
          nextState: state,
          logs: [ask === 'R_END'
            ? 'PLINE: That endpoint is more than twice the radius away. Pick a nearer point or type R for a larger radius.'
            : ask === 'S_END' ? 'PLINE: The three points are on one line. Pick an end point off that line.'
              : 'PLINE: Zero-length segment ignored — specify a distinct next point.'],
        };
      }
      if (pending && dist(pending.end, worldPt) > 1e-6) {
        // The arc choice moved the endpoint (Center): a snap at the clicked point must not tie the new vertex.
        worldPt = pending.end;
        pointMeta = { suppressConstraints: true };
      }
      // Same rule as LINE: a point on top of the last vertex would add a zero-length segment (gns-tegn-01).
      if (dist(verts[lastIdx], worldPt) < 1e-6) {
        return { nextState: state, logs: ['PLINE: Zero-length segment ignored — specify a distinct next point.'] };
      }
      if (pending) {
        verts[lastIdx] = { ...verts[lastIdx], bulge: Math.abs(pending.bulge) < 1e-9 ? 0 : pending.bulge };
      } else if (state.mode === 'arc') {
        // Smooth tangent arc from the previous direction, or a 90° counter-clockwise curve to start with.
        verts[lastIdx] = { ...verts[lastIdx], bulge: plineTangentBulge(verts, worldPt) };
      }
      // Width / Halfwidth: the segment gets the set start and end width; the end width carries on (as AutoCAD).
      if (state.plineWidth) {
        verts[lastIdx] = { ...verts[lastIdx], startWidth: state.plineWidth[0], endWidth: state.plineWidth[1] };
      }
      verts.push({ x: worldPt.x, y: worldPt.y });
      const newVertIdx = verts.length - 1;
      const nextPreviews = [
        ...(state.inferredPreviews ?? []),
        ...(pointMeta?.suppressConstraints ? [] : (pointMeta?.inferredPreviews ?? [])),
      ];
      // Also preserve explicit endpoint/node/center snap at intermediate/final vertex if preview wasn't passed (e.g. scripted/direct click)
      if (
        !pointMeta?.suppressConstraints &&
        pointMeta?.endSnap?.entityId &&
        (pointMeta.endSnap.kind === 'endpoint' || pointMeta.endSnap.kind === 'node' || pointMeta.endSnap.kind === 'center') &&
        !nextPreviews.some(
          (p) =>
            p.kind === 'coincident' &&
            p.targetEntityId === pointMeta?.endSnap?.entityId &&
            p.sourcePointIndex === newVertIdx,
        )
      ) {
        nextPreviews.push({
          kind: 'coincident',
          glyph: '◎',
          label: 'Coincident',
          anchorWorld: worldPt,
          targetEntityId: pointMeta.endSnap.entityId,
          targetPointIndex: pointMeta.endSnap.kind === 'center' ? 2 : pointMeta.endSnap.pointIndex,
          sourcePointIndex: newVertIdx,
        });
      } else if (
        !pointMeta?.suppressConstraints &&
        pointMeta?.typedPoint &&
        !pointMeta.endSnap &&
        doc.settings.inferConstraints
      ) {
        // When a typed PLINE vertex lands on an existing endpoint/node within exact 1e-6, attach coincidence matching LINE 1:1!
        const exactHit = findCoincidentTarget(doc, worldPt, 1e-6);
        if (
          exactHit &&
          !nextPreviews.some(
            (p) =>
              p.kind === 'coincident' &&
              p.targetEntityId === exactHit.entity.id &&
              p.sourcePointIndex === newVertIdx,
          )
        ) {
          nextPreviews.push({
            kind: 'coincident',
            glyph: '◎',
            label: 'Coincident',
            anchorWorld: worldPt,
            targetEntityId: exactHit.entity.id,
            targetPointIndex: exactHit.pointIndex,
            sourcePointIndex: newVertIdx,
          });
        }
      }
      const nextSuppressed = pointMeta?.suppressConstraints
        ? [...(state.suppressedSegments ?? []), lastIdx]
        : [...(state.suppressedSegments ?? [])];
      const nextSuppressedVerts = pointMeta?.suppressConstraints
        ? [...(state.suppressedVertices ?? []), newVertIdx]
        : [...(state.suppressedVertices ?? [])];
      const hasTypedLen = pointMeta?.autoDim?.length !== undefined && pointMeta.autoDim.length > 1e-6;
      const hasTypedAng = pointMeta?.autoDim?.angleDeg !== undefined;
      const nextDims =
        !pointMeta?.suppressConstraints && (hasTypedLen || hasTypedAng) && state.mode !== 'arc'
          ? [
              ...(state.plineSegDims ?? []),
              {
                segIndex: lastIdx,
                ...(hasTypedLen ? { length: pointMeta!.autoDim!.length } : {}),
                ...(hasTypedAng ? { angleDeg: pointMeta!.autoDim!.angleDeg } : {}),
              },
            ]
          : [...(state.plineSegDims ?? [])];
      const nextExactAxisSegs =
        pointMeta?.exactAxisHVOnly && state.mode !== 'arc'
          ? [...(state.plineExactAxisSegments ?? []), lastIdx]
          : [...(state.plineExactAxisSegments ?? [])];
      const nextTypedVerts = pointMeta?.typedPoint
        ? [...(state.plineTypedVertices ?? []), newVertIdx]
        : [...(state.plineTypedVertices ?? [])];
      return {
        nextState: {
          ...state,
          ...polylineGuidance(verts.length, state.mode),
          numbers: undefined,
          ...(state.plineWidth ? { plineWidth: [state.plineWidth[1], state.plineWidth[1]] as [number, number] } : {}),
          polyVerts: verts,
          basePoint: worldPt,
          inferredPreviews: nextPreviews,
          suppressedSegments: nextSuppressed,
          suppressedVertices: nextSuppressedVerts,
          plineSegDims: nextDims,
          plineExactAxisSegments: nextExactAxisSegs,
          plineTypedVertices: nextTypedVerts,
        },
      };
    }

    case 'CIRCLE': {
      const mode = state.mode ?? 'CR';
      if (mode === 'CR' || mode === 'CD') {
        if (state.points.length === 0) {
          return {
            nextState: {
              ...state,
              step: 1,
              points: [worldPt],
              basePoint: worldPt,
              startSnap: pointMeta?.suppressConstraints ? null : (pointMeta?.endSnap ?? null),
              startWasTyped: Boolean(pointMeta?.typedPoint),
              suppressedVertices: pointMeta?.suppressConstraints ? [0] : [],
              prompt: 'CIRCLE Specify radius or [Diameter]:',
              options: [{ label: 'Diameter', keyword: 'D' }],
            },
          };
        }
        const rawD = dist(state.points[0], worldPt);
        const radius = mode === 'CD' ? rawD * 0.5 : rawD;
        if (radius < 1e-4) return { nextState: state, logs: ['Radius must be > 0.'] };
        const ent: CadEntity = { ...base(), type: 'circle', center: state.points[0], radius };
        const circleMeta: CommandPointMeta = {
          ...pointMeta,
          startSnap: pointMeta?.startSnap ?? state.startSnap ?? null,
          startExactTol: Boolean(state.startWasTyped),
          suppressedVertexIndices: state.suppressedVertices?.length ? new Set(state.suppressedVertices) : undefined,
        };
        return {
          nextState: null,
          docPatch: (d) => appendEntityWithInferredConstraints(d, ent, circleMeta),
          pushUndo: true,
          logs: [`CIRCLE created (R=${radius.toFixed(prec)}).`],
        };
      }
      if (mode === '2P') {
        if (state.points.length === 0) {
          return {
            nextState: { ...state, step: 1, points: [worldPt], basePoint: worldPt, prompt: 'CIRCLE (2P) Specify second endpoint of diameter:', options: [] },
          };
        }
        const c = circleFrom2Points(state.points[0], worldPt);
        if (!c) return { nextState: state, logs: ['Points must be distinct.'] };
        const ent: CadEntity = { ...base(), type: 'circle', center: c.center, radius: c.radius };
        return {
          nextState: null,
          docPatch: (d) => appendEntityWithInferredConstraints(d, ent, { ...pointMeta, skipCenterCoincident: true }),
          pushUndo: true,
          logs: [`CIRCLE (2P) created (Ø=${(c.radius * 2).toFixed(prec)}).`],
        };
      }
      if (mode === 'TTR') {
        const hit = pickEntityAt(doc, worldPt, pickTol);
        if (!hit) return { nextState: state, logs: ['CIRCLE (TTR): Click a line, circle, or arc.'] };
        const eids = [...(state.entityIds ?? []), hit.id];
        const clicks = [...(state.clickPoints ?? []), worldPt];
        if (eids.length === 1) {
          return {
            nextState: {
              ...state,
              step: 1,
              entityIds: eids,
              clickPoints: clicks,
              prompt: 'CIRCLE (TTR) Select second tangent line/circle:',
              options: [],
            },
          };
        }
        return {
          nextState: {
            ...state,
            step: 2,
            entityIds: eids,
            clickPoints: clicks,
            prompt: 'CIRCLE (TTR) Enter radius and press Enter:',
            options: [{ label: '15', keyword: '15' }, { label: '25', keyword: '25' }, { label: '50', keyword: '50' }],
          },
        };
      }
      // 3P
      if (state.points.length < 2) {
        const pts = [...state.points, worldPt];
        return {
          nextState: {
            ...state,
            step: pts.length,
            points: pts,
            basePoint: worldPt,
            prompt: pts.length === 1 ? 'CIRCLE (3P) Specify second point on circle:' : 'CIRCLE (3P) Specify third point on circle:',
            options: [],
          },
        };
      }
      const c = circleFrom3Points(state.points[0], state.points[1], worldPt);
      if (!c) return { nextState: state, logs: ['Points are collinear — pick a non-collinear third point.'] };
      const ent: CadEntity = { ...base(), type: 'circle', center: c.center, radius: c.radius };
      return {
        nextState: null,
        docPatch: (d) => appendEntityWithInferredConstraints(d, ent, { ...pointMeta, skipCenterCoincident: true }),
        pushUndo: true,
        logs: [`CIRCLE (3P) created (R=${c.radius.toFixed(prec)}).`],
      };
    }

    case 'ARC': {
      const mode = state.mode ?? '3P';
      if (mode === '3P') {
        if (state.points.length === 0) {
          return {
            nextState: {
              ...state,
              step: 1,
              points: [worldPt],
              basePoint: worldPt,
              startSnap: pointMeta?.suppressConstraints ? null : (pointMeta?.endSnap ?? null),
              startWasTyped: Boolean(pointMeta?.typedPoint),
              suppressedVertices: pointMeta?.suppressConstraints ? [0] : [],
              prompt: 'ARC Specify second point on arc:',
              options: [],
            },
          };
        }
        if (state.points.length === 1) {
          return { nextState: { ...state, step: 2, points: [...state.points, worldPt], basePoint: worldPt, prompt: 'ARC Specify end point of arc:', options: [] } };
        }
        const arc = arcFrom3Points(state.points[0], state.points[1], worldPt);
        if (!arc) return { nextState: state, logs: ['Arc points are collinear.'] };
        const ent: CadEntity = { ...base(), type: 'arc', ...arc };
        const arcMeta = buildArcPointMeta(arc, state.points[0], state, pointMeta);
        return {
          nextState: null,
          docPatch: (d) => appendEntityWithInferredConstraints(d, ent, arcMeta),
          pushUndo: true,
          logs: [`ARC created (R=${arc.radius.toFixed(prec)}).`],
        };
      }
      if (mode === 'CONT') {
        // Continue tangent from last line or arc endpoint
        const lastCurve = [...doc.entities].reverse().find((e) => e.type === 'line' || e.type === 'arc');
        if (!lastCurve) return { nextState: null, logs: ['ARC (Continue): No previous line or arc to continue from.'] };
        let lastEnd: Point2D;
        let lastTan: Point2D;
        if (lastCurve.type === 'line') {
          lastEnd = lastCurve.p2;
          lastTan = unitDir(lastCurve.p1, lastCurve.p2);
        } else {
          const eps = arcEndpoints(lastCurve);
          lastEnd = eps.end;
          const a = lastCurve.endAngle;
          lastTan = lastCurve.clockwise
            ? { x: Math.sin(a), y: -Math.cos(a) }
            : { x: -Math.sin(a), y: Math.cos(a) };
        }
        const arc = arcContinueFromTangent(lastEnd, lastTan, worldPt);
        if (!arc) return { nextState: state, logs: ['ARC (Continue): Could not construct tangent arc to point.'] };
        const ent: CadEntity = { ...base(), type: 'arc', ...arc };
        const arcMeta = buildArcPointMeta(arc, lastEnd, state, pointMeta, undefined, true);
        return {
          nextState: null,
          docPatch: (d) => appendEntityWithInferredConstraints(d, ent, arcMeta),
          pushUndo: true,
          logs: [`ARC (Continue) created (R=${arc.radius.toFixed(prec)}).`],
        };
      }
      if (mode === 'SER' || mode === 'SEA' || mode === 'SED') {
        if (state.points.length === 0) {
          return {
            nextState: {
              ...state,
              step: 1,
              points: [worldPt],
              basePoint: worldPt,
              startSnap: pointMeta?.suppressConstraints ? null : (pointMeta?.endSnap ?? null),
              startWasTyped: Boolean(pointMeta?.typedPoint),
              suppressedVertices: pointMeta?.suppressConstraints ? [0] : [],
              prompt: `ARC (${mode}) Specify end point of arc:`,
              options: [],
            },
          };
        }
        if (state.points.length === 1) {
          const prompt =
            mode === 'SER'
              ? 'ARC (SER) Enter radius (positive=minor, negative=major) or pick point:'
              : mode === 'SEA'
                ? 'ARC (SEA) Enter included angle in degrees (positive=CCW, negative=CW):'
                : 'ARC (SED) Specify tangent direction point from start:';
          return {
            nextState: {
              ...state,
              step: 2,
              points: [...state.points, worldPt],
              basePoint: state.points[0],
              endSnap: pointMeta?.suppressConstraints ? null : (pointMeta?.endSnap ?? null),
              endWasTyped: Boolean(pointMeta?.typedPoint),
              suppressedVertices: pointMeta?.suppressConstraints
                ? [...(state.suppressedVertices ?? []), 1]
                : (state.suppressedVertices ?? []),
              prompt,
              options: [],
            },
          };
        }
        const arc =
          mode === 'SER'
            ? arcFromStartEndRadius(state.points[0], state.points[1], dist(state.points[0], worldPt))
            : mode === 'SED'
              ? arcFromStartEndDirection(state.points[0], state.points[1], sub(worldPt, state.points[0]))
              : arcFromStartEndAngle(state.points[0], state.points[1], angleBetweenPoints(state.points[0], worldPt));
        if (!arc) return { nextState: state, logs: [`ARC (${mode}): Invalid arc parameters.`] };
        const ent: CadEntity = { ...base(), type: 'arc', ...arc };
        const arcMeta = buildArcPointMeta(arc, state.points[0], state, pointMeta, undefined, false);
        return {
          nextState: null,
          docPatch: (d) => appendEntityWithInferredConstraints(d, ent, arcMeta),
          pushUndo: true,
          logs: [`ARC (${mode}) created (R=${arc.radius.toFixed(prec)}).`],
        };
      }
      if (mode === 'SCE' || mode === 'SCA' || mode === 'SCL') {
        if (state.points.length === 0) {
          return {
            nextState: {
              ...state,
              step: 1,
              points: [worldPt],
              basePoint: worldPt,
              startSnap: pointMeta?.suppressConstraints ? null : (pointMeta?.endSnap ?? null),
              startWasTyped: Boolean(pointMeta?.typedPoint),
              suppressedVertices: pointMeta?.suppressConstraints ? [0] : [],
              prompt: `ARC (${mode}) Specify center point:`,
              options: [],
            },
          };
        }
        if (state.points.length === 1) {
          const prompt =
            mode === 'SCE'
              ? 'ARC (SCE) Specify end point of arc:'
              : mode === 'SCA'
                ? 'ARC (SCA) Enter included angle in degrees (or click angle point):'
                : 'ARC (SCL) Enter chord length (positive=minor, negative=major):';
          return {
            nextState: {
              ...state,
              step: 2,
              points: [...state.points, worldPt],
              basePoint: worldPt,
              centerSnap: pointMeta?.suppressConstraints ? null : (pointMeta?.endSnap ?? null),
              centerWasTyped: Boolean(pointMeta?.typedPoint),
              suppressedVertices: pointMeta?.suppressConstraints
                ? [...(state.suppressedVertices ?? []), 2]
                : (state.suppressedVertices ?? []),
              prompt,
              options: [],
            },
          };
        }
        const [startPt] = state.points;
        const { arc, error } = buildCenterBasedArcFromPoint(mode, state.points, worldPt);
        if (!arc) return { nextState: state, logs: [error ?? `ARC (${mode}): Invalid arc parameters.`] };
        const ent: CadEntity = { ...base(), type: 'arc', ...arc };
        const arcMeta = buildArcPointMeta(arc, startPt, state, pointMeta, undefined, mode === 'SCE');
        return {
          nextState: null,
          docPatch: (d) => appendEntityWithInferredConstraints(d, ent, arcMeta),
          pushUndo: true,
          logs: [`ARC (${mode}) created (R=${arc.radius.toFixed(prec)}).`],
        };
      }
      // Center-Start-End / Center-Start-Angle / Center-Start-Length
      if (state.points.length === 0) {
        return {
          nextState: {
            ...state,
            step: 1,
            points: [worldPt],
            basePoint: worldPt,
            startSnap: null,
            centerSnap: pointMeta?.suppressConstraints ? null : (pointMeta?.endSnap ?? null),
            centerWasTyped: Boolean(pointMeta?.typedPoint),
            suppressedVertices: pointMeta?.suppressConstraints ? [2] : [],
            prompt: `ARC (${mode}) Specify start point of arc:`,
            options: [],
          },
        };
      }
      if (state.points.length === 1) {
        const prompt =
          mode === 'CSA'
            ? 'ARC (CSA) Enter included angle in degrees:'
            : mode === 'CSL'
              ? 'ARC (CSL) Enter chord length:'
              : 'ARC (Center) Specify end point of arc:';
        return {
          nextState: {
            ...state,
            step: 2,
            points: [...state.points, worldPt],
            basePoint: state.points[0],
            startSnap: pointMeta?.suppressConstraints ? null : (pointMeta?.endSnap ?? null),
            startWasTyped: Boolean(pointMeta?.typedPoint),
            suppressedVertices: pointMeta?.suppressConstraints
              ? [...(state.suppressedVertices ?? []), 0]
              : (state.suppressedVertices ?? []),
            prompt,
            options: [],
          },
        };
      }
      const { arc, error } = buildCenterBasedArcFromPoint(mode, state.points, worldPt);
      if (!arc) return { nextState: state, logs: [error ?? `ARC (${mode}): Invalid arc parameters.`] };
      const ent: CadEntity = { ...base(), type: 'arc', ...arc };
      const arcMeta = buildArcPointMeta(arc, state.points[1], state, pointMeta, undefined, mode === 'CSE');
      return {
        nextState: null,
        docPatch: (d) => appendEntityWithInferredConstraints(d, ent, arcMeta),
        pushUndo: true,
        logs: [`ARC (${mode}) created (R=${arc.radius.toFixed(prec)}).`],
      };
    }

    case 'RECTANG': {
      const chamfer = state.numbers?.[0] ?? 0;
      const fillet = state.numbers?.[1] ?? 0;
      const rotDeg = state.numbers?.[2] ?? 0;
      if (state.points.length === 0) {
        return {
          nextState: {
            ...state,
            step: 1,
            points: [worldPt],
            basePoint: worldPt,
            startSnap: pointMeta?.suppressConstraints ? null : (pointMeta?.endSnap ?? null),
            startWasTyped: Boolean(pointMeta?.typedPoint),
            suppressedVertices: pointMeta?.suppressConstraints ? [0] : [],
            prompt: 'RECTANG Specify opposite corner or [Dimensions/Rotation]:',
            options: [
              { label: 'Dimensions', keyword: 'D' },
              { label: 'Rotation', keyword: 'R' },
            ],
          },
        };
      }
      // The sides follow the UCS axes; a typed Rotation is from the UCS X axis (tekst-i-drejet-ucs-01).
      const built = buildRectangFromCorners(state.points[0], worldPt, {
        chamfer,
        fillet,
        rotationDeg: rotDeg + ucsRotationDeg(doc.ucs),
      });
      if (!built) {
        return { nextState: state, logs: ['RECTANG: Width and height must be greater than 0.'] };
      }
      const { vertices: verts, localW, localH, rotRad, hasCornerCut, hasExplicitNonCardinalRot } = built;
      const ent: CadEntity = {
        ...base(),
        type: 'polyline',
        vertices: verts,
        closed: true,
      };
      const plainTypedRect =
        Boolean(pointMeta?.typedPoint) && chamfer === 0 && fillet === 0 && rotRad === 0;
      // Name the fillet or chamfer only when the corners were cut: one too large for the sides draws sharp corners.
      const cornerNote = !hasCornerCut ? '' : fillet > 0 ? `, F=${fillet}` : chamfer > 0 ? `, C=${chamfer}` : '';
      const rotNote = rotDeg !== 0 ? `, Rot=${rotDeg}°` : '';
      const rectMeta: CommandPointMeta = {
        ...pointMeta,
        startSnap: pointMeta?.startSnap ?? state.startSnap ?? null,
        startExactTol: Boolean(state.startWasTyped),
        endExactTol: Boolean(pointMeta?.typedPoint),
        suppressedVertexIndices: state.suppressedVertices?.length ? new Set(state.suppressedVertices) : undefined,
        rectangMode: hasCornerCut ? 'cut' : 'sharp',
        ...(hasExplicitNonCardinalRot ? { exactAxisHVOnly: true } : {}),
        ...(plainTypedRect && !pointMeta?.autoDim
          ? { autoDim: { rectWidth: Math.abs(localW), rectHeight: Math.abs(localH) } }
          : {}),
      };
      return {
        nextState: null,
        docPatch: (d) => appendEntityWithInferredConstraints(d, ent, rectMeta),
        pushUndo: true,
        logs: [`RECTANG created (${Math.abs(localW).toFixed(prec)} x ${Math.abs(localH).toFixed(prec)}${cornerNote}${rotNote}).`],
      };
    }

    case 'POLYGON': {
      const sides = state.numbers?.[0] ?? doc.settings.polygonSides ?? 6;
      if (state.mode === 'EDGE') {
        if (state.points.length === 0) {
          return {
            nextState: {
              ...state,
              step: 1,
              points: [worldPt],
              basePoint: worldPt,
              prompt: `POLYGON (${sides} sides, Edge) Specify second endpoint of edge:`,
              promptDa: `POLYGON (${sides} sider, kant) Angiv kantens andet endepunkt:`,
              options: [],
            },
          };
        }
        const edgeVerts = polygonFromEdge(state.points[0], worldPt, sides);
        if (edgeVerts.length < 3) return { nextState: state, logs: ['POLYGON: Edge length must be > 0.'] };
        const ent: CadEntity = { ...base(), type: 'polyline', vertices: edgeVerts.map((p) => ({ x: p.x, y: p.y })), closed: true };
        return {
          nextState: null,
          docPatch: (d) => ({ ...d, entities: [...d.entities, ent], settings: { ...d.settings, polygonSides: sides } }),
          pushUndo: true,
          logs: [`POLYGON (Edge) created (${sides} sides, edge=${dist(state.points[0], worldPt).toFixed(prec)}).`],
        };
      }
      if (state.points.length === 0) {
        return {
          nextState: {
            ...state,
            step: 1,
            points: [worldPt],
            basePoint: worldPt,
            prompt: `POLYGON (${sides} sides, ${state.mode === 'C' ? 'Circumscribed' : 'Inscribed'}) Specify radius or [Inscribed/Circumscribed]:`,
            promptDa: `POLYGON (${sides} sider, ${state.mode === 'C' ? 'omskrevet' : 'indskrevet'}) Angiv radius, eller vælg indskrevet [I] eller omskrevet [C]:`,
            options: [
              { label: 'Inscribed', labelDa: 'Indskrevet', keyword: 'I' },
              { label: 'Circumscribed', labelDa: 'Omskrevet', keyword: 'C' },
            ],
          },
        };
      }
      const center = state.points[0];
      const r = dist(center, worldPt);
      if (r < 1e-4) return { nextState: state, logs: ['Radius must be > 0.'] };
      const verts = polygonFromRadiusPoint(center, sides, worldPt, state.mode === 'C');
      const ent: CadEntity = { ...base(), type: 'polyline', vertices: verts, closed: true };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent], settings: { ...d.settings, polygonSides: sides } }),
        pushUndo: true,
        logs: [`POLYGON created (${sides} sides, R=${r.toFixed(prec)}).`],
      };
    }

    case 'DIMEDIT': {
      if (state.step === 0) {
        const hit = pickEntityAt(doc, worldPt, pickTol, e => canSkew(e, doc));
        return hit ? dimEdit([hit.id], true) : { nextState: state, logs: [state.prompt] };
      }
      if (!state.points.length) return {
        nextState: { ...state, step: 2, basePoint: worldPt, points: [worldPt], options: [], prompt: 'DIMEDIT Specify second point:' },
      };
      if (dist(state.points[0], worldPt) < 1e-9) return { nextState: state, logs: [state.prompt] };
      return skewDimensions(state, doc, angleBetweenPoints(state.points[0], worldPt));
    }
    case 'ELLIPSE': {
      if (state.mode === 'ISO' || state.mode === 'ISO_D') {
        if (!state.points.length) return {
          nextState: { ...state, step: 1, points: [worldPt], basePoint: worldPt,
            prompt: 'ELLIPSE (ISO) Specify radius or [Diameter]:', options: [{ label: 'Diameter', keyword: 'D' }] },
        };
        return finishIso(state, isoEllipse(doc, state.points[0], worldPt, state.mode === 'ISO_D'));
      }
      if (state.step >= 3) return ellipseArcAngle(state, ellipsePolarOfPoint(state, worldPt), base(), prec);
      if (state.mode === 'AXIS' && state.step < 2) return ellipseAxisPoint(state, worldPt);
      if (state.points.length === 0) {
        return { nextState: { ...state, step: 1, points: [worldPt], basePoint: worldPt, prompt: 'ELLIPSE Specify endpoint of major axis:', options: [] } };
      }
      if (state.points.length === 1) {
        // An axis endpoint on the center gives no axis: say so now instead of after the next point (gns-tegn-01).
        if (dist(state.points[0], worldPt) < 1e-4) {
          return { nextState: state, logs: ['ELLIPSE: Major and minor axis radii must be greater than 0.'] };
        }
        return { nextState: { ...state, step: 2, points: [...state.points, worldPt], basePoint: state.points[0], prompt: 'ELLIPSE Specify distance to other axis:', options: [] } };
      }
      const center = state.points[0];
      const rx = dist(center, state.points[1]);
      const ry = dist(center, worldPt);
      return ellipseAfterAxes(state, ry, base(), `ELLIPSE created (rx=${rx.toFixed(prec)}, ry=${ry.toFixed(prec)}).`);
    }

    case 'SPLINE': {
      const lastFit = state.points[state.points.length - 1];
      // A fit point on top of the previous one adds no shape and can leave a spline of one repeated point (gns-tegn-01).
      if (lastFit && dist(lastFit, worldPt) < 1e-6) {
        return { nextState: state, logs: ['SPLINE: Fit point ignored — it is the same as the previous point.'] };
      }
      const pts = [...state.points, worldPt];
      return {
        nextState: {
          ...state,
          step: pts.length,
          points: pts,
          basePoint: worldPt,
          prompt: 'SPLINE Specify next fit point or [Close/Undo] (Enter to finish):',
          options: [
            ...(pts.length >= 3 ? [{ label: 'Close', keyword: 'C' }] : []),
            { label: 'Finish', keyword: 'DONE' },
            { label: 'Undo', keyword: 'U' },
          ],
        },
      };
    }

    case 'XLINE': {
      const mode = state.mode ?? '2P';
      if (mode === 'H' || mode === 'V' || mode === 'A') {
        const angRad = xlineModeAngle(mode, state.numbers?.[0], doc);
        const ent: CadEntity = { ...base(), type: 'xline', origin: worldPt, dir: { x: Math.cos(angRad), y: Math.sin(angRad) } };
        return {
          nextState: state,
          docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
          pushUndo: true,
          logs: [`XLINE placed at (${worldPt.x.toFixed(prec)}, ${worldPt.y.toFixed(prec)}).`],
        };
      }
      if (state.points.length === 0) {
        return { nextState: { ...state, step: 1, points: [worldPt], basePoint: worldPt, prompt: 'XLINE Specify through point:', options: [] } };
      }
      // The same point twice gives no direction; unitDir would quietly make it horizontal (gns-tegn-01).
      if (dist(state.points[0], worldPt) < 1e-6) {
        return { nextState: state, logs: ['XLINE: Pick a through point away from the first point.'] };
      }
      const ent: CadEntity = { ...base(), type: 'xline', origin: state.points[0], dir: unitDir(state.points[0], worldPt) };
      return {
        nextState: { ...state, prompt: 'XLINE Specify another through point (Esc to finish):' },
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
      };
    }

    case 'RAY': {
      if (state.points.length === 0) {
        return { nextState: { ...state, step: 1, points: [worldPt], basePoint: worldPt, prompt: 'RAY Specify through point:', options: [] } };
      }
      if (dist(state.points[0], worldPt) < 1e-6) {
        return { nextState: state, logs: ['RAY: Pick a through point away from the start point.'] };
      }
      const ent: CadEntity = { ...base(), type: 'ray', origin: state.points[0], dir: unitDir(state.points[0], worldPt) };
      return {
        nextState: { ...state, prompt: 'RAY Specify another through point (Esc to finish):' },
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
      };
    }

    case 'POINT': {
      const ent: CadEntity = { ...base(), type: 'point', position: worldPt };
      return {
        nextState: state,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
      };
    }

    case 'DONUT': {
      const innerD = state.numbers?.[0] ?? doc.settings.donutInner;
      const outerD = state.numbers?.[1] ?? doc.settings.donutOuter;
      if (state.mode === 'IN' || state.mode === 'OUT') {
        // Legacy point-first scripts / LISP: a point at the initial inside-diameter prompt places immediately with the remembered diameters.
        if (state.mode === 'IN' && (isScriptCommaReadingActive() || pointMeta?.typedPoint)) {
          const ent: CadEntity = {
            ...base(),
            type: 'donut',
            center: worldPt,
            innerRadius: Math.min(innerD, outerD) * 0.5,
            outerRadius: Math.max(innerD, outerD) * 0.5,
          };
          return {
            nextState: {
              ...state,
              step: 1,
              mode: undefined,
              numbers: [innerD, outerD],
              prompt: `DONUT Specify center point (Inner Ø=${innerD}, Outer Ø=${outerD}) or [Diameters]:`,
              options: [{ label: 'Diameters', keyword: 'D' }],
            },
            docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
            pushUndo: true,
          };
        }
        return {
          nextState: state,
          logs: [
            state.mode === 'IN'
              ? `DONUT: Enter inside diameter or press Enter for ${innerD}.`
              : `DONUT: Enter outside diameter or press Enter for ${outerD}.`,
          ],
        };
      }
      const ent: CadEntity = {
        ...base(),
        type: 'donut',
        center: worldPt,
        innerRadius: Math.min(innerD, outerD) * 0.5,
        outerRadius: Math.max(innerD, outerD) * 0.5,
      };
      return {
        nextState: state,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
      };
    }

    case 'HATCH': {
      const islandMode = doc.settings.hatchIslandMode ?? 'normal';
      // Shared with GRADIENT / SUPERHATCH: gap tolerance + island mode, regions count as areas and
      // SuperHatch items never act as boundaries.
      const detected = detectFillArea(doc, worldPt);
      if (!detected.loops) {
        const unit = doc.settings.units || 'mm';
        const roomGaps = detected.roomGaps ?? [];
        const gapStr = detected.measuredGap != null ? formatGapDistance(detected.measuredGap, unit) : '';
        const gapText = gapStr ? ` (~${gapStr})` : '';
        const hasGaps = roomGaps.length > 0 || detected.leakPoints.length > 0;
        const summary = hasGaps
          ? detected.canAutoBridge
            ? roomGaps.length > 1 && gapStr
              ? historyLine('Boundary is open ({count} gaps, max {gap}) — gaps marked on canvas.', {
                  count: roomGaps.length,
                  gap: gapStr,
                })
              : historyLine('Boundary is open{gap} — gap marked on canvas.', { gap: gapText })
            : historyLine('Open gap{gap} is too wide to bridge automatically — close the opening first.', {
                gap: gapText,
              })
          : 'No closed boundary found around click point.';
        const markerPts = roomGaps.length > 0 ? roomGaps.map((g) => g.point) : detected.leakPoints.slice(0, 12);
        const hatchGapRepair: HatchGapRepairOffer = {
          command: 'HATCH',
          point: worldPt,
          measuredGap: detected.measuredGap ?? null,
          suggestedTol: detected.suggestedTol ?? null,
          canAutoBridge: Boolean(detected.canAutoBridge),
          gaps: roomGaps,
          ...(state.pendingText ? { customPatternName: state.pendingText } : {}),
        };
        return {
          nextState: hatchGapRepair.canAutoBridge ? { ...state, pendingHatchGap: hatchGapRepair } : state,
          logs: [`HATCH: ${summary}`],
          outcome: {
            cmd: 'HATCH',
            summary,
            tone: 'warn',
            zero: true,
            persistent: markerPts.length > 0,
            gapPoints: markerPts,
            boundaryGaps: roomGaps,
            hatchGapRepair,
          },
        };
      }
      const loops = detected.loops;
      const assocIds: (string | null)[] = detected.associativeIds;
      const assocLoopGroups = detected.associativeLoopGroups;
      const hasAnySingleAssoc = assocIds.some((id) => id !== null);
      const hasAnyGroupAssoc = Boolean(assocLoopGroups?.some((g) => g !== null && g.length > 0));
      const hasAnyAssoc = hasAnySingleAssoc || hasAnyGroupAssoc;
      const builtInPending = resolveBuiltInHatchPattern(state.pendingText);
      const customPatName = builtInPending ? undefined : state.pendingText;
      const activePattern = builtInPending ?? doc.settings.hatchPattern;
      const ent: CadEntity = {
        ...base(),
        type: 'hatch',
        loops,
        pattern: customPatName && activePattern === 'SOLID' ? 'ANSI31' : activePattern,
        ...placedHatch(customPatName ? 'ANSI31' : activePattern, loops, doc.settings.units, doc.settings.hatchScale,
          doc.settings.hatchAngle + ucsRotationDeg(doc.ucs)),
        islandMode,
        ...(customPatName ? { customPatternName: customPatName } : {}),
        ...(hasAnySingleAssoc ? { associativeIds: assocIds } : {}),
        ...(hasAnyGroupAssoc ? { associativeLoopGroups: assocLoopGroups } : {}),
        ...(detected.exactLoops ? { exactLoops: detected.exactLoops } : {}),
      };
      const density = !customPatName
        ? analyzeHatchDensity(loops, ent.pattern, ent.angle, ent.scale)
        : null;
      const denseLog = density?.isThinned
        ? historyLine(
            'HATCH: Scale {scale} is too dense for this area — shown thinned. Scale {suggested} fits this area.',
            { scale: formatHatchScale(ent.scale), suggested: formatHatchScale(density.suggestedScale) },
          )
        : null;
      return {
        nextState: {
          ...state,
          lastHatchId: ent.id,
          // A larger tolerance may have allowed an ordinary pick in the previously open room.
          pendingHatchGap: state.pendingHatchGap && pointInLoops(state.pendingHatchGap.point, loops)
            ? undefined : state.pendingHatchGap,
        },
        docPatch: (d) => ({ ...d, entities: insertFillInDrawOrder(d, ent, assocIds) }),
        pushUndo: true,
        logs: [
          `HATCH: Created ${customPatName ?? activePattern} hatch (${loops.length} loop${loops.length > 1 ? 's' : ''}${
            detected.usedGapBridge ? ', gap-bridged' : ''
          }${hasAnyAssoc ? ', associative' : ''}).`,
          ...(materialLimited(ent) ? [historyLine('Too many hatch lines. The pattern was enlarged to cover the area.', {})] : []),
          ...(denseLog ? [denseLog] : []),
        ],
        ...(denseLog
          ? {
              outcome: {
                cmd: 'HATCH',
                summary: denseLog.replace(/^HATCH:\s*/, ''),
                tone: 'info' as const,
                changedIds: [ent.id],
              },
            }
          : {}),
      };
    }

    case 'REVCLOUD': {
      const pts = [...state.points, worldPt];
      return {
        nextState: {
          ...state,
          step: pts.length,
          points: pts,
          basePoint: worldPt,
          prompt: 'REVCLOUD Specify next point or [Close] (Enter to finish):',
          options: pts.length >= 3 ? [{ label: 'Close', keyword: 'C' }] : [],
        },
      };
    }

    // ---- MODIFY ----
    case 'EXPLODE': {
      const hit = pickEntityAt(doc, worldPt, pickTol);
      if (!hit) return { nextState: state };
      if (isEntityLocked(hit, doc)) return lockedPick(state, 'EXPLODE', hit, doc);
      const nested = { kept: 0, skewed: 0, clipped: 0 };
      const res = explodeOneLevel(hit, doc, nested);
      if (!res?.length) return explodeRefusal(state, [hit]);
      const result = prepareExplosion(doc, new Map([[hit.id, res]]));
      if (typeof result === 'string') return editRefusal('EXPLODE', result, state);
      return {
        nextState: null,
        docPatch: () => result.next,
        outcome: result.width ? { cmd: 'EXPLODE', summary: editConflict.width, tone: 'warn', persistent: true } : undefined,
        pushUndo: true,
        logs: [`Exploded into ${res.length} objects.`, ...(result.width ? [editConflict.width] : []), ...nestedBlockNotes(nested)],
      };
    }

    case 'MOVE': {
      if (state.points.length === 0) {
        return { nextState: { ...state, step: 1, points: [worldPt], basePoint: worldPt, prompt: 'MOVE Specify second point of displacement:' } };
      }
      const dx = worldPt.x - state.points[0].x;
      const dy = worldPt.y - state.points[0].y;
      const ids = new Set(state.entityIds ?? []);
      const move = movableSelection(doc, ids, e => translateEntity(e, dx, dy), true);
      if (!move.ids.size && move.logs.length) return { nextState: null, logs: move.logs };
      return {
        nextState: null,
        docPatch: (d) => {
          const translate = sheetTranslation(d, move.ids, dx, dy, false);
          const moved: CadDocument = {
            ...d,
            entities: d.entities.map((e) => (move.ids.has(e.id) ? translate(e) : e)),
          };
          const healed = healSmartWallOpenings(moved).doc;
          return trackUnlinkedDimensionsInPatch(d, rerouteConnectedWires(healed, move.ids).doc, 'MOVE');
        },
        pushUndo: true,
        selection: doc.settings.persistentSelection ? new Set(ids) : new Set(),
        logs: [`MOVE: Displaced ${move.ids.size} object(s) by (${dx.toFixed(prec)}, ${dy.toFixed(prec)}).`, ...move.logs],
      };
    }

    case 'COPY': {
      if (state.points.length === 0) {
        return { nextState: { ...state, step: 1, points: [worldPt], basePoint: worldPt, prompt: 'COPY Specify destination point (click multiple or Esc to finish):' } };
      }
      const dx = worldPt.x - state.points[0].x;
      const dy = worldPt.y - state.points[0].y;
      const ids = new Set(state.entityIds ?? []);
      const srcEntities = doc.entities.filter((e) => ids.has(e.id));
      const copy = prepareSelectionCopy(doc, srcEntities, { action: 'move', ids, dx, dy });
      return {
        nextState: state,
        docPatch: copy.apply,
        pushUndo: true,
        logs: [copyResultLine('COPY', doc, copy.copies, `COPY: Placed ${copy.copies.length} copied object(s).`)],
      };
    }

    case 'ROTATE': {
      if (state.points.length === 0) {
        return {
          nextState: {
            ...state,
            step: 1,
            points: [worldPt],
            basePoint: worldPt,
            prompt: 'ROTATE Specify rotation angle or [Copy/Reference]:',
            promptDa: 'ROTATE Angiv drejevinkel eller [Kopi/Reference]:',
            options: [
              { label: 'Copy', keyword: 'C' },
              { label: 'Reference', keyword: 'R' },
            ],
          },
        };
      }
      const ang = rotationFromDirection(state, worldPt);
      return executeRotate(state, doc, ang, (ang * RAD2DEG).toFixed(2));
    }

    case 'SCALE': {
      if (state.points.length === 0) {
        return {
          nextState: scaleFactorState({ ...state, points: [worldPt] }),
        };
      }
      const center = state.points[0];
      if (state.mode === 'REF_BASE') {
        return { nextState: scaleRefSecondState(state, worldPt) };
      }
      if (state.mode === 'REF_SECOND') {
        const first = state.basePoint!;
        const length = dist(first, worldPt);
        if (length <= 1e-9) {
          return { nextState: state, logs: ['SCALE: Pick two different points.'] };
        }
        return { nextState: scaleRefNewState(state, length, doc.settings.precision) };
      }
      if (state.mode === 'REF_NEW_FIRST') {
        const refLen = state.numbers?.[0] ?? 0;
        return { nextState: scaleRefNewSecondState(state, refLen, worldPt, doc.settings.precision) };
      }
      if (state.mode === 'REF_NEW_SECOND') {
        const first = state.basePoint!;
        const newLen = dist(first, worldPt);
        if (newLen <= 1e-9) {
          return { nextState: state, logs: ['SCALE: Pick two different points.'] };
        }
        const refLen = state.numbers?.[0] ?? 0;
        if (refLen <= 1e-9) return { nextState: scaleRefBaseState(state), logs: ['SCALE: Length must be greater than 0.'] };
        return executeScale(state, doc, newLen / refLen, 3);
      }
      if (state.mode === 'REF_NEW') {
        const newLen = dist(center, worldPt);
        if (newLen <= 1e-9) {
          return { nextState: state, logs: ['SCALE: Pick a point away from the base point.'] };
        }
        const refLen = state.numbers?.[0] ?? 0;
        if (refLen <= 1e-9) return { nextState: scaleRefBaseState(state), logs: ['SCALE: Length must be greater than 0.'] };
        return executeScale(state, doc, newLen / refLen, 3);
      }
      return executeScale(state, doc, scaleFactorFromDrag(center, worldPt), 3);
    }

    case 'MIRROR': {
      if (state.points.length === 0) {
        return { nextState: { ...state, step: 1, points: [worldPt], basePoint: worldPt, prompt: 'MIRROR Specify second point of mirror line:' } };
      }
      const p1 = state.points[0];
      const p2 = worldPt;
      return {
        nextState: {
          ...state,
          step: 2,
          points: [p1, p2],
          basePoint: null,
          prompt: 'MIRROR Erase source objects? [Yes/No] <No>:',
          options: [
            { label: 'No (Keep)', labelDa: 'Nej (behold)', keyword: 'N' },
            { label: 'Yes (Erase)', labelDa: 'Ja (slet)', keyword: 'Y' },
          ],
        },
      };
    }

    case 'OFFSET': {
      const distance = state.numbers?.[0] ?? doc.settings.offsetDist ?? defaultOffsetDistance(doc.settings.units);
      const layerMode = resolveOffsetLayerMode(state.offsetLayer);
      const ids = state.offsetPreselection ?? state.entityIds;
      if (!ids?.length) {
        const hit = pickEntityAt(doc, worldPt, pickTol);
        if (!hit) return { nextState: state, logs: ['OFFSET: No object at click point.'] };
        if (hit.type === 'insert') return blockPick(state);
        if (isEntityLocked(hit, doc)) return lockedPick(state, 'OFFSET', hit, doc);
        return { nextState: offsetSideState(state, distance, [hit.id]) };
      }
      const next = offsetStep0State({ ...state, offsetPreselection: undefined }, distance, layerMode, 'next');
      const copies: CadEntity[] = [];
      let hiddenLayer: string | null = null;
      let splitParts = 0;
      for (const id of ids) {
        const target = getEntityById(doc, id);
        if (!target) return { nextState: next };
        if (target.type === 'insert') return blockPick(next);
        if (isEntityLocked(target, doc)) return lockedPick(next, 'OFFSET', target, doc);
        const res = offsetEntityDetailed(target, distance, worldPt);
        if (res.status !== 'ok' || !res.entities.length) {
          const msg = res.status === 'self-intersecting'
            ? 'OFFSET: Source shape crosses itself — offset skipped.'
            : res.status === 'no-room'
              ? 'OFFSET: No room left at this distance.'
              : 'OFFSET: Cannot offset this entity or distance too large.';
          return { nextState: next, logs: [msg], outcome: { cmd: 'OFFSET', summary: msg, tone: 'warn', zero: true } };
        }
        if (res.entities.length > 1) splitParts += res.entities.length;
        hiddenLayer ??= hiddenOffsetLayerName(doc, resolveOffsetTargetLayerName(target, layerMode, doc));
        for (const part of res.entities) copies.push(part);
      }
      const hiddenWarning = hiddenLayer ? historyLine(OFFSET_HIDDEN_LAYER_WARNING, { layer: hiddenLayer }) : null;
      const splitWarning = splitParts > 1
        ? historyLine('OFFSET: The offset split into {count} parts at {distance}.', { count: splitParts, distance })
        : null;
      const warning = hiddenWarning ?? splitWarning;
      const createdLog = copies.length === 1
        ? `OFFSET: Created offset copy at distance ${distance}.`
        : `OFFSET: Created ${copies.length} offset parts at distance ${distance}.`;
      return {
        nextState: next,
        docPatch: (d) => ({
          ...d,
          entities: [...d.entities, ...copies.map((ent) => applyOffsetLayer(ent, layerMode, d))],
          settings: { ...d.settings, offsetDist: distance },
        }),
        pushUndo: true,
        logs: [createdLog, ...(hiddenWarning ? [hiddenWarning] : [])],
        ...(warning ? { outcome: { cmd: 'OFFSET', summary: warning, tone: 'warn' as const } } : {}),
      };
    }

    case 'TRIM': {
      const hit = pickEntityAt(doc, worldPt, pickTol);
      if (!hit) {
        return trimExtendRefusal(
          state,
          'TRIM',
          state.mode === 'BOUNDARY'
            ? 'TRIM: No object here — click a curve as the cutting boundary.'
            : 'TRIM: No object here — click a segment to trim.',
        );
      }
      if (hit.type === 'insert') return blockPick(state);
      if (state.mode === 'BOUNDARY') {
        if (!entityToPrimitives(hit, doc).length) {
          return trimExtendRefusal(state, 'TRIM', 'TRIM: Pick a curve as the cutting boundary.');
        }
        const ids = state.entityIds ?? [];
        return {
          nextState: limitedCurvePick(state, ids.includes(hit.id) ? ids : [...ids, hit.id]),
          logs: ['TRIM: Cutting boundary set — click the segment to trim.'],
        };
      }
      if (state.mode === 'LIMITED' && state.entityIds?.includes(hit.id)) {
        return trimExtendRefusal(state, 'TRIM', 'TRIM: Click a different object to trim against the boundary.');
      }
      if (isEntityLocked(hit, doc)) return lockedPick(state, 'TRIM', hit, doc);
      if ((doc.constraints ?? []).some((c) => isWholeEntityFix(c) && c.entityIds.includes(hit.id))) {
        return trimExtendRefusal(state, 'TRIM', 'TRIM: Parametric FIX constraint prevents trimming anchored object.');
      }
      if (!isTrimmableCurve(hit)) {
        return trimExtendRefusal(
          state,
          'TRIM',
          'TRIM: This object cannot be trimmed — click a line, arc, circle, ellipse, polyline, or spline.',
        );
      }
      const cuttingEdgeIds = state.mode === 'LIMITED' ? new Set(state.entityIds) : undefined;
      const res = trimEntityAtPoint(doc, hit, worldPt, cuttingEdgeIds);
      if (!res) {
        const reason =
          isClosedCurveEntity(hit) && closedCurveHasSingleCut(doc, hit, cuttingEdgeIds)
            ? 'TRIM: A closed curve needs two cutting intersections.'
            : state.mode === 'LIMITED'
              ? 'TRIM: Chosen boundary does not cross this object.'
              : 'TRIM: No cutting intersections found on clicked entity.';
        return trimExtendRefusal(state, 'TRIM', reason);
      }
      const wasClosed = isClosedCurveEntity(hit);
      const { next, removed: removedCons, detached, pieces } = prepareSplitTransfer(doc, hit, res.addEntities, resolveSplitPair);
      if (next.constraints?.length && curveEditPreflightFails(doc, next, pieces.map(e => e.id))) {
        return trimExtendRefusal(state, 'TRIM', 'TRIM: Rejected because retained parametric constraints could not be satisfied.');
      }
      const trimHead =
        res.addEntities.length >= 2
          ? 'TRIM: Split object into 2 pieces'
          : wasClosed
            ? 'TRIM: Opened closed curve'
            : state.mode === 'LIMITED'
              ? 'TRIM: Trimmed to chosen boundary'
              : 'TRIM: Trimmed object';
      const trimLog =
        removedCons > 0
          ? `${trimHead} (removed ${removedCons} invalidated constraint(s)).`
          : `${trimHead}.`;
      return {
        nextState: state.mode === 'LIMITED' ? trimPickState(state.step + 1) : { ...state, step: state.step + 1 },
        docPatch: d => d === doc ? next : prepareSplitTransfer(d, hit, pieces, resolveSplitPair).next,
        pushUndo: true,
        logs: [trimLog, ...splitWarnings(0, detached)],
        ...(removedCons > 0 ? { outcome: { cmd: 'TRIM', summary: trimLog, tone: 'info' as const } } : {}),
      };
    }

    case 'EXTEND': {
      const hit = pickEntityAt(doc, worldPt, pickTol);
      if (!hit) {
        return trimExtendRefusal(
          state,
          'EXTEND',
          state.mode === 'BOUNDARY'
            ? 'EXTEND: No object here — click a curve as the boundary.'
            : 'EXTEND: No object here — click near the end of an open curve to extend.',
        );
      }
      if (hit.type === 'insert') return blockPick(state);
      if (state.mode === 'BOUNDARY') {
        if (!entityToPrimitives(hit, doc).length) {
          return trimExtendRefusal(state, 'EXTEND', 'EXTEND: Pick a curve as the boundary.');
        }
        const ids = state.entityIds ?? [];
        return {
          nextState: limitedCurvePick(state, ids.includes(hit.id) ? ids : [...ids, hit.id]),
          logs: ['EXTEND: Boundary set — click near an open end to extend.'],
        };
      }
      if (state.mode === 'LIMITED' && state.entityIds?.includes(hit.id)) {
        return trimExtendRefusal(state, 'EXTEND', 'EXTEND: Click a different object to extend to the boundary.');
      }
      if (isEntityLocked(hit, doc)) return lockedPick(state, 'EXTEND', hit, doc);
      if ((doc.constraints ?? []).some((c) => isWholeEntityFix(c) && c.entityIds.includes(hit.id))) {
        return trimExtendRefusal(state, 'EXTEND', 'EXTEND: Parametric FIX constraint prevents extending anchored object.');
      }
      if (!isTrimmableCurve(hit)) {
        return trimExtendRefusal(
          state,
          'EXTEND',
          'EXTEND: This object cannot be extended — click an open line, arc, ellipse arc, polyline, or spline.',
        );
      }
      if (isClosedCurveEntity(hit)) {
        return trimExtendRefusal(state, 'EXTEND', 'EXTEND: Closed objects have no open end to extend.');
      }
      const boundaryIds = state.mode === 'LIMITED' ? new Set(state.entityIds) : undefined;
      const updated = extendEntityAtPoint(doc, hit, worldPt, boundaryIds);
      if (!updated) {
        return trimExtendRefusal(
          state,
          'EXTEND',
          state.mode === 'LIMITED'
            ? 'EXTEND: This end does not reach the chosen boundary.'
            : 'EXTEND: No boundary edge found along extension path.',
        );
      }
      const resolvePairFast = (a: CadEntity, b: CadEntity, includeCenter: boolean): [number, number] =>
        resolveCoincidentPointIndices(a, b, undefined, undefined, undefined, includeCenter);
      const applyExtend = (d: CadDocument): CadDocument => {
        const beforeHit = d.entities.find((e) => e.id === hit.id);
        let prunedDoc = d;
        if (
          beforeHit &&
          ((beforeHit.type === 'line' && updated.type === 'line') ||
            (beforeHit.type === 'arc' && updated.type === 'arc'))
        ) {
          prunedDoc = pruneInvalidatedCurveEndpointConstraints(prunedDoc, beforeHit, updated, resolvePairFast);
        }
        let nextDoc: CadDocument = {
          ...prunedDoc,
          entities: prunedDoc.entities.map((e) => (e.id === hit.id ? updated : e)),
        };
        if (beforeHit?.type === 'polyline' && updated.type === 'polyline') {
          nextDoc = remapPolylineConstraintsByGeometryMatch(nextDoc, beforeHit, updated, resolvePairFast);
        }
        return nextDoc;
      };
      const previewExtendDoc = applyExtend(doc);
      if (curveEditPreflightFails(doc, previewExtendDoc, [hit.id])) {
        return trimExtendRefusal(state, 'EXTEND', 'EXTEND: Rejected because retained parametric constraints could not be satisfied.');
      }
      const removedCons = (doc.constraints?.length ?? 0) - (previewExtendDoc.constraints?.length ?? 0);
      const extendHead =
        state.mode === 'LIMITED'
          ? 'EXTEND: Extended to chosen boundary'
          : 'EXTEND: Extended object to boundary';
      const extendLog =
        removedCons > 0
          ? `${extendHead} (removed ${removedCons} invalidated constraint(s)).`
          : `${extendHead}.`;
      return {
        nextState: state.mode === 'LIMITED' ? extendPickState(state.step + 1) : { ...state, step: state.step + 1 },
        docPatch: applyExtend,
        pushUndo: true,
        logs: [extendLog],
        ...(removedCons > 0 ? { outcome: { cmd: 'EXTEND', summary: extendLog, tone: 'info' as const } } : {}),
      };
    }

    case 'FILLET': {
      const baseRadius = state.numbers?.[0] ?? doc.settings.filletRadius;
      const radius = typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M06_FILLET_RADIUS_EPS') ? baseRadius + 2.5 : baseRadius;
      const hit = pickEntityAt(
        doc,
        worldPt,
        pickTol,
        // Outside the Polyline option a polyline edge can be picked too: two edges round the corner between them.
        state.mode === 'P' ? (e) => e.type === 'polyline' : (e) => e.type === 'line' || e.type === 'arc' || e.type === 'circle' || e.type === 'polyline',
      );
      if (hit && isEntityLocked(hit, doc)) return lockedPick(state, 'FILLET', hit, doc);
      // Polyline option: after one polyline (or a refusal) FILLET waits for the next pick, as after a pair of lines,
      // until Esc or Enter (bank-f-049 #2). Choose P again for the next whole polyline.
      if (state.mode === 'P') {
        if (!hit || hit.type !== 'polyline') {
          return { nextState: state, logs: ['FILLET (Polyline): Click a Polyline to round all corners.'] };
        }
        if ((doc.constraints ?? []).some((c) => isWholeEntityFix(c) && c.entityIds.includes(hit.id))) {
          return {
            nextState: filletFirstPick(state, radius),
            logs: ['FILLET (Polyline): Parametric FIX constraint prevents filleting anchored polyline.'],
          };
        }
        // R=0 (AutoCAD): make every tangent corner fillet sharp again instead of rounding with a zero radius.
        const sharpZero = radius === 0 ? sharpenPolylineEntity(hit) : null;
        if (sharpZero && sharpZero.sharpened === 0) {
          return {
            nextState: filletFirstPick(state, radius),
            logs: ['FILLET (Polyline): No rounded corners to make sharp — polyline unchanged.'],
          };
        }
        // R>0 (AutoCAD): an old corner fillet is rounded again with the new radius instead of blocking that corner.
        const refillet = sharpZero ? null : refilletPolylineEntity(hit, radius);
        const rounded = sharpZero ? sharpZero.polyline : refillet!.polyline;
        if (refillet && sameRoundedVertices(rounded.vertices, hit.vertices)) {
          return {
            nextState: filletFirstPick(state, radius),
            logs: [
              refillet.replaced > 0
                ? `FILLET (Polyline): The corners already have radius ${radius} — polyline unchanged.`
                : `FILLET (Polyline): Radius ${radius} is too large for polyline segments — no corners modified.`,
            ],
          };
        }
        const resolvePairFast = (a: CadEntity, b: CadEntity, includeCenter: boolean): [number, number] =>
          resolveCoincidentPointIndices(a, b, undefined, undefined, undefined, includeCenter);
        const applyFilletPoly = (d: CadDocument): CadDocument => {
          const beforeHit = d.entities.find((e) => e.id === hit.id);
          const nextDoc: CadDocument = { ...d, entities: d.entities.map((e) => (e.id === hit.id ? rounded : e)) };
          if (beforeHit?.type === 'polyline') {
            return remapPolylineConstraintsByGeometryMatch(nextDoc, beforeHit, rounded, resolvePairFast);
          }
          return nextDoc;
        };
        const previewFilletDoc = applyFilletPoly(doc);
        if (curveEditPreflightFails(doc, previewFilletDoc, [hit.id])) {
          return {
            nextState: filletFirstPick(state, radius),
            logs: ['FILLET (Polyline): Rejected because retained parametric constraints could not be satisfied.'],
          };
        }
        const removedCons = (doc.constraints?.length ?? 0) - (previewFilletDoc.constraints?.length ?? 0);
        return {
          nextState: filletFirstPick(state, radius),
          docPatch: applyFilletPoly,
          pushUndo: true,
          stepCount: sharpZero ? sharpZero.sharpened : refillet!.rounded,
          logs: [
            sharpZero
              ? `FILLET (Polyline): Made ${sharpZero.sharpened} rounded corner(s) sharp` +
                (removedCons > 0 ? ` (removed ${removedCons} invalidated constraint(s)).` : '.')
              : removedCons > 0
                ? `FILLET (Polyline): Rounded polyline corners with radius ${radius} (removed ${removedCons} invalidated constraint(s)).`
                : `FILLET (Polyline): Rounded polyline corners with radius ${radius}.`,
          ],
        };
      }
      const firstPicked = state.entityIds?.length ? doc.entities.find((e) => e.id === state.entityIds![0]) : undefined;
      if ((!firstPicked && hit?.type === 'polyline') || firstPicked?.type === 'polyline') {
        return polylineCornerPick('FILLET', state, hit, worldPt, doc, {
          firstPick: filletFirstPick(state, radius),
          secondPrompt: `FILLET (R=${radius}) Select second edge of the same polyline:`,
          corner: (pl, a, b) => filletPolylineCorner(pl.vertices, pl.closed, a, b, radius),
          tooLarge: `FILLET: Cannot apply radius ${radius} — it is too large for these edges.`,
          same: `FILLET: The corner already has radius ${radius} — nothing changed.`,
          done: (removed) => (radius === 0 ? 'FILLET: Sharp corner created' : `FILLET: Applied radius ${radius}`) +
            (removed > 0 ? ` (removed ${removed} invalidated constraint(s)).` : '.'),
          settings: { filletRadius: radius },
        });
      }
      if (!hit || (hit.type !== 'line' && hit.type !== 'arc' && hit.type !== 'circle')) {
        return { nextState: state, logs: ['FILLET: Click a Line, Arc, or Circle entity (or choose Polyline option).'] };
      }
      if (!state.entityIds || state.entityIds.length === 0) {
        return {
          nextState: {
            ...state,
            step: 1,
            entityIds: [hit.id],
            clickPoints: [worldPt],
            prompt: `FILLET (R=${radius}) Second line/arc/circle:`,
          },
        };
      }
      if (hit.id === state.entityIds[0]) {
        return { nextState: state, logs: ['FILLET: Already selected. Pick a different line, arc, or circle.'] };
      }
      const first = doc.entities.find((e) => e.id === state.entityIds![0]);
      if (!first || (first.type !== 'line' && first.type !== 'arc' && first.type !== 'circle')) return { nextState: null };
      // Two lines: round their corner, or make it sharp with R=0. Also used for R=0 on a fillet arc and one of its lines.
      const filletLinePair = (l1: LineEntity, l2: LineEntity, click1: Point2D, click2: Point2D): CommandActionResult => {
        if ((doc.constraints ?? []).some((c) => isWholeEntityFix(c) && (c.entityIds.includes(l1.id) || c.entityIds.includes(l2.id)))) {
          return {
            nextState: filletFirstPick(state, radius),
            logs: ['FILLET: Parametric FIX constraint prevents filleting anchored line.'],
          };
        }
        const res = smartFilletTwoLines(l1, l2, radius, click1, click2, doc);
        if (!res) {
          return {
            nextState: filletFirstPick(state, radius),
            logs: [
              radius === 0 && !intersectInfiniteLines(l1.p1, l1.p2, l2.p1, l2.p2)
                ? 'FILLET: The lines are parallel — there is no corner to make sharp.'
                : `FILLET: Cannot apply radius ${radius} (radius too large for segments or lines are parallel).`,
            ],
          };
        }
        const resolvePairFast = (a: CadEntity, b: CadEntity, includeCenter: boolean): [number, number] =>
          resolveCoincidentPointIndices(a, b, undefined, undefined, undefined, includeCenter);
        // A corner that is already rounded (AutoCAD): its old fillet arc(s) go, both for a sharp corner (R=0)
        // and for a new rounding, which replaces the old one.
        const oldFilletArcs = findCornerFilletArcs(
          doc,
          l1,
          l2,
          (arc) =>
            !isEntityLocked(arc, doc) &&
            !(doc.constraints ?? []).some((c) => isWholeEntityFix(c) && c.entityIds.includes(arc.id)),
        );
        const unchanged =
          sameFilletLine(res.line1, l1) &&
          sameFilletLine(res.line2, l2) &&
          (res.arc ? oldFilletArcs.length === 1 && sameFilletArc(oldFilletArcs[0], res.arc) : oldFilletArcs.length === 0);
        if (unchanged) {
          return {
            nextState: filletFirstPick(state, radius),
            logs: [
              res.arc
                ? `FILLET: The corner already has radius ${radius} — nothing changed.`
                : 'FILLET: The corner is already sharp — nothing changed.',
            ],
          };
        }
        const oldFilletArcIds = new Set(oldFilletArcs.map((arc) => arc.id));
        const applyFilletBase = (d: CadDocument): CadDocument => {
          const beforeFirst = d.entities.find((e): e is LineEntity => e.id === l1.id && e.type === 'line');
          const beforeSecond = d.entities.find((e): e is LineEntity => e.id === l2.id && e.type === 'line');
          let prunedDoc = d;
          if (beforeFirst) {
            prunedDoc = pruneInvalidatedCurveEndpointConstraints(prunedDoc, beforeFirst, res.line1, resolvePairFast);
          }
          if (beforeSecond) {
            prunedDoc = pruneInvalidatedCurveEndpointConstraints(prunedDoc, beforeSecond, res.line2, resolvePairFast);
          }
          if (oldFilletArcIds.size > 0 && prunedDoc.constraints) {
            prunedDoc = {
              ...prunedDoc,
              constraints: prunedDoc.constraints.filter((c) => !c.entityIds.some((id) => oldFilletArcIds.has(id))),
            };
          }
          return {
            ...prunedDoc,
            entities: [
              ...prunedDoc.entities
                .filter((e) => !oldFilletArcIds.has(e.id))
                .map((e) => (e.id === l1.id ? res.line1 : e.id === l2.id ? res.line2 : e)),
              ...(res.arc ? [cornerWithProperties(res.arc, l1, l2)] : []),
            ],
            settings: { ...prunedDoc.settings, filletRadius: radius },
          };
        };
        const previewFilletBase = applyFilletBase(doc);
        if (curveEditPreflightFails(doc, previewFilletBase, [l1.id, l2.id])) {
          return {
            nextState: filletFirstPick(state, radius),
            logs: ['FILLET: Rejected because retained parametric constraints could not be satisfied.'],
          };
        }
        const removedCons = (doc.constraints?.length ?? 0) - (previewFilletBase.constraints?.length ?? 0);
        const applyFillet = (d: CadDocument): CadDocument =>
          pointMeta?.suppressConstraints
            ? applyFilletBase(d)
            : inferCornerTransitionConstraints(applyFilletBase(d), res.line1, res.line2, res.arc, true);
        return {
          nextState: filletFirstPick(state, radius),
          docPatch: applyFillet,
          pushUndo: true,
          logs: [
            (res.arc ? `FILLET: Applied radius ${radius}` : 'FILLET: Sharp corner created') +
              (removedCons > 0 ? ` (removed ${removedCons} invalidated constraint(s)).` : '.') +
              (res.arc?.filletMemory ? ' Use RESTORECORNER to restore the sharp corner.' : ''),
          ],
        };
      };
      if (first.type === 'line' && hit.type === 'line') {
        return filletLinePair(first, hit, state.clickPoints![0], worldPt);
      }
      if ((first.type === 'line' && hit.type === 'arc') || (first.type === 'arc' && hit.type === 'line')) {
        if ((doc.constraints ?? []).some((c) => isWholeEntityFix(c) && (c.entityIds.includes(first.id) || c.entityIds.includes(hit.id)))) {
          return {
            nextState: filletFirstPick(state, radius),
            logs: ['FILLET: Parametric FIX constraint prevents filleting anchored object.'],
          };
        }
        const lineEnt = first.type === 'line' ? first : hit;
        const arcEnt = first.type === 'arc' ? first : hit;
        const clickLine = first.type === 'line' ? state.clickPoints![0] : worldPt;
        const clickArc = first.type === 'arc' ? state.clickPoints![0] : worldPt;
        const lineOnly = lineEnt as LineEntity;
        const arcOnly = arcEnt as Extract<CadEntity, { type: 'arc' }>;
        // A fillet arc and one of its lines (either pick order) stand for that corner between two lines: R=0 makes
        // it sharp and another radius replaces the old rounding, exactly as when both lines are picked.
        const otherLine = findFilletArcOtherLine(doc, lineOnly, arcOnly);
        if (otherLine) {
          if (isEntityLocked(otherLine, doc)) return lockedPick(filletFirstPick(state, radius), 'FILLET', otherLine, doc);
          const mid = (l: LineEntity): Point2D => ({ x: (l.p1.x + l.p2.x) / 2, y: (l.p1.y + l.p2.y) / 2 });
          return filletLinePair(lineOnly, otherLine, mid(lineOnly), mid(otherLine));
        }
        const res = filletLineAndArc(lineOnly, arcOnly, radius, clickLine, clickArc);
        if (radius === 0) {
          // A line and an arc that already meet at an end point have no corner to make sharp (never a 360° arc).
          const [arcStart, arcEnd] = filletArcEnds(arcOnly);
          const shared = [lineOnly.p1, lineOnly.p2].find((p) => sameFilletPoint(p, arcStart) || sameFilletPoint(p, arcEnd));
          const meet = res
            ? [res.updatedLine.p1, res.updatedLine.p2].find((p) => filletArcEnds(res.updatedArc).some((q) => sameFilletPoint(p, q)))
            : undefined;
          const noChange = res && sameFilletLine(res.updatedLine, lineOnly) && sameFilletArc(res.updatedArc, arcOnly);
          if (noChange || (shared && (!res || (meet && sameFilletPoint(meet, shared))))) {
            return {
              nextState: filletFirstPick(state, radius),
              logs: ['FILLET: The line and arc already meet — nothing changed.'],
            };
          }
        }
        // A line ending on the arc can yield a full-circle (or empty) arc: never commit that to the cut path.
        if (!res || [res.updatedArc, res.filletArc].some((a) => a && degenerateFilletSweep(a))) {
          return {
            nextState: filletFirstPick(state, radius),
            logs: [`FILLET: Cannot apply radius ${radius} between selected line and arc.`],
          };
        }
        const resolvePairFast = (a: CadEntity, b: CadEntity, includeCenter: boolean): [number, number] =>
          resolveCoincidentPointIndices(a, b, undefined, undefined, undefined, includeCenter);
        const applyFilletLineArcBase = (d: CadDocument): CadDocument => {
          const beforeLine = d.entities.find((e): e is LineEntity => e.id === lineEnt.id && e.type === 'line');
          const beforeArc = d.entities.find((e): e is Extract<CadEntity, { type: 'arc' }> => e.id === arcEnt.id && e.type === 'arc');
          let prunedDoc = d;
          if (beforeLine) {
            prunedDoc = pruneInvalidatedCurveEndpointConstraints(prunedDoc, beforeLine, res.updatedLine, resolvePairFast);
          }
          if (beforeArc) {
            prunedDoc = pruneInvalidatedCurveEndpointConstraints(prunedDoc, beforeArc, res.updatedArc, resolvePairFast);
          }
          return {
            ...prunedDoc,
            entities: [
              ...prunedDoc.entities.map((e) =>
                e.id === lineEnt.id ? res.updatedLine : e.id === arcEnt.id ? res.updatedArc : e,
              ),
              ...(res.filletArc ? [cornerWithProperties(res.filletArc, first, hit)] : []),
            ],
            settings: { ...prunedDoc.settings, filletRadius: radius },
          };
        };
        const previewFilletLABase = applyFilletLineArcBase(doc);
        if (curveEditPreflightFails(doc, previewFilletLABase, [lineEnt.id, arcEnt.id])) {
          return {
            nextState: filletFirstPick(state, radius),
            logs: ['FILLET: Rejected because retained parametric constraints could not be satisfied.'],
          };
        }
        const removedCons = (doc.constraints?.length ?? 0) - (previewFilletLABase.constraints?.length ?? 0);
        const applyFilletLA = (d: CadDocument): CadDocument =>
          pointMeta?.suppressConstraints
            ? applyFilletLineArcBase(d)
            : inferCornerTransitionConstraints(applyFilletLineArcBase(d), res.updatedLine, res.updatedArc, res.filletArc, true);
        return {
          nextState: filletFirstPick(state, radius),
          docPatch: applyFilletLA,
          pushUndo: true,
          logs: [
            removedCons > 0
              ? `FILLET: Applied radius ${radius} between line and arc (removed ${removedCons} invalidated constraint(s)).`
              : `FILLET: Applied radius ${radius} between line and arc.`,
          ],
        };
      }
      if ((first.type === 'line' && hit.type === 'circle') || (first.type === 'circle' && hit.type === 'line')) {
        if (radius <= 1e-7) {
          return {
            nextState: filletFirstPick(state, radius),
            logs: ['FILLET: Radius 0 cannot make a sharp corner on a circle — set a radius greater than 0.'],
          };
        }
        const lineEnt = (first.type === 'line' ? first : hit) as LineEntity;
        const circleEnt = (first.type === 'circle' ? first : hit) as Extract<CadEntity, { type: 'circle' }>;
        const clickLine = first.type === 'line' ? state.clickPoints![0] : worldPt;
        const clickCircle = first.type === 'circle' ? state.clickPoints![0] : worldPt;
        if ((doc.constraints ?? []).some((c) => isWholeEntityFix(c) && c.entityIds.includes(lineEnt.id))) {
          return {
            nextState: filletFirstPick(state, radius),
            logs: ['FILLET: Parametric FIX constraint prevents filleting anchored line.'],
          };
        }
        const res = filletLineAndCircle(lineEnt, circleEnt, radius, clickLine, clickCircle);
        if (!res || degenerateFilletSweep(res.filletArc)) {
          return {
            nextState: filletFirstPick(state, radius),
            logs: [`FILLET: Cannot apply radius ${radius} between selected line and circle.`],
          };
        }
        const resolvePairFast = (a: CadEntity, b: CadEntity, includeCenter: boolean): [number, number] =>
          resolveCoincidentPointIndices(a, b, undefined, undefined, undefined, includeCenter);
        const applyFilletLineCircleBase = (d: CadDocument): CadDocument => {
          const beforeLine = d.entities.find((e): e is LineEntity => e.id === lineEnt.id && e.type === 'line');
          let prunedDoc = d;
          if (beforeLine) {
            prunedDoc = pruneInvalidatedCurveEndpointConstraints(prunedDoc, beforeLine, res.updatedLine, resolvePairFast);
          }
          return {
            ...prunedDoc,
            entities: [
              ...prunedDoc.entities.map((e) => (e.id === lineEnt.id ? res.updatedLine : e)),
              cornerWithProperties(res.filletArc, lineEnt, circleEnt),
            ],
            settings: { ...prunedDoc.settings, filletRadius: radius },
          };
        };
        const previewFilletLCBase = applyFilletLineCircleBase(doc);
        if (curveEditPreflightFails(doc, previewFilletLCBase, [lineEnt.id])) {
          return {
            nextState: filletFirstPick(state, radius),
            logs: ['FILLET: Rejected because retained parametric constraints could not be satisfied.'],
          };
        }
        const removedCons = (doc.constraints?.length ?? 0) - (previewFilletLCBase.constraints?.length ?? 0);
        const applyFilletLC = (d: CadDocument): CadDocument =>
          pointMeta?.suppressConstraints
            ? applyFilletLineCircleBase(d)
            : inferCornerTransitionConstraints(applyFilletLineCircleBase(d), res.updatedLine, circleEnt, res.filletArc, true);
        return {
          nextState: filletFirstPick(state, radius),
          docPatch: applyFilletLC,
          pushUndo: true,
          logs: [
            removedCons > 0
              ? `FILLET: Applied radius ${radius} between line and circle (removed ${removedCons} invalidated constraint(s)).`
              : `FILLET: Applied radius ${radius} between line and circle.`,
          ],
        };
      }
      if ((first.type === 'arc' || first.type === 'circle') && (hit.type === 'arc' || hit.type === 'circle')) {
        const isCircles = first.type === 'circle' && hit.type === 'circle';
        const isArcs = first.type === 'arc' && hit.type === 'arc';
        if (radius <= 1e-7 && (first.type === 'circle' || hit.type === 'circle')) {
          return {
            nextState: filletFirstPick(state, radius),
            logs: ['FILLET: Radius 0 cannot make a sharp corner on a circle — set a radius greater than 0.'],
          };
        }
        const modifiedArcIds = [first, hit].filter((e) => e.type === 'arc').map((e) => e.id);
        if (modifiedArcIds.length > 0 && (doc.constraints ?? []).some((c) => isWholeEntityFix(c) && modifiedArcIds.some((id) => c.entityIds.includes(id)))) {
          return {
            nextState: filletFirstPick(state, radius),
            logs: ['FILLET: Parametric FIX constraint prevents filleting anchored object.'],
          };
        }
        const res = filletTwoCurves(first, hit, radius, state.clickPoints![0], worldPt);
        if (radius <= 1e-7 && first.type === 'arc' && hit.type === 'arc') {
          const [a1s, a1e] = filletArcEnds(first);
          const [a2s, a2e] = filletArcEnds(hit);
          const shared = [a1s, a1e].find((p) => sameFilletPoint(p, a2s) || sameFilletPoint(p, a2e));
          const meet =
            res?.updated1 && res?.updated2
              ? filletArcEnds(res.updated1).find((p) => filletArcEnds(res.updated2!).some((q) => sameFilletPoint(p, q)))
              : undefined;
          const noChange =
            res?.updated1 &&
            res?.updated2 &&
            sameFilletArc(res.updated1, first) &&
            sameFilletArc(res.updated2, hit);
          if (noChange || (shared && (!res || (meet && sameFilletPoint(meet, shared))))) {
            return {
              nextState: filletFirstPick(state, radius),
              logs: ['FILLET: The arcs already meet — nothing changed.'],
            };
          }
        }
        if (!res || [res.updated1, res.updated2, res.filletArc].some((a) => a && degenerateFilletSweep(a))) {
          return {
            nextState: filletFirstPick(state, radius),
            logs: [
              isCircles
                ? `FILLET: Cannot apply radius ${radius} between selected circles.`
                : isArcs
                  ? `FILLET: Cannot apply radius ${radius} between selected arcs.`
                  : `FILLET: Cannot apply radius ${radius} between selected arc and circle.`,
            ],
          };
        }
        const resolvePairFast = (a: CadEntity, b: CadEntity, includeCenter: boolean): [number, number] =>
          resolveCoincidentPointIndices(a, b, undefined, undefined, undefined, includeCenter);
        const applyFilletCurvesBase = (d: CadDocument): CadDocument => {
          let prunedDoc = d;
          if (res.updated1) {
            const before1 = d.entities.find((e): e is Extract<CadEntity, { type: 'arc' }> => e.id === first.id && e.type === 'arc');
            if (before1) {
              prunedDoc = pruneInvalidatedCurveEndpointConstraints(prunedDoc, before1, res.updated1, resolvePairFast);
            }
          }
          if (res.updated2) {
            const before2 = d.entities.find((e): e is Extract<CadEntity, { type: 'arc' }> => e.id === hit.id && e.type === 'arc');
            if (before2) {
              prunedDoc = pruneInvalidatedCurveEndpointConstraints(prunedDoc, before2, res.updated2, resolvePairFast);
            }
          }
          return {
            ...prunedDoc,
            entities: [
              ...prunedDoc.entities.map((e) =>
                e.id === first.id && res.updated1
                  ? res.updated1
                  : e.id === hit.id && res.updated2
                    ? res.updated2
                    : e,
              ),
              ...(res.filletArc ? [cornerWithProperties(res.filletArc, first, hit)] : []),
            ],
            settings: { ...prunedDoc.settings, filletRadius: radius },
          };
        };
        const previewFilletCurvesBase = applyFilletCurvesBase(doc);
        if (modifiedArcIds.length > 0 && curveEditPreflightFails(doc, previewFilletCurvesBase, modifiedArcIds)) {
          return {
            nextState: filletFirstPick(state, radius),
            logs: ['FILLET: Rejected because retained parametric constraints could not be satisfied.'],
          };
        }
        const removedCons = (doc.constraints?.length ?? 0) - (previewFilletCurvesBase.constraints?.length ?? 0);
        const finalE1 = res.updated1 ?? first;
        const finalE2 = res.updated2 ?? hit;
        const applyFilletCurves = (d: CadDocument): CadDocument =>
          pointMeta?.suppressConstraints
            ? applyFilletCurvesBase(d)
            : inferCornerTransitionConstraints(applyFilletCurvesBase(d), finalE1, finalE2, res.filletArc, true);
        return {
          nextState: filletFirstPick(state, radius),
          docPatch: applyFilletCurves,
          pushUndo: true,
          logs: [
            res.filletArc
              ? isCircles
                ? removedCons > 0
                  ? `FILLET: Applied radius ${radius} between circles (removed ${removedCons} invalidated constraint(s)).`
                  : `FILLET: Applied radius ${radius} between circles.`
                : isArcs
                  ? removedCons > 0
                    ? `FILLET: Applied radius ${radius} between arcs (removed ${removedCons} invalidated constraint(s)).`
                    : `FILLET: Applied radius ${radius} between arcs.`
                  : removedCons > 0
                    ? `FILLET: Applied radius ${radius} between arc and circle (removed ${removedCons} invalidated constraint(s)).`
                    : `FILLET: Applied radius ${radius} between arc and circle.`
              : removedCons > 0
                ? `FILLET: Sharp corner created (removed ${removedCons} invalidated constraint(s)).`
                : 'FILLET: Sharp corner created.',
          ],
        };
      }
      return {
        nextState: filletFirstPick(state, radius),
        logs: ['FILLET: Select two lines, arcs, or circles, or choose Polyline option.'],
      };
    }

    case 'CHAMFER': {
      const d1 = state.numbers?.[0] ?? doc.settings.chamferDist1;
      const d2 = state.numbers?.[1] ?? doc.settings.chamferDist2;
      const hit = pickEntityAt(doc, worldPt, pickTol, (e) => e.type === 'line' || e.type === 'polyline');
      if (hit && isEntityLocked(hit, doc)) return lockedPick(state, 'CHAMFER', hit, doc);
      const firstPicked = state.entityIds?.length ? doc.entities.find((e) => e.id === state.entityIds![0]) : undefined;
      if ((!firstPicked && hit?.type === 'polyline') || firstPicked?.type === 'polyline') {
        return polylineCornerPick('CHAMFER', state, hit, worldPt, doc, {
          firstPick: chamferFirstPick(state, d1, d2),
          secondPrompt: `CHAMFER (D1=${d1}, D2=${d2}) Select second edge of the same polyline:`,
          corner: (pl, a, b) => chamferPolylineCorner(pl.vertices, pl.closed, a, b, d1, d2),
          tooLarge: `CHAMFER: Distance (${d1}, ${d2}) exceeds segment length.`,
          done: (removed) => `CHAMFER: Applied distances (${d1}, ${d2})` +
            (removed > 0 ? ` (removed ${removed} invalidated constraint(s)).` : '.'),
          settings: { chamferDist1: d1, chamferDist2: d2 },
        });
      }
      if (!hit || hit.type !== 'line') {
        return { nextState: state, logs: ['CHAMFER: Please click a Line entity.'] };
      }
      if (!state.entityIds || state.entityIds.length === 0) {
        return {
          nextState: {
            ...state,
            step: 1,
            entityIds: [hit.id],
            clickPoints: [worldPt],
            prompt: `CHAMFER (D1=${d1}, D2=${d2}) Select second line:`,
          },
        };
      }
      if (hit.id === state.entityIds[0]) return { nextState: state };
      const line1 = doc.entities.find((e) => e.id === state.entityIds![0]);
      if (!line1 || line1.type !== 'line') return { nextState: null };
      if ((doc.constraints ?? []).some((c) => isWholeEntityFix(c) && (c.entityIds.includes(line1.id) || c.entityIds.includes(hit.id)))) {
        return {
          nextState: chamferFirstPick(state, d1, d2),
          logs: ['CHAMFER: Parametric FIX constraint prevents chamfering anchored line.'],
        };
      }
      const res = smartChamferTwoLines(line1, hit, d1, d2, state.clickPoints![0], worldPt, doc);
      if (!res) {
        const isParallel = Math.abs((line1.p2.x - line1.p1.x) * (hit.p2.y - hit.p1.y) - (line1.p2.y - line1.p1.y) * (hit.p2.x - hit.p1.x)) < 1e-9;
        return {
          nextState: chamferFirstPick(state, d1, d2),
          logs: [isParallel ? 'CHAMFER: Lines are parallel.' : `CHAMFER: Distance (${d1}, ${d2}) exceeds segment length.`],
        };
      }
      const resolvePairFast = (a: CadEntity, b: CadEntity, includeCenter: boolean): [number, number] =>
        resolveCoincidentPointIndices(a, b, undefined, undefined, undefined, includeCenter);
      const applyChamferBase = (d: CadDocument): CadDocument => {
        const beforeFirst = d.entities.find((e): e is LineEntity => e.id === line1.id && e.type === 'line');
        const beforeSecond = d.entities.find((e): e is LineEntity => e.id === hit.id && e.type === 'line');
        let prunedDoc = d;
        if (beforeFirst) {
          prunedDoc = pruneInvalidatedCurveEndpointConstraints(prunedDoc, beforeFirst, res.line1, resolvePairFast);
        }
        if (beforeSecond) {
          prunedDoc = pruneInvalidatedCurveEndpointConstraints(prunedDoc, beforeSecond, res.line2, resolvePairFast);
        }
        return {
          ...prunedDoc,
          entities: [
            ...prunedDoc.entities.map((e) => (e.id === line1.id ? res.line1 : e.id === hit.id ? res.line2 : e)),
            ...(res.chamferLine ? [cornerWithProperties(res.chamferLine, line1, hit)] : []),
          ],
          settings: { ...prunedDoc.settings, chamferDist1: d1, chamferDist2: d2 },
        };
      };
      const previewChamferBase = applyChamferBase(doc);
      if (curveEditPreflightFails(doc, previewChamferBase, [line1.id, hit.id])) {
        return {
          nextState: chamferFirstPick(state, d1, d2),
          logs: ['CHAMFER: Rejected because retained parametric constraints could not be satisfied.'],
        };
      }
      const removedCons = (doc.constraints?.length ?? 0) - (previewChamferBase.constraints?.length ?? 0);
      const applyChamfer = (d: CadDocument): CadDocument =>
        pointMeta?.suppressConstraints
          ? applyChamferBase(d)
          : inferCornerTransitionConstraints(applyChamferBase(d), res.line1, res.line2, res.chamferLine, false);
      return {
        nextState: chamferFirstPick(state, d1, d2),
        docPatch: applyChamfer,
        pushUndo: true,
        logs: [
          removedCons > 0
            ? `CHAMFER: Applied distances (${d1}, ${d2}) (removed ${removedCons} invalidated constraint(s)).`
            : `CHAMFER: Applied distances (${d1}, ${d2}).`,
        ],
      };
    }

    case 'STRETCH': {
      const completeStretchWindow = (p0: Point2D, p1: Point2D): CommandActionResult => {
        const box = bboxFromRect(p0, p1);
        const affectedIds = findStretchAffectedIds(doc, [box]);
        const lockedInBox = doc.entities.filter(
          (e) => isEntityVisible(e, doc) && isEntityLocked(e, doc) && entityHasStretchPointInBoxes(e, [box]),
        );
        if (affectedIds.length === 0 && lockedInBox.length > 0) {
          return lockedRefusal({ ...state, step: 0, points: [], basePoint: null, entityIds: [], prompt: 'STRETCH Specify first corner of crossing window around vertices to stretch:' },
            'STRETCH', splitLocked(doc, lockedInBox));
        }
        if (affectedIds.length === 0) {
          return {
            nextState: {
              ...state,
              step: 0,
              points: [],
              basePoint: null,
              entityIds: [],
              prompt: 'STRETCH No vertices inside window — specify first corner of crossing window:',
            },
            selection: new Set(),
            logs: ['STRETCH: No stretchable vertices inside crossing window. Drag a crossing window over vertices to stretch.'],
          };
        }
        return {
          nextState: {
            ...state,
            step: 2,
            points: [p0, p1],
            basePoint: null,
            entityIds: affectedIds,
            prompt: `STRETCH (${affectedIds.length} object(s) selected) Specify base point:`,
          },
          selection: new Set(affectedIds),
          logs: [`STRETCH: ${affectedIds.length} object(s) selected.`, ...(lockedInBox.length > 0 ? [lockedSkippedLine('STRETCH', lockedInBox.length)] : [])],
        };
      };
      if (state.points.length === 0) {
        if (pointMeta?.selectBoxTo) {
          return completeStretchWindow(worldPt, pointMeta.selectBoxTo);
        }
        return {
          nextState: {
            ...state,
            step: 1,
            points: [worldPt],
            basePoint: null,
            prompt: 'STRETCH Specify opposite corner of stretch window:',
          },
        };
      }
      if (state.points.length === 1) {
        return completeStretchWindow(state.points[0], worldPt);
      }
      if (state.points.length === 2) {
        const count = state.entityIds?.length ?? 0;
        return {
          nextState: {
            ...state,
            step: 3,
            points: [...state.points, worldPt],
            basePoint: worldPt,
            prompt:
              count > 0
                ? `STRETCH (${count} object(s)) Specify second point of displacement:`
                : 'STRETCH Specify second point of displacement:',
          },
        };
      }
      const box = bboxFromRect(state.points[0], state.points[1]);
      const delta = sub(worldPt, state.points[2]);
      const affectedIds =
        state.entityIds && state.entityIds.length > 0 ? state.entityIds : findStretchAffectedIds(doc, [box]);
      const move = movableSelection(doc, new Set(affectedIds), e => stretchEntity(e, box, delta), true);
      if (!move.ids.size && move.logs.length) return { nextState: null, logs: move.logs };
      const stretchDoc = (d: CadDocument): CadDocument => {
        const stretched: CadDocument = {
          ...d,
          entities: d.entities.map((e) => (move.ids.has(e.id) && isEntityVisible(e, d) && !isEntityLocked(e, d) ? stretchEntity(e, box, delta, d) : e)),
        };
        return trackUnlinkedDimensionsInPatch(d, rerouteConnectedWires(healSmartWallOpenings(stretched).doc).doc, 'STRETCH');
      };
      const rawStretched = stretchDoc(doc);
      const boundStretch = adaptBoundStretch(doc, rawStretched, move.ids, 'STRETCH');
      if (boundStretch.kind === 'blocked') {
        return {
          nextState: null,
          selection: doc.settings.persistentSelection ? new Set(affectedIds) : new Set(),
          logs: [boundStretch.message, ...move.logs],
        };
      }
      if (boundStretch.kind === 'applied') {
        const solvedDoc = trackUnlinkedDimensionsInPatch(
          doc,
          rerouteConnectedWires(healSmartWallOpenings(boundStretch.doc).doc).doc,
          'STRETCH',
        );
        return {
          nextState: null,
          docPatch: () => solvedDoc,
          preSolved: true,
          pushUndo: true,
          selection: doc.settings.persistentSelection ? new Set(affectedIds) : new Set(),
          logs: [
            `STRETCH: Stretched ${move.ids.size} object(s) by (${delta.x.toFixed(prec)}, ${delta.y.toFixed(prec)}).`,
            ...move.logs,
            ...(boundStretch.message ? [boundStretch.message] : []),
          ],
        };
      }
      return {
        nextState: null,
        docPatch: stretchDoc,
        pushUndo: true,
        selection: doc.settings.persistentSelection ? new Set(affectedIds) : new Set(),
        logs: [`STRETCH: Stretched ${move.ids.size} object(s) by (${delta.x.toFixed(prec)}, ${delta.y.toFixed(prec)}).`, ...move.logs],
      };
    }

    case 'BREAK': {
      if (!state.entityIds || state.entityIds.length === 0) {
        const hit = pickEntityAt(doc, pointMeta?.rawWorldPt ?? worldPt, pickTol);
        if (hit && isEntityLocked(hit, doc)) return lockedPick(state, 'BREAK', hit, doc);
        if (
          !hit ||
          (hit.type !== 'line' &&
            hit.type !== 'polyline' &&
            hit.type !== 'circle' &&
            hit.type !== 'arc' &&
            hit.type !== 'ellipse' &&
            hit.type !== 'spline')
        ) {
          return { nextState: state, logs: ['BREAK: Select a line, polyline, circle, arc, ellipse, or spline.'] };
        }
        if ((doc.constraints ?? []).some((c) => isWholeEntityFix(c) && c.entityIds.includes(hit.id))) {
          return { nextState: state, logs: ['BREAK: Parametric FIX constraint prevents breaking anchored object.'] };
        }
        return {
          nextState: {
            ...state,
            step: 1,
            entityIds: [hit.id],
            points: [worldPt],
            clickPoints: pointMeta?.rawWorldPt ? [pointMeta.rawWorldPt] : undefined,
            basePoint: worldPt,
            options: [{ label: 'First point', keyword: 'F' }],
            prompt: 'BREAK Specify second break point or [First point]:',
          },
          selection: new Set([hit.id]),
        };
      }
      if (state.mode === 'FIRST') {
        return {
          nextState: {
            ...state,
            mode: undefined,
            step: 2,
            points: [worldPt],
            clickPoints: pointMeta?.rawWorldPt ? [pointMeta.rawWorldPt] : undefined,
            basePoint: worldPt,
            options: [],
            prompt: 'BREAK Specify second break point:',
          },
        };
      }
      const target = doc.entities.find((e) => e.id === state.entityIds![0]);
      if (!target) return { nextState: null };
      // Check the actual clicks too: a change in tracking or snap candidate can move a repeated click.
      const closed = isClosedCurveEntity(target);
      const tolerance = pointMeta?.snapAperture ?? 0;
      const repeatedClick = state.clickPoints?.[0] && pointMeta?.rawWorldPt &&
        dist(state.clickPoints[0], pointMeta.rawWorldPt) <= (closed ? tolerance : 1e-6) &&
        (closed || dist(state.points[0], worldPt) > 1e-6);
      const pieces = repeatedClick ? null : breakEntityAtPoints(target, state.points[0], worldPt, tolerance);
      if (!pieces) {
        return {
          nextState: null,
          logs: [closed
            ? 'BREAK: Pick two different points farther apart on the closed curve.'
            : 'BREAK: Object unchanged. Pick two different points or split between the endpoints.'],
        };
      }
      const { next, removed, detached } = prepareSplitTransfer(doc, target, pieces, resolveSplitPair);
      return {
        nextState: null,
        docPatch: d => d === doc ? next : prepareSplitTransfer(d, target, pieces, resolveSplitPair).next,
        pushUndo: true,
        selection: new Set(),
        logs: [`BREAK: Resulting pieces: ${pieces.length}.`, ...splitWarnings(removed, detached)],
      };
    }

    case 'MATCHPROP': {
      const hit = pickEntityAt(doc, worldPt, pickTol);
      if (!hit) return { nextState: state };
      if (!state.entityIds || state.entityIds.length === 0) {
        return {
          nextState: {
            ...state,
            step: 1,
            entityIds: [hit.id],
            prompt: `MATCHPROP Source="${hit.layer}" (${hit.color}). Click destination objects (Esc to finish):`,
          },
        };
      }
      const src = doc.entities.find((e) => e.id === state.entityIds![0]);
      if (!src) return { nextState: state };
      // The source is only read and may be on a locked layer; the destination would change.
      if (isEntityLocked(hit, doc)) return lockedPick(state, 'MATCHPROP', hit, doc);
      const updated = cloneEntity(hit);
      updated.layer = src.layer;
      updated.color = src.color;
      updated.colorAci = src.colorAci;
      updated.colorTrueColor = src.colorTrueColor;
      updated.linetype = src.linetype;
      // The file's own linetype (linjetyper-bevares-01) comes along, or the destination's old one goes.
      if (src.linetypeName !== undefined) updated.linetypeName = src.linetypeName;
      else delete updated.linetypeName;
      updated.lineweight = src.lineweight;
      updated.ltscale = src.ltscale;
      if (acceptsPaperHeight(src) && acceptsPaperHeight(updated)) {
        const matched = setPaperHeight(doc, updated, src.paperHeightMm);
        if (matched.paperHeightMm === undefined) delete updated.paperHeightMm;
        Object.assign(updated, matched);
      }
      return {
        nextState: state,
        docPatch: (d) => ({ ...d, entities: d.entities.map((e) => (e.id === hit.id ? updated : e)) }),
        pushUndo: true,
      };
    }

    case 'ALIGN': {
      const pts = [...state.points, worldPt];
      if (pts.length === 1) return { nextState: { ...state, step: 1, points: pts, basePoint: worldPt, prompt: 'ALIGN Specify first destination point:' } };
      if (pts.length === 2) return { nextState: { ...state, step: 2, points: pts, basePoint: null, prompt: 'ALIGN Specify second source point:' } };
      if (pts.length === 3) return { nextState: { ...state, step: 3, points: pts, basePoint: worldPt, prompt: 'ALIGN Specify second destination point:' } };
      return {
        nextState: {
          ...state,
          step: 4,
          points: pts,
          basePoint: null,
          prompt: 'ALIGN Scale objects based on alignment points? [Yes/No] <No>:',
          options: [
            { label: 'No', keyword: 'N' },
            { label: 'Yes (Scale)', keyword: 'Y' },
          ],
        },
      };
    }

    case 'DIVIDE':
    case 'MEASURE': {
      if (!state.entityIds || state.entityIds.length === 0) {
        const hit = pickEntityAt(doc, worldPt, pickTol);
        if (!hit) return { nextState: state, logs: [`${state.name}: Click a line, polyline, circle, arc, ellipse, or spline.`] };
        return {
          nextState: {
            ...state,
            step: 1,
            entityIds: [hit.id],
            prompt:
              state.name === 'DIVIDE'
                ? 'DIVIDE Enter number of equal segments or [Block]:'
                : 'MEASURE Enter segment length interval or [Block]:',
            options:
              state.name === 'DIVIDE'
                ? [{ label: 'Block', keyword: 'B' }, { label: '4', keyword: '4' }, { label: '6', keyword: '6' }, { label: '8', keyword: '8' }]
                : [{ label: 'Block', keyword: 'B' }, { label: '10', keyword: '10' }, { label: '25', keyword: '25' }, { label: '50', keyword: '50' }],
          },
        };
      }
      return { nextState: state };
    }

    // ---- ANNOTATE ----
    case 'TEXT': {
      if (state.step === 0) return textAfterStartPoint({ ...state, points: [worldPt] }, doc);
      // A second point gives the height as its distance, or the rotation as its direction from the start point.
      if (state.step === TEXT_HEIGHT_STEP) return textHeightGiven(state, dist(state.points[0], worldPt));
      if (state.step === TEXT_ROTATION_STEP && dist(state.points[0], worldPt) > 1e-9) {
        return textRotationGiven(state, (angleBetweenPoints(state.points[0], worldPt) - ucsRotation(doc.ucs)) * RAD2DEG);
      }
      return { nextState: state };
    }

    case 'MTEXT':
      return {
        nextState: null,
        openDialog: 'mtext',
        mtextPoint: worldPt,
        logs: [`MTEXT: Placement point set to (${worldPt.x.toFixed(2)}, ${worldPt.y.toFixed(2)}).`],
      };

    case 'DIMLINEAR':
    case 'DIMALIGNED': {
      const pickedSnap = pointMeta?.typedPoint ? null : (pointMeta?.endSnap ?? null);
      if (state.points.length === 0) {
        return {
          nextState: {
            ...state,
            step: 1,
            points: [worldPt],
            dimPointSnaps: [pickedSnap],
            basePoint: worldPt,
            prompt: `${state.name} Specify second extension line origin:`,
          },
        };
      }
      if (state.points.length === 1) {
        return {
          nextState: {
            ...state,
            step: 2,
            points: [...state.points, worldPt],
            dimPointSnaps: [...(state.dimPointSnaps ?? [null]), pickedSnap],
            basePoint: null,
            ...dimLineLocationStep(state.name),
          },
        };
      }
      const dimLayer = newDimLayer(doc, state.name);
      const rawDim: DimensionEntity = {
        ...base(),
        layer: dimLayer.layer,
        type: 'dimension',
        dimType: state.name === 'DIMALIGNED' ? 'aligned' : 'linear',
        p1: state.points[0],
        p2: state.points[1],
        textPos: worldPt,
        ...linearDimAxis(state, doc, worldPt),
        ...(doc.dimStyle.name ? { styleName: doc.dimStyle.name } : {}),
      };
      const ent = bindDimensionAssociations(rawDim, doc, 1e-2, undefined, state.dimPointSnaps);
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
        logs: [`${state.name} created${ent.assocRef1 || ent.assocRef2 ? ' (associative)' : ''}.`, ...dimLayer.note],
        ...(dimLayer.outcome ? { outcome: dimLayer.outcome } : {}),
      };
    }

    case 'DIMANGULAR': {
      const makeTwoLineDim = (
        edge1: AngularEdge,
        edge2: AngularEdge,
        placePt: Point2D,
        layer: string,
      ): DimensionEntity | null => {
        const signs = angularEdgeSigns(edge1, edge2, placePt);
        if (!signs) return null;
        const g = angularEdgeGeometry(edge1, edge2, signs);
        if (!g) return null;
        const r = Math.max(dist(g.vertex, placePt), 10);
        const assoc =
          edge1.entityId && edge2.entityId
            ? {
                assocRef2: {
                  entityId: edge1.entityId,
                  pointRole: 'edge' as const,
                  ...(edge1.polyline && edge1.i !== undefined ? { vertexIndex: edge1.i } : {}),
                  edgeSign: signs[0],
                },
                assocRef3: {
                  entityId: edge2.entityId,
                  pointRole: 'edge' as const,
                  ...(edge2.polyline && edge2.i !== undefined ? { vertexIndex: edge2.i } : {}),
                  edgeSign: signs[1],
                },
              }
            : {};
        return {
          ...base(),
          layer,
          type: 'dimension',
          dimType: 'angular',
          p1: { x: g.vertex.x, y: g.vertex.y },
          p2: { x: g.vertex.x + g.ray1.x * r, y: g.vertex.y + g.ray1.y * r },
          p3: { x: g.vertex.x + g.ray2.x * r, y: g.vertex.y + g.ray2.y * r },
          textPos: { x: placePt.x, y: placePt.y },
          ...assoc,
          ...(doc.dimStyle.name ? { styleName: doc.dimStyle.name } : {}),
        };
      };

      const makeArcDim = (arc: AngularArc, placePt: Point2D, layer: string): DimensionEntity => {
        const textPos = clampArcAngularTextPos(arc, placePt);
        const assoc =
          arc.entityId && arc.segment !== undefined
            ? polylineSegmentRefs(arc.entityId, arc.segment, 'arcLength')
            : arc.entityId
              ? {
                  assocRef1: { entityId: arc.entityId, pointRole: 'center' as const },
                  assocRef2: { entityId: arc.entityId, pointRole: (arc.clockwise ? 'end' : 'start') as 'start' | 'end' },
                  assocRef3: { entityId: arc.entityId, pointRole: (arc.clockwise ? 'start' : 'end') as 'start' | 'end' },
                }
              : {};
        return {
          ...base(),
          layer,
          type: 'dimension',
          dimType: 'angular',
          p1: { x: arc.center.x, y: arc.center.y },
          p2: { x: arc.start.x, y: arc.start.y },
          p3: { x: arc.end.x, y: arc.end.y },
          textPos,
          ...assoc,
          ...(doc.dimStyle.name ? { styleName: doc.dimStyle.name } : {}),
        };
      };

      if (state.mode === 'SECOND_LINE' && state.dimAngular?.edge1) {
        const edge1 = state.dimAngular.edge1;
        const edge2 = pickAngularEdge(doc, worldPt, pickTol);
        if (!edge2) return { nextState: state, logs: ['DIMANGULAR: Select a second straight line.'] };
        if (sameAngularEdge(edge1, edge2)) return { nextState: state, logs: ['DIMANGULAR: Select a different second line.'] };
        if (!angularEdgesMakeAngle(edge1, edge2)) {
          return { nextState: state, logs: ['DIMANGULAR: The selected lines are parallel and do not form an angle.'] };
        }
        const g = angularEdgeGeometry(edge1, edge2, [1, 1]);
        return {
          nextState: {
            ...state,
            step: 2,
            mode: 'PLACE_LINES',
            basePoint: g?.vertex,
            options: [],
            dimAngular: { edge1, edge2 },
            prompt: 'DIMANGULAR Specify dimension arc location:',
          },
        };
      }

      if (state.mode === 'PLACE_LINES' && state.dimAngular?.edge1 && state.dimAngular?.edge2) {
        const dimLayer = newDimLayer(doc, state.name);
        const ent = makeTwoLineDim(state.dimAngular.edge1, state.dimAngular.edge2, worldPt, dimLayer.layer);
        if (!ent) {
          return { nextState: null, logs: ['DIMANGULAR: The selected lines are parallel and do not form an angle.'] };
        }
        return {
          nextState: null,
          docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
          pushUndo: true,
          logs: ['DIMANGULAR created.', ...dimLayer.note],
          ...(dimLayer.outcome ? { outcome: dimLayer.outcome } : {}),
        };
      }

      if (state.mode === 'PLACE_ARC' && state.dimAngular?.arc) {
        const dimLayer = newDimLayer(doc, state.name);
        const ent = makeArcDim(state.dimAngular.arc, worldPt, dimLayer.layer);
        return {
          nextState: null,
          docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
          pushUndo: true,
          logs: ['DIMANGULAR created.', ...dimLayer.note],
          ...(dimLayer.outcome ? { outcome: dimLayer.outcome } : {}),
        };
      }

      if (state.step === 0 && state.mode !== 'VERTEX' && !pointMeta?.typedPoint) {
        const rawPt = pointMeta?.rawWorldPt ?? worldPt;
        const hasCanvasSnap = pointMeta?.endSnap !== undefined;
        if (!isAngularVertexSnap(pointMeta?.endSnap, rawPt, doc, pickTol)) {
          const pick = pickAngularTarget(doc, rawPt, pickTol);
          if (pick.kind !== 'none' && (hasCanvasSnap || !isHeadlessAngularCorner(doc, rawPt, pickTol, pick))) {
            if (pick.kind === 'arc') {
              return {
                nextState: {
                  ...state,
                  step: 1,
                  mode: 'PLACE_ARC',
                  basePoint: pick.arc.center,
                  options: [],
                  dimAngular: { arc: pick.arc },
                  prompt: 'DIMANGULAR Specify dimension arc location:',
                },
              };
            }
            return {
              nextState: {
                ...state,
                step: 1,
                mode: 'SECOND_LINE',
                options: [],
                dimAngular: { edge1: pick.edge },
                prompt: 'DIMANGULAR Select second line:',
              },
            };
          }
        }
      }

      const pickedSnap = pointMeta?.typedPoint ? null : (pointMeta?.endSnap ?? null);
      const pts = [...state.points, worldPt];
      const snaps = [...(state.dimPointSnaps ?? []), pickedSnap];
      if (pts.length === 1) return { nextState: { ...state, step: 1, mode: 'VERTEX', options: [], dimAngular: undefined, points: pts, dimPointSnaps: snaps, basePoint: worldPt, prompt: 'DIMANGULAR Specify point on first ray:' } };
      if (pts.length === 2) return { nextState: { ...state, step: 2, mode: 'VERTEX', options: [], points: pts, dimPointSnaps: snaps, basePoint: pts[0], prompt: 'DIMANGULAR Specify point on second ray:' } };
      if (pts.length === 3) return { nextState: { ...state, step: 3, mode: 'VERTEX', options: [], points: pts, dimPointSnaps: snaps, basePoint: pts[0], prompt: 'DIMANGULAR Specify dimension arc location:' } };
      const dimLayer = newDimLayer(doc, state.name);
      const rawDim: DimensionEntity = {
        ...base(),
        layer: dimLayer.layer,
        type: 'dimension',
        dimType: 'angular',
        p1: pts[0],
        p2: pts[1],
        p3: pts[2],
        textPos: pts[3],
        ...(doc.dimStyle.name ? { styleName: doc.dimStyle.name } : {}),
      };
      const ent = bindDimensionAssociations(rawDim, doc, 1e-2, undefined, state.dimPointSnaps);
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
        logs: ['DIMANGULAR created.', ...dimLayer.note],
        ...(dimLayer.outcome ? { outcome: dimLayer.outcome } : {}),
      };
    }

    case 'DIMRADIUS':
    case 'DIMDIAMETER': {
      if (state.points.length === 0) {
        // A circle, an arc, a curved polyline segment, a region circular hole/edge/corner, or a tessellated circle/arc, also in a block.
        const pick = pickCurveTarget(doc, worldPt, pickTol);
        if (pick.kind !== 'curve') {
          return { nextState: state, logs: [curvePickFailureMessage(state.name, pick.kind)] };
        }
        const hit = pick.target;
        const rimAng = angleBetweenPoints(hit.center, worldPt);
        const rimPt = {
          x: hit.center.x + hit.radius * Math.cos(rimAng),
          y: hit.center.y + hit.radius * Math.sin(rimAng),
        };
        return {
          nextState: {
            ...state,
            step: 1,
            mode: hit.targetKind,
            entityIds: hit.entityId ? [hit.entityId] : [],
            numbers: hit.segment !== undefined ? [hit.segment] : undefined,
            arcExtent: hit.arcExtent,
            points: [hit.center, rimPt],
            basePoint: hit.center,
            prompt: `${state.name} Specify dimension label location:`,
          },
        };
      }
      const dimLayer = newDimLayer(doc, state.name);
      const rawDim: DimensionEntity = {
        ...base(),
        layer: dimLayer.layer,
        type: 'dimension',
        dimType: state.name === 'DIMDIAMETER' ? 'diameter' : 'radius',
        p1: state.points[0],
        p2: state.points[1],
        textPos: worldPt,
        ...(doc.dimStyle.name ? { styleName: doc.dimStyle.name } : {}),
        // The picked arc's extent: an arc in a block gives no binding, so the dimension keeps it (maal-hjaelpebue-02).
        ...(state.arcExtent ? { arcExtent: state.arcExtent } : {}),
      };
      const ent = curveDimensionBinding(rawDim, doc, state, 'radial');
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
        logs: [`${state.name} created.`, ...dimLayer.note],
        ...(dimLayer.outcome ? { outcome: dimLayer.outcome } : {}),
      };
    }

    case 'LEADER': {
      const pts = [...state.points, worldPt];
      return {
        nextState: {
          ...state,
          step: pts.length,
          points: pts,
          basePoint: worldPt,
          prompt: pts.length >= 2 ? 'LEADER Specify next landing point or press Enter to type callout text:' : 'LEADER Specify landing point:',
          options: pts.length >= 2 ? [{ label: 'Enter Text', keyword: 'TEXT' }] : [],
        },
      };
    }

    // ---- INQUIRY ----
    case 'MEASUREGEOM':
      return handleMeasureGeomPoint(state, worldPt, doc, pickTol);

    case 'DIST': {
      if (state.points.length === 0) {
        return { nextState: { ...state, step: 1, points: [worldPt], basePoint: worldPt, prompt: 'DIST Specify second point:' } };
      }
      const reading = formatDistanceLog('DIST', state.points[0], worldPt, doc);
      return {
        nextState: null,
        logs: [reading],
        outcome: { ...measureOutcome('DIST', reading, fmtMeasureNum(dist(state.points[0], worldPt), safeMeasurePrecision(doc)), [state.points[0], worldPt]), persistent: true },
      };
    }

    case 'AREA': {
      if (state.mode === 'O') {
        const picked = measureClosedObjectAt(doc, worldPt, pickTol);
        if (picked.kind === 'none') return { nextState: state, logs: ['AREA: Click a closed circle, polyline, ellipse, region or hatch.'] };
        if (picked.kind === 'notClosed') return { nextState: state, logs: ['AREA: Object is not a closed boundary.'] };
        const line = formatAreaLog('AREA (Object)', picked.area, picked.perimeter, doc, picked.isRegion ? picked.loopCount : undefined);
        return { nextState: null, logs: [line], outcome: measureOutcome('AREA', line, fmtMeasureNum(picked.area, safeMeasurePrecision(doc)), [worldPt]) };
      }
      const pts = [...state.points, worldPt];
      return {
        nextState: {
          ...state,
          step: pts.length,
          points: pts,
          basePoint: worldPt,
          prompt: pts.length < 3 ? `AREA (${pts.length}/3) Pick at least three corners:`
            : `AREA (${pts.length} pts) Specify next corner point (Enter to calculate):`,
          options: pts.length >= 3 ? [{ label: 'Calculate', keyword: 'CALC' }] : [],
        },
      };
    }

    case 'ID': {
      const ucs = doc.ucs;
      const hasUcs =
        Math.abs(ucs.origin.x) > 1e-6 ||
        Math.abs(ucs.origin.y) > 1e-6 ||
        Math.abs(ucs.rotation) > 1e-6;
      if (hasUcs) {
        const dx = worldPt.x - ucs.origin.x;
        const dy = worldPt.y - ucs.origin.y;
        const c = Math.cos(-ucs.rotation);
        const s = Math.sin(-ucs.rotation);
        const ux = dx * c - dy * s;
        const uy = dx * s + dy * c;
        return {
          nextState: null,
          logs: [
            `ID (UCS): X = ${ux.toFixed(prec)}, Y = ${uy.toFixed(prec)} ${doc.settings.units}  [WCS: ${worldPt.x.toFixed(prec)}, ${worldPt.y.toFixed(prec)}]`,
          ],
        };
      }
      return {
        nextState: null,
        logs: [`ID: X = ${worldPt.x.toFixed(prec)}, Y = ${worldPt.y.toFixed(prec)} (${doc.settings.units})`],
      };
    }

    case 'BOUNDARY': {
      const detected = detectEnclosedBoundary(doc, worldPt, doc.settings.hatchGapTolerance ?? 0);
      const vertices = detected.vertices;
      if (!vertices || vertices.length < 2) {
        const gap = boundaryGapHint(doc, worldPt, detected.leakPoints);
        const summary = historyLine('BOUNDARY: No enclosed region found at click point.{gap}', {
          gap: gap ? historyPart(' Open gap near ({x}, {y}).', { x: gap.x.toFixed(2), y: gap.y.toFixed(2) }) : '',
        });
        return {
          nextState: state,
          logs: [summary],
          outcome: { cmd: 'BOUNDARY', summary, tone: 'warn', zero: true, gapPoints: gap ? [gap] : undefined },
        };
      }
      const pl: CadEntity = { ...base(), type: 'polyline', vertices, closed: true };
      const summary = historyLine('BOUNDARY: Created closed polyline boundary ({count} vertices{bridged}).', {
        count: vertices.length, bridged: detected.usedGapBridge ? historyPart(', gap-bridged') : '',
      });
      return {
        nextState: state,
        docPatch: (d) => ({ ...d, entities: [...d.entities, pl] }),
        pushUndo: true,
        logs: [summary],
        outcome: { cmd: 'BOUNDARY', summary, changedIds: [pl.id] },
      };
    }

    case 'MLINE': {
      const pts = [...state.points, worldPt];
      const width = state.numbers?.[0] ?? doc.settings.mlineWidth ?? createDefaultSettings(doc.settings.units).mlineWidth;
      const just = mlineJustification(state.mode, doc);
      return {
        nextState: {
          ...state,
          step: pts.length,
          mode: just,
          points: pts,
          basePoint: worldPt,
          prompt: `MLINE (W=${width}, ${just}) Specify next point or [Close/Undo] (Enter to finish):`,
          options: mlineDrawOptions(pts.length),
        },
      };
    }

    case 'WIPEOUT': {
      const pts = [...state.points, worldPt];
      return {
        nextState: {
          ...state,
          step: pts.length,
          points: pts,
          basePoint: worldPt,
          prompt: `WIPEOUT (${pts.length} pts) Specify next corner or [Close] (Enter to finish):`,
          options: pts.length >= 3 ? [{ label: 'Close & Create', keyword: 'C' }] : [],
        },
      };
    }

    case 'UCS': {
      // UCS Origin: a new origin, the axes stay (as in AutoCAD LT).
      if (state.mode === 'ORIGIN') {
        return {
          nextState: null,
          docPatch: (d) => withUcs(d, { origin: { x: worldPt.x, y: worldPt.y }, rotation: d.ucs?.rotation ?? 0 }),
          logs: [`UCS origin moved to (${worldPt.x.toFixed(prec)}, ${worldPt.y.toFixed(prec)}).`],
        };
      }
      if (state.points.length === 0) {
        return {
          nextState: {
            ...state,
            step: 1,
            points: [worldPt],
            basePoint: worldPt,
            prompt: 'UCS Specify point along new +X axis (or press Enter for 0°):',
            options: [{ label: '0° (Keep Axis)', keyword: 'ZERO' }],
          },
        };
      }
      const rot = angleBetweenPoints(state.points[0], worldPt);
      return {
        nextState: null,
        docPatch: (d) => withUcs(d, { origin: state.points[0], rotation: rot }),
        logs: [`UCS set to origin (${state.points[0].x.toFixed(prec)}, ${state.points[0].y.toFixed(prec)}), rotation ${(rot * RAD2DEG).toFixed(1)}°.`],
      };
    }

    case 'LENGTHEN': {
      const curMode = lengthenCurrentMode(state);
      if (state.mode?.startsWith('WAIT_') || state.numbers?.[0] === undefined) {
        return { nextState: state, logs: [LENGTHEN_MESSAGES.enterFirst[curMode]] };
      }
      const val = state.numbers[0];
      const valErr = validateLengthenValue(curMode, val);
      if (valErr) {
        return { nextState: lengthenWaitState(state, curMode), logs: [valErr] };
      }
      const hit = pickEntityAt(doc, worldPt, pickTol);
      if (!hit) return { nextState: state };
      if (isEntityLocked(hit, doc)) return lockedPick(state, 'LENGTHEN', hit, doc);
      if ((doc.constraints ?? []).some((c) => isWholeEntityFix(c) && c.entityIds.includes(hit.id))) {
        return { nextState: state, logs: ['LENGTHEN: Parametric FIX constraint prevents lengthening anchored object.'] };
      }
      const mode = curMode;
      const { entity: updated, reason } = lengthenEntityDetailed(hit, mode, val, worldPt);
      if (!updated) {
        const msg =
          reason === 'closed'
            ? 'LENGTHEN: Closed objects cannot be lengthened — use BREAK first to open it.'
            : reason === 'too_short'
              ? 'LENGTHEN: New length must be greater than zero.'
              : reason === 'arc_full'
                ? 'LENGTHEN: Arc cannot be lengthened to a full circle.'
                : reason === 'spline_invalid'
                  ? 'LENGTHEN: This spline cannot be lengthened accurately and was left unchanged.'
                  : 'LENGTHEN: Click an open line, arc, polyline, or spline.';
        return { nextState: state, logs: [msg] };
      }
      const rawLengthenDoc: CadDocument = {
        ...doc,
        entities: doc.entities.map((e) => (e.id === hit.id ? updated : e)),
      };
      const boundLengthen = adaptBoundStretch(doc, rawLengthenDoc, new Set([hit.id]), 'LENGTHEN');
      if (boundLengthen.kind === 'blocked') {
        return { nextState: state, logs: [boundLengthen.message] };
      }
      if (boundLengthen.kind === 'applied') {
        const solvedDoc = boundLengthen.doc;
        return {
          nextState: state,
          docPatch: () => solvedDoc,
          preSolved: true,
          pushUndo: true,
          logs: [
            `LENGTHEN (${mode}=${val}): Updated ${hit.type}.`,
            ...(boundLengthen.message ? [boundLengthen.message] : []),
          ],
        };
      }
      const resolvePairFast = (a: CadEntity, b: CadEntity, includeCenter: boolean): [number, number] =>
        resolveCoincidentPointIndices(a, b, undefined, undefined, undefined, includeCenter);
      const applyLengthen = (d: CadDocument): CadDocument => {
        const beforeHit = d.entities.find((e) => e.id === hit.id);
        let prunedDoc = d;
        if (
          beforeHit &&
          ((beforeHit.type === 'line' && updated.type === 'line') ||
            (beforeHit.type === 'arc' && updated.type === 'arc'))
        ) {
          prunedDoc = pruneInvalidatedCurveEndpointConstraints(prunedDoc, beforeHit, updated, resolvePairFast);
        }
        let nextDoc: CadDocument = {
          ...prunedDoc,
          entities: prunedDoc.entities.map((e) => (e.id === hit.id ? updated : e)),
        };
        if (beforeHit?.type === 'polyline' && updated.type === 'polyline') {
          nextDoc = remapPolylineConstraintsByGeometryMatch(nextDoc, beforeHit, updated, resolvePairFast);
        }
        return nextDoc;
      };
      const previewLengthenDoc = applyLengthen(doc);
      if (curveEditPreflightFails(doc, previewLengthenDoc, [hit.id])) {
        return { nextState: state, logs: ['LENGTHEN: Rejected because retained parametric constraints could not be satisfied.'] };
      }
      const removedCons = (doc.constraints?.length ?? 0) - (previewLengthenDoc.constraints?.length ?? 0);
      return {
        nextState: state,
        docPatch: applyLengthen,
        pushUndo: true,
        logs: [
          removedCons > 0
            ? `LENGTHEN (${mode}=${val}): Updated ${hit.type} (removed ${removedCons} invalidated constraint(s)).`
            : `LENGTHEN (${mode}=${val}): Updated ${hit.type}.`,
        ],
      };
    }

    case 'CENTERMARK': {
      let hit = pickEntityAt(doc, worldPt, pickTol, (e) => e.type === 'circle' || e.type === 'arc');
      if (!hit) {
        const block = pickEntityAt(doc, worldPt, pickTol, (e) => e.type === 'insert');
        if (block?.type === 'insert') {
          const children = resolveInsertEntities(block, doc);
          const childDoc = { ...doc, entities: children };
          hit = pickBestEntity(childDoc, worldPt, pickTol, (e) => e.type === 'circle' || e.type === 'arc');
          // A DIN 6885 keyway interrupts the bore. The generator represents it as a
          // closed polyline with two corners outside the pitch-concentric bore.
          if (!hit && block.blockName.startsWith('DIN867_GEAR_')) {
            const bore = pickBestEntity(childDoc, worldPt, pickTol, e => e.type === 'polyline' && e.closed);
            const pitch = children.find(e => e.type === 'circle');
            if (pitch?.type === 'circle' && bore?.type === 'polyline' && bore.vertices.length >= 8) {
              const radius = dist(pitch.center, bore.vertices[0]);
              const tolerance = radius * 1e-6;
              const rim = bore.vertices.filter(v => Math.abs(dist(pitch.center, v) - radius) <= tolerance);
              if (radius > 0 && radius < pitch.radius && rim.length === bore.vertices.length - 2) {
                hit = { ...pitch, radius };
              }
            }
          }
        }
      }
      if (!hit || (hit.type !== 'circle' && hit.type !== 'arc')) {
        return { nextState: state, logs: ['CENTERMARK: Click a circle or arc, including one in a block.'] };
      }
      const marks = createCenterMark(hit, doc);
      return {
        nextState: state,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ...marks] }),
        pushUndo: true,
        logs: ['CENTERMARK: Added center cross lines.'],
      };
    }

    case 'CENTERLINE': {
      const pickCenterLineSegment = (
        entities: readonly CadEntity[],
      ): { p1: Point2D; p2: Point2D } | null => {
        let bestDist = pickTol;
        let bestSeg: { p1: Point2D; p2: Point2D } | null = null;
        let bestIsArc = false;
        const considerEntity = (e: CadEntity) => {
          if (e.type === 'line') {
            if (dist(e.p1, e.p2) <= 1e-7) return;
            const d = distPointToSegment(worldPt, e.p1, e.p2);
            if (d <= bestDist) {
              bestDist = d;
              bestSeg = { p1: e.p1, p2: e.p2 };
              bestIsArc = false;
            }
          } else if (e.type === 'polyline') {
            const verts = e.vertices;
            const segCount = e.closed ? verts.length : verts.length - 1;
            for (let i = 0; i < segCount; i++) {
              const a = verts[i];
              const b = verts[(i + 1) % verts.length];
              if (dist(a, b) <= 1e-7) continue;
              const bulge = a.bulge ?? 0;
              if (Math.abs(bulge) < 1e-9) {
                const d = distPointToSegment(worldPt, a, b);
                if (d <= bestDist) {
                  bestDist = d;
                  bestSeg = { p1: { x: a.x, y: a.y }, p2: { x: b.x, y: b.y } };
                  bestIsArc = false;
                }
              } else {
                const arc = bulgeToArc(a, b, bulge);
                if (arc) {
                  const d = closestPointOnArc(worldPt, arc).dist;
                  if (d < bestDist - 1e-6) {
                    bestDist = d;
                    bestSeg = null;
                    bestIsArc = true;
                  }
                }
              }
            }
          }
        };
        const subDoc = { ...doc, entities: entities as CadEntity[] };
        const direct = pickBestEntity(subDoc, worldPt, pickTol, (e) => e.type === 'line' || e.type === 'polyline');
        if (direct) considerEntity(direct);
        if (!bestSeg && !bestIsArc) {
          const block = pickEntityAt(subDoc, worldPt, pickTol, (e) => e.type === 'insert');
          if (block?.type === 'insert') {
            for (const child of resolveInsertEntities(block, doc)) {
              if (child.type === 'line' || child.type === 'polyline') considerEntity(child);
            }
          }
        }
        return bestSeg;
      };

      const seg = pickCenterLineSegment(doc.entities);
      if (!seg) {
        return {
          nextState: state,
          logs: ['CENTERLINE: Click a line or straight polyline segment, including one in a block.'],
        };
      }
      if (state.points.length < 3) {
        return {
          nextState: {
            ...state,
            step: 1,
            points: [seg.p1, seg.p2, worldPt],
            prompt: 'CENTERLINE Select second line:',
          },
        };
      }
      const seg1 = { p1: state.points[0], p2: state.points[1] };
      const pick1 = state.points[2];
      const sameSegment =
        (dist(seg1.p1, seg.p1) < 1e-5 && dist(seg1.p2, seg.p2) < 1e-5) ||
        (dist(seg1.p1, seg.p2) < 1e-5 && dist(seg1.p2, seg.p1) < 1e-5);
      if (sameSegment) return { nextState: state };
      const cl = createCenterLineBetweenLines(seg1, seg, doc, pick1, worldPt);
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, cl] }),
        pushUndo: true,
        logs: ['CENTERLINE: Added centerline bisector.'],
      };
    }

    case 'DIMARC': {
      if (state.points.length === 0) {
        const pick = pickCurveTarget(doc, worldPt, pickTol, { circle: false });
        if (pick.kind !== 'curve' || !pick.target.start || !pick.target.end) {
          const reason = pick.kind === 'curve' ? 'circleOnly' : pick.kind;
          return { nextState: state, logs: [curvePickFailureMessage('DIMARC', reason)] };
        }
        const hit = pick.target;
        return {
          nextState: {
            ...state,
            step: 1,
            mode: hit.targetKind,
            entityIds: hit.entityId ? [hit.entityId] : [],
            numbers: hit.segment !== undefined ? [hit.segment] : undefined,
            points: [hit.center, hit.start!, hit.end!],
            basePoint: hit.center,
            prompt: 'DIMARC Specify arc length dimension location:',
          },
        };
      }
      const dimLayer = newDimLayer(doc, state.name);
      const rawDim: DimensionEntity = {
        ...base(),
        layer: dimLayer.layer,
        type: 'dimension',
        dimType: 'arcLength',
        p1: state.points[0],
        p2: state.points[1],
        p3: state.points[2],
        textPos: worldPt,
        ...(doc.dimStyle.name ? { styleName: doc.dimStyle.name } : {}),
      };
      const ent = curveDimensionBinding(rawDim, doc, state, 'arcLength');
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
        logs: ['DIMARC created.', ...dimLayer.note],
        ...(dimLayer.outcome ? { outcome: dimLayer.outcome } : {}),
      };
    }

    case 'DIMORDINATE': {
      const pickedSnap = pointMeta?.typedPoint ? null : (pointMeta?.endSnap ?? null);
      if (state.points.length === 0) {
        return {
          nextState: {
            ...state,
            step: 1,
            points: [worldPt],
            dimPointSnaps: [pickedSnap],
            basePoint: worldPt,
            prompt: 'DIMORDINATE Specify leader endpoint (horizontal=Y, vertical=X):',
          },
        };
      }
      const dimLayer = newDimLayer(doc, state.name);
      const baseDim: DimensionEntity = {
        ...base(),
        layer: dimLayer.layer,
        type: 'dimension',
        dimType: 'ordinate',
        p1: state.points[0],
        p2: state.points[0],
        textPos: worldPt,
        ...ordinateUcsFrame(doc),
        ...(doc.dimStyle.name ? { styleName: doc.dimStyle.name } : {}),
      };
      const rawDim: DimensionEntity = {
        ...baseDim,
        ordinateAxis: ordinateMeasurement(baseDim).isY ? 'y' : 'x',
      };
      const snap0 = state.dimPointSnaps?.[0] ?? null;
      const ent = bindDimensionAssociations(rawDim, doc, 1e-2, undefined, [snap0, snap0]);
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
        logs: ['DIMORDINATE created.', ...dimLayer.note],
        ...(dimLayer.outcome ? { outcome: dimLayer.outcome } : {}),
      };
    }

    case 'DIMCONTINUE':
    case 'DIMBASELINE': {
      const anchor = state.points[0];
      const baseTextPos = state.points[1];
      const stackIdx = state.numbers?.[0] ?? 1;
      const sideSign = state.numbers?.[1] ?? 1;
      const [modeKind, modeDir] = (state.mode ?? 'linear:horizontal').split(':');
      const offsetStep = baselineDimensionSpacing(baselineBaseDim(state, doc), doc);

      let textPos: Point2D;
      let linearDir: 'auto' | 'horizontal' | 'vertical' = 'auto';

      if (modeKind === 'aligned' && state.points.length >= 4) {
        const pA = state.points[2];
        const pB = state.points[3];
        const dir = unitDir(pA, pB);
        const norm = { x: -dir.y, y: dir.x };
        const baseOff = (baseTextPos.x - pA.x) * norm.x + (baseTextPos.y - pA.y) * norm.y;
        const sign = baseOff < 0 ? -1 : 1;
        const totalOff = state.name === 'DIMBASELINE' ? baseOff + sign * stackIdx * offsetStep : baseOff;
        const mid = { x: (anchor.x + worldPt.x) * 0.5, y: (anchor.y + worldPt.y) * 0.5 };
        textPos = { x: mid.x + norm.x * totalOff, y: mid.y + norm.y * totalOff };
      } else if (state.numbers && state.numbers.length >= 3) {
        const rot = state.numbers[2];
        const nx = -Math.sin(rot);
        const ny = Math.cos(rot);
        const mid = { x: (anchor.x + worldPt.x) * 0.5, y: (anchor.y + worldPt.y) * 0.5 };
        const midOff = mid.x * nx + mid.y * ny;
        const baseOff = baseTextPos.x * nx + baseTextPos.y * ny;
        const targetOff = state.name === 'DIMBASELINE' ? baseOff + sideSign * stackIdx * offsetStep : baseOff;
        textPos = { x: mid.x + nx * (targetOff - midOff), y: mid.y + ny * (targetOff - midOff) };
        linearDir = modeDir === 'vertical' ? 'vertical' : modeDir === 'horizontal' ? 'horizontal' : 'auto';
      } else if (modeDir === 'vertical') {
        linearDir = 'vertical';
        textPos =
          state.name === 'DIMBASELINE'
            ? { x: baseTextPos.x + sideSign * stackIdx * offsetStep, y: (anchor.y + worldPt.y) * 0.5 }
            : { x: baseTextPos.x, y: (anchor.y + worldPt.y) * 0.5 };
      } else {
        linearDir = 'horizontal';
        textPos =
          state.name === 'DIMBASELINE'
            ? { x: (anchor.x + worldPt.x) * 0.5, y: baseTextPos.y + sideSign * stackIdx * offsetStep }
            : { x: (anchor.x + worldPt.x) * 0.5, y: baseTextPos.y };
      }

      const inheritedRot = modeKind !== 'aligned' && state.numbers && state.numbers.length >= 3 ? state.numbers[2] : undefined;
      const dimLayer = newDimLayer(doc, state.name);
      const rawDim: DimensionEntity = {
        ...base(),
        layer: dimLayer.layer,
        type: 'dimension',
        dimType: modeKind === 'aligned' ? 'aligned' : 'linear',
        p1: anchor,
        p2: worldPt,
        textPos,
        linearDir,
        ...(inheritedRot !== undefined ? { rotation: inheritedRot } : {}),
        ...(doc.dimStyle.name ? { styleName: doc.dimStyle.name } : {}),
      };
      const anchorSnap = state.dimPointSnaps?.[0] ?? null;
      const pickedSnap = pointMeta?.typedPoint ? null : (pointMeta?.endSnap ?? null);
      const ent = bindDimensionAssociations(rawDim, doc, 1e-2, undefined, [anchorSnap, pickedSnap]);
      const nextAnchor = state.name === 'DIMCONTINUE' ? worldPt : anchor;
      const nextAnchorSnap =
        state.name === 'DIMCONTINUE' ? assocRefToPickedSnap(doc, ent.assocRef2, worldPt) : anchorSnap;
      return {
        nextState: {
          ...state,
          points: [nextAnchor, baseTextPos, ...state.points.slice(2)],
          dimPointSnaps: [nextAnchorSnap],
          numbers: inheritedRot !== undefined ? [stackIdx + 1, sideSign, inheritedRot] : [stackIdx + 1, sideSign],
          basePoint: nextAnchor,
        },
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
        logs: dimLayer.note,
        ...(dimLayer.outcome ? { outcome: dimLayer.outcome } : {}),
      };
    }

    default:
      return { nextState: state };
  }
}

/**
 * TEXT asks for the height and then the rotation after the start point, as in AutoCAD LT (tekst-hoejde-foerst,
 * tekst-i-drejet-ucs-01). Enter keeps each suggestion: the current text height and 0°, measured from the UCS X axis.
 * A text style with a fixed height skips the height. Text typed at either question is the text at once, with the
 * suggestions, so `TEXT pt text` (scripts and old habits) still works.
 */
export const TEXT_HEIGHT_STEP = 2;
export const TEXT_ROTATION_STEP = 3;

function textEntryStep(state: ActiveCommandState): CommandActionResult {
  return {
    nextState: { ...state, step: 1, mode: undefined, basePoint: null, prompt: 'TEXT Type text string in command line and press Enter:', options: [] },
    expectText: true,
  };
}

function textRotationStep(state: ActiveCommandState): CommandActionResult {
  return {
    nextState: {
      ...state,
      step: TEXT_ROTATION_STEP,
      mode: undefined,
      basePoint: state.points[0] ?? null,
      prompt: `TEXT Specify rotation angle of text <${Number((state.numbers?.[1] ?? 0).toFixed(6))}>:`,
      options: [],
    },
  };
}

function textAfterStartPoint(state: ActiveCommandState, doc: CadDocument): CommandActionResult {
  const styleName = doc.currentTextStyle;
  const fixedHeight = styleName ? doc.textStyles?.find((s) => s.name === styleName)?.height : undefined;
  if (fixedHeight && fixedHeight > 0) return textRotationStep(state);
  const h = state.numbers?.[0] ?? (doc.settings.textHeight || 12);
  return {
    nextState: {
      ...state,
      step: TEXT_HEIGHT_STEP,
      mode: undefined,
      basePoint: state.points[0] ?? null,
      prompt: `TEXT Specify height <${Number(h.toFixed(6))}>:`,
      options: [],
    },
  };
}

function textHeightGiven(state: ActiveCommandState, height: number): CommandActionResult {
  if (!(height > 0) || !Number.isFinite(height)) return { nextState: state, logs: ['TEXT: The height must be greater than 0.'] };
  // Keep the proposed height in the command until placement. U and Esc leave the drawing untouched.
  return textRotationStep({ ...state, numbers: [height, state.numbers?.[1] ?? 0], textHeightEntered: true });
}

function textRotationGiven(state: ActiveCommandState, rotDeg: number): CommandActionResult {
  const rot = Number.isFinite(rotDeg) ? rotDeg : 0;
  return textEntryStep({ ...state, numbers: [state.numbers?.[0] ?? 12, rot] });
}

/** Input at the TEXT height or rotation question. */
function handleTextSizeInput(state: ActiveCommandState, trimmed: string, doc: CadDocument, cursorWorld: Point2D | null): CommandActionResult {
  const start = state.points[0];
  const asText = () => handleCommandInput({ ...state, step: 1, mode: undefined }, trimmed, doc, cursorWorld, 5);
  if (state.step === TEXT_HEIGHT_STEP) {
    if (!trimmed) return textRotationStep(state);
    const parsed = parseCadInput(trimmed, start, cursorWorld, doc.ucs);
    if (parsed.kind === 'number') return textHeightGiven(state, parsed.value);
    if (parsed.kind === 'point' && start) return textHeightGiven(state, dist(start, parsed.point));
    return asText();
  }
  if (!trimmed) return textEntryStep(state);
  const angle = parseAngleExpr(trimmed);
  if (angle !== null) return textRotationGiven(state, angle);
  const parsed = parseCadInput(trimmed, start, cursorWorld, doc.ucs);
  if (parsed.kind === 'point' && start && dist(start, parsed.point) > 1e-9) {
    return textRotationGiven(state, (angleBetweenPoints(start, parsed.point) - ucsRotation(doc.ucs)) * RAD2DEG);
  }
  return asText();
}

/**
 * Handle typed text / numbers / coordinates / keywords / Enter inside an active command.
 */
const ZOOM_OBJECT_PROMPT = 'ZOOM Select objects to zoom to, then press Enter:';

/** ZOOM Object: frame the objects' extents like a zoom window (the canvas fits it to the view). */
function zoomToObjects(doc: CadDocument, ids: Set<string>): CommandActionResult {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const e of doc.entities) {
    if (!ids.has(e.id)) continue;
    const b = entityBBox(e, doc);
    if (![b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite)) continue;
    minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY);
  }
  if (!Number.isFinite(minX)) return { nextState: null, logs: ['ZOOM: The selected objects have no extents to zoom to.'] };
  return { nextState: null, selection: ids, zoomAction: { window: [{ x: minX, y: minY }, { x: maxX, y: maxY }] }, logs: ['Zoomed to the selected objects.'] };
}

export function handleCommandInput(
  state: ActiveCommandState,
  rawInput: string,
  doc: CadDocument,
  cursorWorld: Point2D | null,
  pickTol: number,
  prevSelectionIds?: Set<string>,
  inputMeta?: CommandPointMeta,
): CommandActionResult {
  const textStep = isCommandTextStep(state, rawInput);
  const units = doc.settings?.units ?? null;
  const angleStep = isAngleInputStep(state);
  // `<45` (an angle lock Desk2D does not have) is refused, and so is the bare number typed right after it.
  const angleLock = tryHandleAngleLockInput(state, rawInput, textStep);
  if (angleLock) return angleLock;
  if (state.refusedAngleLock) state = { ...state, refusedAngleLock: undefined };
  // Lengths are read in the drawing's units (6-3/4 is 6.75 in inches, 6 minus 3/4 in millimetres), and the history
  // says which number an ambiguous length became before the command answers (broek-indtastning-01). A step that
  // asks for an angle reads degrees the same way in every unit: 45-1/2 is 44.5 (vinkel-broek-og-valg-01).
  const { result: res, readings } = withInputUnits(units, () =>
    handleCommandInputInner(state, rawInput, doc, cursorWorld, pickTol, prevSelectionIds, inputMeta), angleStep);
  const out = withDefaultUndoLabel(
    state.name,
    withCommandUndoTracking(
      state,
      withEraseSession(state, withCornerNotice(state, isPowerEditSelectState(state) ? filterPowerEditSelection(state, res, doc) : res)),
    ),
    state,
  );
  // Unmarked distances are arithmetic in drawing units. Show the difference at the point of entry.
  if (state.name === 'LINE' && isImperialUnits(doc.settings.units)) {
    const distance = /^([0-9]+)-([0-9]+)$/.exec(rawInput.trim());
    if (distance && out.docPatch) {
      const [, feet, inches] = distance;
      const units = doc.settings.units;
      const marked = (Number(feet) * 12 + Number(inches)) / (units === 'ft' ? 12 : 1);
      const difference = Number(feet) - Number(inches);
      if (Number.isFinite(marked) && difference !== marked) {
        const hint = `${distance[0]} = ${difference} ${units}  ·  ${feet}'-${inches}" = ${Number(marked.toPrecision(12))} ${units}`;
        return { ...out, logs: [...(out.logs ?? []), hint] };
      }
    }
    if (!out.docPatch && out.logs?.some(line => line.startsWith('Invalid input'))) {
      const typed = rawInput.trim();
      const marked = typed.replace(/(\d)\s*(ft|in)(?=$|[,;<])/gi, (_, digit, unit) =>
        digit + (unit.toLowerCase() === 'ft' ? "'" : '"'));
      if (typed !== marked) {
        const extra = /^\d+'$/.test(marked) ? `  ·  ${marked}-0"` : '';
        return { ...out, logs: [...out.logs, `Try again · ${marked}${extra}`] };
      }
    }
  }
  // Let the command parse lengths and points first. Only explain a rejected expression.
  const trimmed = rawInput.trim();
  if (!textStep && out.nextState === state && out.logs?.some((l) => l.startsWith(`Invalid input "${trimmed}"`))) {
    const help = feetInchesRefusal(rawInput, units) ?? spacedFractionRefusal(rawInput, units, angleStep);
    if (help) {
      return {
        ...out,
        logs: out.logs.map((l) => (l.startsWith(`Invalid input "${trimmed}"`) ? help : l)),
      };
    }
  }
  if (!readings.length) return out;
  return { ...out, logs: [...readings.map(lengthReadingLine), ...(out.logs ?? [])] };
}

// script-svar-01: after the pattern name, -HATCH P asks for the pattern's scale and angle (Enter keeps them), then
// goes back to the internal point. The pick prompt waits in hatchPick while the two questions are asked.
const HATCH_PAT_SCALE = 'WAIT_PAT_SCALE';
const HATCH_PAT_ANGLE = 'WAIT_PAT_ANGLE';
const isHatchPatternSizeMode = (mode: string | undefined): boolean => mode === HATCH_PAT_SCALE || mode === HATCH_PAT_ANGLE;
const hatchPickPrompt = (state: ActiveCommandState): string => state.hatchPickPrompt ?? state.prompt;
const fmtHatch = (n: number): string => String(Number(n.toFixed(4)));

function hatchScaleState(state: ActiveCommandState, doc: CadDocument): ActiveCommandState {
  return { ...state, mode: HATCH_PAT_SCALE, hatchPickPrompt: state.prompt, prompt: `HATCH Specify a scale for the pattern <${String(Number(doc.settings.hatchScale.toFixed(4)))}>:` };
}

/** The scale or angle typed after -HATCH P <pattern>; null when the input is not a number (a point, an option). */
function hatchPatternSizeInput(state: ActiveCommandState, rawInput: string, doc: CadDocument, cursorWorld: Point2D | null): CommandActionResult | null {
  const raw = rawInput.trim();
  const pick: ActiveCommandState = { ...state, mode: undefined, hatchPickPrompt: undefined, prompt: hatchPickPrompt(state) };
  if (state.mode === HATCH_PAT_SCALE) {
    const toAngle: ActiveCommandState = { ...state, mode: HATCH_PAT_ANGLE, prompt: `HATCH Specify an angle for the pattern <${String(Number(doc.settings.hatchAngle.toFixed(4)))}>:` };
    if (!raw) return { nextState: toAngle };
    const parsed = parseCadInput(raw, null, cursorWorld, doc.ucs);
    if (parsed.kind !== 'number') return null;
    if (!(parsed.value > 0)) return { nextState: state, logs: [`Invalid input "${raw}" for HATCH: the scale must be greater than 0.`] };
    const scale = parsed.value;
    return { nextState: toAngle, docPatch: (d) => ({ ...d, settings: { ...d.settings, hatchScale: scale } }), logs: [`HATCH: Pattern scale set to ${fmtHatch(scale)}.`] };
  }
  if (!raw) return { nextState: pick };
  const parsed = parseCadInput(raw, null, cursorWorld, doc.ucs);
  if (parsed.kind !== 'number') return null;
  const angle = parsed.value;
  return { nextState: pick, docPatch: (d) => ({ ...d, settings: { ...d.settings, hatchAngle: angle } }), logs: [`HATCH: Pattern angle set to ${fmtHatch(angle)}°.`] };
}

interface DraftTarget {
  point: Point2D;
  scaleFactor?: number;
  rotation?: number;
  deltaRad?: number;
  entity?: CadEntity;
  state?: ActiveCommandState;
  markerOnly?: boolean;
}

type InspectTarget = (target: DraftTarget) => CommandActionResult;

function handleCommandInputInner(
  state: ActiveCommandState,
  rawInput: string,
  doc: CadDocument,
  cursorWorld: Point2D | null,
  pickTol: number,
  prevSelectionIds?: Set<string>,
  inputMeta?: CommandPointMeta,
  inspect?: InspectTarget,
): CommandActionResult {
  const uxPointIn = tryHandleUxPointPickInput(state, rawInput, doc, cursorWorld);
  if (uxPointIn) return uxPointIn;
  // DRAWORDER Front / Back / Above objects / Under objects (drawOrder.ts). The compare step takes clicks, x,y, L, P,
  // ALL and Enter; any other text keeps the step and says what to do.
  if (state.name === 'DRAWORDER' && ((state.step === 0 && !state.mode) || isDrawOrderRefStep(state))) {
    const drawOrder = handleDrawOrderInput(state, rawInput, {
      visible: spaceEntities(doc).filter((e) => isEntityVisible(e, doc)),
      previous: prevSelectionIds ?? null,
    });
    if (drawOrder) return drawOrder;
    if (isDrawOrderRefStep(state)) {
      const typed = parseCadInput(rawInput.trim(), null, cursorWorld, doc.ucs);
      if (typed.kind === 'point') return handleCommandPoint(state, typed.point, doc, pickTol);
      return { nextState: state, logs: [historyLine('DRAWORDER: Click the objects to compare with, type x,y, L, P or ALL, then press Enter.')] };
    }
  }
  const trimmedUndoWord = rawInput.trim().toUpperCase();
  if (trimmedUndoWord === 'U') {
    const inCmdUndo = tryHandleInCommandUndo(state, doc, false);
    if (inCmdUndo) return inCmdUndo;
  }
  const arrayIn = handleArrayPromptInput(state, rawInput, doc, cursorWorld, pickTol);
  if (arrayIn) return arrayIn;
  const dashIn = handleScriptDashInput(state, rawInput, doc);
  if (dashIn) return dashIn;
  if (state.name === 'HATCH' && isHatchPatternSizeMode(state.mode)) {
    const sized = hatchPatternSizeInput(state, rawInput, doc, cursorWorld);
    if (sized) return sized;
    // A point (or an option) here: the scale and angle stay, and the input picks the area as before.
    return handleCommandInputInner({ ...state, mode: undefined, prompt: hatchPickPrompt(state) }, rawInput, doc, cursorWorld, pickTol, prevSelectionIds, inputMeta, inspect);
  }
  const sketchDimIn = tryHandleSketchDimInput(state, rawInput, doc);
  if (sketchDimIn) return sketchDimIn;
  if (state.name === 'MEASUREGEOM') {
    const t = rawInput.trim();
    const parsedPt = t ? parseCadInput(t, state.basePoint, cursorWorld, doc.ucs) : null;
    let resolvedPt: Point2D | null = parsedPt?.kind === 'point' ? parsedPt.point : null;
    if (!resolvedPt && parsedPt?.kind === 'number' && state.basePoint && cursorWorld) {
      const dx = cursorWorld.x - state.basePoint.x;
      const dy = cursorWorld.y - state.basePoint.y;
      const len = Math.hypot(dx, dy);
      if (len > 1e-9) {
        resolvedPt = { x: state.basePoint.x + (dx / len) * parsedPt.value, y: state.basePoint.y + (dy / len) * parsedPt.value };
      }
    }
    return handleMeasureGeomInput(state, rawInput, doc, resolvedPt, pickTol);
  }
  if (state.name === 'ELLIPSE' && state.points.length === 0 && /^(I|ISO|ISOCIRCLE)$/i.test(rawInput.trim())) {
    if (!doc.settings.isometricSnap) return { nextState: state, logs: [UNAVAILABLE_TEXT.isocircleWord] };
    return { nextState: { ...state, mode: 'ISO', prompt: 'ELLIPSE (ISO) Specify center point:', options: [] } };
  }
  const plineChoice = tryHandlePlineChoiceInput(state, rawInput, doc);
  if (plineChoice) return plineChoice;
  const ellipseChoice = ellipseChoiceInput(state, rawInput);
  if (ellipseChoice) return ellipseChoice;
  if (isPickingRotationReference(state)) {
    const raw = rawInput.trim();
    if (raw.toUpperCase() === 'LINEANGLE') {
      const angle = selectedLineAngle(state, doc);
      if (angle !== undefined) return rotateTarget(state, angle, doc.settings.precision);
    }
    const parsed = parseCadInput(raw, state.basePoint, cursorWorld, doc.ucs);
    if (parsed.kind === 'number') return rotateTarget(state, parsed.value);
    // Same feedback as the target step: text that is neither degrees nor a choice is reported, Enter just repeats the step.
    return { nextState: state, logs: [raw ? `Invalid input "${raw}" for ROTATE.` : state.mode === 'REF_BASE'
      ? 'ROTATE: Pick the first reference point, or type the reference angle in degrees.'
      : 'ROTATE: Pick the second reference point, or type the reference angle in degrees.'] };
  }
  if (state.name === 'TRIM' || state.name === 'EXTEND') {
    if (state.entityIds?.length && /^(?:ALL|A)$/i.test(rawInput.trim())) {
      return { nextState: state.name === 'TRIM' ? trimPickState(state.step) : extendPickState(state.step) };
    }
    if (isBoundaryOptionInput(rawInput)) {
      return { nextState: { ...state, mode: 'BOUNDARY', options: [],
        prompt: state.name === 'TRIM'
          ? 'TRIM Click the cutting boundary to use for the next cut (or type x,y):'
          : 'EXTEND Click the boundary edge to extend to (or type x,y):' } };
    }
  }
  if (state.name === 'OFFSET' && state.step === 0) {
    const curDist = state.numbers?.[0] ?? doc.settings.offsetDist ?? defaultOffsetDistance(doc.settings.units);
    const curLayer = resolveOffsetLayerMode(state.offsetLayer);
    const chosenLayer = offsetLayerKeyword(rawInput);
    if (chosenLayer) {
      if (state.offsetLayerPersist !== false) writeOffsetLayerMode(chosenLayer);
      return { nextState: offsetStep0State(state, curDist, chosenLayer, 'selectOrDistance') };
    }
    if (state.mode === 'LAYER') {
      if (!rawInput.trim()) {
        return { nextState: offsetStep0State(state, curDist, curLayer, 'selectOrDistance') };
      }
      return { nextState: state, logs: [historyLine(OFFSET_LAYER_INVALID_INPUT)] };
    }
    if (isOffsetLayerOptionKeyword(rawInput)) {
      const layerText = curLayer === 'Source' ? 'Source' : 'Current';
      return {
        nextState: {
          ...state,
          mode: 'LAYER',
          prompt: `OFFSET Enter layer option for offset objects [Source/Current] <${layerText}>:`,
          options: offsetLayerOptions(curLayer),
        },
      };
    }
  }
  const pickWordIn = tryHandlePickWordInput(state, rawInput, doc, pickTol, prevSelectionIds);
  if (pickWordIn) return pickWordIn;
  if (state.name === 'PLACETABLE') {
    const t = rawInput.trim();
    if (!t || /^(CANCEL|C|DONE|D)$/i.test(t)) return { nextState: null, logs: ['PLACETABLE: Cancelled — no table placed.'] };
    const pc = parseCadInput(t, state.basePoint, cursorWorld, doc.ucs);
    if (pc.kind === 'point') return handleCommandPoint(state, pc.point, doc, pickTol);
    return { nextState: state, logs: ['PLACETABLE: Click on the canvas or type x,y for the top-left corner (Esc cancels).'] };
  }
  if (state.name === 'AUDIT' && state.mode === 'CONFIRM_DELETE') {
    const t = rawInput.trim().toUpperCase();
    const ids = new Set(state.entityIds ?? []);
    if (t === 'DELETE' || t === 'D' || t === 'Y' || t === 'YES') {
      // Delete exactly the objects that were listed — nothing else, and never on a layer locked in the meantime.
      const del = (d: CadDocument) => new Set(d.entities.filter((e) => ids.has(e.id) && !isEntityLocked(e, d)).map((e) => e.id));
      const count = del(doc).size;
      return {
        nextState: null,
        docPatch: count > 0 ? (d) => { const gone = del(d); return { ...d, entities: d.entities.filter((e) => !gone.has(e.id)) }; } : undefined,
        pushUndo: count > 0,
        selection: count > 0 ? new Set() : undefined,
        executed: true,
        logs: [count > 0 ? `AUDIT: Deleted ${count} broken ${count === 1 ? 'object. Ctrl+Z restores it.' : 'objects. Ctrl+Z restores them.'}` : "AUDIT: Nothing deleted — the listed objects are gone or now on locked layers."],
      };
    }
    if (t === '' || t === 'SHOW' || t === 'S' || t === 'SELECT') {
      const win = boundsOfEntities(doc, ids);
      return {
        nextState: null,
        selection: ids,
        executed: true,
        ...(win ? { zoomAction: { window: win } } : {}),
        logs: [historyLineCount(ids.size, 'AUDIT: Selected 1 broken object — nothing deleted. Press Delete to remove it, or AUDIT again.',
          'AUDIT: Selected {count} broken objects — nothing deleted. Press Delete to remove them, or AUDIT again.')],
      };
    }
    if (t === 'KEEP' || t === 'K' || t === 'N' || t === 'NO') {
      return { nextState: null, executed: true, logs: ['AUDIT: Kept the objects — nothing deleted.'] };
    }
    // Anything else (e.g. the next command in a script): keep the objects and run it.
    const nextCmd = resolveCommandName(rawInput.trim(), doc.customAliases);
    if (nextCmd) {
      const res = startCommand(nextCmd, doc, prevSelectionIds ?? new Set());
      return { ...res, logs: ['AUDIT: Kept the objects — nothing deleted.', ...(res.logs ?? [])] };
    }
    return { nextState: state, logs: ['AUDIT: Type Show, Delete or Keep (Enter = Show).'] };
  }
  const bxIn = tryHandleBlockXrefInput(state, rawInput, doc);
  if (bxIn) return bxIn;
  const findBlocksIn = tryHandleFindBlocksInput(state, rawInput, doc);
  if (findBlocksIn) return findBlocksIn;
  const layerMergeIn = tryHandleLayerMergeInput(state, rawInput, doc);
  if (layerMergeIn) return layerMergeIn;
  const pointStyleIn = tryHandlePointStyleInput(state, rawInput);
  if (pointStyleIn) return pointStyleIn;
  const xrefLayerIn = tryHandleXrefLayerPickInput(state, rawInput);
  if (xrefLayerIn) return xrefLayerIn;
  const layerPickIn = tryHandleLayerPickInput(state, rawInput, doc, cursorWorld, pickTol);
  if (layerPickIn) return layerPickIn;
  const layerDeleteIn = tryHandleLayerDeleteInput(state, rawInput, doc, prevSelectionIds ?? new Set());
  if (layerDeleteIn) return layerDeleteIn;
  const renameIn = tryHandleRenameInput(state, rawInput, doc);
  if (renameIn) return renameIn;
  const sheetIn = tryHandleSheetCommandInput(state, rawInput, doc);
  if (sheetIn) return sheetIn;
  const powerIn = tryHandlePowerEditInput(state, rawInput, doc, cursorWorld, pickTol);
  if (powerIn) return powerIn;
  const annotateIn = tryHandleAnnotateInput(state, rawInput, doc, cursorWorld);
  if (annotateIn) return annotateIn;
  // Verb-first object picking (mode SELECT, and Power Edit SELECT steps) is always finished by the shared
  // selection handler below, never by a command's own text parser (e.g. TCOUNT would read Enter as options).
  const inGenericObjectPick = state.mode === 'SELECT' || state.mode === 'SELECT_W' || state.mode === 'SELECT_C';
  // Exception: the region / boolean / SUPERHATCH pick steps own their SELECT step (KEEP toggle, Done builds the result).
  const ownsSelectStep = SELECT_STEP_OWNERS.has(state.name);
  const inObjectPick = inGenericObjectPick && !ownsSelectStep;
  // DOGBONE's verb-first pick offers one keyword of its own: the 1-click Geometry Doctor repair of selected loose lines
  if (inObjectPick && state.name === 'DOGBONE' && rawInput.trim().toUpperCase() === 'GEOMDOCTOR') {
    const camIn = tryHandleV4CommandInput(state, rawInput, doc);
    if (camIn) return camIn;
  }
  if (!inObjectPick && !isPowerEditSelectState(state)) {
    const v3In = tryHandleV3CommandInput(state, rawInput, doc);
    if (v3In) return v3In;
    const v4In = tryHandleV4CommandInput(state, rawInput, doc);
    if (v4In) return v4In;
    const v5In = tryHandleV5CommandInput(state, rawInput, doc);
    if (v5In) return v5In;
    const engraveIn = tryHandleEngraveInput(state, rawInput);
    if (engraveIn) return engraveIn;
  }
  const trimmed = rawInput.trim();
  const upper = trimmed.toUpperCase();
  const base = () => makeBaseProps(doc);
  const prec = doc.settings.precision;

  // TEXT height and rotation after the start point (Enter keeps the suggestion; typed text is the text at once)
  if (state.name === 'TEXT' && (state.step === TEXT_HEIGHT_STEP || state.step === TEXT_ROTATION_STEP)) {
    return handleTextSizeInput(state, trimmed, doc, cursorWorld);
  }

  // Special text-entry steps (TEXT content or LEADER text)
  if (state.name === 'TEXT' && state.step === 1) {
    if (!trimmed) return { nextState: null, logs: ['TEXT cancelled.'] };
    const styleName = doc.currentTextStyle;
    const activeStyle = styleName ? doc.textStyles?.find((s) => s.name === styleName) : undefined;
    const ent: CadEntity = {
      ...base(),
      type: 'text',
      position: state.points[0],
      text: trimmed,
      height: (activeStyle?.height && activeStyle.height > 0 ? activeStyle.height : state.numbers?.[0]) ?? doc.settings.textHeight,
      ...(!state.textHeightEntered && !activeStyle?.height && !activeStyle?.annotative
        ? { standardHeight: state.numbers?.[0] } : {}),
      // The rotation is typed from the UCS X axis (0 = along the UCS), as in AutoCAD LT (tekst-i-drejet-ucs-01).
      rotation: (state.numbers?.[1] ?? 0) * DEG2RAD + ucsRotation(doc.ucs),
      align: state.textCentered ? 'center' : 'left',
      ...(styleName ? { styleName } : {}),
      ...(activeStyle?.fontFamily ? { fontFamily: activeStyle.fontFamily } : {}),
      ...(activeStyle?.widthFactor ? { widthFactor: activeStyle.widthFactor } : {}),
      ...(activeStyle?.obliqueDeg && Math.abs(activeStyle.obliqueDeg) > 1e-4
        ? { obliqueDeg: activeStyle.obliqueDeg }
        : {}),
      ...(activeStyle?.bold ? { bold: true } : {}),
      ...(activeStyle?.italic ? { italic: true } : {}),
      ...(activeStyle?.annotative ? { annotative: true } : {}),
    };
    return {
      nextState: null,
      docPatch: (d) => ({
        ...d,
        settings: state.textHeightEntered ? { ...d.settings, textHeight: ent.height } : d.settings,
        entities: [...d.entities, ent],
      }),
      pushUndo: true,
      logs: [`TEXT created: "${trimmed}"${styleName ? ` [${styleName}]` : ''}.`],
    };
  }

  if (state.name === 'LEADER' && state.mode === 'TEXT') {
    const dimLayer = newDimLayer(doc, state.name);
    const dimScale = doc.dimStyle.scale > 0 && Number.isFinite(doc.dimStyle.scale) ? doc.dimStyle.scale : 1;
    const leaderTextH = Number((doc.dimStyle.textHeight * dimScale).toPrecision(6));
    const leaderArrowSz = Number((doc.dimStyle.arrowSize * dimScale).toPrecision(6));
    const styleName = doc.currentTextStyle;
    const activeStyle = styleName
      ? doc.textStyles?.find((s) => s.name.toLowerCase() === styleName.toLowerCase())
      : undefined;
    const ent: CadEntity = {
      ...base(),
      layer: dimLayer.layer,
      type: 'leader',
      points: state.points,
      text: trimmed || 'NOTE',
      textHeight: activeStyle?.height && activeStyle.height > 0 ? activeStyle.height : leaderTextH,
      ...(!activeStyle?.height && !activeStyle?.annotative ? { standardHeight: leaderTextH } : {}),
      // In a rotated UCS the text runs along the UCS X axis, as in AutoCAD LT (tekst-i-drejet-ucs-01).
      ...(ucsRotation(doc.ucs) !== 0 ? { textRotation: ucsRotation(doc.ucs) } : {}),
      arrowSize: leaderArrowSz,
      ...(styleName ? { styleName } : {}),
      ...(activeStyle?.fontFamily ? { fontFamily: activeStyle.fontFamily } : {}),
      ...(activeStyle?.widthFactor ? { widthFactor: activeStyle.widthFactor } : {}),
      ...(activeStyle?.obliqueDeg && Math.abs(activeStyle.obliqueDeg) > 1e-4
        ? { obliqueDeg: activeStyle.obliqueDeg }
        : {}),
      ...(activeStyle?.bold ? { bold: true } : {}),
      ...(activeStyle?.italic ? { italic: true } : {}),
      ...(activeStyle?.annotative ? { annotative: true } : {}),
    };
    return {
      nextState: null,
      docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
      pushUndo: true,
      logs: [`LEADER created: "${ent.text}".`, ...dimLayer.note],
      ...(dimLayer.outcome ? { outcome: dimLayer.outcome } : {}),
    };
  }

  // CLI -LAYER interactive / scriptable sub-options
  if (state.name === '-LAYER') {
    const menuState: ActiveCommandState = {
      name: '-LAYER',
      step: 0,
      mode: 'MENU',
      prompt: '-LAYER Enter an option [Make/New/Set/Color/ON/OFf/Freeze/Thaw/LOck/Unlock/Plot] <Exit>:',
      options: [
        { label: 'Make', keyword: 'M' },
        { label: 'New', keyword: 'N' },
        { label: 'Set', keyword: 'S' },
        { label: 'Color', keyword: 'C' },
        { label: 'ON', keyword: 'ON' },
        { label: 'OFF', keyword: 'OFF' },
      ],
      points: [],
    };
    const parseLayerColorInput = (rawCol: string): string | null => {
      const cUp = rawCol.trim().toUpperCase();
      const named: Record<string, number> = {
        RED: 1, YELLOW: 2, GREEN: 3, CYAN: 4, BLUE: 5, MAGENTA: 6, WHITE: 7, GRAY: 8, GREY: 8,
      };
      if (named[cUp] !== undefined) return aciToHex(named[cUp]);
      const n = parseInt(cUp, 10);
      if (Number.isFinite(n) && n >= 1 && n <= 255) return aciToHex(n);
      if (/^#[0-9a-f]{6}$/i.test(cUp)) return cUp.toLowerCase();
      return null;
    };
    if (!state.mode || state.mode === 'MENU') {
      if (!trimmed) return { nextState: null, logs: ['-LAYER finished.'] };
      if (upper === 'M' || upper === 'MAKE') {
        return { nextState: { ...menuState, mode: 'MAKE', prompt: '-LAYER Enter name for new layer (becomes current):' } };
      }
      if (upper === 'N' || upper === 'NEW') {
        return { nextState: { ...menuState, mode: 'NEW', prompt: '-LAYER Enter name list for new layer(s):' } };
      }
      if (upper === 'S' || upper === 'SET') {
        return { nextState: { ...menuState, mode: 'SET', prompt: '-LAYER Enter layer name to make current:' } };
      }
      if (upper === 'C' || upper === 'COLOR') {
        return { nextState: { ...menuState, mode: 'COLOR_VAL', prompt: '-LAYER Enter color (1-255 or name):' } };
      }
      if (upper === 'ON' || upper === 'OFF' || upper === 'OF') {
        const isOn = upper === 'ON';
        return { nextState: { ...menuState, mode: isOn ? 'ON' : 'OFF', prompt: `-LAYER Enter layer name(s) to turn ${isOn ? 'ON' : 'OFF'}:` } };
      }
      if (upper === 'F' || upper === 'FREEZE') {
        return { nextState: { ...menuState, mode: 'FREEZE', prompt: '-LAYER Enter layer name(s) to freeze:' } };
      }
      if (upper === 'T' || upper === 'THAW') {
        return { nextState: { ...menuState, mode: 'THAW', prompt: '-LAYER Enter layer name(s) to thaw:' } };
      }
      if (upper === 'LO' || upper === 'LOCK') {
        return { nextState: { ...menuState, mode: 'LOCK', prompt: '-LAYER Enter layer name(s) to lock:' } };
      }
      if (upper === 'U' || upper === 'UNLOCK') {
        return { nextState: { ...menuState, mode: 'UNLOCK', prompt: '-LAYER Enter layer name(s) to unlock:' } };
      }
      if (upper === 'P' || upper === 'PLOT') {
        return { nextState: { ...menuState, mode: 'PLOT_VAL', prompt: '-LAYER Enter plot preference [Plot/No] <Plot>:' } };
      }
      return { nextState: menuState, logs: [`Invalid input "${trimmed}" for -LAYER.`] };
    }
    const DXF_INVALID_LAYER_NAME_RE = /[<>\/\\":;?*|=,`\x00-\x1f]/;
    const isValidLayerName = (nm: string): boolean => nm.length > 0 && nm.length <= 255 && !DXF_INVALID_LAYER_NAME_RE.test(nm);
    if (state.mode === 'MAKE') {
      const lName = trimmed || doc.currentLayer;
      const exists = doc.layers.find((l) => sameTableName(l.name, lName));
      if (!exists && !isValidLayerName(lName)) {
        return { nextState: menuState, logs: [`Invalid input: layer name "${lName}" contains forbidden DXF characters.`] };
      }
      return {
        nextState: menuState,
        docPatch: (d) =>
          exists
            ? layerMakeCurrent(d, exists.name)
            : {
                ...d,
                layers: [
                  ...d.layers,
                  {
                    name: lName,
                    handle: allocateUniqueTableHandle(LAYER_HANDLE_PREFIX, { name: lName }, d.layers),
                    color: '#e6edf3',
                    linetype: 'CONTINUOUS',
                    lineweight: 0.25,
                    visible: true,
                    frozen: false,
                    locked: false,
                    printable: lName.toUpperCase() !== 'DEFPOINTS',
                  },
                ],
                currentLayer: lName,
              },
        pushUndo: true,
        // Make is for drawing on the layer right away, so a new layer becomes current and the line says both.
        logs: [exists ? `-LAYER: Active layer set to "${exists.name}".` : `-LAYER: Created layer "${lName}" and made it current.`],
      };
    }
    if (state.mode === 'NEW') {
      const names = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
      if (names.length === 0) return { nextState: menuState };
      const badName = names.find((nm) => !isValidLayerName(nm));
      if (badName) {
        return { nextState: menuState, logs: [`Invalid input: layer name "${badName}" contains forbidden DXF characters.`] };
      }
      // A name the drawing has in any letter case ("DØR" after "dør") is that layer: nothing is created, and the
      // history says so instead of "Created" (lag-navne-store-smaa-01).
      const taken = new Map(doc.layers.map((l) => [tableNameKey(l.name), l.name] as const));
      const created: string[] = [];
      const already: string[] = [];
      for (const nm of names) {
        const had = taken.get(tableNameKey(nm));
        if (had !== undefined) {
          if (!already.includes(had)) already.push(had);
          continue;
        }
        taken.set(tableNameKey(nm), nm);
        created.push(nm);
      }
      const newLogs = [
        ...(created.length ? [`-LAYER: Created layer(s) ${created.join(', ')}.`] : []),
        ...already.map((nm) => `-LAYER: Layer "${nm}" already exists. No layer created.`),
      ];
      return {
        nextState: menuState,
        docPatch: (d) => {
          const existing = new Set(d.layers.map((l) => tableNameKey(l.name)));
          const nextLayers = [...d.layers];
          let addedCount = 0;
          for (const nm of created) {
            if (existing.has(tableNameKey(nm))) continue;
            existing.add(tableNameKey(nm));
            nextLayers.push({
              name: nm,
              handle: allocateUniqueTableHandle(LAYER_HANDLE_PREFIX, { name: nm }, nextLayers),
              color: '#e6edf3',
              linetype: 'CONTINUOUS' as const,
              lineweight: 0.25,
              visible: true,
              frozen: false,
              locked: false,
              printable: nm.toUpperCase() !== 'DEFPOINTS',
            });
            addedCount++;
          }
          return addedCount > 0 ? { ...d, layers: nextLayers } : d;
        },
        pushUndo: created.length > 0,
        logs: newLogs,
      };
    }
    if (state.mode === 'SET') {
      const target = doc.layers.find((l) => l.name.toLowerCase() === trimmed.toLowerCase());
      if (!target) return { nextState: menuState, logs: [`-LAYER: Layer "${trimmed}" not found.`] };
      return {
        nextState: menuState,
        docPatch: (d) => layerMakeCurrent(d, target.name),
        logs: [`-LAYER: Current layer set to "${target.name}".`],
      };
    }
    if (state.mode === 'COLOR_VAL') {
      const hex = parseLayerColorInput(trimmed);
      if (!hex) return { nextState: menuState, logs: [`Invalid input "${trimmed}" for -LAYER color.`] };
      return {
        nextState: {
          ...menuState,
          mode: 'COLOR_TARGET',
          pendingText: hex,
          prompt: `-LAYER Enter layer name(s) for color ${trimmed} <${doc.currentLayer}>:`,
        },
      };
    }
    if (state.mode === 'COLOR_TARGET') {
      const hex = state.pendingText || '#e6edf3';
      const targetNames = (trimmed || doc.currentLayer).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
      const matchAll = targetNames.includes('*');
      return {
        nextState: menuState,
        docPatch: (d) => ({
          ...d,
          layers: d.layers.map((l) =>
            matchAll || targetNames.some((t) => layerNameMatches(t, l.name)) ? { ...l, color: hex } : l,
          ),
        }),
        pushUndo: true,
        logs: [`-LAYER: Set color ${hex} on ${trimmed || doc.currentLayer}.`],
      };
    }
    if (state.mode === 'PLOT_VAL') {
      const pl = upper === 'N' || upper === 'NO' ? '0' : '1';
      return {
        nextState: {
          ...menuState,
          mode: 'PLOT_TARGET',
          pendingText: pl,
          prompt: `-LAYER Enter layer name(s) for plot=${pl === '1' ? 'Plot' : 'No'} <${doc.currentLayer}>:`,
        },
      };
    }
    if (state.mode === 'PLOT_TARGET') {
      const printable = state.pendingText !== '0';
      const targetNames = (trimmed || doc.currentLayer).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
      const matchAll = targetNames.includes('*');
      return {
        nextState: menuState,
        docPatch: (d) => ({
          ...d,
          layers: d.layers.map((l) =>
            matchAll || targetNames.some((t) => layerNameMatches(t, l.name)) ? { ...l, printable } : l,
          ),
        }),
        pushUndo: true,
        logs: [`-LAYER: Set plot=${printable ? 'ON' : 'OFF'} on ${trimmed || doc.currentLayer}.`],
      };
    }
    // ON / OFF / FREEZE / THAW / LOCK / UNLOCK
    const targetNames = (trimmed || doc.currentLayer).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    const matchAll = targetNames.includes('*');
    const mode = state.mode;
    // The current layer is never frozen: new objects on it would be invisible (gns-lag-blokke-01).
    const current = doc.currentLayer.toLowerCase();
    // E-* and other patterns with * or ? name every layer they match (lagfilter-moenster, the same rule as the filters).
    const named = (layerName: string) => matchAll || targetNames.some((t) => layerNameMatches(t, layerName));
    const freezesCurrent = mode === 'FREEZE' && named(doc.currentLayer);
    const refusal = freezesCurrent ? [historyLine(FREEZE_CURRENT_REFUSED, { cmd: '-LAYER', layer: doc.currentLayer })] : [];
    if (freezesCurrent && !doc.layers.some((l) => l.name.toLowerCase() !== current && named(l.name))) {
      return { nextState: menuState, logs: refusal };
    }
    return {
      nextState: menuState,
      docPatch: (d) => ({
        ...d,
        layers: d.layers.map((l) => {
          if (!named(l.name)) return l;
          if (mode === 'FREEZE' && l.name.toLowerCase() === d.currentLayer.toLowerCase()) return l;
          if (mode === 'ON') return { ...l, visible: true };
          if (mode === 'OFF') return { ...l, visible: false };
          if (mode === 'FREEZE') return { ...l, frozen: true };
          if (mode === 'THAW') return { ...l, frozen: false };
          if (mode === 'LOCK') return { ...l, locked: true };
          if (mode === 'UNLOCK') return { ...l, locked: false };
          return l;
        }),
      }),
      pushUndo: true,
      logs: [...refusal, `-LAYER: Applied ${mode} to ${trimmed || doc.currentLayer}.`],
    };
  }

  // Verb-noun selection completion on Enter / DONE, plus AutoCAD ALL / Last / Previous / Window / Crossing / typed x,y picks!
  if (state.mode === 'SELECT' || state.mode === 'SELECT_W' || state.mode === 'SELECT_C') {
    // The selection chips remain available while placing the window. Finish
    // the current selection or restart the box instead of parsing a keyword as XY.
    if (state.name === 'SMARTDIM' && state.mode !== 'SELECT' && /^(?:ALL|DONE|D|W|WINDOW|C|CROSSING)?$/.test(upper)) {
      state = { ...state, mode: 'SELECT', points: [], basePoint: null };
    }
    if (state.mode === 'SELECT_W' || state.mode === 'SELECT_C') {
      const isCrossing = state.mode === 'SELECT_C';
      const boxPt = parseCadInput(trimmed, state.points[0] ?? state.basePoint, cursorWorld, doc.ucs);
      if (boxPt.kind !== 'point') {
        return { nextState: state, logs: [`Invalid input "${trimmed}": specify corner coordinate (x,y).`] };
      }
      if (state.points.length === 0) {
        return {
          nextState: {
            ...state,
            points: [boxPt.point],
            basePoint: boxPt.point,
            prompt: `${state.name} (${isCrossing ? 'Crossing' : 'Window'}) Specify opposite corner:`,
          },
        };
      }
      const boxIds = boxSelectIds(doc, state.points[0], boxPt.point, isCrossing);
      const lockedInBox = boxLockedEntities(doc, state.points[0], boxPt.point, isCrossing);
      const resetState: ActiveCommandState = { ...state, mode: 'SELECT', points: [], basePoint: null };
      if (boxIds.length === 0 && lockedInBox.length > 0) {
        return lockedRefusal(resetState, state.name, splitLocked(doc, lockedInBox));
      }
      const set = new Set(state.entityIds ?? []);
      for (const id of boxIds) set.add(id);
      const arr = Array.from(set);
      return withLockedSkipped({
        nextState: {
          ...resetState,
          entityIds: arr,
          prompt: selectCountPrompt(state, arr.length),
        },
        selection: set,
        logs: [`${state.name}: ${arr.length} object(s) selected.`],
      }, state.name, lockedInBox.length);
    }
    if (upper === 'ALL') {
      if (state.name === 'SMARTDIM' && !state.options.some(o => o.keyword === 'ALL')) {
        return { nextState: { ...state, prompt: SMARTDIM_ONE_PART_PROMPT }, logs: [SMARTDIM_ONE_PART_PROMPT] };
      }
      const pool = state.name === 'LIST' && doc.activeSpace !== 'model' ? spaceEntities(doc) : doc.entities;
      // SUBTRACT step 2: the shape to cut FROM (picked in step 1) stays first, whatever the drawing order.
      const subtractBase = state.name === 'SUBTRACT' ? state.entityIds?.[0] : undefined;
      const allIds = pool
        .filter((e) => isEntityVisible(e, doc) && !isEntityLocked(e, doc) && e.id !== subtractBase)
        .map((e) => e.id);
      if (subtractBase) allIds.unshift(subtractBase);
      const lockedAll = pool.filter((e) => isEntityVisible(e, doc) && isEntityLocked(e, doc)).length;
      if (allIds.length === 0 && lockedAll > 0) {
        return lockedRefusal(state, state.name, splitLocked(doc, pool.filter((e) => isEntityVisible(e, doc))));
      }
      return withLockedSkipped({
        nextState: {
          ...state,
          entityIds: allIds,
          prompt: state.name === 'SMARTDIM' ? `${allIds.length} selected. Choose Done or press Enter.` :
            selectCountPrompt(state, allIds.length),
        },
        selection: new Set(allIds),
        logs: [`${state.name}: Selected all ${allIds.length} unlocked visible object(s). ${state.name === 'SMARTDIM' ? 'Choose Done or press Enter.' : state.name === 'ERASE' ? 'Press Enter to erase.' : 'Press Enter to continue.'}`],
      }, state.name, lockedAll);
    }
    if (upper === 'L' || upper === 'LAST') {
      const lastEnt = [...doc.entities].reverse().find((e) => isEntityVisible(e, doc) && !isEntityLocked(e, doc));
      if (!lastEnt) {
        const lockedVisible = splitLocked(doc, doc.entities.filter((e) => isEntityVisible(e, doc)));
        if (lockedVisible.locked.length > 0) return lockedRefusal(state, state.name, lockedVisible);
        return { nextState: state, logs: [`${state.name}: No unlocked visible objects in drawing.`] };
      }
      const set = new Set(state.entityIds ?? []);
      set.add(lastEnt.id);
      const arr = Array.from(set);
      return {
        nextState: {
          ...state,
          entityIds: arr,
          prompt: selectCountPrompt(state, arr.length),
        },
        selection: set,
        logs: [`${state.name}: Added last object (${lastEnt.type}).`],
      };
    }
    if (upper === 'P' || upper === 'PREVIOUS') {
      const validIds = new Set(doc.entities.filter((e) => isEntityVisible(e, doc) && !isEntityLocked(e, doc)).map((e) => e.id));
      const prevPool =
        prevSelectionIds && prevSelectionIds.size > 0
          ? Array.from(prevSelectionIds).filter((id) => validIds.has(id))
          : (state.entityIds ?? []).filter((id) => validIds.has(id));
      const set = new Set([...(state.entityIds ?? []), ...prevPool]);
      const arr = Array.from(set);
      return {
        nextState: {
          ...state,
          entityIds: arr,
          prompt: selectCountPrompt(state, arr.length),
        },
        selection: set,
        logs: [`${state.name}: ${arr.length} object(s) in previous selection.`],
      };
    }
    if (upper === 'W' || upper === 'WINDOW' || upper === 'C' || upper === 'CROSSING') {
      const isCrossing = upper === 'C' || upper === 'CROSSING';
      return {
        nextState: {
          ...state,
          mode: isCrossing ? 'SELECT_C' : 'SELECT_W',
          points: [],
          prompt: `${state.name} (${isCrossing ? 'Crossing' : 'Window'}) Specify first corner:`,
        },
      };
    }
    if (!trimmed || upper === 'DONE' || upper === 'D') {
      const chosen = new Set(state.entityIds ?? []);
      if (state.name === 'CANNOSCALE') return makeSelectedTextAnnotative(state, doc);
      if (state.name === 'SELECT') {
        return {
          nextState: null,
          selection: chosen,
          logs: [`SELECT: ${chosen.size} object(s) selected.`],
        };
      }
      if (state.pendingText?.startsWith('dialog:')) {
        const dlg = state.pendingText.slice('dialog:'.length) as 'extract' | 'count' | 'workingDrawing';
        return {
          nextState: null,
          selection: chosen,
          openDialog: dlg,
          logs: [chosen.size > 0 ? `${state.name}: ${chosen.size} object(s) picked.` : `${state.name}: Nothing picked — using the whole drawing.`],
        };
      }
      if (state.name === 'BLOCK_PICK') {
        if (chosen.size === 0) {
          return {
            nextState: null,
            logs: ['BLOCK: Cancelled (select at least 1 object to create a block).'],
          };
        }
        return {
          nextState: null,
          selection: chosen,
          openDialog: 'block',
          logs: [historyLineCount(chosen.size, 'BLOCK: Selected 1 object — enter block name and base point.', 'BLOCK: Selected {count} objects — enter block name and base point.')],
        };
      }
      if (state.name === 'ZOOM') {
        if (chosen.size > 0) return zoomToObjects(doc, chosen);
        return { nextState: { ...state, prompt: ZOOM_OBJECT_PROMPT }, logs: ['ZOOM: Select at least one object. Esc cancels.'] };
      }
      if (state.name === 'LIST' && chosen.size === 0) {
        return {
          nextState: { ...state, prompt: LIST_PICK_PROMPT },
          logs: ['LIST: Select at least one object. Esc cancels.'],
        };
      }
      if (state.name === BOLTHOLES_CMD && chosen.size === 0) {
        const prompt = 'BOLTHOLES: Click the edge of each hole or drag a box around the holes, then press Enter (Esc cancels):';
        const promptDa = 'BOLTHOLES: Klik på kanten af hvert hul, eller træk en ramme om hullerne, og tryk Enter (Esc annullerer):';
        return { nextState: { ...state, prompt, promptDa }, logs: ['BOLTHOLES: Select at least one circle.'] };
      }
      if (state.name === BOLTHOLES_CMD) return boltHolesPicked(state, doc, chosen);
      if (state.name === 'FINDBLOCKS' && chosen.size === 0) return findBlocksNothingPicked(state);
      if (state.name === 'GROUP' && chosen.size < 2) {
        const prompt = 'GROUP Select at least two objects, then press Enter:';
        return { nextState: { ...state, prompt }, logs: [prompt] };
      }
      if (state.scriptDashAfterSelect) return scriptDashObjectsPicked(state, doc, chosen);
      if (state.name === 'GROUP') {
        const named = state.pendingText?.startsWith('group:') ? state.pendingText.slice('group:'.length) : undefined;
        return startCommand('GROUP', doc, chosen, named ? { groupName: named } : undefined);
      }
      const minNeeded = state.name === 'JOIN' ? 2 : 1;
      if (state.name === 'JOIN' && chosen.size === 1) {
        const pickedEnt = doc.entities.filter((e) => chosen.has(e.id));
        const unit = doc.settings.units || 'mm';
        const selfGap = measureSelfCloseGap(pickedEnt);
        if (selfGap && suggestJoinGapTolerance(selfGap.minGap, unit) != null) {
          return startCommand('JOIN', doc, chosen);
        }
        const only = pickedEnt[0];
        const joinableSingle = Boolean(only && isJoinableEntity(only));
        const prompt = 'JOIN Select at least 2 connected lines, arcs, or open polylines (Enter when done):';
        const log = joinableSingle
          ? 'JOIN: Only 1 open object selected — select at least 2 open objects.'
          : only?.type === 'circle'
            ? 'JOIN: Circles cannot be joined — select open lines, arcs, or open polylines.'
            : 'JOIN: Selected objects cannot be joined — select open lines, arcs, or open polylines.';
        const keepIds = joinableSingle ? [...chosen] : [];
        return {
          nextState: { ...state, prompt, entityIds: keepIds },
          selection: new Set(keepIds),
          logs: [log],
        };
      }
      if (chosen.size < minNeeded) {
        if (state.name === 'SMARTDIM') {
          const prompt = state.options.some(o => o.keyword === 'ALL')
            ? 'Select the part outline and holes, or choose All. Then choose Done.'
            : SMARTDIM_ONE_PART_PROMPT;
          return { nextState: { ...state, prompt }, logs: [prompt] };
        }
        return {
          nextState: null,
          logs: [`${state.name}: Cancelled (select at least ${minNeeded} object${minNeeded > 1 ? 's' : ''}).`],
        };
      }
      if (state.name === ARRAY_CLI_CMD) return arrayObjectsPicked(state, doc, chosen);
      return startCommand(state.name, doc, chosen, state.fromScript ? { fromScript: true } : undefined);
    }
    const pickCoord = parseCadInput(trimmed, state.basePoint, cursorWorld, doc.ucs);
    if (pickCoord.kind === 'point') {
      return handleCommandPoint(state, pickCoord.point, doc, pickTol);
    }
    return { nextState: state, logs: [`${state.name}: Click objects, type x,y / ALL / L / P / W / C, then press Enter.`] };
  }

  // Interactive Symbol & Block Canvas Placement keyboard / chip options. FROM and M2P (and the points they ask for) go to
  // the shared point modifiers below, so a door can be placed by a measured point (vaeg-doer-maal-01).
  if (state.name === 'PLACEBLOCK' && !state.pointModifier &&
    !((state.mode ?? 'PLACE') === 'PLACE' && (upper === 'FROM' || upper === 'M2P' || upper === 'MTP'))) {
    if (doc.activeSpace !== 'model') {
      return { nextState: null, logs: ['PLACEBLOCK: Switch to Model Space before placing blocks or symbols.'] };
    }
    const blockName = state.pendingText ?? '';
    const sx = state.numbers?.[0] ?? 1;
    const sy = state.numbers?.[1] ?? sx;
    const rotDeg = state.numbers?.[2] ?? 0;
    const makePrompt = (nsx: number, nsy: number, nrot: number, count: number) => placeBlockPrompt(blockName, nsx, nsy, nrot, count);
    // ASK turns the value box at each new copy on or off (insert-feltvaerdier-01).
    if (state.blockValues && (upper === 'ASK' || upper === 'ASKOFF' || upper === 'ASKON')) {
      const ask = upper === 'ASK' ? !state.blockValues.ask : upper === 'ASKON';
      return {
        nextState: { ...state, mode: 'PLACE', entityIds: undefined, blockValues: { ...state.blockValues, ask } },
        logs: [ask ? 'PLACEBLOCK: Field values are asked for at each new copy.' : 'PLACEBLOCK: Field values are no longer asked for: new copies get the last values.'],
      };
    }
    // The value box of the last copy is open: an empty Enter keeps its values; anything else works as while placing.
    if (state.mode === PLACEBLOCK_FIELD_VALUES) {
      const placing: ActiveCommandState = { ...state, mode: 'PLACE', entityIds: undefined };
      if (!trimmed) return { nextState: placing, logs: [] };
      return handleCommandInputInner(placing, rawInput, doc, cursorWorld, pickTol, prevSelectionIds, inputMeta, inspect);
    }

    // Palette ⟲ 90° / ⇋ Flip pressed while the Angle…/Scale… prompt is open: leave the prompt and apply them.
    if ((state.mode === 'ROTATE_INPUT' || state.mode === 'SCALE_INPUT') && /^(R|R90|R-90|R270|F|FLIP)$/.test(upper)) {
      return handleCommandInputInner({ ...state, mode: 'PLACE' }, rawInput, doc, cursorWorld, pickTol, prevSelectionIds, inputMeta, inspect);
    }
    if (state.mode === 'ROTATE_INPUT') {
      if (!trimmed) {
        return { nextState: { ...state, mode: 'PLACE', prompt: makePrompt(sx, sy, rotDeg, state.step) }, logs: ['PLACEBLOCK: Kept current rotation.'] };
      }
      // Degrees as everywhere else: 45-1/2 is 44.5, never parseFloat's 45 (vinkel-broek-og-valg-01).
      const parsedAng = parseCommandNumber(trimmed, true) ?? NaN;
      if (!Number.isFinite(parsedAng)) {
        if (isTypedCommaModeActive()) {
          return { nextState: state, logs: [`Invalid input "${trimmed}" for PLACEBLOCK.`] };
        }
        return { nextState: { ...state, mode: 'PLACE', prompt: makePrompt(sx, sy, rotDeg, state.step) }, logs: ['PLACEBLOCK: Kept current rotation.'] };
      }
      const nextRot = ((parsedAng % 360) + 360) % 360;
      if (inspect && cursorWorld) return inspect({ point: cursorWorld, state: { ...state, numbers: [sx, sy, nextRot] } });
      return {
        nextState: { ...state, mode: 'PLACE', numbers: [sx, sy, nextRot], prompt: makePrompt(sx, sy, nextRot, state.step) },
        logs: [`PLACEBLOCK: Rotation set to ${nextRot}°.`],
      };
    }
    if (state.mode === 'SCALE_INPUT') {
      if (!trimmed) {
        return { nextState: { ...state, mode: 'PLACE', prompt: makePrompt(sx, sy, rotDeg, state.step) }, logs: ['PLACEBLOCK: Kept current scale.'] };
      }
      const parsedSc = parseCommandNumber(trimmed) ?? NaN;
      if (!Number.isFinite(parsedSc) || parsedSc <= 0) {
        if (isTypedCommaModeActive()) {
          return { nextState: state, logs: [`Invalid input "${trimmed}" for PLACEBLOCK.`] };
        }
        return { nextState: { ...state, mode: 'PLACE', prompt: makePrompt(sx, sy, rotDeg, state.step) }, logs: ['PLACEBLOCK: Kept current scale.'] };
      }
      const signX = sx < 0 ? -1 : 1;
      const numbers = [signX * parsedSc, parsedSc, rotDeg];
      if (inspect && cursorWorld) return inspect({ point: cursorWorld, state: { ...state, numbers } });
      return {
        nextState: { ...state, mode: 'PLACE', numbers, prompt: makePrompt(signX * parsedSc, parsedSc, rotDeg, state.step) },
        logs: [`PLACEBLOCK: Scale set to ${parsedSc}.`],
      };
    }
    if (!trimmed || upper === 'DONE' || upper === 'D') {
      return {
        nextState: null,
        // Symbol Library stamping: leave nothing selected so the next tool (e.g. WALLOPENING) starts verb-first,
        // not on the last stamp. A plain Insert Block keeps the last copy selected (ATTDEF/Properties use it).
        ...(state.fromSymbolLibrary ? { selection: new Set<string>() } : {}),
        logs: [state.step > 0 ? `PLACEBLOCK: Finished placing ${state.step} "${siteBlockLabel(blockName)}" instance(s).` : 'PLACEBLOCK: Cancelled.'],
      };
    }
    if (upper === 'R90' || upper === 'R' || upper === 'R-90' || upper === 'R270') {
      const nextRot = (((rotDeg + (upper === 'R-90' || upper === 'R270' ? 270 : 90)) % 360) + 360) % 360;
      return {
        nextState: { ...state, numbers: [sx, sy, nextRot], prompt: makePrompt(sx, sy, nextRot, state.step) },
        logs: [`PLACEBLOCK: Rotated to ${displayNorthAngle(blockName, nextRot)}°.`],
      };
    }
    if (upper === 'A' || upper === 'ANGLE' || upper === 'ROTATE') {
      return {
        nextState: { ...state, mode: 'ROTATE_INPUT', prompt: `PLACEBLOCK: Enter rotation angle in degrees <${displayNorthAngle(blockName, rotDeg)}>:` },
        expectText: true,
      };
    }
    if (blockName.startsWith('D2D-SCALE-') && ['S', 'SCALE', 'F', 'FLIP'].includes(upper)) return { nextState: state };
    if (upper === 'S' || upper === 'SCALE') {
      return {
        nextState: { ...state, mode: 'SCALE_INPUT', prompt: `PLACEBLOCK: Enter uniform scale factor <${Math.abs(sx)}>:` },
        expectText: true,
      };
    }
    if (upper === 'F' || upper === 'FLIP') {
      const nextSx = -sx;
      return {
        nextState: { ...state, numbers: [nextSx, sy, rotDeg], prompt: makePrompt(nextSx, sy, rotDeg, state.step) },
        logs: [`PLACEBLOCK: Flipped horizontally (scale ${formatScaleLabel(nextSx, sy)}).`],
      };
    }
    const coord = parseCadInput(trimmed, state.basePoint, cursorWorld, doc.ucs);
    if (coord.kind === 'point') {
      if (inspect) return inspect({ point: coord.point });
      return handleCommandPoint(state, coord.point, doc, pickTol);
    }
    // Say why the entry was refused and how to type a point; placement goes on (lagpanel-fokus-01).
    return {
      nextState: state,
      logs: [
        historyLine('{cmd}: "{input}" is not a point. Type x,y (e.g. 100,50), or @dx,dy from the last copy. R rotates 90°, F flips, Enter ends.', {
          cmd: 'PLACEBLOCK',
          input: trimmed,
        }),
      ],
    };
  }

  // Interactive Constraint Pick keyboard handling (supports Enter/APPLY for variable-count kinds like 1-line DISTANCE/ANGLE or 2-obj SYMMETRIC!)
  if (state.name === 'CONSTRAIN_PICK') {
    if (upper === 'CANCEL' || upper === 'C') {
      return { nextState: null, logs: [`CONSTRAINT: ${paramMsg('pickCancelled')}`] };
    }
    if (!trimmed || upper === 'APPLY' || upper === 'DONE' || upper === 'D') {
      let spec: InteractiveConstraintPickSpec | null = null;
      try {
        spec = state.pendingText ? (JSON.parse(state.pendingText) as InteractiveConstraintPickSpec) : null;
      } catch {
        spec = null;
      }
      const pickedIds = state.entityIds ?? [];
      if (!spec || pickedIds.length === 0) {
        return { nextState: null, logs: [`CONSTRAINT: ${paramMsg('pickCancelled')}`] };
      }
      if (doc.activeSpace !== 'model') {
        return { nextState: null, logs: [`CONSTRAINT: ${paramMsg('pickModel')}`] };
      }
      if (doc.activeTraceId) {
        return { nextState: null, logs: [`CONSTRAINT (TRACE): ${paramMsg('pickTrace')}`] };
      }
      const label = constraintKindName(spec.kind);
      // Enter/Apply with a blank value locks the picked objects' current size — the same value click-to-finish uses.
      const resolvedSpec = withMeasuredExpression(doc, spec, pickedIds);
      const outcome = tryApplyConstraintSafely(doc, {
        category: resolvedSpec.category,
        kind: resolvedSpec.kind,
        entityIds: pickedIds,
        expression: resolvedSpec.expression,
        parameterName: resolvedSpec.parameterName,
        overwriteExistingParam: resolvedSpec.overwriteExistingParam,
      });
      if (!outcome.ok) {
        return {
          nextState: conflictResolveState(label, doc, { spec: resolvedSpec, entityIds: pickedIds }, outcome.removableIds),
          logs: [`${label}: ${outcome.warning ?? ''}`],
        };
      }
      const solvedDoc = outcome.doc;
      return {
        nextState: null,
        docPatch: () => solvedDoc,
        preSolved: true,
        pushUndo: true,
        selection: new Set(pickedIds),
        logs: [paramMsg('pickApplied', { label, n: pickedIds.length })],
      };
    }
    const coord = parseCadInput(trimmed, state.basePoint, cursorWorld, doc.ucs);
    if (coord.kind === 'point') {
      return handleCommandPoint(state, coord.point, doc, pickTol);
    }
    return { nextState: state, logs: [`CONSTRAINT: ${paramMsg('pickHelp')}`] };
  }

  // Direct `ALL`, `L`/`LAST`, `P`/`PREVIOUS`, `W`/`WINDOW`, `C`/`CROSSING` keywords for EXPLODE
  if (state.name === 'EXPLODE') {
    if (upper === 'W' || upper === 'WINDOW' || upper === 'C' || upper === 'CROSSING') {
      const isCrossing = upper === 'C' || upper === 'CROSSING';
      return {
        nextState: {
          ...state,
          mode: isCrossing ? 'SELECT_C' : 'SELECT_W',
          points: [],
          entityIds: state.entityIds ?? [],
          prompt: `${state.name} (${isCrossing ? 'Crossing' : 'Window'}) Specify first corner:`,
        },
      };
    }
    if (upper === 'ALL' || upper === 'L' || upper === 'LAST' || upper === 'P' || upper === 'PREVIOUS') {
      // Let startCommand split locked objects too, so a failed mixed selection can explain both reasons.
      const visible = doc.entities.filter((e) => isEntityVisible(e, doc));
      let pickedIds: string[];
      if (upper === 'ALL') {
        pickedIds = visible.map((e) => e.id);
      } else if (upper === 'P' || upper === 'PREVIOUS') {
        pickedIds = visible.filter((e) => prevSelectionIds?.has(e.id)).map((e) => e.id);
      } else {
        // Prefer the last editable object. If all are locked, name the last object's layer.
        visible.reverse();
        const last = visible.find((e) => !isEntityLocked(e, doc)) ?? visible[0];
        pickedIds = last ? [last.id] : [];
      }
      if (pickedIds.length === 0) {
        return { nextState: null, logs: [`${state.name}: No unlocked visible objects found.`] };
      }
      return startCommand(state.name, doc, new Set(pickedIds), state.fromScript ? { fromScript: true } : undefined);
    }
  }

  // Empty Enter finishes multi-point commands or accepts defaults
  if (!trimmed) {
    // K6 (trim-extend-01): CAD switchers often type TR + Enter (or EX + Enter) expecting "select all cutting edges".
    // Enter confirms any edges already picked, including when waiting for one more.
    if ((state.name === 'TRIM' || state.name === 'EXTEND') &&
        (state.mode === 'BOUNDARY' || state.mode === 'LIMITED' || (!state.mode && state.step === 0))) {
      const trim = state.name === 'TRIM';
      const ids = state.entityIds;
      const msg = ids?.length
        ? trim ? 'TRIM: Selection confirmed. Click the segment to trim.'
          : 'EXTEND: Selection confirmed. Click near an open end.'
        : trim ? 'TRIM: All objects are already cutting edges — click the segment to trim (Esc cancels).'
          : 'EXTEND: All objects are already boundaries — click near an open end to extend (Esc cancels).';
      return {
        nextState: ids?.length ? limitedCurvePick(state, ids) : trim ? trimPickState(state.step) : extendPickState(state.step),
        logs: [msg],
        outcome: { cmd: state.name, summary: msg, tone: 'info', zero: true },
      };
    }
    if (state.name === 'DIMANGULAR' && state.step === 0 && state.mode !== 'VERTEX') {
      return {
        nextState: {
          ...state,
          step: 0,
          mode: 'VERTEX',
          options: [],
          dimAngular: undefined,
          prompt: 'DIMANGULAR Specify angle vertex point:',
        },
      };
    }
    // SELECT and numeric reference entry already handle Enter above.
    if (state.name === 'ROTATE' && (state.step === 0 || state.step === 1)) {
      const hint = state.step === 0
        ? 'Pick the base point.'
        : state.mode === 'REF_NEW'
          ? 'Click a direction or enter the new absolute angle.'
          : 'Click a direction or enter a relative angle.';
      return { nextState: state, logs: [`ROTATE: ${hint} Esc cancels.`] };
    }
    if (state.name === 'SCALE' && state.step === 1 && state.mode) {
      const msg =
        state.mode === 'REF_BASE'
          ? 'SCALE: Pick the first reference point, or enter the reference length.'
          : state.mode === 'REF_SECOND'
            ? 'SCALE: Pick the second reference point, or enter the reference length.'
            : state.mode === 'REF_NEW'
              ? 'SCALE: Enter the new length, click from the base point, or choose Points (P).'
              : state.mode === 'REF_NEW_FIRST'
                ? 'SCALE: Pick the first point of the new length.'
                : 'SCALE: Pick the second point of the new length.';
      return { nextState: state, logs: [msg] };
    }
    if (state.name === 'OFFSET' && state.step === 0 && state.mode !== 'PICK') {
      const defDist = state.numbers?.[0] ?? doc.settings.offsetDist ?? defaultOffsetDistance(doc.settings.units);
      const layerMode = resolveOffsetLayerMode(state.offsetLayer);
      return {
        nextState: offsetStep0State(state, defDist, layerMode, 'select'),
        docPatch: (d) => ({ ...d, settings: { ...d.settings, offsetDist: defDist } }),
      };
    }
    if (state.name === 'DONUT' && state.mode === 'IN') {
      const curIn = state.numbers?.[0] ?? doc.settings.donutInner;
      const rawOut = state.numbers?.[1] ?? doc.settings.donutOuter;
      const defaultOut = rawOut >= curIn && rawOut > 0 ? rawOut : curIn + (doc.settings.units === 'in' ? 0.25 : 10);
      return {
        nextState: {
          ...state,
          mode: 'OUT',
          numbers: [curIn, defaultOut],
          prompt: `DONUT Specify outside diameter <${defaultOut}>:`,
          options: [],
        },
      };
    }
    if (state.name === 'DONUT' && state.mode === 'OUT') {
      const curInner = state.numbers?.[0] ?? doc.settings.donutInner;
      const rawOut = state.numbers?.[1] ?? doc.settings.donutOuter;
      const curOuter = rawOut >= curInner && rawOut > 0 ? rawOut : curInner + (doc.settings.units === 'in' ? 0.25 : 10);
      return {
        nextState: {
          ...state,
          step: 1,
          mode: undefined,
          numbers: [curInner, curOuter],
          prompt: `DONUT Specify center point (Inner Ø=${curInner}, Outer Ø=${curOuter}) or [Diameters]:`,
          options: [{ label: 'Diameters', keyword: 'D' }],
        },
        docPatch: (d) => ({ ...d, settings: { ...d.settings, donutInner: curInner, donutOuter: curOuter } }),
      };
    }
    if (state.name === 'POLYGON' && state.step === 0 && state.mode === 'I') {
      const defSides = state.numbers?.[0] ?? doc.settings.polygonSides ?? 6;
      return { nextState: polygonCenter(state, defSides) };
    }
    if (state.name === 'FILLET' && state.mode === 'R') {
      const curR = state.numbers?.[0] ?? doc.settings.filletRadius;
      return { nextState: filletFirstPick({ ...state, numbers: [curR] }, curR) };
    }
    if (state.name === 'CHAMFER' && state.mode === 'D1') {
      const curD1 = state.numbers?.[0] ?? doc.settings.chamferDist1;
      return {
        nextState: {
          ...state,
          mode: 'D2',
          numbers: [curD1, state.numbers?.[1] ?? curD1],
          prompt: `CHAMFER Enter second chamfer distance <${curD1}>:`,
        },
      };
    }
    if (state.name === 'CHAMFER' && state.mode === 'D2') {
      const d1 = state.numbers?.[0] ?? doc.settings.chamferDist1;
      const d2 = state.numbers?.[1] ?? d1;
      return {
        nextState: {
          ...state,
          mode: undefined,
          numbers: [d1, d2],
          prompt: `CHAMFER (D1=${d1}, D2=${d2}) Select first line:`,
          options: [{ label: 'Distance', keyword: 'D' }],
        },
        docPatch: (d) => ({ ...d, settings: { ...d.settings, chamferDist1: d1, chamferDist2: d2 } }),
      };
    }
    if (state.name === 'PLINE') {
      const verts = state.polyVerts ?? [];
      // Enter inside a Width or arc choice only leaves that choice (tryHandlePlineChoiceInput); here it finishes.
      if (verts.length >= 2) {
        const widths = normalizePolylineWidths(verts, false, undefined);
        const ent: CadEntity = { ...base(), type: 'polyline', vertices: widths.vertices, closed: false, ...(widths.width ? { width: widths.width } : {}) };
        const plineMeta: CommandPointMeta = {
          startSnap: state.startSnap ?? null,
          startExactTol: Boolean(state.startWasTyped),
          endExactTol: Boolean(state.plineTypedVertices?.includes(verts.length - 1)),
          inferredPreviews: state.inferredPreviews,
          suppressedSegmentIndices: state.suppressedSegments?.length ? new Set(state.suppressedSegments) : undefined,
          suppressedVertexIndices: state.suppressedVertices?.length ? new Set(state.suppressedVertices) : undefined,
          autoDim: state.plineSegDims?.length ? { plineSegmentDims: state.plineSegDims } : undefined,
          exactAxisSegIndices: state.plineExactAxisSegments?.length ? new Set(state.plineExactAxisSegments) : undefined,
        };
        return {
          nextState: null,
          docPatch: (d) => appendEntityWithInferredConstraints(d, ent, plineMeta),
          pushUndo: true,
          logs: [`PLINE created (${verts.length} vertices).`],
        };
      }
      return { nextState: null };
    }
    if (state.name === 'SPLINE' && state.points.length >= 2) {
      const ent: CadEntity = { ...base(), type: 'spline', points: state.points, closed: false };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
        logs: [`SPLINE created (${state.points.length} fit points).`],
      };
    }
    if (state.name === 'REVCLOUD' && state.points.length >= 3) {
      const verts = generateRevCloudVertices(state.points, Math.max(8, dist(state.points[0], state.points[1]) * 0.15), true);
      const ent: CadEntity = { ...base(), type: 'polyline', vertices: verts, closed: true };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }),
        pushUndo: true,
        logs: ['REVCLOUD created.'],
      };
    }
    if (state.name === 'MLINE' && state.points.length >= 2) {
      const ent: CadEntity = {
        ...base(),
        type: 'mline',
        points: state.points,
        width: state.numbers?.[0] ?? doc.settings.mlineWidth ?? createDefaultSettings(doc.settings.units).mlineWidth,
        justification: mlineJustification(state.mode, doc),
        closed: false,
        caps: true,
      };
      return { nextState: null, docPatch: (d) => appendWall(d, ent), pushUndo: true, logs: ['MLINE created.'] };
    }
    if (state.name === 'WIPEOUT' && state.points.length >= 3) {
      const ent: CadEntity = { ...base(), type: 'wipeout', points: state.points, showFrame: doc.settings.wipeoutFrame };
      return { nextState: null, docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }), pushUndo: true, logs: ['WIPEOUT created.'] };
    }
    if (state.name === 'UCS' && state.points.length === 1) {
      return {
        nextState: null,
        docPatch: (d) => withUcs(d, { origin: state.points[0], rotation: 0 }),
        logs: [`UCS origin moved to (${state.points[0].x.toFixed(prec)}, ${state.points[0].y.toFixed(prec)}).`],
      };
    }
    if (state.name === 'LEADER' && state.points.length >= 2) {
      return {
        nextState: { ...state, mode: 'TEXT', prompt: 'LEADER Enter callout text and press Enter:', options: [] },
        expectText: true,
      };
    }
    if (state.name === 'AREA' && state.points.length < 3) {
      return { nextState: state, logs: ['AREA: Pick at least three corners before pressing Enter, or Esc to cancel.'] };
    }
    if (state.name === 'AREA' && state.points.length >= 3) {
      const { area, perimeter } = measurePolygonPoints(state.points);
      const line = formatAreaLog('AREA', area, perimeter, doc);
      return { nextState: null, logs: [line], outcome: measureOutcome('AREA', line, fmtMeasureNum(area, safeMeasurePrecision(doc)), [...state.points]) };
    }
    if (state.name === 'STRETCH' && state.points.length === 2) {
      return {
        nextState: state,
        logs: ['STRETCH: Specify base point (click or type x,y · Esc to cancel).'],
      };
    }
    if (state.name === 'MIRROR' && state.step === 2) {
      return executeMirror(state, doc, false);
    }
    if (state.name === 'ALIGN' && state.step === 4) {
      return executeAlign(state, doc, false);
    }
    return { nextState: null };
  }

  // Transparent point modifiers during any interactive command: M2P / MTP (Mid Between 2 Points) & FROM
  if (!state.pointModifier && (upper === 'M2P' || upper === 'MTP')) {
    return {
      nextState: {
        ...state,
        pointModifier: { kind: 'm2p', savedPrompt: state.prompt, savedBasePoint: state.basePoint ?? null },
        prompt: 'M2P Specify first point of midpoint:',
      },
      logs: ['M2P: Mid Between 2 Points — pick or type two points.'],
    };
  }
  if (!state.pointModifier && upper === 'FROM') {
    return {
      nextState: {
        ...state,
        pointModifier: { kind: 'from', savedPrompt: state.prompt, savedBasePoint: state.basePoint ?? null },
        prompt: 'FROM Specify base point:',
      },
      logs: ['FROM: Pick base point, then enter relative offset @dx,dy.'],
    };
  }

  // If FROM modifier already has basePoint and user typed plain dx,dy (with or without '@'), compute offset!
  if (state.pointModifier?.kind === 'from' && state.pointModifier.firstPoint) {
    const baseFrom = state.pointModifier.firstPoint;
    const modParsed = parseCadInput(trimmed.startsWith('@') || trimmed.startsWith('#') ? trimmed : `@${trimmed}`, baseFrom, cursorWorld, doc.ucs);
    if (modParsed.kind === 'point') {
      const targetPt = fromOffsetPoint({ x: 0, y: 0 }, modParsed.point.x, modParsed.point.y);
      const restored = clearCommandPointModifier(state)!;
      if (inspect) return inspect({ state: restored, point: targetPt });
      return handleCommandPoint(restored, targetPt, doc, pickTol, {
        inferredPreviews: [],
        exactAxisHVOnly: true,
        typedPoint: true,
        ...(inputMeta?.suppressConstraints ? { suppressConstraints: true } : {}),
      });
    }
  }

  // Command-specific keyword / number handling (honors active 2D UCS!)
  const parsed = parseCadInput(trimmed, state.basePoint, cursorWorld, doc.ucs);

  if (state.name === 'DIMEDIT') {
    if (/^(O|OBLIQUE)$/.test(upper)) return dimEdit(state.entityIds ?? [], true);
    if (state.step > 0) {
      if (/^(P|PERPENDICULAR)$/.test(upper)) return skewDimensions(state, doc, null);
      if (parsed.kind === 'number') return skewDimensions(state, doc, parsed.value * DEG2RAD + (doc.ucs?.rotation ?? 0));
    }
    if (parsed.kind !== 'point') return { nextState: state, logs: [state.prompt] };
  }
  if (state.name === 'ELLIPSE' && state.step === 1 && (state.mode === 'ISO' || state.mode === 'ISO_D')) {
    if (/^(D|DIAMETER)$/.test(upper)) {
      return { nextState: { ...state, mode: 'ISO_D', prompt: 'ELLIPSE (ISO) Specify diameter of circle:', options: [] } };
    }
    if (parsed.kind === 'number') {
      const e = isoEllipse(doc, state.points[0], parsed.value, state.mode === 'ISO_D');
      if (e && inspect) return inspect({ entity: e, point: polarPoint(e.center, e.rx, e.rotation) });
      return finishIso(state, e);
    }
  }

  // DIMANGULAR step 0: Enter or V/VERTEX switches directly to 3-point vertex mode (allows reflex angles > 180°).
  if (state.name === 'DIMANGULAR' && state.step === 0 && state.mode !== 'VERTEX') {
    if (trimmed === '' || upper === 'V' || upper === 'VERTEX') {
      return {
        nextState: {
          ...state,
          step: 0,
          mode: 'VERTEX',
          options: [],
          dimAngular: undefined,
          prompt: 'DIMANGULAR Specify angle vertex point:',
        },
      };
    }
  }

  // DIMLINEAR at the dimension line step: H and V fix the axis, Rotated asks for the angle from the UCS X axis.
  if (state.name === 'DIMLINEAR' && state.points.length === 2) {
    if (state.mode === 'R_ANGLE') {
      const deg = !trimmed ? 0 : parsed.kind === 'number' ? parsed.value : NaN;
      if (!Number.isFinite(deg)) return { nextState: state, logs: [`Invalid input "${trimmed}" for DIMLINEAR.`] };
      const shown = Number(deg.toFixed(6));
      return {
        nextState: { ...state, mode: 'R', numbers: [deg * DEG2RAD], options: [], prompt: `DIMLINEAR (Angle=${shown}°) Specify dimension line location:` },
      };
    }
    if (/^(H|HORIZONTAL|V|VERTICAL)$/.test(upper)) {
      const axis = upper[0] === 'H' ? 'H' : 'V';
      return {
        nextState: {
          ...state, mode: axis, numbers: undefined, options: [],
          prompt: `DIMLINEAR (${axis === 'H' ? 'Horizontal' : 'Vertical'}) Specify dimension line location:`,
        },
      };
    }
    if (upper === 'R' || upper === 'ROTATED') {
      return { nextState: { ...state, mode: 'R_ANGLE', numbers: undefined, options: [], prompt: 'DIMLINEAR Specify angle of dimension line <0>:' } };
    }
  }

  // ZOOM options (Extents / All / Window / Scale factor like 2x or 0.5x)
  if (state.name === 'ZOOM') {
    if (upper === 'E' || upper === 'EXTENTS') return { nextState: null, zoomAction: 'extents', logs: ['Zoomed to Extents.'] };
    if (upper === 'A' || upper === 'ALL') return { nextState: null, zoomAction: 'all', logs: ['Zoomed All.'] };
    if (state.points.length === 0 && (upper === 'P' || upper === 'PREVIOUS')) return { nextState: null, zoomAction: 'previous' };
    if (state.points.length === 0 && (upper === 'O' || upper === 'OBJECT')) {
      const picked = (state.entityIds ?? []).filter((id) => doc.entities.some((e) => e.id === id));
      if (picked.length > 0) return zoomToObjects(doc, new Set(picked));
      return {
        nextState: {
          name: 'ZOOM', step: -1, mode: 'SELECT', points: [], entityIds: [],
          prompt: ZOOM_OBJECT_PROMPT,
          options: [{ label: 'Done', labelDa: 'Færdig', keyword: 'DONE' }],
        },
      };
    }
    if (upper === 'W' || upper === 'WINDOW') {
      return {
        nextState: {
          name: 'ZOOM',
          step: 0,
          prompt: 'ZOOM WINDOW Specify first corner:',
          options: [],
          points: [],
        },
        logs: ['ZOOM WINDOW: Specify first corner of window.'],
      };
    }
    const factorMatch = /^(\d*\.?\d+)(?:XP|X)?$/i.exec(trimmed);
    if (factorMatch && state.points.length === 0) {
      const f = parseFloat(factorMatch[1]);
      if (Number.isFinite(f) && f > 1e-4 && f <= 1000) {
        return { nextState: null, zoomAction: { factor: f }, logs: [`Zoomed by ${f}x.`] };
      }
    }
  }

  // LINE options
  if (state.name === 'LINE') {
    if (upper === 'U') {
      const cleanState = clearCommandPointModifier(state)!;
      if (cleanState.points.length >= 2) {
        const pts = cleanState.points.slice(0, -1);
        const segIds = cleanState.lineSegmentIds ? cleanState.lineSegmentIds.slice(0, -1) : [];
        const supHist = cleanState.lineStartSuppressedHistory ? cleanState.lineStartSuppressedHistory.slice(0, -1) : [];
        const snapHist = cleanState.lineStartSnapHistory ? cleanState.lineStartSnapHistory.slice(0, -1) : [];
        const typedHist = cleanState.lineStartTypedHistory ? cleanState.lineStartTypedHistory.slice(0, -1) : [];
        if (pts.length === 1 && cleanState.lineOriginPoint) {
          pts[0] = { x: cleanState.lineOriginPoint.x, y: cleanState.lineOriginPoint.y };
          if (snapHist[0]) {
            snapHist[0] = { ...snapHist[0], point: { x: cleanState.lineOriginPoint.x, y: cleanState.lineOriginPoint.y } };
          }
        }
        const restoredSup = supHist.length > 0 && supHist[supHist.length - 1];
        const restoredSnap = snapHist.length > 0 ? snapHist[snapHist.length - 1] : null;
        const restoredTyped = typedHist.length > 0 && typedHist[typedHist.length - 1];
        const nextLineState: ActiveCommandState = {
          ...cleanState,
          step: pts.length,
          points: pts,
          basePoint: pts[pts.length - 1],
          startSnap: restoredSnap,
          startWasTyped: restoredTyped,
          suppressedVertices: restoredSup ? [0] : [],
          lineStartSuppressedHistory: supHist,
          lineStartSnapHistory: snapHist,
          lineStartTypedHistory: typedHist,
          lineSegmentIds: segIds,
          prompt: pts.length >= 3 ? 'LINE Specify next point or [Close/Undo]:' : 'LINE Specify next point or [Undo]:',
          options: [
            ...(pts.length >= 3 ? [{ label: 'Close', keyword: 'C' }] : []),
            { label: 'Undo', keyword: 'U' },
          ],
        };
        const redoEntry: CommandUndoEntry = {
          before: captureCommandProgress(nextLineState),
          after: captureCommandProgress(cleanState),
        };
        nextLineState.commandRedoHistory = cleanState.commandRedoHistory
          ? [...cleanState.commandRedoHistory, redoEntry]
          : [redoEntry];
        return {
          nextState: nextLineState,
          undoRedo: 'undo',
        };
      }
      return {
        nextState: cleanState,
        logs: ['All segments already undone.'],
      };
    }
    if (upper === 'C' && state.points.length >= 3) {
      const seg: LineEntity = { ...base(), type: 'line', p1: state.points[state.points.length - 1], p2: state.points[0] };
      const closeSup = new Set<number>();
      if (state.suppressedVertices?.includes(0)) closeSup.add(0);
      if (state.lineStartSuppressedHistory?.[0]) closeSup.add(1);
      const firstSegId = state.lineSegmentIds?.[0];
      const fallbackStartSnap: SnapResult | null =
        !closeSup.has(1) && firstSegId
          ? {
              kind: 'endpoint',
              point: state.points[0],
              label: 'Endpoint',
              guides: [],
              entityId: firstSegId,
              pointIndex: 0,
            }
          : null;
      const closeMeta: CommandPointMeta = inputMeta?.suppressConstraints
        ? { suppressConstraints: true }
        : {
            startSnap: state.startSnap ?? null,
            endSnap: fallbackStartSnap ?? state.lineStartSnapHistory?.[0] ?? null,
            startExactTol: Boolean(state.startWasTyped),
            endExactTol: Boolean(state.lineStartTypedHistory?.[0]),
            exactAxisHVOnly: true,
            suppressedVertexIndices: closeSup.size > 0 ? closeSup : undefined,
          };
      return {
        nextState: null,
        docPatch: (d) => appendEntityWithInferredConstraints(d, seg, closeMeta),
        pushUndo: true,
        logs: ['LINE closed.'],
      };
    }
  }

  // PLINE options
  if (state.name === 'PLINE') {
    const verts = state.polyVerts ?? [];
    if (verts.length && ['A', 'ARC', 'L', 'LINE'].includes(upper)) {
      const mode = upper.startsWith('A') ? 'arc' : 'line';
      // Asking for the mode PLINE is already in changes nothing: say so and name the key that does something.
      if (mode === (state.mode === 'arc' ? 'arc' : 'line')) {
        const close = verts.length >= 3;
        return {
          nextState: state,
          logs: [mode === 'arc'
            ? (close ? 'PLINE: Arc mode is already on. Type L for lines or C to close.' : 'PLINE: Arc mode is already on. Type L for lines.')
            : (close ? 'PLINE: Line mode is already on. Type C to close.' : 'PLINE: Line mode is already on. Click the next point.')],
        };
      }
      return { nextState: { ...state, mode, ...polylineGuidance(verts.length, mode) } };
    }
    if (upper === 'U') {
      const cleanState = clearCommandPointModifier(state)!;
      if (verts.length > 1) {
        const nextV = verts.slice(0, -1);
        const removedSegIdx = nextV.length - 1;
        // An arc's bulge and the segment's widths belong to its starting vertex, which survives undo.
        const last = nextV[removedSegIdx];
        if (last.bulge !== undefined || last.startWidth !== undefined || last.endWidth !== undefined) {
          nextV[removedSegIdx] = { x: last.x, y: last.y };
        }
        // Undo gives back the width the removed segment was drawn with, so it can be drawn again the same way.
        const undoneWidth: [number, number] | undefined =
          last.startWidth !== undefined || last.endWidth !== undefined
            ? [last.startWidth ?? 0, last.endWidth ?? 0]
            : cleanState.plineWidth;
        const removedVertIdx = nextV.length;
        const nextSuppressed = (cleanState.suppressedSegments ?? []).filter((idx) => idx < removedSegIdx);
        const nextSuppressedVerts = (cleanState.suppressedVertices ?? []).filter((idx) => idx < removedVertIdx);
        const nextDims = (cleanState.plineSegDims ?? []).filter((d) => d.segIndex < removedSegIdx);
        const nextExactAxisSegs = (cleanState.plineExactAxisSegments ?? []).filter((idx) => idx < removedSegIdx);
        const nextTypedVerts = (cleanState.plineTypedVertices ?? []).filter((idx) => idx < removedVertIdx);
        const nextPreviews = (cleanState.inferredPreviews ?? []).filter((p) => {
          if (p.kind === 'coincident') return (p.sourcePointIndex ?? 0) < removedVertIdx;
          return (p.sourcePointIndex ?? 0) < removedSegIdx;
        });
        return {
          nextState: {
            ...cleanState,
            ...polylineGuidance(nextV.length, cleanState.mode),
            plineWidth: undoneWidth,
            polyVerts: nextV,
            basePoint: nextV[nextV.length - 1],
            suppressedSegments: nextSuppressed,
            suppressedVertices: nextSuppressedVerts,
            plineSegDims: nextDims,
            plineExactAxisSegments: nextExactAxisSegs,
            plineTypedVertices: nextTypedVerts,
            inferredPreviews: nextPreviews,
          },
        };
      }
      return {
        nextState: cleanState,
        logs: ['All polyline segments already undone.'],
      };
    }
    if (upper === 'C' || upper === 'CLOSE') {
      if (verts.length < 3) return { nextState: state, logs: ['PLINE: Place at least 3 points to close the polyline.'] };
      // The closing segment gets the current width like any other segment.
      const closeVerts = state.plineWidth
        ? verts.map((v, i) => (i === verts.length - 1 ? { ...v, startWidth: state.plineWidth![0], endWidth: state.plineWidth![1] } : v))
        : verts;
      const widths = normalizePolylineWidths(closeVerts, true, undefined);
      const ent: CadEntity = { ...base(), type: 'polyline', vertices: widths.vertices, closed: true, ...(widths.width ? { width: widths.width } : {}) };
      const closeExactSegs = new Set<number>(state.plineExactAxisSegments ?? []);
      // Closing segment connects two already-placed vertices (matches LINE Close 1:1): only infer H/V on exact cardinal angles (1e-9).
      closeExactSegs.add(verts.length - 1);
      const closeSupSegs = new Set<number>(state.suppressedSegments ?? []);
      if (inputMeta?.suppressConstraints) {
        closeSupSegs.add(verts.length - 1);
      }
      const plineMeta: CommandPointMeta = {
        startSnap: state.startSnap ?? null,
        startExactTol: Boolean(state.startWasTyped),
        inferredPreviews: state.inferredPreviews,
        suppressedSegmentIndices: closeSupSegs.size > 0 ? closeSupSegs : undefined,
        suppressedVertexIndices: state.suppressedVertices?.length ? new Set(state.suppressedVertices) : undefined,
        autoDim: state.plineSegDims?.length ? { plineSegmentDims: state.plineSegDims } : undefined,
        exactAxisSegIndices: closeExactSegs,
      };
      return {
        nextState: null,
        docPatch: (d) => appendEntityWithInferredConstraints(d, ent, plineMeta),
        pushUndo: true,
        logs: [`PLINE closed (${verts.length} vertices).`],
      };
    }
  }

  // SPLINE options
  if (state.name === 'SPLINE') {
    if ((upper === 'CV' || upper === 'M' || upper === 'METHOD') && state.points.length === 0) {
      return startCommand('SPLINECV', doc, new Set());
    }
    if (upper === 'DONE' && state.points.length >= 2) {
      const ent: CadEntity = { ...base(), type: 'spline', points: state.points, closed: false };
      return { nextState: null, docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }), pushUndo: true };
    }
    if (upper === 'C' && state.points.length >= 3) {
      const ent: CadEntity = { ...base(), type: 'spline', points: state.points, closed: true };
      return { nextState: null, docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }), pushUndo: true };
    }
    if (upper === 'U' && state.points.length > 0) {
      const pts = state.points.slice(0, -1);
      return { nextState: { ...state, points: pts, basePoint: pts[pts.length - 1] ?? null } };
    }
  }

  // REVCLOUD close
  if (state.name === 'REVCLOUD' && upper === 'C' && state.points.length >= 3) {
    const verts = generateRevCloudVertices(state.points, Math.max(8, dist(state.points[0], state.points[1]) * 0.15), true);
    const ent: CadEntity = { ...base(), type: 'polyline', vertices: verts, closed: true };
    return { nextState: null, docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }), pushUndo: true };
  }

  // CIRCLE modes & radius/diameter number + TTR!
  if (state.name === 'CIRCLE') {
    if (state.step === 0 && (upper === '3P' || upper === '2P' || upper === 'TTR')) {
      return {
        nextState: {
          ...state,
          mode: upper,
          prompt:
            upper === 'TTR'
              ? 'CIRCLE (TTR) Select first tangent line or circle:'
              : `CIRCLE (${upper}) Specify first point on circle:`,
          options: [],
        },
      };
    }
    if (state.mode === 'TTR' && state.step === 2 && parsed.kind === 'number' && parsed.value > 0) {
      const e1 = doc.entities.find((e) => e.id === state.entityIds?.[0]);
      const e2 = doc.entities.find((e) => e.id === state.entityIds?.[1]);
      const pickClosestPrim = (ent: CadEntity | undefined, clickPt: Point2D) => {
        if (!ent) return undefined;
        const prims = entityToPrimitives(ent, doc);
        let best = prims[0];
        let bestD = Infinity;
        for (const pr of prims) {
          const d =
            pr.kind === 'segment'
              ? distPointToSegment(clickPt, pr.p1, pr.p2)
              : pr.kind === 'circle'
                ? Math.abs(dist(clickPt, pr.center) - pr.radius)
                : pr.kind === 'arc'
                  ? closestPointOnArc(clickPt, pr).dist
                  : Infinity;
          if (d < bestD) {
            bestD = d;
            best = pr;
          }
        }
        return best;
      };
      const p1 = pickClosestPrim(e1, state.clickPoints![0]);
      const p2 = pickClosestPrim(e2, state.clickPoints![1]);
      if (!p1 || !p2) return { nextState: null, logs: ['CIRCLE (TTR): Could not resolve tangent geometry.'] };
      const c = circleFromTTR(p1, p2, parsed.value, state.clickPoints![0], state.clickPoints![1]);
      if (!c) return { nextState: null, logs: [`CIRCLE (TTR): No tangent circle of radius ${parsed.value} exists.`] };
      const ent: CadEntity = { ...base(), type: 'circle', center: c.center, radius: c.radius };
      return {
        nextState: null,
        docPatch: (d) =>
          appendEntityWithInferredConstraints(
            d,
            ent,
            inputMeta?.suppressConstraints
              ? { suppressConstraints: true }
              : { autoDim: { radius: c.radius }, skipCenterCoincident: true },
          ),
        pushUndo: true,
        logs: [`CIRCLE (TTR) created (R=${c.radius.toFixed(prec)}).`],
      };
    }
    if (state.step === 1 && (!state.mode || state.mode === 'CR' || state.mode === 'CD') && (upper === 'D' || upper === 'DIAMETER')) {
      return {
        nextState: { ...state, mode: 'CD', prompt: 'CIRCLE Specify diameter of circle:', options: [] },
      };
    }
    if (state.step === 1 && (!state.mode || state.mode === 'CR' || state.mode === 'CD') && parsed.kind === 'number') {
      if (parsed.value <= 0) {
        return { nextState: state, logs: ['CIRCLE: Radius/diameter must be greater than 0.'] };
      }
      const isDia = state.mode === 'CD';
      const radius = isDia ? parsed.value * 0.5 : parsed.value;
      const ent: CadEntity = { ...base(), type: 'circle', center: state.points[0], radius };
      if (inspect) return inspect({ entity: ent, point: directDistancePoint(radius, ent.center, cursorWorld ?? ent.center) });
      return {
        nextState: null,
        docPatch: (d) =>
          appendEntityWithInferredConstraints(d, ent, {
            startSnap: state.startSnap ?? null,
            startExactTol: Boolean(state.startWasTyped),
            suppressedVertexIndices: state.suppressedVertices?.length ? new Set(state.suppressedVertices) : undefined,
            ...(inputMeta?.suppressConstraints
              ? { suppressConstraints: true }
              : { autoDim: isDia ? { diameter: parsed.value } : { radius } }),
          }),
        pushUndo: true,
        logs: [`CIRCLE created (R=${radius.toFixed(prec)}).`],
      };
    }
  }

  // ARC all 11 sub-modes (3P, CSE, CSA, CSL, SCE, SCA, SCL, SER, SEA, SED, CONT)
  if (state.name === 'ARC') {
    if (state.step === 0) {
      if (upper === 'C' || upper === 'CENTER' || upper === 'CSE') {
        return { nextState: { ...state, mode: 'CSE', prompt: 'ARC (Center-Start-End) Specify center point:', options: [] } };
      }
      if (upper === 'CSA' || upper === 'CSL') {
        return { nextState: { ...state, mode: upper, prompt: `ARC (${upper}) Specify center point:`, options: [] } };
      }
      if (upper === 'SER' || upper === 'SEA' || upper === 'SED' || upper === 'SCE' || upper === 'SCA' || upper === 'SCL') {
        return { nextState: { ...state, mode: upper, prompt: `ARC (${upper}) Specify start point:`, options: [] } };
      }
      if (upper === 'CONT' || upper === 'CONTINUE') {
        return { nextState: { ...state, mode: 'CONT', prompt: 'ARC (Continue) Specify end point tangent to last line/arc:', options: [] } };
      }
    }
    if (state.step === 2 && parsed.kind === 'number') {
      const arcSupMeta = inputMeta?.suppressConstraints ? { suppressConstraints: true } : undefined;
      if (state.mode === 'SER' && parsed.value !== 0) {
        const arc = arcFromStartEndRadius(state.points[0], state.points[1], parsed.value);
        if (!arc) return { nextState: state, logs: ['ARC (SER): Radius too small for chord distance.'] };
        const ent: CadEntity = { ...base(), type: 'arc', ...arc };
        if (inspect) return inspect({ entity: ent, point: polarPoint(arc.center, arc.radius, arc.endAngle) });
        const arcMeta = buildArcPointMeta(
          arc,
          state.points[0],
          state,
          arcSupMeta,
          arcSupMeta ? undefined : { radius: Math.abs(parsed.value) },
          false,
        );
        return {
          nextState: null,
          docPatch: (d) => appendEntityWithInferredConstraints(d, ent, arcMeta),
          pushUndo: true,
          logs: [`ARC (SER) created (R=${arc.radius.toFixed(prec)}).`],
        };
      }
      if (state.mode === 'SEA' && parsed.value !== 0) {
        const arc = arcFromStartEndAngle(state.points[0], state.points[1], parsed.value * DEG2RAD);
        if (!arc) return { nextState: state, logs: ['ARC (SEA): Invalid included angle.'] };
        const ent: CadEntity = { ...base(), type: 'arc', ...arc };
        if (inspect) return inspect({ entity: ent, point: polarPoint(arc.center, arc.radius, arc.endAngle) });
        const arcMeta = buildArcPointMeta(arc, state.points[0], state, arcSupMeta, undefined, false);
        return {
          nextState: null,
          docPatch: (d) => appendEntityWithInferredConstraints(d, ent, arcMeta),
          pushUndo: true,
          logs: [`ARC (SEA) created (R=${arc.radius.toFixed(prec)}).`],
        };
      }
      if (state.mode === 'SCA' && parsed.value !== 0) {
        const arc = arcFromStartCenterAngle(state.points[0], state.points[1], parsed.value * DEG2RAD);
        if (!arc) return { nextState: state, logs: ['ARC (SCA): Invalid included angle.'] };
        const ent: CadEntity = { ...base(), type: 'arc', ...arc };
        if (inspect) return inspect({ entity: ent, point: polarPoint(arc.center, arc.radius, arc.endAngle) });
        const arcMeta = buildArcPointMeta(arc, state.points[0], state, arcSupMeta, undefined, false);
        return {
          nextState: null,
          docPatch: (d) => appendEntityWithInferredConstraints(d, ent, arcMeta),
          pushUndo: true,
          logs: [`ARC (SCA) created (R=${arc.radius.toFixed(prec)}).`],
        };
      }
      if (state.mode === 'SCL' && parsed.value !== 0) {
        const arc = arcFromStartCenterLength(state.points[0], state.points[1], parsed.value);
        if (!arc) return { nextState: state, logs: ['ARC (SCL): Chord length exceeds diameter.'] };
        const ent: CadEntity = { ...base(), type: 'arc', ...arc };
        if (inspect) return inspect({ entity: ent, point: polarPoint(arc.center, arc.radius, arc.endAngle) });
        const arcMeta = buildArcPointMeta(arc, state.points[0], state, arcSupMeta, undefined, false);
        return {
          nextState: null,
          docPatch: (d) => appendEntityWithInferredConstraints(d, ent, arcMeta),
          pushUndo: true,
          logs: [`ARC (SCL) created (R=${arc.radius.toFixed(prec)}).`],
        };
      }
      if (state.mode === 'CSA' && parsed.value !== 0) {
        const arc = arcFromCenterStartAngle(state.points[0], state.points[1], parsed.value * DEG2RAD);
        if (!arc) return { nextState: state, logs: ['ARC (CSA): Invalid included angle.'] };
        const ent: CadEntity = { ...base(), type: 'arc', ...arc };
        if (inspect) return inspect({ entity: ent, point: polarPoint(arc.center, arc.radius, arc.endAngle) });
        const arcMeta = buildArcPointMeta(arc, state.points[1], state, arcSupMeta, undefined, false);
        return {
          nextState: null,
          docPatch: (d) => appendEntityWithInferredConstraints(d, ent, arcMeta),
          pushUndo: true,
          logs: [`ARC (CSA) created (R=${arc.radius.toFixed(prec)}).`],
        };
      }
      if (state.mode === 'CSL' && parsed.value !== 0) {
        const arc = arcFromStartCenterLength(state.points[1], state.points[0], parsed.value);
        if (!arc) return { nextState: state, logs: ['ARC (CSL): Chord length exceeds diameter.'] };
        const ent: CadEntity = { ...base(), type: 'arc', ...arc };
        if (inspect) return inspect({ entity: ent, point: polarPoint(arc.center, arc.radius, arc.endAngle) });
        const arcMeta = buildArcPointMeta(arc, state.points[1], state, arcSupMeta, undefined, false);
        return {
          nextState: null,
          docPatch: (d) => appendEntityWithInferredConstraints(d, ent, arcMeta),
          pushUndo: true,
          logs: [`ARC (CSL) created (R=${arc.radius.toFixed(prec)}).`],
        };
      }
    }
  }

  // RECTANG Chamfer / Fillet / Rotation / Dimensions modes
  if (state.name === 'RECTANG') {
    const curChamfer = state.numbers?.[0] ?? 0;
    const curFillet = state.numbers?.[1] ?? 0;
    const curRot = state.numbers?.[2] ?? 0;
    if (state.step === 0 && (upper === 'C' || upper === 'CHAMFER')) {
      return { nextState: { ...state, mode: 'WAIT_C', prompt: 'RECTANG Specify chamfer distance for rectangles:', options: [] } };
    }
    if (state.step === 0 && (upper === 'F' || upper === 'FILLET')) {
      return { nextState: { ...state, mode: 'WAIT_F', prompt: 'RECTANG Specify fillet radius for rectangles:', options: [] } };
    }
    if ((state.step === 0 || state.step === 1) && (upper === 'R' || upper === 'ROTATION')) {
      return { nextState: { ...state, mode: 'WAIT_R', prompt: 'RECTANG Specify rotation angle (degrees):', options: [] } };
    }
    if (state.mode === 'WAIT_C' && parsed.kind === 'number' && parsed.value >= 0) {
      return {
        nextState: {
          ...state,
          mode: undefined,
          numbers: [parsed.value, 0, curRot],
          prompt: `RECTANG (Chamfer=${parsed.value}) Specify first corner point:`,
          options: [{ label: 'Chamfer', keyword: 'C' }, { label: 'Fillet', keyword: 'F' }, { label: 'Rotation', keyword: 'R' }],
        },
      };
    }
    if (state.mode === 'WAIT_F' && parsed.kind === 'number' && parsed.value >= 0) {
      return {
        nextState: {
          ...state,
          mode: undefined,
          numbers: [0, parsed.value, curRot],
          prompt: `RECTANG (Fillet=${parsed.value}) Specify first corner point:`,
          options: [{ label: 'Chamfer', keyword: 'C' }, { label: 'Fillet', keyword: 'F' }, { label: 'Rotation', keyword: 'R' }],
        },
      };
    }
    if (state.mode === 'WAIT_R' && parsed.kind === 'number') {
      const numbers = [curChamfer, curFillet, parsed.value];
      if (inspect && cursorWorld && state.points.length) return inspect({ point: cursorWorld, state: { ...state, numbers } });
      return {
        nextState: {
          ...state,
          mode: undefined,
          numbers,
          prompt: state.points.length === 0 ? `RECTANG (Rot=${parsed.value}°) Specify first corner point:` : `RECTANG (Rot=${parsed.value}°) Specify opposite corner or [Dimensions]:`,
          options: state.points.length === 0 ? [{ label: 'Chamfer', keyword: 'C' }, { label: 'Fillet', keyword: 'F' }] : [{ label: 'Dimensions', keyword: 'D' }],
        },
      };
    }
    if (state.step === 1 && (upper === 'D' || upper === 'DIMENSIONS')) {
      return { nextState: { ...state, mode: 'DIM_W', prompt: 'RECTANG Specify length (width X):', options: [] } };
    }
    if (state.mode === 'DIM_W' && parsed.kind === 'number' && Math.abs(parsed.value) >= 1e-6) {
      return { nextState: { ...state, mode: 'DIM_H', numbers: [curChamfer, curFillet, curRot, parsed.value], prompt: `RECTANG (Width=${parsed.value}) Specify height (Y):` } };
    }
    if (state.mode === 'DIM_H' && parsed.kind === 'number' && Math.abs(parsed.value) >= 1e-6) {
      const w = state.numbers?.[3] ?? 100;
      const p1 = state.points[0];
      const rotRad = curRot * DEG2RAD + ucsRotation(doc.ucs);
      const verts =
        curChamfer > 0 || curFillet > 0 || rotRad !== 0
          ? rectangAdvancedVertices(p1, w, parsed.value, { chamfer: curChamfer, fillet: curFillet, rotationRad: rotRad })
          : makeRectVerts(p1, { x: p1.x + w, y: p1.y + parsed.value });
      const ent: CadEntity = { ...base(), type: 'polyline', vertices: verts, closed: true };
      if (inspect) return inspect({ entity: ent, point: polarPoint(polarPoint(p1, w, rotRad), parsed.value, rotRad + Math.PI / 2) });
      const plainRect = curChamfer === 0 && curFillet === 0 && rotRad === 0;
      const hasCornerCut =
        (curChamfer > 0 || curFillet > 0) && (verts.length !== 4 || dist(verts[0], p1) > 1e-6);
      const hasExplicitNonCardinalRot =
        rotRad !== 0 && Math.abs(Math.sin(rotRad)) > 1e-9 && Math.abs(Math.cos(rotRad)) > 1e-9;
      // Opposite corner (vertex 2) is derived from typed width/height, never clicked — suppress ambient coincidence.
      const dimSuppressedVerts = new Set<number>(state.suppressedVertices ?? []);
      dimSuppressedVerts.add(2);
      return {
        nextState: null,
        docPatch: (d) =>
          appendEntityWithInferredConstraints(
            d,
            ent,
            inputMeta?.suppressConstraints
              ? { suppressConstraints: true }
              : {
                  startSnap: state.startSnap ?? null,
                  startExactTol: Boolean(state.startWasTyped),
                  suppressedVertexIndices: dimSuppressedVerts,
                  rectangMode: hasCornerCut ? 'cut' : 'sharp',
                  ...(hasExplicitNonCardinalRot ? { exactAxisHVOnly: true } : {}),
                  ...(plainRect ? { autoDim: { rectWidth: Math.abs(w), rectHeight: Math.abs(parsed.value) } } : {}),
                },
          ),
        pushUndo: true,
        logs: [`RECTANG created (${w} x ${parsed.value}).`],
      };
    }
  }

  // MLINE options
  if (state.name === 'MLINE') {
    const mlineStartOpts = [
      { label: 'Width', keyword: 'W' },
      { label: 'Top', keyword: 'TOP' },
      { label: 'Zero', keyword: 'ZERO' },
      { label: 'Bottom', keyword: 'BOT' },
    ];
    if (upper === 'W' || upper === 'WIDTH' || upper === 'S' || upper === 'SCALE') {
      return { nextState: { ...state, mode: 'WAIT_W', prompt: 'MLINE Enter wall width (scale):', options: [] } };
    }
    if (state.mode === 'WAIT_W' && parsed.kind === 'number') {
      if (parsed.value <= 0) {
        return { nextState: state, logs: ['MLINE: Wall width must be a positive number.'] };
      }
      const just = doc.settings.mlineJustification || 'zero';
      return {
        nextState: {
          ...state,
          mode: just,
          numbers: [parsed.value],
          prompt:
            state.points.length === 0
              ? `MLINE (Width=${parsed.value}, Justify=${just}) Specify start point or [Width/Scale/Justify]:`
              : `MLINE (W=${parsed.value}, ${just}) Specify next point or [Close/Undo] (Enter to finish):`,
          options: state.points.length === 0 ? mlineStartOpts : mlineDrawOptions(state.points.length),
        },
        docPatch: (d) => ({ ...d, settings: { ...d.settings, mlineWidth: parsed.value } }),
      };
    }
    if (upper === 'J' || upper === 'JUSTIFY') {
      const just = mlineJustification(state.mode, doc);
      return {
        nextState: {
          ...state,
          mode: just,
          prompt: `MLINE Choose justification [Top/Zero/Bottom] (current=${just}):`,
          options: [
            { label: 'Top', keyword: 'TOP' },
            { label: 'Zero', keyword: 'ZERO' },
            { label: 'Bottom', keyword: 'BOT' },
          ],
        },
      };
    }
    if (upper === 'TOP' || upper === 'T' || upper === 'ZERO' || upper === 'Z' || upper === 'BOT' || upper === 'BOTTOM' || upper === 'B') {
      const j = upper === 'TOP' || upper === 'T' ? 'top' : upper === 'BOT' || upper === 'BOTTOM' || upper === 'B' ? 'bottom' : 'zero';
      const w = state.numbers?.[0] ?? doc.settings.mlineWidth ?? createDefaultSettings(doc.settings.units).mlineWidth;
      return {
        nextState: {
          ...state,
          mode: j,
          prompt:
            state.points.length === 0
              ? `MLINE (Width=${w}, Justify=${j}) Specify start point or [Width/Scale/Justify]:`
              : `MLINE (W=${w}, ${j}) Specify next point or [Close/Undo] (Enter to finish):`,
          options: state.points.length === 0 ? mlineStartOpts : mlineDrawOptions(state.points.length),
        },
        docPatch: (d) => ({ ...d, settings: { ...d.settings, mlineJustification: j } }),
      };
    }
    if ((upper === 'C' || upper === 'DONE') && state.points.length >= 2) {
      const ent: CadEntity = {
        ...base(),
        type: 'mline',
        points: state.points,
        width: state.numbers?.[0] ?? doc.settings.mlineWidth ?? createDefaultSettings(doc.settings.units).mlineWidth,
        justification: mlineJustification(state.mode, doc),
        closed: upper === 'C' && state.points.length >= 3,
        caps: true,
      };
      return { nextState: null, docPatch: (d) => appendWall(d, ent), pushUndo: true, logs: ['MLINE created.'] };
    }
    if (upper === 'U' && state.points.length > 0) {
      const pts = state.points.slice(0, -1);
      const just = mlineJustification(state.mode, doc);
      const w = state.numbers?.[0] ?? doc.settings.mlineWidth ?? createDefaultSettings(doc.settings.units).mlineWidth;
      return {
        nextState: {
          ...state,
          mode: just,
          points: pts,
          basePoint: pts[pts.length - 1] ?? null,
          prompt:
            pts.length === 0
              ? `MLINE (Width=${w}, Justify=${just}) Specify start point or [Width/Scale/Justify]:`
              : `MLINE (W=${w}, ${just}) Specify next point or [Close/Undo] (Enter to finish):`,
          options: pts.length === 0 ? mlineStartOpts : mlineDrawOptions(pts.length),
        },
      };
    }
  }

  // WIPEOUT options
  if (state.name === 'WIPEOUT') {
    if (upper === 'F') {
      const next = !doc.settings.wipeoutFrame;
      return {
        nextState: { ...state, options: [{ label: `Frames: ${next ? 'ON' : 'OFF'}`, keyword: 'F' }] },
        docPatch: (d) => ({ ...d, settings: { ...d.settings, wipeoutFrame: next } }),
        logs: [`WIPEOUT frames set to ${next ? 'ON' : 'OFF'}.`],
      };
    }
    if (upper === 'C' && state.points.length >= 3) {
      const ent: CadEntity = { ...base(), type: 'wipeout', points: state.points, showFrame: doc.settings.wipeoutFrame };
      return { nextState: null, docPatch: (d) => ({ ...d, entities: [...d.entities, ent] }), pushUndo: true, logs: ['WIPEOUT created.'] };
    }
  }

  // UCS options
  if (state.name === 'UCS') {
    const ucsUi = tryHandleUcsOption(state, upper, parsed, doc);
    if (ucsUi) return ucsUi;
    if (state.mode === 'ANG' && parsed.kind === 'number') {
      return {
        nextState: null,
        docPatch: (d) => withUcs(d, { ...d.ucs, rotation: parsed.value * DEG2RAD }),
        logs: [`UCS rotated to ${parsed.value}°.`],
      };
    }
    if (upper === 'ZERO' && state.points.length === 1) {
      return { nextState: null, docPatch: (d) => withUcs(d, { origin: state.points[0], rotation: 0 }), logs: ['UCS origin updated.'] };
    }
  }

  // STRETCH options: accept C / CROSSING at corner selection step
  if (state.name === 'STRETCH' && state.points.length === 0 && (upper === 'C' || upper === 'CROSSING')) {
    return {
      nextState: {
        ...state,
        step: 0,
        prompt: 'STRETCH Specify first corner of crossing window around vertices to stretch:',
      },
      logs: ['STRETCH: Crossing window — specify first corner.'],
    };
  }

  // LENGTHEN options & numeric values (English, legacy DE, and every UI language's displayed option words/initials)
  if (state.name === 'LENGTHEN') {
    const kwMode = lengthenModeKeyword(trimmed);
    if (kwMode) {
      return { nextState: lengthenWaitState(state, kwMode) };
    }
    const curMode = lengthenCurrentMode(state);
    if (parsed.kind === 'number') {
      const err = validateLengthenValue(curMode, parsed.value);
      if (err) {
        return { nextState: lengthenWaitState(state, curMode), logs: [err] };
      }
      return { nextState: lengthenReadyState(state, curMode, parsed.value) };
    }
    if (parsed.kind === 'point' && !state.mode?.startsWith('WAIT_')) {
      // Typed coordinates (e.g. 9.5,0 or 9,5;0) and scripts/LISP pick an object after setting Delta/Percent/Total.
    } else {
      return { nextState: lengthenWaitState(state, curMode), logs: [LENGTHEN_MESSAGES.invalidInput[curMode]] };
    }
  }

  // POLYGON sides / Edge / inscribed / radius number
  if (state.name === 'POLYGON') {
    const enteringSides = state.step === 0 && parsed.kind === 'number';
    if (enteringSides && (!Number.isInteger(parsed.value) || parsed.value < 3 || parsed.value > 128)) {
      return { nextState: state, logs: ['POLYGON: Enter a whole number of sides from 3 to 128.'] };
    }
    if (state.step === 0 && (upper === 'E' || upper === 'EDGE' || (state.mode === 'EDGE' && enteringSides))) {
      const sides = enteringSides ? parsed.value : state.numbers?.[0] ?? doc.settings.polygonSides ?? 6;
      return {
        nextState: {
          ...state, mode: 'EDGE', numbers: [sides], options: [],
          prompt: `POLYGON (${sides} sides, Edge) Specify first endpoint of edge:`,
          promptDa: `POLYGON (${sides} sider, kant) Angiv kantens første endepunkt:`,
        },
      };
    }
    if (enteringSides) return { nextState: polygonCenter(state, parsed.value) };
    if (state.mode !== 'EDGE' && state.step === 1 && (upper === 'I' || upper === 'C')) {
      return {
        nextState: {
          ...state,
          mode: upper,
          prompt: `POLYGON (${state.numbers?.[0] ?? 6} sides, ${upper === 'C' ? 'Circumscribed' : 'Inscribed'}) Specify radius:`,
          promptDa: `POLYGON (${state.numbers?.[0] ?? 6} sider, ${upper === 'C' ? 'omskrevet' : 'indskrevet'}) Angiv radius:`,
        },
      };
    }
    if (state.mode !== 'EDGE' && state.step === 1 && parsed.kind === 'number') {
      if (parsed.value <= 0) return { nextState: state, logs: ['Radius must be > 0.'] };
      const sides = state.numbers?.[0] ?? 6;
      const verts = polygonFromTypedRadius(state.points[0], sides, parsed.value, state.mode === 'C', ucsRotation(doc.ucs));
      if (inspect) return inspect({ point: verts[0], entity: { ...base(), type: 'polyline', vertices: verts, closed: true } });
      const ent: CadEntity = { ...base(), type: 'polyline', vertices: verts, closed: true };
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ent], settings: { ...d.settings, polygonSides: sides } }),
        pushUndo: true,
        logs: [`POLYGON created (${sides} sides, R=${parsed.value}).`],
      };
    }
  }

  // XLINE modes
  if (state.name === 'XLINE') {
    if (upper === 'H' || upper === 'HOR') {
      return { nextState: { ...state, mode: 'H', prompt: 'XLINE (Horizontal) Specify through point:', options: [] } };
    }
    if (upper === 'V' || upper === 'VER') {
      return { nextState: { ...state, mode: 'V', prompt: 'XLINE (Vertical) Specify through point:', options: [] } };
    }
    if (upper === 'A' || upper === 'ANG') {
      return { nextState: { ...state, mode: 'A_WAIT', prompt: 'XLINE Enter angle in degrees:', options: [] } };
    }
    if (state.mode === 'A_WAIT' && parsed.kind === 'number') {
      return { nextState: { ...state, mode: 'A', numbers: [parsed.value], prompt: `XLINE (Angle=${parsed.value}°) Specify through point:` } };
    }
  }

  // DONUT diameters (asks inside -> outside before placement; keeps [D] for mid-placement edits & legacy scripts)
  if (state.name === 'DONUT') {
    const curIn = state.numbers?.[0] ?? doc.settings.donutInner;
    const curOut = state.numbers?.[1] ?? doc.settings.donutOuter;
    const stepBump = doc.settings.units === 'in' ? 0.25 : 10;
    if (upper === 'D') {
      return {
        nextState: {
          ...state,
          mode: 'IN',
          numbers: [curIn, curOut],
          prompt: `DONUT Specify inside diameter <${curIn}>:`,
          options: [],
        },
      };
    }
    if (state.mode === 'IN' && parsed.kind === 'number') {
      if (parsed.value < 0) {
        return { nextState: state, logs: ['DONUT: Inside diameter must be 0 or greater.'] };
      }
      const nextOut = curOut >= parsed.value && curOut > 0 ? curOut : parsed.value + stepBump;
      return {
        nextState: {
          ...state,
          mode: 'OUT',
          numbers: [parsed.value, nextOut],
          prompt: `DONUT Specify outside diameter <${nextOut}>:`,
          options: [],
        },
      };
    }
    if (state.mode === 'OUT' && parsed.kind === 'number') {
      if (parsed.value <= 0) {
        return { nextState: state, logs: ['DONUT: Outside diameter must be greater than 0.'] };
      }
      if (parsed.value < curIn) {
        return {
          nextState: state,
          logs: [`DONUT: Outside diameter must be at least the inside diameter (${curIn}).`],
        };
      }
      return {
        nextState: {
          ...state,
          step: 1,
          mode: undefined,
          numbers: [curIn, parsed.value],
          prompt: `DONUT Specify center point (Inner Ø=${curIn}, Outer Ø=${parsed.value}) or [Diameters]:`,
          options: [{ label: 'Diameters', keyword: 'D' }],
        },
        docPatch: (d) => ({ ...d, settings: { ...d.settings, donutInner: curIn, donutOuter: parsed.value } }),
      };
    }
    if (!state.mode && parsed.kind === 'number' && parsed.value >= 0) {
      const nextOut = curOut >= parsed.value && curOut > 0 ? curOut : parsed.value + stepBump;
      return {
        nextState: {
          ...state,
          mode: 'OUT',
          numbers: [parsed.value, nextOut],
          prompt: `DONUT Specify outside diameter <${nextOut}>:`,
          options: [],
        },
      };
    }
  }

  // HATCH settings, island mode (Normal/Outer/Ignore), and pattern name (built-in or loaded custom .PAT)
  if (state.name === 'HATCH') {
    if (state.mode === 'WAIT_PAT') {
      const builtinPatterns: readonly HatchPatternName[] = [
        'SOLID',
        ...(Object.keys(HATCH_DEFINITIONS) as Exclude<HatchPatternName, 'SOLID'>[]),
      ];
      const builtinMatch = builtinPatterns.find((p) => p === upper);
      if (builtinMatch) {
        const settings = { ...doc.settings, hatchPattern: builtinMatch };
        if (isMaterial(builtinMatch)) settings.hatchScale = materialUnitScale(settings.units);
        else if (isMaterial(doc.settings.hatchPattern)) settings.hatchScale = createDefaultSettings(settings.units).hatchScale;
        const pick = {
          ...state,
          mode: undefined,
          pendingText: undefined,
          prompt: `HATCH (Pattern=${builtinMatch}) Pick internal point:`,
        };
        return {
          nextState: builtinMatch === 'SOLID' ? pick : hatchScaleState(pick, { ...doc, settings }),
          docPatch: (d) => ({ ...d, settings: { ...d.settings, hatchPattern: builtinMatch, hatchScale: settings.hatchScale } }),
          logs: [historyLine('HATCH: Active pattern set to "{pattern}".', { pattern: builtinMatch })],
        };
      }
      const customMatch = trimmed
        ? doc.customHatchPatterns?.find((p) => p.name.toLowerCase() === trimmed.toLowerCase())
        : undefined;
      if (customMatch) {
        return {
          nextState: hatchScaleState({
            ...state,
            pendingText: customMatch.name,
            prompt: `HATCH (Pattern=${customMatch.name}) Pick internal point:`,
          }, doc),
          logs: [historyLine('HATCH: Active custom .PAT pattern set to "{pattern}".', { pattern: customMatch.name })],
        };
      }
      const customNames = doc.customHatchPatterns?.map((p) => p.name) ?? [];
      const available = [...builtinPatterns, ...customNames].join(', ');
      return {
        nextState: { ...state, mode: 'WAIT_PAT' },
        expectText: true,
        logs: [
          historyLine('HATCH: Unknown pattern "{name}". Available patterns: {list}.', {
            name: trimmed,
            list: available,
          }),
        ],
      };
    }
    if (upper === 'S') return { nextState: state, openDialog: 'hatch' };
    if (upper === 'NORMAL' || upper === 'OUTER' || upper === 'IGNORE') {
      const nextIsland = upper.toLowerCase() as 'normal' | 'outer' | 'ignore';
      return {
        nextState: { ...state, prompt: `HATCH (Island=${nextIsland}) Pick internal point:` },
        docPatch: (d) => ({ ...d, settings: { ...d.settings, hatchIslandMode: nextIsland } }),
        logs: [`HATCH: Island detection mode set to "${nextIsland}".`],
      };
    }
    if (upper === 'P' || upper === 'PATTERN') {
      return {
        nextState: {
          ...state,
          mode: 'WAIT_PAT',
          prompt: 'HATCH Enter pattern name (SOLID, CROSS, NET, ... or loaded .PAT):',
        },
        expectText: true,
      };
    }

  }

  // ELLIPSE typed semi-minor axis distance at step 2
  if (state.name === 'ELLIPSE' && state.step === 2 && state.points.length >= 2 && parsed.kind === 'number' && parsed.value > 0) {
    const center = state.points[0];
    const rx = Math.max(1e-4, dist(center, state.points[1]));
    const ry = parsed.value;
    const rot = angleBetweenPoints(center, state.points[1]);
    if (inspect) return inspect({ entity: ellipseOf(state, ry, base()), point: polarPoint(center, ry, rot + Math.PI / 2) });
    return ellipseAfterAxes(state, parsed.value, base(), `ELLIPSE created (Rx=${rx.toFixed(prec)}, Ry=${parsed.value.toFixed(prec)}).`);
  }
  // ELLIPSE Arc: a typed start or end angle in degrees, counter-clockwise from the major axis (tegn-pline-ellipse-01).
  if (state.name === 'ELLIPSE' && state.step >= 3 && parsed.kind === 'number') {
    return ellipseArcAngle(state, (parsed.value * Math.PI) / 180, base(), prec);
  }

  // OFFSET distance
  if (state.name === 'OFFSET' && parsed.kind === 'number' && parsed.value > 0) {
    const layerMode = resolveOffsetLayerMode(state.offsetLayer);
    return {
      nextState: offsetStep0State(state, parsed.value, layerMode, 'select'),
      docPatch: (d) => ({ ...d, settings: { ...d.settings, offsetDist: parsed.value } }),
    };
  }

  // FILLET radius / polyline
  if (state.name === 'FILLET') {
    if (upper === 'R' || upper === 'RADIUS') {
      const curR = state.numbers?.[0] ?? doc.settings.filletRadius;
      return { nextState: { ...state, mode: 'R', prompt: `FILLET Enter fillet radius (0 or more) <${curR}>:`, options: [] } };
    }
    if (upper === 'P' || upper === 'POLYLINE') {
      return { nextState: { ...state, mode: 'P', prompt: `FILLET (Polyline R=${state.numbers?.[0] ?? doc.settings.filletRadius}) Select polyline to round all corners:`, options: [] } };
    }
    if (upper === 'ZERO') {
      return {
        nextState: filletFirstPick({ ...state, numbers: [0] }, 0),
        docPatch: (d) => ({ ...d, settings: { ...d.settings, filletRadius: 0 } }),
      };
    }
    // A number typed before the first pick sets the radius, exactly as R and then the number does.
    if (state.mode === 'R' || (parsed.kind === 'number' && acceptsDirectFilletRadius(state))) {
      // The radius prompt takes only a radius: a typed point or word must not pick geometry or fall through.
      const value = filletRadiusValue(trimmed, parsed);
      if (value === null) return { nextState: state, logs: [FILLET_RADIUS_HINT] };
      return {
        nextState: filletFirstPick({ ...state, numbers: [value] }, value),
        docPatch: (d) => ({ ...d, settings: { ...d.settings, filletRadius: value } }),
      };
    }
  }

  // CHAMFER distance
  if (state.name === 'CHAMFER') {
    if (upper === 'D' || upper === 'DISTANCE') {
      return { nextState: { ...state, mode: 'D1', prompt: 'CHAMFER Enter first chamfer distance:', options: [] } };
    }
    if (state.mode === 'D1' && parsed.kind === 'number' && parsed.value >= 0) {
      return { nextState: { ...state, mode: 'D2', numbers: [parsed.value, parsed.value], prompt: `CHAMFER Enter second chamfer distance <${parsed.value}>:` } };
    }
    if (state.mode === 'D2' && parsed.kind === 'number' && parsed.value >= 0) {
      const d1 = state.numbers?.[0] ?? parsed.value;
      return {
        nextState: {
          ...state,
          mode: undefined,
          numbers: [d1, parsed.value],
          prompt: `CHAMFER (D1=${d1}, D2=${parsed.value}) Select first line:`,
          options: [{ label: 'Distance', keyword: 'D' }],
        },
        docPatch: (d) => ({ ...d, settings: { ...d.settings, chamferDist1: d1, chamferDist2: parsed.value } }),
      };
    }
  }

  // BREAK [First point] option — lets the user specify the first break point with full OSNAP
  if (state.name === 'BREAK' && (state.entityIds?.length ?? 0) === 1 && state.mode !== 'FIRST' && (upper === 'F' || upper === 'FIRST')) {
    return {
      nextState: {
        ...state,
        mode: 'FIRST',
        points: [],
        clickPoints: undefined,
        basePoint: null,
        options: [],
        prompt: 'BREAK Specify first break point:',
      },
    };
  }

  // ROTATE Copy / Reference / angle in degrees
  if (state.name === 'ROTATE' && state.step === 1) {
    if (upper === 'C' || upper === 'COPY' || upper === 'K' || upper === 'KOPI') {
      return {
        nextState: { ...state, pendingText: 'COPY', prompt: 'ROTATE (Copy) Specify rotation angle or [Reference]:', promptDa: 'ROTATE (Kopi) Angiv drejevinkel eller [Reference]:' },
        logs: ['ROTATE: Copy mode active (originals will be preserved).'],
      };
    }
    if (upper === 'R' || upper === 'REFERENCE') {
      const degrees = selectedLineAngle(state, doc);
      const angle = degrees === undefined ? '' : Number(degrees.toFixed(doc.settings.precision)) % 360 + '°';
      return {
        nextState: {
          ...state, mode: 'REF_BASE', basePoint: null,
          options: angle ? [{ label: `Use line ${angle}`, labelDa: `Brug linje ${angle}`, keyword: 'LINEANGLE' }] : [],
          prompt: `ROTATE 1/2 · Pick two reference points${angle ? ', Use line ' + angle : ''} or type degrees + Enter`,
          promptDa: `ROTATE 1/2 · Vælg to referencepunkter${angle ? ', Brug linje ' + angle : ''} eller skriv grader + Enter`,
        },
      };
    }
    if (parsed.kind === 'number') {
      const deltaDeg = state.mode === 'REF_NEW' ? parsed.value - (state.numbers?.[0] ?? 0) : parsed.value;
      if (inspect) {
        const center = state.points[0];
        const radius = Math.max(1, cursorWorld ? dist(center, cursorWorld) : 0);
        return inspect({ point: polarPoint(center, radius, parsed.value * DEG2RAD), rotation: parsed.value, deltaRad: deltaDeg * DEG2RAD });
      }
      return executeRotate(state, doc, deltaDeg * DEG2RAD, deltaDeg.toFixed(2));
    }
  }

  // SCALE Copy / Reference / Points / Undo / factor (explicitly reject 0 or negative factors instead of falling through to direct-distance!)
  if (state.name === 'SCALE' && state.step === 1) {
    const scaleKey = upper.replace(/^_/, '');
    if (scaleKey === 'U' || scaleKey === 'UNDO') {
      if (state.mode === 'REF_NEW_SECOND') {
        return {
          nextState: scaleRefNewFirstState(state, state.numbers?.[0] ?? 1, doc.settings.precision),
          logs: ['SCALE: First point of new length cleared.'],
        };
      }
      if (state.mode === 'REF_NEW_FIRST') {
        return {
          nextState: scaleRefNewState(state, state.numbers?.[0] ?? 1, doc.settings.precision),
          logs: ['SCALE: Returned to new length.'],
        };
      }
      if (state.mode === 'REF_NEW') {
        return {
          nextState: scaleRefBaseState(state),
          logs: ['SCALE: Reference length cleared.'],
        };
      }
      if (state.mode === 'REF_SECOND') {
        return {
          nextState: scaleRefBaseState(state),
          logs: ['SCALE: First reference point cleared.'],
        };
      }
      if (state.mode === 'REF_BASE') {
        return {
          nextState: scaleFactorState(state),
          logs: ['SCALE: Returned to scale factor.'],
        };
      }
      return {
        nextState: {
          ...state,
          step: 0,
          mode: undefined,
          points: [],
          basePoint: null,
          numbers: undefined,
          pendingText: undefined,
          prompt: 'SCALE Specify base point:',
          options: [],
        },
        logs: ['SCALE: Base point cleared.'],
      };
    }
    if (!state.mode && (scaleKey === 'C' || scaleKey === 'COPY' || scaleKey === 'K' || scaleKey === 'KOPI')) {
      return {
        nextState: scaleFactorState({ ...state, pendingText: 'COPY' }),
        logs: ['SCALE: Copy mode active (originals will be preserved).'],
      };
    }
    if (!state.mode && (scaleKey === 'R' || scaleKey === 'REFERENCE')) {
      return { nextState: scaleRefBaseState(state) };
    }
    if (
      state.mode === 'REF_NEW' &&
      (scaleKey === 'P' || scaleKey === 'POINTS' || scaleKey === 'POINT' || scaleKey === 'PUNKT' || scaleKey === 'PUNKTER')
    ) {
      return { nextState: scaleRefNewFirstState(state, state.numbers?.[0] ?? 1, doc.settings.precision) };
    }
    if (state.mode === 'REF_BASE' || state.mode === 'REF_SECOND') {
      if (parsed.kind === 'number') {
        if (parsed.value <= 0) {
          return { nextState: state, logs: ['SCALE: Length must be greater than 0.'] };
        }
        return { nextState: scaleRefNewState(state, parsed.value, doc.settings.precision) };
      }
    }
    if (state.mode === 'REF_NEW_FIRST') {
      if (parsed.kind === 'number') {
        return { nextState: state, logs: ['SCALE: Pick the first point of the new length.'] };
      }
    }
    if (state.mode === 'REF_NEW' || state.mode === 'REF_NEW_SECOND') {
      if (parsed.kind === 'number') {
        if (parsed.value <= 0) {
          return { nextState: state, logs: ['SCALE: Length must be greater than 0.'] };
        }
        const refLen = state.numbers?.[0] ?? 0;
        if (refLen <= 1e-9) {
          return { nextState: scaleRefBaseState(state), logs: ['SCALE: Length must be greater than 0.'] };
        }
        if (inspect) {
          const anchor = state.basePoint ?? state.points[0];
          return inspect({ point: directDistancePoint(parsed.value, anchor, cursorWorld ?? anchor), scaleFactor: parsed.value / refLen });
        }
        return executeScale(state, doc, parsed.value / refLen, 4);
      }
    }
    if (!state.mode && parsed.kind === 'number') {
      if (parsed.value <= 0) {
        return { nextState: state, logs: ['SCALE: Scale factor must be greater than 0.'] };
      }
      if (inspect) {
        const center = state.points[0];
        return inspect({ point: directDistancePoint(parsed.value * 100, center, cursorWorld ?? center), scaleFactor: parsed.value });
      }
      return executeScale(state, doc, parsed.value, 4);
    }
  }

  // MIRROR confirm erase source
  if (state.name === 'MIRROR' && state.step === 2) {
    if (['Y', 'YES', 'J', 'JA'].includes(upper)) return executeMirror(state, doc, true);
    if (['', 'N', 'NO', 'NEJ'].includes(upper)) return executeMirror(state, doc, false);
    return { nextState: state, logs: [`Invalid input "${rawInput.trim()}" for MIRROR.`] };
  }

  // ALIGN confirm scale
  if (state.name === 'ALIGN' && state.step === 4) {
    return executeAlign(state, doc, upper === 'Y' || upper === 'YES');
  }

  // DIVIDE / MEASURE value or [Block] placement mode
  if ((state.name === 'DIVIDE' || state.name === 'MEASURE') && state.step === 1) {
    if (upper === 'B' || upper === 'BLOCK') {
      const avail = Object.keys(doc.blocks);
      if (avail.length === 0) {
        return { nextState: state, logs: [`${state.name}: No blocks defined in drawing yet.`] };
      }
      return {
        nextState: {
          ...state,
          mode: 'WAIT_BLK',
          prompt: `${state.name} Enter block name (${avail.slice(0, 5).join(', ')}):`,
          options: avail.slice(0, 4).map((b) => ({ label: b, keyword: b })),
        },
        expectText: true,
      };
    }
    if (state.mode === 'WAIT_BLK') {
      const match = Object.keys(doc.blocks).find((k) => k.toLowerCase() === trimmed.toLowerCase());
      if (!match) {
        return { nextState: state, logs: [`${state.name}: Block "${trimmed}" not found.`] };
      }
      return {
        nextState: {
          ...state,
          mode: 'WAIT_BLK_VAL',
          pendingText: match,
          prompt:
            state.name === 'DIVIDE'
              ? `DIVIDE (Block=${match}) Enter number of equal segments:`
              : `MEASURE (Block=${match}) Enter segment length interval:`,
          options: [],
        },
      };
    }
    if (state.mode === 'WAIT_BLK_VAL' && parsed.kind === 'number' && parsed.value > 0 && state.pendingText) {
      const target = doc.entities.find((e) => e.id === state.entityIds?.[0]);
      if (!target) return { nextState: null };
      const inserts = divideOrMeasureWithBlock(
        doc,
        target,
        state.name === 'DIVIDE' ? 'divide' : 'measure',
        parsed.value,
        state.pendingText,
        true,
      );
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ...inserts] }),
        pushUndo: inserts.length > 0,
        logs: [`${state.name}: Placed ${inserts.length} aligned "${state.pendingText}" block(s).`],
      };
    }
    if (parsed.kind === 'number' && parsed.value > 0) {
      const target = doc.entities.find((e) => e.id === state.entityIds?.[0]);
      if (!target) return { nextState: null };
      const pts = divideOrMeasureEntity(target, state.name === 'DIVIDE' ? 'divide' : 'measure', parsed.value, doc.currentLayer);
      return {
        nextState: null,
        docPatch: (d) => ({ ...d, entities: [...d.entities, ...pts] }),
        pushUndo: pts.length > 0,
        logs: [`${state.name}: Placed ${pts.length} point node(s).`],
      };
    }
  }

  // PEDIT options (Close/Open, Join, Width, Fit, Spline, Decurve, Reverse)
  if (state.name === 'PEDIT') {
    const id = state.entityIds?.[0];
    const pl = doc.entities.find((e) => e.id === id);
    if (!pl || pl.type !== 'polyline') return { nextState: null };
    const fixedEntityIds = new Set<string>();
    for (const c of doc.constraints ?? []) {
      if (c.kind === 'fix') {
        for (const eid of c.entityIds) fixedEntityIds.add(eid);
      }
    }
    const isFixed = fixedEntityIds.has(pl.id);
    const resolvePairFast = (a: CadEntity, b: CadEntity, includeCenter: boolean): [number, number] =>
      resolveCoincidentPointIndices(a, b, undefined, undefined, undefined, includeCenter);
    const retainedConstraintsFail = (beforeDoc: CadDocument, afterDoc: CadDocument): boolean =>
      curveEditPreflightFails(beforeDoc, afterDoc, [pl.id]);
    if (upper === 'C' || upper === 'O') {
      if (isFixed) {
        return {
          nextState: null,
          logs: ['PEDIT: Parametric FIX constraint prevents modifying anchored polyline.'],
        };
      }
      const closed = upper === 'C';
      if (pl.closed === closed) {
        return {
          nextState: null,
          logs: [closed ? 'PEDIT: Polyline is already closed.' : 'PEDIT: Polyline is already open.'],
        };
      }
      const buildClosedDoc = (d: CadDocument): CadDocument => {
        const cur = d.entities.find((e) => e.id === id);
        if (!cur || cur.type !== 'polyline') return d;
        const updated: typeof cur = { ...cur, closed };
        const nextDoc: CadDocument = { ...d, entities: d.entities.map((e) => (e.id === id ? updated : e)) };
        if (cur.closed !== closed) {
          const vMap = new Map<number, number>();
          const eMap = new Map<number, number>();
          for (let i = 0; i < cur.vertices.length; i++) vMap.set(i, i);
          for (let e = 0; e < cur.vertices.length - 1; e++) eMap.set(e, e);
          return remapPolylineConstraintsAfterTopologyChange(nextDoc, cur, updated, vMap, eMap, resolvePairFast);
        }
        return nextDoc;
      };
      const previewDoc = buildClosedDoc(doc);
      if (retainedConstraintsFail(doc, previewDoc)) {
        return {
          nextState: null,
          logs: ['PEDIT: Operation rejected because retained parametric constraints could not be satisfied.'],
        };
      }
      const removedCount = (doc.constraints?.length ?? 0) - (previewDoc.constraints?.length ?? 0);
      return {
        nextState: null,
        docPatch: buildClosedDoc,
        pushUndo: true,
        logs: [
          removedCount > 0
            ? `PEDIT: Polyline ${closed ? 'closed' : 'opened'} (removed ${removedCount} invalidated constraint(s)).`
            : `PEDIT: Polyline ${closed ? 'closed' : 'opened'}.`,
        ],
      };
    }
    if (upper === 'F' || upper === 'FIT') {
      if (isFixed) {
        return {
          nextState: null,
          logs: ['PEDIT: Parametric FIX constraint prevents modifying anchored polyline.'],
        };
      }
      const previewRes = peditAdvanced(doc, pl, { kind: 'fit' }, resolvePairFast);
      if (retainedConstraintsFail(doc, previewRes.doc)) {
        return {
          nextState: null,
          logs: ['PEDIT: Operation rejected because retained parametric constraints could not be satisfied.'],
        };
      }
      return {
        nextState: null,
        docPatch: (d) => {
          const cur = d.entities.find((e) => e.id === id);
          return cur?.type === 'polyline' ? peditAdvanced(d, cur, { kind: 'fit' }, resolvePairFast).doc : d;
        },
        pushUndo: true,
        logs: ['PEDIT: Applied circular arc Fit curve to polyline.'],
      };
    }
    if (upper === 'S' || upper === 'SPLINE') {
      if (isFixed) {
        return {
          nextState: null,
          logs: ['PEDIT: Parametric FIX constraint prevents smoothing anchored polyline.'],
        };
      }
      const previewRes = peditAdvanced(doc, pl, { kind: 'spline', subdivisions: 2 }, resolvePairFast);
      if (retainedConstraintsFail(doc, previewRes.doc)) {
        return {
          nextState: null,
          logs: ['PEDIT: Operation rejected because retained parametric constraints could not be satisfied.'],
        };
      }
      const removedCount = (doc.constraints?.length ?? 0) - (previewRes.doc.constraints?.length ?? 0);
      return {
        nextState: null,
        docPatch: (d) => {
          const cur = d.entities.find((e) => e.id === id);
          return cur?.type === 'polyline' ? peditAdvanced(d, cur, { kind: 'spline', subdivisions: 2 }, resolvePairFast).doc : d;
        },
        pushUndo: true,
        logs: [
          removedCount > 0
            ? `PEDIT: Smoothed polyline using Chaikin Spline subdivision (removed ${removedCount} constraint(s) on replaced vertices).`
            : 'PEDIT: Smoothed polyline using Chaikin Spline subdivision.',
        ],
      };
    }
    if (upper === 'D' || upper === 'DECURVE') {
      if (isFixed) {
        return {
          nextState: null,
          logs: ['PEDIT: Parametric FIX constraint prevents modifying anchored polyline.'],
        };
      }
      const previewRes = peditAdvanced(doc, pl, { kind: 'decurve' }, resolvePairFast);
      if (retainedConstraintsFail(doc, previewRes.doc)) {
        return {
          nextState: null,
          logs: ['PEDIT: Operation rejected because retained parametric constraints could not be satisfied.'],
        };
      }
      return {
        nextState: null,
        docPatch: (d) => {
          const cur = d.entities.find((e) => e.id === id);
          return cur?.type === 'polyline' ? peditAdvanced(d, cur, { kind: 'decurve' }, resolvePairFast).doc : d;
        },
        pushUndo: true,
        logs: ['PEDIT: Decurved polyline (removed arc bulges).'],
      };
    }
    if (upper === 'J' || upper === 'JOIN') {
      if (isFixed) return editRefusal('PEDIT', editConflict.lock);
      const candidateIds = doc.entities
        .filter(
          (e) =>
            e.id !== id &&
            isEntityVisible(e, doc) &&
            !isEntityLocked(e, doc) &&
            (e.type === 'line' || e.type === 'arc' || (e.type === 'polyline' && !e.closed)),
        )
        .map((e) => e.id);
      const paths = new Map();
      const previewRes = peditAdvanced(doc, pl, { kind: 'join', candidateIds, paths }, resolvePairFast);
      if (!previewRes.entity || previewRes.entity === pl) {
        return {
          nextState: null,
          logs: ['PEDIT: No touching segments found to join.'],
        };
      }
      const remaining = new Set(previewRes.doc.entities.map(e => e.id));
      const consumed = new Set(doc.entities.filter(e => !remaining.has(e.id)).map(e => e.id));
      if ([...consumed].some(id => fixedEntityIds.has(id))) return editRefusal('PEDIT', editConflict.lock);
      const next = transferJoinedEdges(doc, previewRes.doc, [previewRes.entity], paths, [consumed]);
      if (typeof next === 'string') return editRefusal('PEDIT', next);
      return {
        nextState: null, docPatch: () => next, pushUndo: true,
        logs: ['PEDIT: Joined touching segments into polyline.'],
      };
    }
    if (upper === 'R' || upper === 'REVERSE') {
      const reversed = tryStartV3Command('REVERSE', doc, new Set([pl.id]));
      const patch = reversed?.docPatch;
      if (!patch) {
        return {
          nextState: null,
          logs: [isEntityLocked(pl, doc) ? paramMsg('pickLocked', { label: 'PEDIT' }) : `PEDIT: ${paramMsg('fixKept')}`],
        };
      }
      return {
        ...reversed,
        nextState: null,
        docPatch: (d) => d.entities.some((e) => e.id === id && e.type === 'polyline') ? patch(d) : d,
        logs: [paramMsg('peditReversed')],
      };
    }
    if (upper === 'W') {
      return { nextState: { ...state, mode: 'W', prompt: 'PEDIT Specify new global width (0 = default):', options: [] } };
    }
    if (state.mode === 'W' && parsed.kind === 'number' && parsed.value >= 0) {
      return {
        nextState: null,
        docPatch: (d) => ({
          ...d,
          entities: d.entities.map((e) => (e.id === id && e.type === 'polyline' ? { ...e, width: parsed.value || undefined } : e)),
        }),
        pushUndo: true,
        logs: [`PEDIT: Set polyline width = ${parsed.value}.`],
      };
    }
  }


  // TEXT Height option
  if (state.name === 'TEXT' && state.step === 0) {
    if (upper === 'C' || upper === 'CENTER') {
      return { nextState: { ...state, textCentered: true, mode: undefined, prompt: 'TEXT Specify center point or [Height]:' } };
    }
    if (upper === 'H') {
      return { nextState: { ...state, mode: 'H', prompt: 'TEXT Enter text height:', options: [] } };
    }
    if (state.mode === 'H' && parsed.kind === 'number' && parsed.value > 0) {
      return {
        nextState: { ...state, mode: undefined, numbers: [parsed.value, 0], textHeightEntered: true, prompt: `TEXT Specify ${state.textCentered ? 'center' : 'start'} point (Height=${parsed.value}):`, options: [{ label: 'Height', keyword: 'H' }, { label: 'Center', labelDa: 'Centrér', keyword: 'C' }] },
      };
    }
  }

  // Step-undo ('U') for multi-point commands (LEADER, REVCLOUD, WIPEOUT, AREA)
  if (
    upper === 'U' &&
    state.points.length > 0 &&
    (state.name === 'LEADER' || state.name === 'REVCLOUD' || state.name === 'WIPEOUT' || state.name === 'AREA')
  ) {
    const pts = state.points.slice(0, -1);
    return {
      nextState: {
        ...state,
        step: pts.length,
        points: pts,
        basePoint: pts[pts.length - 1] ?? null,
      },
    };
  }

  // LEADER finish button
  if (state.name === 'LEADER' && upper === 'TEXT' && state.points.length >= 2) {
    return { nextState: { ...state, mode: 'TEXT', prompt: 'LEADER Enter callout text and press Enter:', options: [] }, expectText: true };
  }

  // AREA options
  if (state.name === 'AREA') {
    if (upper === 'O' || upper === 'OBJECT') {
      return { nextState: { ...state, mode: 'O', prompt: 'AREA Select closed object (circle, polyline, ellipse, region, hatch):', options: [] } };
    }
    if (upper === 'CALC' && state.points.length >= 3) {
      const { area, perimeter } = measurePolygonPoints(state.points);
      const line = formatAreaLog('AREA', area, perimeter, doc);
      return { nextState: null, logs: [line], outcome: measureOutcome('AREA', line, fmtMeasureNum(area, safeMeasurePrecision(doc)), [...state.points]) };
    }
  }

  // Single-number steps must never fall through to handleCommandPoint (which would turn "80,5" or "12,5" into a
  // wrong rectangle corner, donut center, object click, etc. — komma-forvalg-tal-01).
  if (parsed.kind === 'point' && commandStepCommaRole(state) === 'number-only') {
    const scriptPickAllowed =
      !isTypedCommaModeActive() &&
      (state.name === 'OFFSET' ||
        state.name === 'POLYGON' ||
        (state.name === 'DONUT' && state.mode === 'IN') ||
        (state.name === 'LENGTHEN' && !state.mode?.startsWith('WAIT_')));
    if (!scriptPickAllowed) {
      return { nextState: state, logs: [`Invalid input "${trimmed}" for ${state.name}.`] };
    }
  }

  // Explicit Coordinate Entry (e.g. "100,50", "@50,0", "@100<45", "@1e3<1/20", "1000<0.05")
  // Intentionally omits hover `inputMeta` previews so typed coordinates never inherit stale hover previews.
  if (parsed.kind === 'point') {
    if (inspect) return inspect({ point: parsed.point });
    let autoDim: AutoDimHint | undefined;
    let exactAxisHVOnly = false;
    const isBlankDynCommit = Boolean(inputMeta?.skipAutoDimLength && inputMeta?.skipAutoDimAngle);
    if ((state.name === 'LINE' || (state.name === 'PLINE' && state.mode !== 'arc')) && state.basePoint) {
      // Any typed coordinate (Cartesian or polar) must only infer H/V on exact cardinal angles (1e-9), never flattening intentional slopes!
      if (!isBlankDynCommit) exactAxisHVOnly = true;
      if (parsed.isRelativePolar && !isBlankDynCommit) {
        // Derive world length and world angle from the parsed world vector so expressions, scientific notation, rotated UCS, and negative lengths stay exact!
        const worldLen = dist(state.basePoint, parsed.point);
        if (Number.isFinite(worldLen) && worldLen > 1e-6) {
          const worldAngDeg = ((angleOf(sub(parsed.point, state.basePoint)) * RAD2DEG) % 360 + 360) % 360;
          const nextAutoDim: AutoDimHint = {};
          if (!inputMeta?.skipAutoDimLength) nextAutoDim.length = worldLen;
          if (!inputMeta?.skipAutoDimAngle) nextAutoDim.angleDeg = worldAngDeg;
          if (nextAutoDim.length !== undefined || nextAutoDim.angleDeg !== undefined) {
            autoDim = nextAutoDim;
          }
        }
      }
    }
    const suppressed = Boolean(inputMeta?.suppressConstraints);
    const typedMeta: CommandPointMeta = {
      ...(!suppressed && autoDim ? { autoDim } : {}),
      ...(!suppressed && exactAxisHVOnly ? { exactAxisHVOnly: true } : {}),
      ...(suppressed ? { suppressConstraints: true } : {}),
      ...(isBlankDynCommit
        ? {
            ...(inputMeta?.endSnap ? { endSnap: inputMeta.endSnap } : {}),
            ...(!suppressed && inputMeta?.inferredPreviews?.length ? { inferredPreviews: inputMeta.inferredPreviews } : {}),
          }
        : { typedPoint: true }),
    };
    return handleCommandPoint(state, parsed.point, doc, pickTol, typedMeta);
  }

  // Direct Distance Entry! (e.g. move cursor along an OTRACK, POLAR, or ORTHO guide, type "60" or "-10", press Enter!)
  const trackingAnchor = inputMeta?.trackingAnchor ?? null;
  if (
    parsed.kind === 'number' &&
    !isObjectPickStep(state) &&
    commandStepCommaRole(state) !== 'number-only' &&
    (trackingAnchor || (state.basePoint && cursorWorld))
  ) {
    const pt = trackingAnchor
      ? {
          x: trackingAnchor.origin.x + trackingAnchor.dir.x * parsed.value,
          y: trackingAnchor.origin.y + trackingAnchor.dir.y * parsed.value,
        }
      : directDistancePoint(parsed.value, state.basePoint!, cursorWorld!);
    if (inspect) return inspect({ point: pt });
    const suppressed = Boolean(inputMeta?.suppressConstraints);
    const absLen = Math.abs(parsed.value);
    const measuresSegment =
      Boolean(state.basePoint) &&
      (!trackingAnchor || trackingAnchor.kind === 'polar' || dist(trackingAnchor.origin, state.basePoint!) < 1e-6);
    const autoDim =
      !suppressed &&
      measuresSegment &&
      (state.name === 'LINE' || (state.name === 'PLINE' && state.mode !== 'arc')) &&
      absLen > 1e-6
        ? { length: absLen }
        : undefined;
    const filteredInputMeta = suppressed
      ? { suppressConstraints: true }
      : inputMeta && !inputMeta.endSnap && inputMeta.inferredPreviews?.length
        ? { ...inputMeta, inferredPreviews: inputMeta.inferredPreviews.filter((p) => p.kind !== 'coincident') }
        : inputMeta;
    const directMeta: CommandPointMeta | undefined =
      autoDim || filteredInputMeta
        ? {
            ...filteredInputMeta,
            ...(autoDim ? { autoDim } : {}),
          }
        : undefined;
    return handleCommandPoint(state, pt, doc, pickTol, directMeta);
  }

  if (state.name === 'POLYGON') {
    const message = state.mode === 'EDGE' ? 'POLYGON: Specify an endpoint of the edge.'
      : state.step === 0 && state.mode === 'CENTER' ? 'POLYGON: Click the center, enter coordinates or choose Edge [E].'
      : state.step === 0 ? 'POLYGON: Enter a whole number of sides from 3 to 128.'
      : 'POLYGON: Specify a positive radius or a point.';
    return { nextState: state, logs: [message] };
  }
  if (state.name === 'PLINE') {
    // A word that is no PLINE choice says so and names the keys that work, instead of only asking for a point.
    if (/^[A-Za-z]+$/.test(trimmed) && state.options.length && !state.plineAsk) {
      return { nextState: state, logs: [`PLINE: "${trimmed}" is not a choice here. Type ${state.options.map((o) => o.keyword).join(', ')}, or click a point or enter coordinates, e.g. 10,20.`] };
    }
    return { nextState: state, logs: ['PLINE: Click a point or enter coordinates, e.g. 10,20.'] };
  }
  return { nextState: state, logs: [`Invalid input "${trimmed}" for ${state.name}.`] };
}

function executeMirror(state: ActiveCommandState, doc: CadDocument, eraseSource: boolean): CommandActionResult {
  const [p1, p2] = state.points;
  const ids = new Set(state.entityIds ?? []);
  if (eraseSource) {
    const move = movableSelection(doc, ids, e => mirrorEntity(e, p1, p2));
    const count = doc.entities.reduce((n, e) => n + (move.ids.has(e.id) ? 1 : 0), 0);
    if (!count && move.logs.length) return { nextState: null, logs: move.logs };
    return {
      nextState: null,
      docPatch: (d) => mirrorSelection(d, move.ids, p1, p2).doc,
      pushUndo: true,
      selection: doc.settings.persistentSelection ? new Set(ids) : new Set(),
      logs: [`MIRROR: Mirrored ${count} object(s) (source erased).`, ...mirrorSelection(doc, move.ids, p1, p2).logs, ...move.logs],
    };
  }
  const srcEntities = doc.entities.filter((e) => ids.has(e.id));
  const copy = prepareSelectionCopy(doc, srcEntities, { action: 'mirror', p1, p2 });
  return {
    nextState: null,
    docPatch: copy.apply,
    pushUndo: true,
    selection: doc.settings.persistentSelection ? new Set(ids) : new Set(),
    logs: [copyResultLine('MIRROR', doc, copy.copies, `MIRROR: Mirrored ${copy.copies.length} object(s).`)],
  };
}

function executeAlign(state: ActiveCommandState, doc: CadDocument, doScale: boolean): CommandActionResult {
  const [s1, d1, s2, d2] = state.points;
  const ids = new Set(state.entityIds ?? []);
  const srcList = doc.entities.filter((e) => ids.has(e.id));
  const aligned = alignEntities2Point(srcList, s1, d1, s2, d2, doScale);
  const byId = new Map(aligned.map((e) => [e.id, e]));
  const move = movableSelection(doc, ids, e => byId.get(e.id) ?? e);
  if (!move.ids.size && move.logs.length) return { nextState: null, logs: move.logs };
  for (const id of byId.keys()) if (!move.ids.has(id)) byId.delete(id);
  const srcLen = Math.hypot(s2.x - s1.x, s2.y - s1.y);
  const alignFactor = doScale && srcLen > 1e-9 ? Math.hypot(d2.x - d1.x, d2.y - d1.y) / srcLen : 1;
  return {
    nextState: null,
    docPatch: (d) => alignSelection(d, byId, move.ids, alignFactor).doc,
    pushUndo: true,
    selection: doc.settings.persistentSelection ? new Set(ids) : new Set(),
    logs: [`ALIGN: Aligned ${byId.size} object(s)${doScale ? ' with scaling' : ''}.`, ...alignSelection(doc, byId, move.ids, alignFactor).logs, ...move.logs],
  };
}

/**
 * Compute live ghost entities & rubber-band guide lines for the current mouse position!
 */
/** Freehand stroke (mouse drag) for commands that draw by dragging (SKETCH). */
export function handleCommandStroke(
  state: ActiveCommandState,
  strokePts: Point2D[],
  doc: CadDocument,
  pixelSize: number,
): CommandActionResult | null {
  return handleV3CommandStroke(state, strokePts, doc, pixelSize);
}

// Only route geometry commands whose input reaches a target below. Text, lists, object
// selection and commands with their own input dispatchers keep their ordinary preview.
const draftCommands = new Set([
  'LINE', 'PLINE', 'CIRCLE', 'ARC', 'RECTANG', 'ZOOM', 'PDFCLIP', 'POLYGON', 'ELLIPSE',
  'SPLINE', 'REVCLOUD', 'XLINE', 'RAY', 'MOVE', 'COPY', 'STRETCH', 'MIRROR', 'ROTATE',
  'SCALE', 'OFFSET', 'DIMLINEAR', 'DIMALIGNED', 'DIMANGULAR', 'DIMRADIUS', 'DIMDIAMETER',
  'LEADER', 'DIST', 'AREA', 'MLINE', 'WIPEOUT', 'DIMARC', 'DIMORDINATE', 'DIMCONTINUE',
  'DIMBASELINE', 'PLACETABLE', 'PLACEBLOCK', 'UCS',
]);

/** Follow Enter up to the point or scalar it would use. Never apply an action, run a
 * document patch or simulate a click. In particular editing large selections stays cheap. */
export function inspectCommandDraft(
  state: ActiveCommandState, raw: string, doc: CadDocument, cursor: Point2D | null, saved: TypedCommaMode | null,
  trackingAnchor?: TrackingGuideAnchor | null,
): DraftTarget | undefined {
  const text = raw.trim();
  if (!text || !draftCommands.has(state.name) || !/\d/.test(text) || /[,;.<@#+*/-]$/.test(text) ||
      text.startsWith("'") || isCommandTextStep(state, text) || state.mode === 'SELECT' || isPickingRotationReference(state)) return;
  const read = () => {
    let target: DraftTarget | undefined;
    if (tryHandleAngleLockInput(state, text, false)) return;
    withInputUnits(doc.settings.units, () => handleCommandInputInner(state, text, doc, cursor, 0, undefined, trackingAnchor ? { trackingAnchor } : undefined, value => {
      target = value;
      return { nextState: state };
    }), isAngleInputStep(state));
    return target;
  };
  let target: DraftTarget | undefined;
  if (text.includes(',') && !text.startsWith('(')) {
    const run = (mode: TypedCommaMode) => {
      const { result, readings } = withTypedCommaMode(mode, read);
      return { result, readings, refused: !result };
    };
    const { decision, trial } = resolveCommandComma(state, saved, run);
    if (decision.kind !== 'submit') return;
    target = trial.result;
  } else target = read();
  if (!target || !Number.isFinite(target.point?.x) || !Number.isFinite(target.point.y)) return;
  if (state.pointModifier && !target.state) {
    const mod = state.pointModifier;
    if (!mod.firstPoint) return { point: target.point, markerOnly: true };
    return { state: clearCommandPointModifier(state)!, point: modifierTarget(mod, target.point) };
  }
  return target;
}

export function computeCommandPreview(
  state: ActiveCommandState | null,
  cursor: Point2D | null,
  doc: CadDocument,
  /** Zoom of the view the cursor is in (split viewports): pick-box sized previews match the click there */
  viewZoom?: number,
  /** A value typed at the cursor that the preview must show instead of the cursor's own value. */
  typed?: {
    pointer?: Point2D;
    scaleFactor?: number;
    newLength?: number;
    deltaRad?: number;
    target?: DraftTarget;
    draft?: string;
    commaMode?: TypedCommaMode | null;
    draftCursor?: Point2D;
  },
): CommandPreview {
  if (!state || (state.name === 'ROTATE' && state.mode === 'REF_BASE')) {
    return { entities: [], rubberBands: [] };
  }
  if (typed?.target || typed?.draft) {
    const target = typed.target ?? inspectCommandDraft(state, typed.draft!, doc, typed.draftCursor ?? cursor, typed.commaMode ?? null);
    if (target) {
      const ghost = target.entity || target.markerOnly
        ? { entities: target.entity ? [target.entity] : [], rubberBands: [] }
        : computeCommandPreview(target.state ?? state, target.point, doc, viewZoom, { scaleFactor: target.scaleFactor, deltaRad: target.deltaRad });
      const first = ghost.entities[0];
      return { ...ghost, typedPoint: state.name === 'PLACEBLOCK' && first?.type === 'insert' ? first.position : target.point };
    }
  }
  const powerPrev = tryComputePowerEditPreview(state, cursor, doc);
  if (powerPrev) return powerPrev;
  const sketchDimPrev = tryComputeSketchDimPreview(state, cursor, doc, viewZoom);
  if (sketchDimPrev) return sketchDimPrev;
  // Cursor-independent previews (GEOMDOCTOR "Apply?", ARCTEXT / STROKEFONT / DIMAUTOSPACE options) stay visible while
  // the mouse is over the Ribbon or the command-line chips.
  if (!cursor) {
    if (state.name === 'PLINE' && state.polyVerts && state.polyVerts.length >= 2) {
      const widths = normalizePolylineWidths(state.polyVerts, false, undefined);
      return {
        entities: [{ ...makeBaseProps(doc), type: 'polyline', vertices: widths.vertices, closed: false, ...(widths.width ? { width: widths.width } : {}) }],
        rubberBands: [],
      };
    }
    return tryComputeCursorFreeCamPreview(state, doc) ?? tryComputeCursorFreeAnnotatePreview(state, doc) ?? { entities: [], rubberBands: [] };
  }
  const bxPrev = tryComputeBlockXrefPreview(state, cursor, doc);
  if (bxPrev) return bxPrev;
  const annotatePrev = tryComputeAnnotatePreview(state, cursor, doc);
  if (annotatePrev) return annotatePrev;
  const sheetPrev = tryComputeSheetPreview(state, cursor);
  if (sheetPrev) return sheetPrev;
  const v3Prev = tryComputeV3Preview(state, cursor, doc);
  if (v3Prev) return v3Prev;
  const v4Prev = tryComputeV4Preview(state, cursor, doc, viewZoom);
  if (v4Prev) return v4Prev;
  const engravePrev = tryComputeEngravePreview(state, cursor, doc);
  if (engravePrev) return engravePrev;
  const base = () => makeBaseProps(doc);
  const entities: CadEntity[] = [];
  const rubberBands: { p1: Point2D; p2: Point2D; color?: string; dashed?: boolean }[] = [];

  // Window / Crossing picked with two clicks: show the box from the first corner to the cursor.
  if (
    ((state.mode === 'SELECT_W' || state.mode === 'SELECT_C') || (state.name === 'UX_PICK' && state.mode === 'plot-window')) &&
    state.points.length === 1
  ) {
    const a = state.points[0];
    const crossing = state.mode === 'SELECT_C';
    const color = crossing ? '#22c55e' : '#3b82f6';
    const c = [a, { x: cursor.x, y: a.y }, cursor, { x: a.x, y: cursor.y }];
    for (let i = 0; i < 4; i++) rubberBands.push({ p1: c[i], p2: c[(i + 1) % 4], color, dashed: crossing });
    return { entities, rubberBands };
  }

  switch (state.name) {
    case 'LINE':
      if (state.points.length > 0) {
        const last = state.points[state.points.length - 1];
        entities.push({ ...base(), type: 'line', p1: last, p2: cursor });
      }
      break;

    case 'PLINE': {
      const verts = [...(state.polyVerts ?? [])];
      if (verts.length > 0) {
        const ask = state.plineAsk;
        const last = verts.length - 1;
        if (ask === 'CE' || ask === 'S2') {
          rubberBands.push({ p1: verts[last], p2: cursor, dashed: true });
        } else if (ask === 'CE_END' || ask === 'S_END' || ask === 'R_END' || ask === 'AN_END') {
          // The arc the click will draw, from the same function as the click (plineArc.ts).
          const pending = plinePendingArc(ask, state.plineArcData, verts, cursor);
          if (state.plineArcData?.center) rubberBands.push({ p1: state.plineArcData.center, p2: cursor, dashed: true });
          if (pending) {
            verts[last] = { ...verts[last], bulge: pending.bulge };
            verts.push({ x: pending.end.x, y: pending.end.y });
          }
        } else if (!ask) {
          if (state.mode === 'arc') verts[last] = { ...verts[last], bulge: plineTangentBulge(verts, cursor) };
          verts.push({ x: cursor.x, y: cursor.y });
        }
        // Width / Halfwidth shows on the segment being drawn, too.
        if (state.plineWidth && verts.length > last + 1) {
          verts[last] = { ...verts[last], startWidth: state.plineWidth[0], endWidth: state.plineWidth[1] };
        }
        if (verts.length >= 2) {
          const widths = normalizePolylineWidths(verts, false, undefined);
          entities.push({ ...base(), type: 'polyline', vertices: widths.vertices, closed: false, ...(widths.width ? { width: widths.width } : {}) });
        }
      }
      break;
    }

    case 'CIRCLE': {
      const mode = state.mode ?? 'CR';
      if ((mode === 'CR' || mode === 'CD') && state.points.length === 1) {
        const d = dist(state.points[0], cursor);
        const r = mode === 'CD' ? d * 0.5 : d;
        if (r > 1e-4) entities.push({ ...base(), type: 'circle', center: state.points[0], radius: r });
        rubberBands.push({ p1: state.points[0], p2: cursor });
      } else if (mode === '2P' && state.points.length === 1) {
        const c = circleFrom2Points(state.points[0], cursor);
        if (c) entities.push({ ...base(), type: 'circle', center: c.center, radius: c.radius });
        rubberBands.push({ p1: state.points[0], p2: cursor });
      } else if (mode === '3P' && state.points.length === 2) {
        const c = circleFrom3Points(state.points[0], state.points[1], cursor);
        if (c) entities.push({ ...base(), type: 'circle', center: c.center, radius: c.radius });
      }
      break;
    }

    case 'ARC': {
      const mode = state.mode ?? '3P';
      if (mode === '3P') {
        if (state.points.length === 1) {
          rubberBands.push({ p1: state.points[0], p2: cursor });
        } else if (state.points.length === 2) {
          const arc = arcFrom3Points(state.points[0], state.points[1], cursor);
          if (arc) entities.push({ ...base(), type: 'arc', ...arc });
        }
      } else if (state.points.length === 1) {
        rubberBands.push({ p1: state.points[0], p2: cursor });
      } else if (state.points.length === 2) {
        if (mode === 'SER' || mode === 'SEA' || mode === 'SED') {
          const previewArc =
            mode === 'SER'
              ? arcFromStartEndRadius(state.points[0], state.points[1], dist(state.points[0], cursor))
              : mode === 'SED'
                ? arcFromStartEndDirection(state.points[0], state.points[1], sub(cursor, state.points[0]))
                : arcFromStartEndAngle(state.points[0], state.points[1], angleBetweenPoints(state.points[0], cursor));
          if (previewArc) entities.push({ ...base(), type: 'arc', ...previewArc });
          rubberBands.push({ p1: state.points[0], p2: cursor });
        } else {
          const { arc: previewArc, center } = buildCenterBasedArcFromPoint(mode, state.points, cursor);
          if (previewArc) entities.push({ ...base(), type: 'arc', ...previewArc });
          rubberBands.push({ p1: center, p2: cursor });
        }
      }
      break;
    }

    case 'RECTANG':
      if (state.points.length === 1) {
        const built = buildRectangFromCorners(state.points[0], cursor, {
          chamfer: state.numbers?.[0] ?? 0,
          fillet: state.numbers?.[1] ?? 0,
          rotationDeg: (state.numbers?.[2] ?? 0) + ucsRotationDeg(doc.ucs),
        });
        if (built) {
          entities.push({ ...base(), type: 'polyline', vertices: built.vertices, closed: true });
        }
      }
      break;

    case 'ZOOM':
    case 'PDFCLIP':
      if (state.points.length === 1) {
        entities.push({ ...base(), type: 'polyline', vertices: makeRectVerts(state.points[0], cursor), closed: true });
      }
      break;

    case 'POLYGON':
      if (state.points.length === 1) {
        const sides = state.numbers?.[0] ?? doc.settings.polygonSides ?? 6;
        if (state.mode === 'EDGE') {
          const vertices = polygonFromEdge(state.points[0], cursor, sides);
          if (vertices.length >= 3) entities.push({ ...base(), type: 'polyline', vertices, closed: true });
          break;
        }
        const r = dist(state.points[0], cursor);
        if (r >= 1e-4) {
          const verts = polygonFromRadiusPoint(state.points[0], sides, cursor, state.mode === 'C');
          entities.push({ ...base(), type: 'polyline', vertices: verts, closed: true });
          rubberBands.push({ p1: state.points[0], p2: cursor });
        }
      }
      break;

    case 'DIMEDIT':
      if (state.points.length) rubberBands.push({ p1: state.points[0], p2: cursor });
      break;
    case 'ELLIPSE':
      if (state.step >= 3 && state.points.length === 2) {
        // Arc: the whole ellipse until the start angle is set, then the arc from the start angle to the cursor.
        const ry = state.numbers?.[0] ?? 1;
        const phi = ellipsePolarOfPoint(state, cursor);
        entities.push(state.step === 3 ? ellipseOf(state, ry, base()) : ellipseArcEntity(state, ry, state.numbers?.[1] ?? 0, phi, base()));
        rubberBands.push({ p1: state.points[0], p2: cursor });
      } else if (state.points.length === 1) {
        rubberBands.push({ p1: state.points[0], p2: cursor });
        if (state.mode === 'ISO' || state.mode === 'ISO_D') {
          const e = isoEllipse(doc, state.points[0], cursor, state.mode === 'ISO_D');
          if (e) entities.push(e);
        }
        if (state.mode === 'AXIS' && dist(state.points[0], cursor) > 1e-3) {
          // Axis end: the axis so far with a half as long other axis, until the distance is given.
          const first = state.points[0];
          const center = { x: (first.x + cursor.x) / 2, y: (first.y + cursor.y) / 2 };
          const rx = dist(center, cursor);
          entities.push({ ...base(), type: 'ellipse', center, rx, ry: rx / 2, rotation: angleBetweenPoints(center, cursor) });
        }
      } else if (state.points.length === 2) {
        const center = state.points[0];
        const rx = Math.max(1e-3, dist(center, state.points[1]));
        const ry = Math.max(1e-3, dist(center, cursor));
        entities.push({ ...base(), type: 'ellipse', center, rx, ry, rotation: angleBetweenPoints(center, state.points[1]) });
        rubberBands.push({ p1: center, p2: cursor });
      }
      break;

    case 'SPLINE':
      if (state.points.length >= 1) {
        entities.push({ ...base(), type: 'spline', points: [...state.points, cursor], closed: false });
      }
      break;

    case 'REVCLOUD':
      if (state.points.length >= 1) {
        const pts = [...state.points, cursor];
        entities.push({ ...base(), type: 'polyline', vertices: pts, closed: false });
      }
      break;

    case 'XLINE':
      if (state.mode === 'H' || state.mode === 'V' || state.mode === 'A') {
        const rad = xlineModeAngle(state.mode, state.numbers?.[0], doc);
        entities.push({ ...base(), type: 'xline', origin: cursor, dir: { x: Math.cos(rad), y: Math.sin(rad) } });
      } else if (state.points.length === 1) {
        entities.push({ ...base(), type: 'xline', origin: state.points[0], dir: unitDir(state.points[0], cursor) });
      }
      break;

    case 'RAY':
      if (state.points.length === 1) {
        entities.push({ ...base(), type: 'ray', origin: state.points[0], dir: unitDir(state.points[0], cursor) });
      }
      break;

    case 'DONUT':
      if (!state.mode) {
        const innerD = state.numbers?.[0] ?? doc.settings.donutInner;
        const outerD = state.numbers?.[1] ?? doc.settings.donutOuter;
        if (outerD > 0) {
          entities.push({
            ...base(),
            type: 'donut',
            center: cursor,
            innerRadius: Math.min(innerD, outerD) * 0.5,
            outerRadius: Math.max(innerD, outerD) * 0.5,
          });
        }
      }
      break;

    case 'MOVE':
    case 'COPY':
      if (state.points.length === 1 && state.entityIds) {
        const dx = cursor.x - state.points[0].x;
        const dy = cursor.y - state.points[0].y;
        const ids = new Set(state.entityIds);
        for (const e of doc.entities) {
          if (ids.has(e.id)) entities.push(translateEntity(e, dx, dy));
        }
        rubberBands.push({ p1: state.points[0], p2: cursor });
      }
      break;

    case 'ROTATE':
      if (state.mode === 'REF_SECOND') {
        rubberBands.push({ p1: state.basePoint!, p2: cursor });
        break;
      }
      if (state.mode === 'REF_NEW' && dist(state.points[0], cursor) <= 1e-9) break;
      if (state.points.length === 1 && state.entityIds) {
        const ang = typed?.deltaRad ?? rotationFromDirection(state, cursor);
        const ids = new Set(state.entityIds);
        for (const e of doc.entities) {
          if (ids.has(e.id)) entities.push(rotateEntity(e, state.points[0], ang));
        }
        rubberBands.push({ p1: state.points[0], p2: cursor });
      }
      break;

    case 'SCALE':
      if (state.points.length === 1 && state.entityIds) {
        const center = state.points[0];
        const ref = state.numbers?.[0] ?? 0;
        if (state.mode === 'REF_BASE' || state.mode === 'REF_NEW_FIRST') {
          break;
        }
        if (state.mode === 'REF_SECOND') {
          if (state.basePoint) rubberBands.push({ p1: state.basePoint, p2: cursor });
          break;
        }
        if (state.mode === 'REF_NEW_SECOND') {
          const anchor = state.basePoint;
          if (anchor) {
            rubberBands.push({ p1: anchor, p2: cursor });
            const newLen = typed?.newLength ?? dist(anchor, cursor);
            if (ref > 1e-9 && newLen > 1e-9) {
              const f = typed?.scaleFactor ?? newLen / ref;
              const ids = new Set(state.entityIds);
              for (const e of doc.entities) {
                if (ids.has(e.id)) entities.push(scaleEntity(e, center, f));
              }
            }
          }
          break;
        }
        if (state.mode === 'REF_NEW') {
          rubberBands.push({ p1: center, p2: cursor });
          const newLen = typed?.newLength ?? dist(center, cursor);
          if (ref > 1e-9 && newLen > 1e-9) {
            const f = typed?.scaleFactor ?? newLen / ref;
            const ids = new Set(state.entityIds);
            for (const e of doc.entities) {
              if (ids.has(e.id)) entities.push(scaleEntity(e, center, f));
            }
          }
          break;
        }
        // Same factor as the click or Enter in this step.
        const f = typed?.scaleFactor ?? scaleFactorFromDrag(center, cursor);
        const ids = new Set(state.entityIds);
        for (const e of doc.entities) {
          if (ids.has(e.id)) entities.push(scaleEntity(e, center, f));
        }
        rubberBands.push({ p1: center, p2: cursor });
      }
      break;

    case 'MIRROR':
      if (state.points.length === 1 && state.entityIds) {
        const ids = new Set(state.entityIds);
        for (const e of doc.entities) {
          if (ids.has(e.id)) entities.push(mirrorEntity(e, state.points[0], cursor));
        }
        rubberBands.push({ p1: state.points[0], p2: cursor, color: '#facc15' });
      }
      break;

    case 'OFFSET':
      for (const id of state.entityIds ?? []) {
        const target = getEntityById(doc, id);
        const preview = target && !isEntityLocked(target, doc)
          ? offsetEntityDetailed(target, state.numbers?.[0] ?? doc.settings.offsetDist, cursor) : null;
        if (preview?.status !== 'ok' || !preview.entities.length) {
          entities.length = 0;
          break;
        }
        for (const part of preview.entities) entities.push(applyOffsetLayer(part, state.offsetLayer, doc));
      }
      break;

    case 'STRETCH':
      if (state.points.length === 3) {
        const box = bboxFromRect(state.points[0], state.points[1]);
        const delta = sub(cursor, state.points[2]);
        const ids = state.entityIds && state.entityIds.length > 0 ? new Set(state.entityIds) : null;
        for (const e of doc.entities) {
          if (ids && !ids.has(e.id)) continue;
          if (isEntityVisible(e, doc) && !isEntityLocked(e, doc)) {
            const st = stretchEntity(e, box, delta, doc);
            if (st !== e) entities.push(st);
          }
        }
        rubberBands.push({ p1: state.points[2], p2: cursor });
      }
      break;

    case 'DIMLINEAR':
    case 'DIMALIGNED':
      if (state.points.length === 1) {
        rubberBands.push({ p1: state.points[0], p2: cursor });
      } else if (state.points.length === 2) {
        entities.push({
          ...base(),
          type: 'dimension',
          dimType: state.name === 'DIMALIGNED' ? 'aligned' : 'linear',
          p1: state.points[0],
          p2: state.points[1],
          textPos: cursor,
          ...linearDimAxis(state, doc, cursor),
        });
      }
      break;

    case 'DIMANGULAR': {
      const angZoom = viewZoom && viewZoom > 0 ? viewZoom : doc.camera.zoom;
      const angTol = 10 / Math.max(angZoom, 1e-12);
      if (state.mode === 'PLACE_LINES' && state.dimAngular?.edge1 && state.dimAngular?.edge2) {
        const { edge1, edge2 } = state.dimAngular;
        rubberBands.push({ p1: edge1.p, p2: edge1.q, color: '#38bdf8' }, { p1: edge2.p, p2: edge2.q, color: '#38bdf8' });
        const signs = angularEdgeSigns(edge1, edge2, cursor);
        const g = signs ? angularEdgeGeometry(edge1, edge2, signs) : null;
        if (g) {
          const r = Math.max(dist(g.vertex, cursor), 10);
          entities.push({
            ...base(),
            type: 'dimension',
            dimType: 'angular',
            p1: g.vertex,
            p2: { x: g.vertex.x + g.ray1.x * r, y: g.vertex.y + g.ray1.y * r },
            p3: { x: g.vertex.x + g.ray2.x * r, y: g.vertex.y + g.ray2.y * r },
            textPos: cursor,
          });
        }
      } else if (state.mode === 'PLACE_ARC' && state.dimAngular?.arc) {
        const arc = state.dimAngular.arc;
        entities.push({
          ...base(),
          type: 'dimension',
          dimType: 'angular',
          p1: arc.center,
          p2: arc.start,
          p3: arc.end,
          textPos: clampArcAngularTextPos(arc, cursor),
        });
      } else if (state.mode === 'SECOND_LINE' && state.dimAngular?.edge1) {
        const edge1 = state.dimAngular.edge1;
        rubberBands.push({ p1: edge1.p, p2: edge1.q, color: '#38bdf8' });
        const hover2 = pickAngularEdge(doc, cursor, angTol);
        if (hover2 && angularEdgesMakeAngle(edge1, hover2)) {
          rubberBands.push({ p1: hover2.p, p2: hover2.q, color: '#f59e0b' });
        }
      } else if (state.step === 0 && state.mode !== 'VERTEX') {
        const pick = pickAngularTarget(doc, cursor, angTol);
        if (pick.kind !== 'none' && !isHeadlessAngularCorner(doc, cursor, angTol, pick)) {
          if (pick.kind === 'edge') {
            rubberBands.push({ p1: pick.edge.p, p2: pick.edge.q, color: '#38bdf8' });
          } else {
            for (const b of angularArcHoverBands(pick.arc, '#38bdf8')) rubberBands.push(b);
          }
        }
      } else if (state.points.length === 1) {
        rubberBands.push({ p1: state.points[0], p2: cursor });
      } else if (state.points.length === 2) {
        rubberBands.push({ p1: state.points[0], p2: state.points[1] }, { p1: state.points[0], p2: cursor });
      } else if (state.points.length === 3) {
        entities.push({
          ...base(),
          type: 'dimension',
          dimType: 'angular',
          p1: state.points[0],
          p2: state.points[1],
          p3: state.points[2],
          textPos: cursor,
        });
      }
      break;
    }

    case 'DIMRADIUS':
    case 'DIMDIAMETER':
      if (state.points.length === 2) {
        entities.push({
          ...base(),
          type: 'dimension',
          dimType: state.name === 'DIMDIAMETER' ? 'diameter' : 'radius',
          p1: state.points[0],
          p2: state.points[1],
          textPos: cursor,
          ...(state.arcExtent ? { arcExtent: state.arcExtent } : {}),
        });
      }
      break;

    case 'LEADER':
      if (state.points.length >= 1) {
        const dimScale = doc.dimStyle.scale > 0 && Number.isFinite(doc.dimStyle.scale) ? doc.dimStyle.scale : 1;
        entities.push({
          ...base(),
          type: 'leader',
          points: [...state.points, cursor],
          text: '',
          textHeight: Number((doc.dimStyle.textHeight * dimScale).toPrecision(6)),
          arrowSize: Number((doc.dimStyle.arrowSize * dimScale).toPrecision(6)),
        });
      }
      break;

    case 'MEASUREGEOM': {
      const prev = computeMeasureGeomPreview(state, cursor, base);
      entities.push(...prev.entities);
      rubberBands.push(...prev.rubberBands);
      break;
    }

    case 'DIST':
      if (state.points.length === 1) {
        rubberBands.push({ p1: state.points[0], p2: cursor, color: '#facc15' });
      }
      break;

    case 'AREA':
      if (state.points.length >= 1) {
        const pts = [...state.points, cursor];
        for (let i = 0; i < pts.length - 1; i++) {
          rubberBands.push({ p1: pts[i], p2: pts[i + 1], color: '#4ade80' });
        }
        if (pts.length >= 3) {
          rubberBands.push({ p1: cursor, p2: pts[0], color: '#4ade80' });
          entities.push({ ...base(), type: 'hatch', loops: [pts], pattern: 'SOLID', scale: 1, angle: 0, solidOpacity: 0.16 });
        }
      }
      break;

    case 'MLINE':
      if (state.points.length >= 1) {
        entities.push({
          ...base(),
          type: 'mline',
          points: [...state.points, cursor],
          width: state.numbers?.[0] ?? doc.settings.mlineWidth ?? createDefaultSettings(doc.settings.units).mlineWidth,
          justification: mlineJustification(state.mode, doc),
          closed: false,
          caps: true,
        });
      }
      break;

    case 'WIPEOUT':
      if (state.points.length >= 1) {
        const pts = [...state.points, cursor];
        for (let i = 0; i < pts.length - 1; i++) rubberBands.push({ p1: pts[i], p2: pts[i + 1], color: '#fbbf24' });
        if (pts.length >= 3) rubberBands.push({ p1: cursor, p2: pts[0], color: '#fbbf24' });
      }
      break;

    case 'DIMARC':
      if (state.points.length === 3) {
        entities.push({
          ...base(),
          type: 'dimension',
          dimType: 'arcLength',
          p1: state.points[0],
          p2: state.points[1],
          p3: state.points[2],
          textPos: cursor,
        });
      }
      break;

    case 'DIMJOGGED':
      if (state.points.length >= 2) {
        const [center, rim] = state.points;
        const jogCenter = state.points.length >= 3 ? state.points[2] : cursor;
        const textPos =
          state.points.length >= 3
            ? cursor
            : { x: (rim.x + cursor.x) * 0.5, y: (rim.y + cursor.y) * 0.5 };
        const previewDim = createJoggedRadiusDim(doc, center, rim, jogCenter, textPos);
        entities.push({
          ...base(),
          ...previewDim,
        });
      }
      break;

    case 'DIMORDINATE':
      if (state.points.length === 1) {
        entities.push({
          ...base(),
          type: 'dimension',
          dimType: 'ordinate',
          p1: state.points[0],
          p2: state.points[0],
          textPos: cursor,
          ...ordinateUcsFrame(doc),
        });
      }
      break;

    case 'DIMCONTINUE':
    case 'DIMBASELINE':
      if (state.points.length >= 2) {
        const anchor = state.points[0];
        const baseTextPos = state.points[1];
        const stackIdx = state.numbers?.[0] ?? 1;
        const sideSign = state.numbers?.[1] ?? 1;
        const offsetStep = baselineDimensionSpacing(baselineBaseDim(state, doc), doc);
        const [modeKind, modeDir] = (state.mode ?? 'linear:horizontal').split(':');
        let textPos: Point2D;
        let linearDir: 'auto' | 'horizontal' | 'vertical' = 'auto';
        const rot = modeKind !== 'aligned' && state.numbers && state.numbers.length >= 3 ? state.numbers[2] : undefined;
        if (modeKind === 'aligned' && state.points.length >= 4) {
          const pA = state.points[2];
          const pB = state.points[3];
          const dir = unitDir(pA, pB);
          const norm = { x: -dir.y, y: dir.x };
          const baseOff = (baseTextPos.x - pA.x) * norm.x + (baseTextPos.y - pA.y) * norm.y;
          const sign = baseOff < 0 ? -1 : 1;
          const totalOff = state.name === 'DIMBASELINE' ? baseOff + sign * stackIdx * offsetStep : baseOff;
          const mid = { x: (anchor.x + cursor.x) * 0.5, y: (anchor.y + cursor.y) * 0.5 };
          textPos = { x: mid.x + norm.x * totalOff, y: mid.y + norm.y * totalOff };
        } else if (rot !== undefined) {
          const nx = -Math.sin(rot);
          const ny = Math.cos(rot);
          const mid = { x: (anchor.x + cursor.x) * 0.5, y: (anchor.y + cursor.y) * 0.5 };
          const midOff = mid.x * nx + mid.y * ny;
          const baseOff = baseTextPos.x * nx + baseTextPos.y * ny;
          const targetOff = state.name === 'DIMBASELINE' ? baseOff + sideSign * stackIdx * offsetStep : baseOff;
          textPos = { x: mid.x + nx * (targetOff - midOff), y: mid.y + ny * (targetOff - midOff) };
          linearDir = modeDir === 'vertical' ? 'vertical' : modeDir === 'horizontal' ? 'horizontal' : 'auto';
        } else {
          textPos =
            state.name === 'DIMBASELINE'
              ? { x: baseTextPos.x, y: baseTextPos.y + sideSign * stackIdx * offsetStep }
              : { x: (anchor.x + cursor.x) * 0.5, y: baseTextPos.y };
        }
        entities.push({
          ...base(),
          type: 'dimension',
          dimType: modeKind === 'aligned' ? 'aligned' : 'linear',
          p1: anchor,
          p2: cursor,
          textPos,
          linearDir,
          ...(rot !== undefined ? { rotation: rot } : {}),
        });
      }
      break;

    case 'PLACETABLE': {
      const tpl = state.pendingEntity;
      if (tpl && tpl.type === 'table') entities.push({ ...tpl, position: { x: cursor.x, y: cursor.y } });
      break;
    }

    case 'PLACEBLOCK': {
      const blockName = state.pendingText ?? '';
      if (blockName && (doc.blocks[blockName] || state.pendingBlockDef)) {
        const sx = state.numbers?.[0] ?? 1;
        const sy = state.numbers?.[1] ?? sx;
        const rotDeg = state.numbers?.[2] ?? 0;
        // The ghost shows the values the next copy gets (the last ones typed), not the block's defaults.
        const blockDef = doc.blocks[blockName] ?? state.pendingBlockDef;
        const attributes = state.blockValues && blockDef ? newCopyValues(blockDef, state.blockValues.values) : undefined;
        const pivot = state.mode === 'NORTH_DIRECTION' ? state.basePoint : undefined;
        const ghost: InsertEntity = {
          ...base(),
          type: 'insert',
          blockName,
          position: pivot ?? { x: cursor.x, y: cursor.y },
          scaleX: sx,
          scaleY: sy,
          rotation: pivot ? northDirection(pivot, cursor) : rotDeg * DEG2RAD + ucsRotation(doc.ucs),
          ...(attributes ? { attributes } : {}),
        };
        if (state.fromSymbolLibrary && blockDef) orientLibraryTag(ghost, blockDef);
        if (isSurfaceFinish(blockDef)) {
          const finish = surfacePlacement(doc, cursor, 10 / (viewZoom ?? doc.camera.zoom), typed?.pointer);
          if (finish) Object.assign(ghost, finish);
        }
        entities.push(state.fromSymbolLibrary && blockDef ? openingPlacement(doc,ghost,blockDef)?.ins ?? ghost : ghost);
      }
      break;
    }

    case 'UCS':
      if (state.points.length === 1) {
        rubberBands.push({ p1: state.points[0], p2: cursor, color: '#ef4444' });
      }
      break;
  }

  return { entities, rubberBands };
}
